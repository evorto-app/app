import type { Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import {
  eventInstances,
  eventRegistrationOptions,
  eventRegistrationQuestions,
} from '../../../src/db/schema';

import { adminStateFile, organizerStateFile } from '../../../helpers/user-data';
import { expect, test } from '../../support/fixtures/axe-test';
import { openAuthenticatedTestPage } from '../../support/utils/authenticated-test-page';
import { waitForRegistrationPage } from '../../support/utils/event-registration-page';
import { seedOrganizerSignupScenario } from '../../support/utils/organizer-signup-scenario';

test.use({ storageState: adminStateFile, trace: 'on-first-retry' });
test.setTimeout(120_000);

const organizerTeam = (page: Page) =>
  page.getByRole('region', { name: 'Organizer/helper team' });

test('organizer changes require all three grants in this organization, including across roles', async ({
  browser,
  database,
  makeAxeBuilder,
  page,
  permissionOverride,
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
  const { applicant, event, organizerOption, tenant } = scenario;
  const applicantName = `${applicant.firstName} ${applicant.lastName}`;
  const applicantEmail = applicant.communicationEmail ?? applicant.email;
  let organizer:
    Awaited<ReturnType<typeof openAuthenticatedTestPage>> | undefined;

  const organizerState = async () => {
    const registrations = await database.query.eventRegistrations.findMany({
      where: {
        eventId: event.id,
        tenantId: tenant.id,
        userId: applicant.id,
      },
    });
    const option = await database.query.eventRegistrationOptions.findFirst({
      columns: { confirmedSpots: true, reservedSpots: true },
      where: { id: organizerOption.id },
    });
    return {
      option,
      registrations: registrations.map(({ registrationOptionId, status }) => ({
        registrationOptionId,
        status,
      })),
    };
  };

  try {
    await page.goto(`/events/${event.id}`);
    await waitForRegistrationPage(page);
    await page
      .getByRole('link', { exact: true, name: 'Organize this event' })
      .click();
    await expect(
      organizerTeam(page).getByText('No organizer/helper sign-ups yet.', {
        exact: true,
      }),
    ).toBeVisible({ timeout: 20_000 });

    await organizerTeam(page)
      .getByRole('button', { exact: true, name: 'Add organizer' })
      .click();
    const addDialog = page.getByRole('dialog', { name: 'Add organizer' });
    await expect(addDialog).toContainText(organizerOption.title);
    const addAction = addDialog.getByRole('button', {
      exact: true,
      name: 'Add organizer',
    });
    await expect(addAction).toBeDisabled();
    const member = addDialog.getByRole('combobox', {
      name: 'Member name or email',
    });
    await member.fill(applicantName);
    const candidate = page.getByRole('option', { name: applicantName });
    await expect(candidate).toHaveCount(1);
    await expect(candidate).toContainText(applicantEmail);
    const panel = page.getByRole('listbox');
    await expect(panel).toBeVisible();
    const field = addDialog
      .locator('mat-form-field')
      .filter({ hasText: 'Member name or email' });
    await expect
      .poll(async () => {
        const inputBounds = await field.boundingBox();
        const panelBounds = await panel.boundingBox();
        if (!inputBounds || !panelBounds) return Number.POSITIVE_INFINITY;
        return Math.max(
          Math.abs(inputBounds.x - panelBounds.x),
          Math.abs(inputBounds.width - panelBounds.width),
        );
      })
      .toBeLessThan(1);
    await member.clear();
    await expect(candidate).toHaveCount(0);
    await member.fill(applicant.email);
    await expect(candidate).toBeVisible();
    await member.press('ArrowDown');
    await member.press('Enter');
    await expect(addAction).toBeEnabled();
    await member.clear();
    await member.fill(applicantName);
    await expect(addAction).toBeDisabled();
    await expect(candidate).toBeVisible();
    await candidate.click();
    await expect(addAction).toBeEnabled();
    await expect(addDialog.getByText(applicantEmail)).toBeVisible();
    expect(
      (await makeAxeBuilder().include('mat-dialog-container').analyze())
        .violations,
    ).toEqual([]);
    await addAction.click();
    await expect(addDialog).toHaveCount(0);
    await expect(
      page.getByText(`${applicantName} was added as an organizer`),
    ).toBeVisible();
    const removeAction = organizerTeam(page).getByRole('button', {
      exact: true,
      name: `Remove organizer ${applicantName}`,
    });
    await expect(removeAction).toBeVisible();
    await expect(
      organizerTeam(page).getByRole('button', { name: 'Cancel ticket' }),
    ).toHaveCount(0);

    await expect.poll(organizerState).toEqual({
      option: { confirmedSpots: 1, reservedSpots: 0 },
      registrations: [
        { registrationOptionId: organizerOption.id, status: 'CONFIRMED' },
      ],
    });
    const registration = await database.query.eventRegistrations.findFirst({
      columns: { id: true },
      where: {
        eventId: event.id,
        tenantId: tenant.id,
        userId: applicant.id,
      },
    });
    if (!registration) throw new Error('Expected the added organizer');
    expect(
      await database.query.emailOutbox.findFirst({
        where: {
          idempotencyKey: `registration-confirmed/${tenant.id}/${registration.id}`,
          tenantId: tenant.id,
        },
      }),
    ).toMatchObject({
      kind: 'registrationConfirmed',
      subject: `You were added as an organizer: ${event.title}`,
      toEmail: applicantEmail,
    });

    await organizerTeam(page)
      .getByRole('button', { exact: true, name: 'Add organizer' })
      .click();
    await expect(addDialog).toContainText('Full');
    await expect(addAction).toBeDisabled();
    await addDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(addDialog).toHaveCount(0);

    organizer = await openAuthenticatedTestPage({
      baseUrl: new URL(page.url()).origin,
      browser,
      storageState: organizerStateFile,
      tenantDomain: tenant.domain,
      testClock,
    });
    await organizer.page.goto(`/events/${event.id}`);
    await waitForRegistrationPage(organizer.page);
    await organizer.page
      .getByRole('link', { exact: true, name: 'Organize this event' })
      .click();
    await expect(
      organizerTeam(organizer.page).getByText(applicantName, { exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      organizer.page.getByRole('button', { name: 'Add organizer' }),
    ).toHaveCount(0);
    await expect(
      organizer.page.getByRole('button', { name: /^Remove organizer/ }),
    ).toHaveCount(0);

    for (const missing of [
      'events:organizeAll',
      'users:viewAll',
      'organizers:modify',
    ] as const) {
      await test.step(`Hide assignment without ${missing}`, async () => {
        await permissionOverride({
          roleName: 'Admin',
          add: ['events:organizeAll', 'users:viewAll', 'organizers:modify'],
          remove: [missing, 'users:assignRoles'],
        });
        await page.reload();
        const team = organizerTeam(page);
        await expect(
          team.getByText(applicantName, { exact: true }),
        ).toBeVisible({ timeout: 20_000 });
        await expect(
          team.getByRole('button', { name: 'Add organizer' }),
        ).toHaveCount(0);
        await expect(removeAction).toHaveCount(0);
        await expect(
          team.getByRole('button', { name: 'Cancel ticket' }),
        ).toHaveCount(missing === 'events:organizeAll' ? 0 : 1);
      });
    }

    await permissionOverride({
      roleName: 'Section member',
      add: ['organizers:modify'],
    });
    await page.reload();
    await expect(removeAction).toBeVisible({ timeout: 20_000 });

    await page.setViewportSize({ height: 844, width: 390 });
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
      ),
    ).toBe(false);
    await removeAction.click();
    const removeDialog = page.getByRole('dialog', {
      name: `Remove ${applicantName} from the organizer team?`,
    });
    await expect(
      removeDialog.getByRole('button', { exact: true, name: 'Go back' }),
    ).toBeFocused();
    await removeDialog
      .getByRole('button', { exact: true, name: 'Remove organizer' })
      .click();
    await expect(
      page.getByText(`${applicantName} was removed from the organizer team`),
    ).toBeVisible();
    await expect(removeAction).toHaveCount(0);

    await expect.poll(organizerState).toEqual({
      option: { confirmedSpots: 0, reservedSpots: 0 },
      registrations: [
        { registrationOptionId: organizerOption.id, status: 'CANCELLED' },
      ],
    });
    expect(
      await database.query.emailOutbox.findFirst({
        where: {
          idempotencyKey: `registration-cancelled/${tenant.id}/${registration.id}`,
          tenantId: tenant.id,
        },
      }),
    ).toMatchObject({
      kind: 'registrationCancelled',
      subject: `Removed from the organizer team: ${event.title}`,
      toEmail: applicantEmail,
    });

    await organizer.page.goto(`/events/${event.id}/organize`);
    await expect(organizer.page).toHaveURL(/\/403$/);
  } finally {
    await organizer?.close();
  }
});

test('a manager uses ordinary event sign-up and cancellation for their own organizer place', async ({
  database,
  page,
  seeded,
  registerDatabaseCleanup,
}) => {
  const scenario = await seedOrganizerSignupScenario({
    database,
    mode: 'simple',
    seeded,
  });
  registerDatabaseCleanup(() => scenario.cleanup());
  const { event, reviewer, organizerOption } = scenario;
  const name = reviewer.firstName + ' ' + reviewer.lastName;
  const url = '/events/' + event.id;
  const team = organizerTeam(page);
  await page.goto(url + '/organize');
  const add = team.getByRole('button', { name: 'Add organizer', exact: true });
  await expect(add).toBeVisible({ timeout: 20000 });
  await expect(page.locator('[ngh]')).toHaveCount(0);
  await add.click();
  const dialog = page.getByRole('dialog', { name: 'Add organizer' });
  await dialog.getByLabel('Member name or email').fill(reviewer.email);
  // Other members may match the text too; the manager is never offered.
  await expect(
    page.getByRole('listbox').or(dialog.getByText('No other member matches')),
  ).toBeVisible();
  await expect(page.getByRole('option', { name })).toHaveCount(0);

  await page.goto(url);
  await waitForRegistrationPage(page);
  const card = page
    .locator('app-event-registration-option')
    .filter({ hasText: organizerOption.title });
  await card.getByRole('button', { name: 'Sign up', exact: true }).click();
  const active = page.locator('app-event-active-registration');
  await expect(active).toContainText('Confirmed', { timeout: 20000 });
  await page.goto(url + '/organize');
  await expect(team.getByText(name, { exact: true })).toBeVisible({
    timeout: 20000,
  });
  await expect(page.locator('[ngh]')).toHaveCount(0);
  await expect(
    team.getByRole('button', { name: /^Remove organizer/ }),
  ).toHaveCount(0);
  await team
    .getByRole('button', { name: 'Cancel ticket', exact: true })
    .click();
  const confirmation = page.getByRole('dialog');
  await expect(
    confirmation.getByRole('button', { name: 'Cancel ticket', exact: true }),
  ).toBeEnabled();
  await confirmation.getByRole('button', { name: 'Go back' }).click();
  await expect(confirmation).toHaveCount(0);
  await page.getByRole('link', { name: 'Back to event', exact: true }).click();
  await waitForRegistrationPage(page);
  await page
    .getByRole('button', { name: 'Cancel ticket', exact: true })
    .click();
  await page
    .getByRole('dialog', { name: 'Cancel your ticket?' })
    .getByRole('button', { name: 'Cancel ticket', exact: true })
    .click();
  await expect(active).toHaveCount(0, { timeout: 20000 });
  expect(
    await database.query.eventRegistrations.findFirst({
      where: { eventId: event.id, userId: reviewer.id },
    }),
  ).toMatchObject({
    registrationOptionId: organizerOption.id,
    status: 'CANCELLED',
  });
});

test.describe('Organizer actions at event start', () => {
  test.use({ usePlaywrightClock: true });
  for (const direct of [true, false]) {
    test(`hides ${direct ? 'Remove organizer' : 'Cancel ticket'} on an open roster when the event starts`, async ({
      page,
      database,
      seeded,
      testClock,
      permissionOverride,
      registerDatabaseCleanup,
    }) => {
      const scenario = await seedOrganizerSignupScenario({
        database,
        mode: 'simple',
        seeded,
      });
      registerDatabaseCleanup(() => scenario.cleanup());
      const { event, applicant } = scenario;
      const name = `${applicant.firstName} ${applicant.lastName}`;
      const team = organizerTeam(page);
      // The browser clock runs in real time after install, so leave setup
      // minutes of margin before the cutoff that fastForward then crosses.
      const start = testClock.plus({ minutes: 10 });
      await database
        .update(eventInstances)
        .set({
          start: start.toJSDate(),
          end: start.plus({ hours: 2 }).toJSDate(),
        })
        .where(eq(eventInstances.id, event.id));
      await page.goto(`/events/${event.id}/organize`);
      const add = team.getByRole('button', {
        name: 'Add organizer',
        exact: true,
      });
      await expect(add).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('[ngh]')).toHaveCount(0);
      await add.click();
      const dialog = page.getByRole('dialog', { name: 'Add organizer' });
      await dialog.getByLabel('Member name or email').fill(applicant.email);
      await page.getByRole('option', { name }).click();
      await dialog
        .getByRole('button', { name: 'Add organizer', exact: true })
        .click();
      const remove = team.getByRole('button', {
        name: `Remove organizer ${name}`,
      });
      const cancel = team.getByRole('button', {
        name: 'Cancel ticket',
        exact: true,
      });
      await expect(remove).toBeEnabled({ timeout: 20_000 });
      if (!direct) {
        await permissionOverride({
          roleName: 'Admin',
          remove: ['organizers:modify'],
        });
        await page.reload();
        await expect(cancel).toBeEnabled({ timeout: 20_000 });
      }
      const checkIn = team.getByRole('button', { name: `Check in ${name}` });
      await expect(checkIn).toBeEnabled();
      await page.clock.fastForward(10 * 60_000 + 1000);
      await expect(remove).toHaveCount(0);
      await expect(cancel).toHaveCount(0);
      await expect(checkIn).toBeEnabled();
      if (direct) await expect(add).toBeVisible();
    });
  }
});

test.describe('Organizer assignment at event end', () => {
  test.use({ usePlaywrightClock: true });

  test('retires a selected member and the underlying Add action without reloading', async ({
    page,
    database,
    seeded,
    testClock,
    registerDatabaseCleanup,
  }) => {
    const scenario = await seedOrganizerSignupScenario({
      database,
      mode: 'simple',
      seeded,
    });
    registerDatabaseCleanup(() => scenario.cleanup());
    const { event, applicant } = scenario;
    await database
      .update(eventInstances)
      .set({
        // Minutes of margin: the browser clock also runs in real time.
        start: testClock.plus({ minutes: 5 }).toJSDate(),
        end: testClock.plus({ minutes: 10 }).toJSDate(),
      })
      .where(eq(eventInstances.id, event.id));
    await page.goto(`/events/${event.id}/organize`);
    const team = organizerTeam(page);
    const add = team.getByRole('button', {
      name: 'Add organizer',
      exact: true,
    });
    await expect(add).toBeVisible({ timeout: 20000 });
    await expect(page.locator('[ngh]')).toHaveCount(0);
    await page.clock.fastForward(5 * 60_000 + 1000);
    await add.click();
    const dialog = page.getByRole('dialog', { name: 'Add organizer' });
    const member = dialog.getByLabel('Member name or email');
    await member.fill(applicant.email);
    await page.getByRole('option', { name: applicant.firstName }).click();
    const submit = dialog.getByRole('button', {
      name: 'Add organizer',
      exact: true,
    });
    await expect(submit).toBeEnabled();
    await page.clock.fastForward(5 * 60_000);
    const notice =
      'This event has ended, so organizers can no longer be added.';
    await expect(dialog).toContainText(notice);
    await expect(member).toHaveCount(0);
    await expect(submit).toHaveCount(0);
    await expect(dialog).not.toContainText(applicant.email);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(team).toContainText(notice);
    await expect(add).toHaveCount(0);
  });
});

test('adds a member whose roles do not include the organizer choice through search', async ({
  database,
  page,
  registerDatabaseCleanup,
  seeded,
}) => {
  const scenario = await seedOrganizerSignupScenario({
    database,
    mode: 'simple',
    seeded,
  });
  registerDatabaseCleanup(() => scenario.cleanup());
  const { applicant, event, organizerOption, tenant } = scenario;
  // The applicant lacks Helper, so they could not sign up for this choice.
  const helperRole = seeded.roles.find((role) => role.name === 'Helper');
  if (!helperRole) throw new Error('Expected the seeded Helper role');
  await database
    .update(eventRegistrationOptions)
    .set({ roleIds: [helperRole.id] })
    .where(eq(eventRegistrationOptions.id, organizerOption.id));
  const name = `${applicant.firstName} ${applicant.lastName}`;
  const team = organizerTeam(page);

  await page.goto(`/events/${event.id}/organize`);
  const add = team.getByRole('button', { exact: true, name: 'Add organizer' });
  await expect(add).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[ngh]')).toHaveCount(0);
  await add.click();
  const dialog = page.getByRole('dialog', { name: 'Add organizer' });
  await expect(dialog).toContainText(
    'Any member of this organization can be added.',
  );
  await dialog.getByLabel('Member name or email').fill(applicant.email);
  await page.getByRole('option', { name }).click();
  await dialog
    .getByRole('button', { exact: true, name: 'Add organizer' })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(
    team.getByRole('button', { exact: true, name: `Remove organizer ${name}` }),
  ).toBeVisible();

  const registrations = await database.query.eventRegistrations.findMany({
    where: { eventId: event.id, tenantId: tenant.id, userId: applicant.id },
  });
  expect(registrations.map(({ status }) => status)).toEqual(['CONFIRMED']);
  expect(
    await database.query.emailOutbox.findMany({
      where: {
        idempotencyKey: `registration-confirmed/${tenant.id}/${registrations[0]?.id}`,
        tenantId: tenant.id,
      },
    }),
  ).toHaveLength(1);
});

test('offers only question-free organizer choices and explains when none remain', async ({
  database,
  page,
  seeded,
}) => {
  const scenario = await seedOrganizerSignupScenario({
    database,
    mode: 'advanced',
    seeded,
  });
  const { event, organizerOption, hiddenOrganizerOption } = scenario;
  try {
    if (!hiddenOrganizerOption)
      throw new Error('Expected the second organizer choice');
    await database.insert(eventRegistrationQuestions).values({
      eventId: event.id,
      registrationOptionId: organizerOption.id,
      required: false,
      title: 'Anything to know?',
    });
    await page.goto(`/events/${event.id}/organize`);
    const team = organizerTeam(page);
    const add = team.getByRole('button', {
      name: 'Add organizer',
      exact: true,
    });
    await expect(add).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[ngh]')).toHaveCount(0);
    await add.click();
    const dialog = page.getByRole('dialog', { name: 'Add organizer' });
    await expect(dialog.getByTestId('add-organizer-choice')).toContainText(
      hiddenOrganizerOption.title,
    );
    await expect(dialog).not.toContainText(organizerOption.title);
    await expect(dialog.locator('mat-select')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await database.insert(eventRegistrationQuestions).values({
      eventId: event.id,
      registrationOptionId: hiddenOrganizerOption.id,
      required: true,
      title: 'When can you arrive?',
    });
    await page.reload();
    await expect(
      team.getByText(
        'To add an organizer, you need a free organizer choice without sign-up questions.',
      ),
    ).toBeVisible({ timeout: 20_000 });
    await expect(add).toHaveCount(0);
  } finally {
    await database
      .delete(eventRegistrationQuestions)
      .where(eq(eventRegistrationQuestions.eventId, event.id));
    await scenario.cleanup();
  }
});
