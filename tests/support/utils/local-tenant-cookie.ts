import type { BrowserContext } from '@playwright/test';

import { localTestTenantDomainCookie } from '../../../src/shared/request-routing';
import { isLoopbackHostname } from '../../../src/shared/tenant-origin';

export const clearCookiesExceptLocalTenant = (
  context: Pick<BrowserContext, 'clearCookies'>,
): Promise<void> =>
  context.clearCookies({
    name: new RegExp(`^(?!${localTestTenantDomainCookie}$)`, 'u'),
  });

export const selectLocalTestTenant = async ({
  baseUrl,
  context,
  tenantDomain,
}: {
  baseUrl: string;
  context: Pick<BrowserContext, 'addCookies'>;
  tenantDomain: string;
}): Promise<void> => {
  const url = new URL(baseUrl);
  if (!isLoopbackHostname(url.hostname)) return;

  await context.addCookies([
    {
      httpOnly: true,
      name: localTestTenantDomainCookie,
      sameSite: 'Lax',
      secure: url.protocol === 'https:',
      url: `${url.origin}/`,
      value: tenantDomain,
    },
  ]);
};
