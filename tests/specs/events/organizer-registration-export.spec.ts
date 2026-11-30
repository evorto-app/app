import { eq, sql } from 'drizzle-orm';
import { DateTime } from 'luxon';
import { readFile } from 'node:fs/promises';

import { adminStateFile, userStateFile } from '../../../helpers/user-data';
import { tenants } from '../../../src/db/schema';
import { localTestTenantDomainHeader } from '../../../src/shared/request-routing';
import { expect, test as axeTest } from '../../support/fixtures/axe-test';
import { openAuthenticatedTestPage } from '../../support/utils/authenticated-test-page';
import { seedOrganizerRegistrationExportScenario } from '../../support/utils/organizer-registration-export-scenario';
import { stopTenantRequestRouting } from '../../support/utils/tenant-request-routing';

const exportPath = (eventId: string): string =>
  `/exports/events/${eventId}/registrations.csv`;

const csvLines = (content: string): string[] => {
  expect(content.codePointAt(0)).toBe(0xfe_ff);
  return content
    .slice(1)
    .split('\r\n')
    .filter((line) => line.length > 0);
};

const test = axeTest.extend<{ nativeDownloadOrigin: URL }>({
  nativeDownloadOrigin: async ({ baseURL, database, page, seeded }, use) => {
    if (!baseURL) {
      throw new Error('Expected a configured Playwright baseURL.');
    }
    // Native downloads bypass interception. Reserve the alternate loopback
    // host allowed by SSR until this test restores its tenant's original host.
    const tenantUrl = new URL(baseURL);
    tenantUrl.hostname = '127.0.0.1';
    const setDomain = (domain: string) =>
      database
        .update(tenants)
        .set({ domain })
        .where(eq(tenants.id, seeded.tenant.id));
    await database.transaction(async (transaction) => {
      await transaction.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`evorto:test:registration-export-host:${tenantUrl.hostname}`}, 0))`,
      );
      // Commit both domain changes outside the lock transaction so the app
      // can see the temporary domain during its independent requests.
      await setDomain(tenantUrl.hostname);
      try {
        const context = page.context();
        await stopTenantRequestRouting(context);
        const sessionCookies = await context.cookies(baseURL);
        await context.addCookies(
          sessionCookies.map((cookie) => ({
            ...cookie,
            domain: tenantUrl.hostname,
          })),
        );
        await use(tenantUrl);
      } finally {
        await setDomain(seeded.tenant.domain);
      }
    });
  },
});

test.use({ storageState: adminStateFile, trace: 'on-first-retry' });
test.setTimeout(120_000);

test('organizer downloads the registrations CSV from the event actions menu', async ({
  database,
  makeAxeBuilder,
  nativeDownloadOrigin,
  page,
  registerDatabaseCleanup,
  seeded,
}, testInfo) => {
  const scenario = await seedOrganizerRegistrationExportScenario({
    database,
    seeded,
  });
  registerDatabaseCleanup(() => scenario.cleanup());

  await page.goto(
    new URL(`/events/${scenario.event.id}/organize`, nativeDownloadOrigin).href,
  );
  await expect(
    page.getByRole('heading', { exact: true, level: 2, name: 'Overview' }),
  ).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Open event actions' }).click();
  const downloadItem = page.getByRole('menuitem', {
    exact: true,
    name: 'Download CSV of registrations',
  });
  await expect(downloadItem).toBeVisible();
  await expect(downloadItem).toHaveAttribute(
    'href',
    exportPath(scenario.event.id),
  );
  await expect(downloadItem).toHaveAttribute('download', '');

  const accessibility = await makeAxeBuilder()
    .include('.mat-mdc-menu-panel')
    .analyze();
  expect(accessibility.violations).toEqual([]);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    downloadItem.click(),
  ]);
  expect(download.suggestedFilename()).toBe(
    `${scenario.event.title}-registrations.csv`,
  );
  const downloadPath = testInfo.outputPath('registrations.csv');
  await download.saveAs(downloadPath);

  const lines = csvLines(await readFile(downloadPath, 'utf8'));
  expect(lines[0]).toBe(
    `First name,Last name,Email,Registration option,Organizer,Status,Checked in,Check-in time,${scenario.questionTitle}`,
  );
  const dataLines = lines.slice(1);
  expect(dataLines).toHaveLength(2);

  const checkInText = DateTime.fromJSDate(scenario.checkInTime, {
    zone: scenario.tenant.timezone,
  }).toFormat('yyyy-MM-dd HH:mm');
  const { checkedIn, questionAnswer, cancelled } = scenario;
  expect(dataLines).toContain(
    [
      checkedIn.firstName,
      checkedIn.lastName,
      checkedIn.communicationEmail,
      scenario.optionTitle,
      'No',
      'Confirmed',
      'Yes',
      checkInText,
      '',
    ].join(','),
  );
  expect(dataLines).toContain(
    [
      questionAnswer.firstName,
      questionAnswer.lastName,
      questionAnswer.communicationEmail,
      scenario.optionTitle,
      'No',
      'Confirmed',
      'No',
      '',
      `'${scenario.formulaAnswer}`,
    ].join(','),
  );
  expect(lines.join('\n')).not.toContain(cancelled.communicationEmail);
});

test('registrations CSV rejects anonymous and non-organizer requests', async ({
  baseURL,
  browser,
  database,
  registerDatabaseCleanup,
  seeded,
  testClock,
}) => {
  const scenario = await seedOrganizerRegistrationExportScenario({
    database,
    seeded,
  });
  registerDatabaseCleanup(() => scenario.cleanup());
  if (!baseURL) {
    throw new Error('Expected a configured Playwright baseURL.');
  }
  const headers = { [localTestTenantDomainHeader]: scenario.tenant.domain };

  // Contexts created in a test inherit test.use options, so clear the
  // admin session explicitly.
  const anonymousContext = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
  });
  try {
    const response = await anonymousContext.request.get(
      exportPath(scenario.event.id),
      { headers, maxRedirects: 0 },
    );
    expect(response.status()).toBe(401);
  } finally {
    await anonymousContext.close();
  }

  const member = await openAuthenticatedTestPage({
    baseUrl: baseURL,
    browser,
    storageState: userStateFile,
    tenantDomain: scenario.tenant.domain,
    testClock,
  });
  try {
    const response = await member.context.request.get(
      exportPath(scenario.event.id),
      { headers, maxRedirects: 0 },
    );
    expect(response.status()).toBe(403);
  } finally {
    await member.close();
  }
});
