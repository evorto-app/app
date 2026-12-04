import { describe, expect, it } from '@effect/vitest';
import { ConfigProvider, Effect } from 'effect';
import { vi } from 'vitest';

import {
  findIgnoredTestOnlySettings,
  logIgnoredTestOnlySettings,
} from './test-only-settings-guard';

const find = (entries: readonly (readonly [string, string])[]) =>
  findIgnoredTestOnlySettings(
    ConfigProvider.fromEnv({ env: Object.fromEntries(entries) }),
  );

const testEntries = [
  ['E2E_NOW_ISO', '2026-03-01T12:00:00.000Z'],
  ['E2E_RUNTIME_MODE', 'playwright'],
  ['E2E_SEED_KEY', 'do-not-log-this'],
  ['TENANT_DOMAIN', 'localhost'],
] as const;

describe('test-only-settings-guard', () => {
  it.effect('reports every test-only setting outside local', () =>
    Effect.gen(function* () {
      for (const environment of ['staging', 'production']) {
        expect(
          yield* find([['APP_ENVIRONMENT', environment], ...testEntries]),
        ).toEqual(testEntries.map(([name]) => name));
      }
      expect(yield* find([...testEntries])).toHaveLength(4);
    }),
  );

  it.each([
    ['staging', 'web'],
    ['production', 'worker'],
  ])(
    'logs ignored settings as structured errors for %s %s',
    async (environment, role) => {
      const consoleLog = vi.spyOn(console, 'log').mockReturnValue(undefined);
      try {
        await Effect.runPromise(
          logIgnoredTestOnlySettings(
            ConfigProvider.fromEnv({
              env: {
                ...Object.fromEntries(testEntries),
                APP_ENVIRONMENT: environment,
                APP_IMAGE_DIGEST: 'sha256:fixture',
                APP_REVISION: 'fixture-revision',
                APP_ROLE: role,
                SERVER_LOG_LEVEL: 'off',
                WORKER_TRIGGER_MODE: 'http',
              },
            }),
          ),
        );

        const records = consoleLog.mock.calls.map(([entry]) => String(entry));
        expect(records).toHaveLength(testEntries.length);
        expect(records.map((record) => JSON.parse(record))).toMatchObject(
          testEntries.map(([name]) => ({
            annotations: {
              environment,
              imageDigest: 'sha256:fixture',
              revision: 'fixture-revision',
              role,
            },
            level: 'ERROR',
            message: expect.stringContaining(
              `test-only setting ${name} is set`,
            ),
          })),
        );
        expect(records.join('\n')).not.toContain('do-not-log-this');
      } finally {
        consoleLog.mockRestore();
      }
    },
  );

  it.effect('reports nothing locally or when no test setting is set', () =>
    Effect.gen(function* () {
      expect(
        yield* find([['APP_ENVIRONMENT', 'local'], ...testEntries]),
      ).toEqual([]);
      expect(
        yield* find([
          ['APP_ENVIRONMENT', 'production'],
          ['E2E_NOW_ISO', '  '],
        ]),
      ).toEqual([]);
    }),
  );
});
