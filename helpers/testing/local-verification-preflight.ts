import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import net from 'node:net';

const devIssuer = 'https://tumi-dev.eu.auth0.com';

export function localDockerHost(
  environment: NodeJS.ProcessEnv,
  inspectContext: (name: string) => string,
  isSocket: (path: string) => boolean,
): string {
  // Docker gives an explicit context precedence over DOCKER_HOST.
  const context = environment['DOCKER_CONTEXT'];
  const host = context
    ? inspectContext(context)
    : environment['DOCKER_HOST'] || inspectContext('');
  const socketPath = host.startsWith('unix:///') ? host.slice(7) : '';
  if (!socketPath || /[\r\n]/u.test(socketPath) || !isSocket(socketPath))
    throw new Error(
      'Local verification requires a local Docker Unix socket; remote Docker contexts are not supported.',
    );
  return host;
}

function resolveLocalDockerHost(): string {
  return localDockerHost(
    process.env,
    (name) => {
      const result = spawnSync(
        'docker',
        [
          'context',
          'inspect',
          ...(name ? [name] : []),
          '--format',
          '{{.Endpoints.docker.Host}}',
        ],
        { encoding: 'utf8', timeout: 5000 },
      );
      return result.status === 0 ? result.stdout.trim() : '';
    },
    (path) => statSync(path, { throwIfNoEntry: false })?.isSocket() === true,
  );
}

interface ContainerRow {
  id: string;
  name: string;
  service: string;
  project: string;
  worktree: string;
  ports: string;
  command: string;
}

const listenerPath = '/usr/local/bin/stripe-listen-docker';
const sha256 = (data: Uint8Array) =>
  createHash('sha256').update(data).digest('hex');
const isEvortoStripeListener = (id: string): boolean => {
  const script = spawnSync('docker', ['exec', id, 'cat', listenerPath], {
    timeout: 5000,
    maxBuffer: 64 * 1024,
  });
  if (script.status !== 0) return false;
  const digest = sha256(script.stdout);
  // Accept our current script and the legacy Evorto listener from 4b376659f5f.
  return (
    digest ===
      sha256(
        readFileSync(new URL('./stripe-listen-docker.sh', import.meta.url)),
      ) ||
    digest ===
      'e1a232decea393f1c2e0af08de0c52624cf51ec1eda00a7b1703fb803fafc88e'
  );
};

export function blockingContainers(
  rows: readonly ContainerRow[],
  selectedProject: string,
  evortoWorktrees: ReadonlySet<string>,
  verifyListener: (id: string) => boolean,
): string[] {
  return rows.flatMap(
    ({ id, name, service, project, worktree, ports, command }) => {
      if (
        project !== selectedProject &&
        !project.startsWith('evorto-verify-') &&
        !evortoWorktrees.has(worktree)
      )
        return [];
      // Only an isolated, unexposed Evorto listener in a different project can
      // be left alone. Anything in this run's project could be removed at teardown.
      const orphanedListener =
        service === 'stripe' &&
        Boolean(project) &&
        project !== selectedProject &&
        name === project + '-stripe-1' &&
        !ports &&
        command === '"/bin/sh ' + listenerPath + '"' &&
        rows.filter((row) => row.project === project).length === 1 &&
        verifyListener(id);
      return orphanedListener ? [] : [name];
    },
  );
}

export function disposableIntegrationUrl(
  port: string,
  user: string,
  password: string,
): string {
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:${port}/evorto_postgres_integration?sslmode=disable`;
}

export function auth0ProbeUrl(
  issuer: string,
  clientId: string,
  baseUrl: string,
): URL {
  const configuredIssuer = issuer.trim();
  if (
    !/^https:\/\/tumi-dev\.eu\.auth0\.com(?::443)?\/?$/iu.test(
      configuredIssuer,
    ) ||
    URL.parse(configuredIssuer)?.origin !== devIssuer ||
    !clientId.trim()
  ) {
    throw new Error(
      'Local verification requires the Evorto development Auth0 application.',
    );
  }
  if (baseUrl !== 'http://localhost:4200') {
    throw new Error(
      'Local verification requires the registered http://localhost:4200 origin.',
    );
  }
  const url = new URL('/authorize', devIssuer);
  url.search = new URLSearchParams({
    client_id: clientId.trim(),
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
          `Port ${port} is not available. Leave the existing service running and retry when the port is free.`,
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
  const { resolveInvocationEnvironment } =
    await import('./runtime-environment');
  const env = resolveInvocationEnvironment(process.cwd(), process.env);
  await checkPort('127.0.0.1', 4200);
  await checkPort('::1', 4200);
  for (const name of [
    'POSTGRES_HOST_PORT',
    'MAILPIT_HOST_PORT',
    'MINIO_HOST_PORT',
    'MINIO_CONSOLE_HOST_PORT',
  ])
    await checkPort('127.0.0.1', Number(env[name]));

  const canonicalPath = (path: string) => {
    if (!path) return path;
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const git = spawnSync('git', ['worktree', 'list', '--porcelain', '-z'], {
    encoding: 'utf8',
    timeout: 5000,
  });
  if (git.status !== 0) throw new Error('Could not inspect Evorto worktrees.');
  const evortoWorktrees = new Set(
    git.stdout
      .split('\0')
      .flatMap((record) =>
        record.startsWith('worktree ') ? [canonicalPath(record.slice(9))] : [],
      ),
  );
  const docker = spawnSync(
    'docker',
    [
      'ps',
      '--no-trunc',
      '--format',
      '{{.ID}}\t{{.Names}}\t{{.Label "com.docker.compose.service"}}\t{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.project.working_dir"}}\t{{.Ports}}\t{{.Command}}',
    ],
    { encoding: 'utf8', timeout: 5000 },
  );
  if (docker.status !== 0)
    throw new Error('Docker is unavailable; not starting or restarting it.');
  const containers = docker.stdout
    .trimEnd()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [
        id = '',
        name = '',
        service = '',
        project = '',
        worktree = '',
        ports = '',
        command = '',
      ] = line.split('\t');
      return {
        id,
        name,
        service,
        project,
        worktree: canonicalPath(worktree),
        ports,
        command,
      };
    });
  const busy = blockingContainers(
    containers,
    env['COMPOSE_PROJECT_NAME'] ?? '',
    evortoWorktrees,
    isEvortoStripeListener,
  );
  if (busy.length) {
    throw new Error(
      `Evorto Docker work is already running: ${busy.join(', ')}. Wait for their owner; nothing was stopped.`,
    );
  }
  const url = auth0ProbeUrl(
    env['ISSUER_BASE_URL'] ?? '',
    env['CLIENT_ID'] ?? '',
    env['BASE_URL'] ?? '',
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
  const command = async () => {
    if (process.argv[2] === 'docker-host')
      console.log(resolveLocalDockerHost());
    else await preflight();
  };
  command().catch((error: unknown) => {
    console.error(
      error instanceof Error
        ? error.message
        : 'Local verification preflight failed.',
    );
    process.exitCode = 1;
  });
}
