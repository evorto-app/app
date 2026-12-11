import { DateTime } from 'luxon';
import { readFile } from 'node:fs/promises';

import { createId } from '../../../src/db/create-id';
import { readRegistrationWorkbook } from '../../../src/server/exports/registration-workbook.test-utils';
import { adminStateFile, userStateFile } from '../../../helpers/user-data';
import {
  includeRegistrationAnswersParam,
  localTestTenantDomainHeader,
} from '../../../src/shared/request-routing';
import { expect, test } from '../../support/fixtures/axe-test';
import { openAuthenticatedTestPage } from '../../support/utils/authenticated-test-page';
import { seedOrganizerRegistrationExportScenario } from '../../support/utils/organizer-registration-export-scenario';

const exportPath = (eventId: string, includeAnswers = false): string =>
  `/exports/events/${eventId}/registrations.xlsx${includeAnswers ? `?${includeRegistrationAnswersParam}=true` : ''}`;

test.use({ storageState: adminStateFile, trace: 'on-first-retry' });
test.setTimeout(120_000);

test('organizer downloads both registration workbooks from the event actions menu', async ({
  database,
  makeAxeBuilder,
  baseURL,
  page,
  registerDatabaseCleanup,
  seeded,
}, testInfo) => {
  const scenario = await seedOrganizerRegistrationExportScenario({
    database,
    registerDatabaseCleanup,
    seeded,
    title: `Registration export workshop ${'界'.repeat(100)}`,
  });

  if (!baseURL) throw new Error('Expected the configured application origin');
  const origin = new URL(baseURL).origin;
  await page.goto(`/events/${scenario.event.id}/organize`);
  expect(new URL(page.url()).origin).toBe(origin);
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
    expect(new URL(download.url()).origin).toBe(origin);
    const suggestedFilename = download.suggestedFilename();
    expect(
      suggestedFilename.startsWith('Registration export workshop 界'),
    ).toBe(true);
    expect(suggestedFilename.endsWith(`-${filename}`)).toBe(true);
    expect(Buffer.byteLength(suggestedFilename, 'utf8')).toBeLessThanOrEqual(
      255,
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
  expect(
    await database.query.tenants.findFirst({
      columns: { domain: true },
      where: { id: seeded.tenant.id },
    }),
  ).toEqual({ domain: seeded.tenant.domain });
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
    for (const eventId of [scenario.event.id, createId()]) {
      const response = await member.context.request.get(exportPath(eventId), {
        headers,
        maxRedirects: 0,
      });
      expect(response.status()).toBe(403);
      expect(await response.text()).toBe('Organizer access required.');
      expect(response.headers()['content-disposition']).toBeUndefined();
    }
  } finally {
    await member.close();
  }
});
