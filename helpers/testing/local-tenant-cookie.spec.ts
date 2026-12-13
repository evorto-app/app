import type { BrowserContext } from '@playwright/test';
import { expect, it, vi } from 'vitest';

import { localTestTenantDomainCookie } from '../../src/shared/request-routing';
import { selectLocalTestTenant } from '../../tests/support/utils/local-tenant-cookie';

it('leaves browser contexts on external hosts without the test tenant selector', async () => {
  const addCookies = vi.fn<BrowserContext['addCookies']>();
  await selectLocalTestTenant({
    baseUrl: 'https://events.example.test',
    context: { addCookies },
    tenantDomain: 'seeded.example.test',
  });
  expect(addCookies).not.toHaveBeenCalled();
});

it('uses a secure host-scoped session cookie on HTTPS loopback', async () => {
  const addCookies = vi.fn<BrowserContext['addCookies']>();
  await selectLocalTestTenant({
    baseUrl: 'https://localhost:4200/admin',
    context: { addCookies },
    tenantDomain: 'seeded.example.test',
  });
  expect(addCookies).toHaveBeenCalledExactlyOnceWith([
    {
      httpOnly: true,
      name: localTestTenantDomainCookie,
      sameSite: 'Lax',
      secure: true,
      url: 'https://localhost:4200/',
      value: 'seeded.example.test',
    },
  ]);
});
