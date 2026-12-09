import { Config } from 'effect';

import { playwrightRuntimeConfig } from './playwright-runtime-config';

export type RegistrationRefundWorkerRuntimeMode =
  'disabledForPlaywright' | 'enabled';

export const registrationRefundWorkerRuntimeModeConfig =
  playwrightRuntimeConfig.pipe(
    Config.map((enabled): RegistrationRefundWorkerRuntimeMode =>
      enabled ? 'disabledForPlaywright' : 'enabled',
    ),
  );
