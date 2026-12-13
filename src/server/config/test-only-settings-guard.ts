import { Config, ConfigProvider, Effect, Option } from 'effect';

import { serverDiagnosticLoggerLayer } from '../effect/server-logger.layer';
import { optionalTrimmedString } from './config-string';
import { applicationEnvironmentConfig } from './deployment-config';

/**
 * Test-only settings that are honored only with `APP_ENVIRONMENT=local`.
 * Outside local they are ignored by their config readers; this guard makes the
 * misconfiguration visible without failing startup.
 */
export const testOnlySettingNames = [
  'E2E_NOW_ISO',
  'E2E_RUNTIME_MODE',
  'E2E_SEED_KEY',
  'TENANT_DOMAIN',
] as const;

const testOnlySettingsConfig = Config.all({
  APP_ENVIRONMENT: Config.option(applicationEnvironmentConfig),
  E2E_NOW_ISO: optionalTrimmedString('E2E_NOW_ISO'),
  E2E_RUNTIME_MODE: optionalTrimmedString('E2E_RUNTIME_MODE'),
  E2E_SEED_KEY: optionalTrimmedString('E2E_SEED_KEY'),
  TENANT_DOMAIN: optionalTrimmedString('TENANT_DOMAIN'),
});

export const findIgnoredTestOnlySettings = (
  provider: ConfigProvider.ConfigProvider,
) =>
  testOnlySettingsConfig
    .parse(provider)
    .pipe(
      Effect.map(({ APP_ENVIRONMENT, ...settings }) =>
        Option.getOrUndefined(APP_ENVIRONMENT) === 'local'
          ? []
          : testOnlySettingNames.filter((name) =>
              Option.isSome(settings[name]),
            ),
      ),
    );

export const logIgnoredTestOnlySettings = (
  provider: ConfigProvider.ConfigProvider,
) =>
  Effect.gen(function* () {
    // Regular deployment validation reports malformed environment settings.
    const ignoredSettings = yield* findIgnoredTestOnlySettings(provider).pipe(
      Effect.orElseSucceed(() => []),
    );
    if (ignoredSettings.length === 0) return;

    yield* Effect.forEach(
      ignoredSettings,
      (name) =>
        Effect.logError(
          `Misconfiguration: test-only setting ${name} is set outside APP_ENVIRONMENT=local. It is ignored; the real clock and normal configuration apply. Remove it from this environment.`,
        ),
      { discard: true },
    ).pipe(
      Effect.provide(serverDiagnosticLoggerLayer),
      Effect.provide(ConfigProvider.layer(provider)),
    );
  });
