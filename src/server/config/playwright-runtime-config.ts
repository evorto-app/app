import { Config, ConfigProvider, Effect, Option } from 'effect';

import { optionalTrimmedString } from './config-string';

export const playwrightRuntimeConfig = Config.all({
  E2E_NOW_ISO: optionalTrimmedString('E2E_NOW_ISO'),
  E2E_RUNTIME_MODE: Config.option(
    Config.Literal('playwright', 'E2E_RUNTIME_MODE'),
  ),
  LOCAL_DATABASE: Config.Boolean('LOCAL_DATABASE').pipe(
    Config.withDefault(false),
  ),
  NODE_ENV: optionalTrimmedString('NODE_ENV'),
}).pipe(
  Config.mapEffect(
    ({ E2E_NOW_ISO, E2E_RUNTIME_MODE, LOCAL_DATABASE, NODE_ENV }) => {
      if (Option.isNone(E2E_RUNTIME_MODE)) return Effect.succeed(false);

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
