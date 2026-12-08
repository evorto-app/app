import { once } from 'node:events';
import { createServer, type RequestListener, type Server } from 'node:http';

import { expect, test, type BrowserContext } from '@playwright/test';

import {
  localTestTenantDomainCookie,
  localTestTenantDomainHeader,
} from '../../../src/shared/request-routing';
import { closeApplicationPages } from '../../support/utils/application-page-cleanup';
import {
  clearCookiesExceptLocalTenant,
  selectLocalTestTenant,
} from '../../support/utils/local-tenant-cookie';

interface ListeningServer {
  readonly close: () => Promise<void>;
  readonly origin: string;
}

const listen = async (listener: RequestListener): Promise<ListeningServer> => {
  const server: Server = createServer(listener);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const address = server.address();
  if (!address || typeof address === 'string') {
    await close(server);
    throw new Error('Expected a local HTTP server address');
  }

  return {
    close: () => close(server),
    origin: `http://127.0.0.1:${address.port}`,
  };
};

const close = (server: Server): Promise<void> =>
  new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });

test('shares the tenant cookie with popups and keeps it off a redirect to another host', async ({
  browser,
}) => {
  const external = await listen((request, response) => {
    response.end(request.headers.cookie ?? 'No tenant cookie');
  });
  const tenantDomain = 'north-river.evorto.app';
  const local = await listen((request, response) => {
    if (request.url === '/redirect') {
      response.writeHead(302, { location: external.origin });
      response.end();
      return;
    }
    if (request.url === '/popup') {
      response.end(request.headers.cookie ?? 'No tenant cookie');
      return;
    }
    response.setHeader('Content-Type', 'text/html');
    response.end('<a href="/popup" target="_blank">Open popup</a>');
  });
  const applicationOrigin = new URL(local.origin);
  applicationOrigin.hostname = 'localhost';
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
  });
  try {
    await selectLocalTestTenant({
      baseUrl: applicationOrigin.origin,
      context,
      tenantDomain,
    });
    await context.addCookies([
      {
        name: 'synthetic-session',
        url: applicationOrigin.href,
        value: 'session',
      },
    ]);
    await clearCookiesExceptLocalTenant(context);
    expect(await context.cookies(applicationOrigin.origin)).toEqual([
      expect.objectContaining({
        domain: 'localhost',
        expires: -1,
        httpOnly: true,
        name: localTestTenantDomainCookie,
        path: '/',
        value: tenantDomain,
      }),
    ]);
    const page = await context.newPage();
    await page.goto(applicationOrigin.origin);
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      page.getByRole('link', { name: 'Open popup' }).click(),
    ]);
    await expect(popup.locator('body')).toHaveText(
      `${localTestTenantDomainCookie}=${tenantDomain}`,
    );

    await page.goto(new URL('/redirect', applicationOrigin).href);
    await expect(page).toHaveURL(external.origin + '/');
    await expect(page.locator('body')).toHaveText('No tenant cookie');
  } finally {
    try {
      await context.close();
    } finally {
      await Promise.all([local.close(), external.close()]);
    }
  }
});

test('finishes loading the replacement document before closing its page', async ({
  browser,
}) => {
  const scriptRequested = Promise.withResolvers<void>();
  const releaseScript = Promise.withResolvers<void>();
  const closeRequested = Promise.withResolvers<void>();
  const events: string[] = [];
  const context = await browser.newContext();
  const page = await context.newPage();
  let closing: Promise<PromiseSettledResult<void>[]> | undefined;
  try {
    await page.goto('data:text/html,<body>Application</body>');
    // Hold the replacement document's parser without a real network request
    // or a timing delay. A commit alone must not release page disposal.
    await page.route('https://cleanup.invalid/held.js', async (route) => {
      scriptRequested.resolve();
      await releaseScript.promise;
      await route.fulfill({ body: '', contentType: 'text/javascript' });
    });
    await page.addInitScript(() => {
      if (location.href === 'about:blank') {
        document.write(
          '<script src="https://cleanup.invalid/held.js"></script>',
        );
        document.close();
      }
    });
    page.on('load', () => events.push('loaded'));
    const closePage = page.close.bind(page);
    page.close = async (options) => {
      events.push('close requested');
      closeRequested.resolve();
      await closePage(options);
    };
    closing = Promise.allSettled([closeApplicationPages(context)]);
    const firstEvent = await Promise.race([
      scriptRequested.promise.then(() => 'script requested'),
      closeRequested.promise.then(() => 'close requested'),
    ]);
    expect(firstEvent).toBe('script requested');
    expect(events).not.toContain('close requested');
    const latePage = await context.newPage();
    releaseScript.resolve();
    const [result] = await closing;
    if (!result) throw new Error('Application cleanup result is missing');
    if (result.status === 'rejected') throw result.reason;
    expect(events).toEqual(['loaded', 'close requested']);
    expect(page.isClosed()).toBe(true);
    expect(latePage.isClosed()).toBe(true);
  } finally {
    releaseScript.resolve();
    if (closing) await closing;
    await context.close();
  }
});

test('inherits project connection-close headers in browser and API request contexts', async ({
  browser,
  request,
}) => {
  const socketIds = new WeakMap<object, number>();
  let nextSocketId = 0;
  const received: {
    connection: string | undefined;
    path: string;
    socketId: number;
    tenant: string | string[] | undefined;
  }[] = [];
  const server = await listen((incoming, response) => {
    let socketId = socketIds.get(incoming.socket);
    if (socketId === undefined) {
      socketId = ++nextSocketId;
      socketIds.set(incoming.socket, socketId);
    }
    const requestPath = incoming.url ?? '/';
    received.push({
      connection: incoming.headers.connection,
      path: requestPath,
      socketId,
      tenant: incoming.headers[localTestTenantDomainHeader],
    });
    if (requestPath === '/browser') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(
        '<!doctype html><link rel="icon" href="data:,"><body>/browser</body>',
      );
    } else {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end(requestPath);
    }
  });
  let context: BrowserContext | undefined;
  const responses: Awaited<ReturnType<typeof request.get>>[] = [];
  const errors: unknown[] = [];
  try {
    for (const requestPath of ['/fixture-first', '/fixture-second']) {
      const response = await request.get(`${server.origin}${requestPath}`, {
        maxRedirects: 0,
        maxRetries: 0,
      });
      responses.push(response);
      expect(response.status()).toBe(200);
      expect(await response.text()).toBe(requestPath);
    }
    // Omit extraHTTPHeaders: Playwright Test must supply the project defaults
    // to both this custom browser context and its associated API client.
    context = await browser.newContext();
    for (const requestPath of ['/context-first', '/context-second']) {
      const response = await context.request.get(
        `${server.origin}${requestPath}`,
        { maxRedirects: 0, maxRetries: 0 },
      );
      responses.push(response);
      expect(response.status()).toBe(200);
      expect(await response.text()).toBe(requestPath);
    }
    const page = await context.newPage();
    await page.goto(`${server.origin}/browser`);
    await expect(page.locator('body')).toHaveText('/browser');

    expect(received.map(({ path }) => path)).toEqual([
      '/fixture-first',
      '/fixture-second',
      '/context-first',
      '/context-second',
      '/browser',
    ]);
    expect(received.map(({ connection }) => connection)).toEqual(
      Array.from({ length: 5 }, () => 'close'),
    );
    expect(received.map(({ tenant }) => tenant)).toEqual(
      Array.from({ length: 5 }, () => undefined),
    );
    expect(new Set(received.map(({ socketId }) => socketId)).size).toBe(5);
  } catch (error) {
    errors.push(error);
  } finally {
    for (const disposal of await Promise.allSettled(
      responses.map((response) => response.dispose()),
    )) {
      if (disposal.status === 'rejected') errors.push(disposal.reason);
    }
    if (context) {
      try {
        await context.close();
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      await server.close();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) {
    throw new AggregateError(
      errors,
      'Project connection-header inheritance failed',
    );
  }
});
