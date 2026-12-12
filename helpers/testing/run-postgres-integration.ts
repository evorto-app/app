import { Pool } from 'pg';

import { createNodePgPoolConfig } from '../../src/db/pg-connection-config';
import {
  postgresIntegrationChildEnvironment,
  requiredPostgresMajorVersion,
  resolvePostgresIntegrationEnvironment,
} from './postgres-integration-environment';
import {
  ensureLocalPostgresIntegrationDatabase,
  postgresMaintenanceDatabaseUrl,
} from './postgres-integration-database';
import { resetPublicSchema } from './reset-public-schema';

const runCommand = async (
  command: readonly string[],
  environment: Readonly<Record<string, string>>,
): Promise<void> => {
  const subprocess = Bun.spawn(command, {
    cwd: process.cwd(),
    env: environment,
    stderr: 'inherit',
    stdin: 'inherit',
    stdout: 'inherit',
  });
  const exitCode = await subprocess.exited;
  if (exitCode !== 0) {
    throw new Error(
      `${command.slice(0, 2).join(' ')} failed with exit code ${exitCode}`,
    );
  }
};

const arguments_ = process.argv.slice(2);
const local = arguments_.includes('--local');
const burst = arguments_.includes('--burst');
if (arguments_.length !== Number(local) + Number(burst)) {
  throw new Error('Usage: run-postgres-integration.ts [--local] [--burst]');
}
const integrationEnvironment = await resolvePostgresIntegrationEnvironment({
  local,
});
const pool = new Pool({
  ...createNodePgPoolConfig({
    databaseUrl: postgresMaintenanceDatabaseUrl(
      integrationEnvironment.databaseUrl,
    ),
  }),
  sslnegotiation: 'postgres',
});

try {
  const versionResult = await pool.query<{ server_version_num: string }>(
    'SHOW server_version_num',
  );
  const versionNumber = Number.parseInt(
    versionResult.rows[0]?.server_version_num ?? '',
    10,
  );
  const majorVersion = Math.floor(versionNumber / 10_000);
  if (majorVersion !== requiredPostgresMajorVersion) {
    throw new Error(
      `PostgreSQL ${requiredPostgresMajorVersion} is required for integration tests`,
    );
  }
} finally {
  await pool.end();
}

const integrationConnection = {
  ...integrationEnvironment,
  sslNegotiation: 'postgres' as const,
};
await ensureLocalPostgresIntegrationDatabase(integrationConnection);
await resetPublicSchema(integrationConnection);

const childEnvironment = {
  ...postgresIntegrationChildEnvironment(integrationEnvironment),
  LOCAL_DATABASE: 'true',
};
await runCommand(
  ['bun', './node_modules/drizzle-kit/bin.js', 'push', '--force'],
  childEnvironment,
);
await runCommand(
  [
    'bun',
    './node_modules/vitest/vitest.mjs',
    'run',
    '--config',
    'vitest.postgres.config.ts',
    ...(burst ? ['--mode', 'registration-burst'] : []),
  ],
  childEnvironment,
);
