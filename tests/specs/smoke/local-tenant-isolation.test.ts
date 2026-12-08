import { seedTenant } from '../../../helpers/seed-tenant';
import { expect, test } from '../../support/fixtures/parallel-test';
import { closeApplicationContext } from '../../support/utils/application-page-cleanup';
import { selectLocalTestTenant } from '../../support/utils/local-tenant-cookie';

test('keeps SSR and browser RPC tenant data isolated across contexts on one origin', async ({
  baseURL,
  browser,
  database,
  page,
  seedDate,
  seeded,
  testClock,
}) => {
  if (!baseURL) throw new Error('Expected a configured Playwright baseURL');
  const secondary = await seedTenant(database, {
    currency: seeded.tenant.currency,
    domain: `isolation-${seeded.tenant.id}.example.test`,
    includeRegistrations: false,
    name: 'Second Browser Organization',
    profile: 'test',
    seedDate,
  });
  const otherContext = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
  });
  try {
    await selectLocalTestTenant({
      baseUrl: baseURL,
      context: otherContext,
      tenantDomain: secondary.tenant.domain,
    });
    const otherPage = await otherContext.newPage();
    const [firstDocument, secondDocument] = await Promise.all([
      page.goto('/events'),
      otherPage.goto('/events'),
    ]);
    const origin = new URL(baseURL).origin;
    expect(firstDocument?.url()).toBe(`${origin}/events`);
    expect(secondDocument?.url()).toBe(`${origin}/events`);
    expect(firstDocument?.status()).toBe(200);
    expect(secondDocument?.status()).toBe(200);
    const [firstHtml, secondHtml] = await Promise.all([
      firstDocument?.text(),
      secondDocument?.text(),
    ]);
    expect(firstHtml?.match(/<title>([^<]*)<\/title>/u)?.[1]).toContain(
      seeded.tenant.name,
    );
    expect(secondHtml?.match(/<title>([^<]*)<\/title>/u)?.[1]).toContain(
      secondary.tenant.name,
    );

    // Fetch from the browser so Chromium applies the context's cookie and
    // same-origin POST semantics, independently of the initial SSR response.
    const listEvents = (startAfter: string | null) =>
      fetch('/rpc', {
        body: JSON.stringify({
          _tag: 'Request',
          headers: [],
          id: '1',
          payload: { startAfter, status: ['APPROVED'] },
          tag: 'events.eventList',
        }),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      }).then(async (response) => ({
        body: await response.text(),
        status: response.status,
      }));
    const startAfter = testClock.toUTC().toISO();
    const [firstRpc, secondRpc] = await Promise.all([
      page.evaluate(listEvents, startAfter),
      otherPage.evaluate(listEvents, startAfter),
    ]);
    const firstEvent = seeded.scenario.events.freeOpen.eventId;
    const secondEvent = secondary.scenario.events.freeOpen.eventId;
    expect(firstEvent).not.toBe(secondEvent);
    expect(firstRpc.status).toBe(200);
    expect(firstRpc.body).toContain(JSON.stringify(firstEvent));
    expect(firstRpc.body).not.toContain(JSON.stringify(secondEvent));
    expect(secondRpc.status).toBe(200);
    expect(secondRpc.body).toContain(JSON.stringify(secondEvent));
    expect(secondRpc.body).not.toContain(JSON.stringify(firstEvent));
  } finally {
    await closeApplicationContext(otherContext);
  }
});
