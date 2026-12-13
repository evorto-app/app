import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { expect } from '@playwright/test';

import { readOptionalE2eRuntimeState } from '../../helpers/testing/e2e-runtime-state';
import { usersToAuthenticate } from '../../helpers/user-data';
import { localTestTenantDomainCookie } from '../../src/shared/request-routing';
import { test as setup } from '../support/fixtures/base-test';
import { fillProtectedValue } from '../support/utils/fill-protected-value';

const runtimePath = path.resolve('.e2e-runtime.json');
const loginRedirectTimeoutMs = 20_000;

setup.describe.configure({ mode: 'serial' });
setup.setTimeout(60_000);
setup.use({ screenshot: 'off', trace: 'off', video: 'off' });

const waitForRuntime = async (
  timeoutMs = 30_000,
): Promise<{ tenantDomain: string }> => {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const runtime = readOptionalE2eRuntimeState(runtimePath);
    if (runtime) {
      return runtime;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    `Timed out waiting for ${runtimePath} to be written by database.setup.ts`,
  );
};

for (const userData of usersToAuthenticate) {
  setup(
    `authenticate ${userData.email}`,
    async ({ requirePlatformAdministratorClaim, page }) => {
      await waitForRuntime();

      if (userData.platformAdministrator) {
        await requirePlatformAdministratorClaim(userData.authId);
      }

      await page.goto('/login', { waitUntil: 'domcontentloaded' });
      await page
        .locator('input[name="username"], input[type="email"]')
        .fill(userData.email);
      await fillProtectedValue(
        page.locator('input[name="password"], input[type="password"]'),
        userData.passwordVariable,
      );
      await page.getByRole('button', { exact: true, name: 'Continue' }).click();

      const eventsPathPattern = /\/events(\?.*)?$/;
      const acceptConsentButton = page.getByRole('button', { name: 'Accept' });
      const reachedEventsWithoutConsent = await page
        .waitForURL(eventsPathPattern, { timeout: loginRedirectTimeoutMs })
        .then(() => true)
        .catch(() => false);

      if (!reachedEventsWithoutConsent) {
        const consentVisible = await acceptConsentButton
          .waitFor({ state: 'visible', timeout: 5000 })
          .then(() => true)
          .catch(() => false);
        if (consentVisible) {
          await acceptConsentButton.click();
        }

        await page.waitForURL(eventsPathPattern, {
          timeout: loginRedirectTimeoutMs,
        });
      }

      if (userData.platformAdministrator) {
        await page.goto('/global-admin/tenants');
        await expect(page).toHaveURL(/\/global-admin\/tenants$/);
        await expect(
          page.getByRole('heading', { level: 1, name: 'Organizations' }),
        ).toBeVisible();
      }

      const state = await page.context().storageState();
      await mkdir(path.dirname(userData.stateFile), { recursive: true });
      await writeFile(
        userData.stateFile,
        JSON.stringify({
          ...state,
          cookies: state.cookies.filter(
            ({ name }) => name !== localTestTenantDomainCookie,
          ),
        }),
        { mode: 0o600 },
      );
    },
  );
}
