import { Config, ConfigProvider, Effect, Option } from 'effect';

import { optionalTrimmedString } from './config-string';
import { applicationEnvironmentConfig } from './deployment-config';

const localPlaywrightRuntimeConfig = Config.all({
  E2E_NOW_ISO: optionalTrimmedString('E2E_NOW_ISO'),
  E2E_RUNTIME_MODE: Config.option(
    Config.Literals(['', 'playwright'], 'E2E_RUNTIME_MODE'),
  ),
  LOCAL_DATABASE: Config.Boolean('LOCAL_DATABASE').pipe(
    Config.withDefault(false),
  ),
  NODE_ENV: optionalTrimmedString('NODE_ENV'),
}).pipe(
  Config.mapEffect(
    ({ E2E_NOW_ISO, E2E_RUNTIME_MODE, LOCAL_DATABASE, NODE_ENV }) => {
      if (Option.getOrUndefined(E2E_RUNTIME_MODE) !== 'playwright') {
        return Effect.succeed(false);
      }

      const validatedLocalPlaywrightRuntime =
        Option.getOrUndefined(NODE_ENV) === 'development' &&
        LOCAL_DATABASE &&
        Option.isSome(E2E_NOW_ISO);
      return validatedLocalPlaywrightRuntime
        ? Effect.succeed(true)
        : Effect.fail(
            new Config.ConfigError(
              new ConfigProvider.SourceError({
                message:
                  'E2E_RUNTIME_MODE=playwright requires NODE_ENV=development, LOCAL_DATABASE=true, and E2E_NOW_ISO configured',
              }),
            ),
          );
    },
  ),
);

export const playwrightRuntimeConfig = Config.option(
  applicationEnvironmentConfig,
).pipe(
  Config.flatMap((environment) =>
    Option.getOrUndefined(environment) === 'local'
      ? localPlaywrightRuntimeConfig
      : Config.succeed(false),
  ),
);
