import { and, eq, sql } from 'drizzle-orm';
import { DateTime } from 'luxon';
import { readFile } from 'node:fs/promises';

import { readRegistrationWorkbook } from '../../../src/server/exports/registration-workbook.test-utils';
import { adminStateFile, userStateFile } from '../../../helpers/user-data';
import { tenants } from '../../../src/db/schema';
import {
  includeRegistrationAnswersParam,
  localTestTenantDomainHeader,
} from '../../../src/shared/request-routing';
import { expect, test as axeTest } from '../../support/fixtures/axe-test';
import { openAuthenticatedTestPage } from '../../support/utils/authenticated-test-page';
import { seedOrganizerRegistrationExportScenario } from '../../support/utils/organizer-registration-export-scenario';
import { stopTenantRequestRouting } from '../../support/utils/tenant-request-routing';

const exportPath = (eventId: string, includeAnswers = false): string =>
  `/exports/events/${eventId}/registrations.xlsx${includeAnswers ? `?${includeRegistrationAnswersParam}=true` : ''}`;

const test = axeTest.extend<{ nativeDownloadOrigin: URL }>({
  nativeDownloadOrigin: async (
    { baseURL, database, page, registerDatabaseCleanup, seeded },
    use,
  ) => {
    if (!baseURL) {
      throw new Error('Expected a configured Playwright baseURL.');
    }
    // Native downloads bypass interception. Reserve the alternate loopback
    // host allowed by SSR until this test restores its tenant's original host.
    const tenantUrl = new URL(baseURL);
    tenantUrl.hostname = '127.0.0.1';
    const changeDomain = async (from: string, to: string) => {
      await database
        .update(tenants)
        .set({ domain: to })
        .where(and(eq(tenants.id, seeded.tenant.id), eq(tenants.domain, from)));
    };
    const restoreDomain = () =>
      changeDomain(tenantUrl.hostname, seeded.tenant.domain);
    await database.transaction(async (transaction) => {
      await transaction.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`evorto:test:registration-export-host:${tenantUrl.hostname}`}, 0))`,
      );
      // Commit both domain changes outside the lock transaction so the app
      // can see the temporary domain during its independent requests.
      registerDatabaseCleanup(restoreDomain);
      try {
        await changeDomain(seeded.tenant.domain, tenantUrl.hostname);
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
        await restoreDomain();
      }
    });
  },
});

test.use({ storageState: adminStateFile, trace: 'on-first-retry' });
test.setTimeout(120_000);

test('organizer downloads both registration workbooks from the event actions menu', async ({
  database,
  makeAxeBuilder,
  nativeDownloadOrigin,
  page,
  registerDatabaseCleanup,
  seeded,
}, testInfo) => {
  const scenario = await seedOrganizerRegistrationExportScenario({
    database,
    registerDatabaseCleanup,
    seeded,
  });

  await page.goto(
    new URL(`/events/${scenario.event.id}/organize`, nativeDownloadOrigin).href,
  );
  await expect(
    page.getByRole('heading', { exact: true, level: 2, name: 'Overview' }),
  ).toBeVisible({ timeout: 20_000 });
  const menu = page.getByRole('button', { name: 'Open event actions' });
  await menu.click();

  const accessibility = await makeAxeBuilder()
    .include('.mat-mdc-menu-panel')
    .analyze();
  expect(accessibility.violations).toEqual([]);

  const downloadWorkbook = async (
    label: string,
    filename: string,
    includeAnswers: boolean,
  ) => {
    const item = page.getByRole('menuitem', { exact: true, name: label });
    await expect(item).toHaveAttribute(
      'href',
      exportPath(scenario.event.id, includeAnswers),
    );
    await expect(item).toHaveAttribute('download', '');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      item.click(),
    ]);
    expect(download.suggestedFilename()).toBe(
      `${scenario.event.title}-${filename}`,
    );
    const path = testInfo.outputPath(filename);
    await download.saveAs(path);
    return readRegistrationWorkbook(await readFile(path));
  };

  const roster = await downloadWorkbook(
    'Download roster',
    'registrations.xlsx',
    false,
  );
  await menu.click();
  const withAnswers = await downloadWorkbook(
    'Download roster with registration answers',
    'registrations-with-answers.xlsx',
    true,
  );

  const checkInText = DateTime.fromJSDate(scenario.checkInTime, {
    zone: scenario.tenant.timezone,
  }).toFormat('yyyy-MM-dd HH:mm');
  const { checkedIn, questionAnswer } = scenario;
  const header = [
    'First name',
    'Last name',
    'Email',
    'Registration option',
    'Organizer',
    'Status',
    'Checked in',
    'Check-in time',
    'Guests booked',
    'Guests checked in',
  ];
  const checkedInRow = [
    checkedIn.firstName,
    checkedIn.lastName,
    checkedIn.communicationEmail,
    scenario.optionTitle,
    'No',
    'Confirmed',
    'Yes',
    checkInText,
    2,
    1,
  ];
  const answerRow = [
    questionAnswer.firstName,
    questionAnswer.lastName,
    questionAnswer.communicationEmail,
    scenario.optionTitle,
    'No',
    'Confirmed',
    'No',
    '',
    0,
    0,
  ];
  expect(roster[0]).toEqual(header);
  expect(roster.slice(1)).toHaveLength(2);
  expect(roster.slice(1)).toEqual(
    expect.arrayContaining([checkedInRow, answerRow]),
  );
  expect(withAnswers[0]).toEqual([...header, scenario.questionTitle]);
  expect(withAnswers.slice(1)).toHaveLength(2);
  expect(withAnswers.slice(1)).toEqual(
    expect.arrayContaining([
      [...checkedInRow, ''],
      [...answerRow, scenario.formulaAnswer],
    ]),
  );
});

test('registration workbook rejects anonymous and non-organizer requests', async ({
  baseURL,
  browser,
  database,
  registerDatabaseCleanup,
  seeded,
  testClock,
}) => {
  const scenario = await seedOrganizerRegistrationExportScenario({
    database,
    registerDatabaseCleanup,
    seeded,
  });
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
