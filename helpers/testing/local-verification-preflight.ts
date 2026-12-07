import { spawnSync } from 'node:child_process';
import net from 'node:net';

import { resolveInvocationEnvironment } from './runtime-environment';

const devIssuer = 'https://tumi-dev.eu.auth0.com';

export function blockingContainers(rows: string): string[] {
  return rows
    .split('\n')
    .filter(Boolean)
    .flatMap((row) => {
      const [name, service] = row.split('\t');
      // Evorto deliberately retains its idle Stripe CLI listener after tests.
      return service === 'stripe' && name?.endsWith('-stripe-1')
        ? []
        : [name ?? row];
    });
}

export function auth0ProbeUrl(
  issuer: string,
  clientId: string,
  baseUrl: string,
): URL {
  if (issuer !== devIssuer || !clientId) {
    throw new Error(
      'Local verification requires the Evorto development Auth0 application.',
    );
  }
  if (baseUrl !== 'http://localhost:4200') {
    throw new Error(
      'Local verification requires the registered http://localhost:4200 origin.',
    );
  }
  const url = new URL('/authorize', issuer);
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: new URL('/callback', baseUrl).href,
    response_type: 'code',
    scope: 'openid',
  }).toString();
  return url;
}

export function acceptsDevLogin(
  response: Pick<Response, 'status' | 'headers'>,
): boolean {
  const location = response.headers.get('location');
  if (response.status !== 302 || !location) return false;
  const redirect = URL.parse(location, devIssuer);
  return (
    redirect?.origin === devIssuer &&
    /^\/(?:u\/)?login(?:\/|$)/.test(redirect.pathname)
  );
}

function checkPort(host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () =>
      reject(
        new Error(
          'Port 4200 is not available. Leave the existing app running and wait for the local verification slot.',
        ),
      ),
    );
    server.listen({ host, port, exclusive: true }, () =>
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      }),
    );
  });
}

async function preflight(): Promise<void> {
  const env = resolveInvocationEnvironment(process.cwd(), process.env);
  await checkPort('127.0.0.1', 4200);
  await checkPort('::1', 4200);
  const docker = spawnSync(
    'docker',
    ['ps', '--format', '{{.Names}}\t{{.Label "com.docker.compose.service"}}'],
    { encoding: 'utf8', timeout: 5000 },
  );
  if (docker.status !== 0)
    throw new Error('Docker is unavailable; not starting or restarting it.');
  const busy = blockingContainers(docker.stdout);
  if (busy.length) {
    throw new Error(
      `Running Docker containers occupy this Mac: ${busy.join(', ')}. Wait for their owner; nothing was stopped.`,
    );
  }
  const url = auth0ProbeUrl(
    env.ISSUER_BASE_URL ?? '',
    env.CLIENT_ID ?? '',
    env.BASE_URL ?? '',
  );
  let response: Response;
  try {
    response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new Error('Could not reach dev Auth0 to verify the local callback.');
  }
  if (!acceptsDevLogin(response)) {
    throw new Error(
      'Dev Auth0 did not accept http://localhost:4200/callback. Verify the dev application and exact callback before building or seeding.',
    );
  }
}

if (import.meta.main) {
  preflight().catch((error: unknown) => {
    console.error(
      error instanceof Error
        ? error.message
        : 'Local verification preflight failed.',
    );
    process.exitCode = 1;
  });
}
