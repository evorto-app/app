import { organizerStateFile, userStateFile } from '../../../helpers/user-data';
import { expect, test } from '../../support/fixtures/parallel-test';
import { closeApplicationContext } from '../../support/utils/application-page-cleanup';
import { openAuthenticatedTestPage } from '../../support/utils/authenticated-test-page';
import { selectLocalTestTenant } from '../../support/utils/local-tenant-cookie';
import { seedOrganizerSignupScenario } from '../../support/utils/organizer-signup-scenario';

test.use({ storageState: organizerStateFile });

test('shows organizer details only to people who can sign up as organizer, including in SSR payloads', async ({
  browser,
  database,
  page,
  registerDatabaseCleanup,
  seeded,
  testClock,
}) => {
  const scenario = await seedOrganizerSignupScenario({
    database,
    mode: 'simple',
    seeded,
  });
  registerDatabaseCleanup(() => scenario.cleanup());
  const url = `/events/${scenario.event.id}`;
  const organizerDetails = scenario.organizerOption.description;
  const participantDetails = scenario.participantOption.description;

  const organizerResponse = await page.goto(url);
  expect(await organizerResponse?.text()).toContain(organizerDetails);
  await expect(page.getByText(organizerDetails)).toBeVisible();
  const baseUrl = new URL(page.url()).origin;

  const member = await openAuthenticatedTestPage({
    baseUrl,
    browser,
    storageState: userStateFile,
    tenantDomain: scenario.tenant.domain,
    testClock,
  });
  try {
    const response = await member.page.goto(url);
    expect(await response?.text()).not.toContain(organizerDetails);
    await expect(member.page.getByText(participantDetails)).toBeVisible();
    await expect(member.page.getByText(organizerDetails)).toHaveCount(0);
  } finally {
    await member.close();
  }

  const visitor = await browser.newContext({
    baseURL: baseUrl,
    javaScriptEnabled: false,
    storageState: { cookies: [], origins: [] },
  });
  try {
    await selectLocalTestTenant({
      baseUrl,
      context: visitor,
      tenantDomain: scenario.tenant.domain,
    });
    const visitorPage = await visitor.newPage();
    const response = await visitorPage.goto(url);
    expect(response?.status()).toBe(200);
    expect(await response?.text()).not.toContain(organizerDetails);
    await expect(
      visitorPage.getByRole('heading', {
        exact: true,
        level: 1,
        name: scenario.event.title,
      }),
    ).toBeVisible();
  } finally {
    await closeApplicationContext(visitor);
  }
});
