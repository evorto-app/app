import { and, eq } from 'drizzle-orm';

import { insertFreeSeedRegistrationAcquisitions } from '../../../helpers/seed-registration-acquisitions';
import { getId } from '../../../helpers/get-id';
import {
  adminStateFile,
  userStateFile,
  usersToAuthenticate,
} from '../../../helpers/user-data';
import * as schema from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/axe-test';
import { openAuthenticatedTestPage } from '../../support/utils/authenticated-test-page';
import { seedOrganizerRegistrationExportScenario } from '../../support/utils/organizer-registration-export-scenario';
import { deleteRegistrationAcquisitionLedger } from '../../support/utils/registration-acquisition-cleanup';
import { earliestServerOrWallNow } from '../../support/utils/server-test-clock';

test.setTimeout(120_000);

test.describe('organizer registration answers', () => {
  test.use({ storageState: adminStateFile });

  test('pending answers do not imply that approval is still required', async ({
    database,
    page,
    registerDatabaseCleanup,
    seeded,
  }) => {
    const scenario = await seedOrganizerRegistrationExportScenario({
      database,
      registerDatabaseCleanup,
      seeded,
    });
    const eventId = scenario.event.id;
    const paidOption = await database.query.eventRegistrationOptions.findFirst({
      columns: { stripeTaxRateId: true },
      where: { id: seeded.scenario.events.paidOpen.optionId },
    });
    if (!paidOption?.stripeTaxRateId)
      throw new Error('Expected seeded paid option tax rate.');
    await database
      .update(schema.eventRegistrationOptions)
      .set({
        isPaid: true,
        price: 500,
        registrationMode: 'application',
        reservedSpots: 1,
        stripeTaxRateId: paidOption.stripeTaxRateId,
      })
      .where(eq(schema.eventRegistrationOptions.eventId, eventId));
    const registrations = await database
      .update(schema.eventRegistrations)
      .set({
        basePriceAtRegistration: 500,
        checkedInGuestCount: 0,
        checkInTime: null,
        guestCount: 0,
        status: 'PENDING',
      })
      .where(
        and(
          eq(schema.eventRegistrations.eventId, eventId),
          eq(schema.eventRegistrations.status, 'CONFIRMED'),
        ),
      )
      .returning();
    const approved = registrations.find(
      (row) => row.userId === scenario.questionAnswer.id,
    );
    if (!approved) throw new Error('Expected an answered application.');
    // Represent approval with a local pending checkout. Never start a payment.
    await database.insert(schema.transactions).values({
      amount: 500,
      currency: scenario.tenant.currency,
      eventId,
      eventRegistrationId: approved.id,
      method: 'stripe',
      status: 'pending',
      stripeCheckoutSessionId: `cs_test_${approved.id}`,
      targetUserId: approved.userId,
      tenantId: scenario.tenant.id,
      type: 'registration',
    });
    registerDatabaseCleanup(async (db) => {
      await db
        .delete(schema.transactions)
        .where(eq(schema.transactions.eventRegistrationId, approved.id));
    });

    await page.goto(`/events/${eventId}/organize`);
    const roster = page.getByRole('region', { name: 'Attendee sign-ups' });
    await expect(roster.getByText('Payment pending')).toBeVisible({
      timeout: 20_000,
    });
    await expect(roster.getByText('Awaiting approval')).toBeVisible();
    const section = page.getByTestId('event-registration-answers');
    await section.getByRole('radio', { name: 'By attendee' }).click();
    await expect(section.getByText(scenario.formulaAnswer)).toBeVisible();
    await expect(section.getByText('Pending', { exact: true })).toHaveCount(2);
    await expect(section).not.toContainText('Awaiting approval');
  });

  test('an admin reads the answers by question and by attendee', async ({
    database,
    makeAxeBuilder,
    page,
    registerDatabaseCleanup,
    seeded,
  }) => {
    const scenario = await seedOrganizerRegistrationExportScenario({
      database,
      registerDatabaseCleanup,
      seeded,
    });

    const answered = await database.query.eventRegistrations.findFirst({
      columns: { guestCount: true, id: true, userId: true },
      where: {
        eventId: scenario.event.id,
        tenantId: scenario.tenant.id,
        userId: scenario.questionAnswer.id,
      },
    });
    if (!answered) throw new Error('Expected the answered registration.');
    // A cancellation needs the taken spots and the registration's ledger entry.
    registerDatabaseCleanup((cleanupDatabase) =>
      deleteRegistrationAcquisitionLedger({
        database: cleanupDatabase,
        registrationIds: [answered.id],
        tenantId: scenario.tenant.id,
      }),
    );
    await database
      .update(schema.eventRegistrationOptions)
      .set({ confirmedSpots: 4 })
      .where(eq(schema.eventRegistrationOptions.eventId, scenario.event.id));
    const longQuestion =
      'Do you have any dietary needs or allergies that the kitchen should know about?';
    await database
      .update(schema.eventRegistrationQuestions)
      .set({ title: longQuestion })
      .where(eq(schema.eventRegistrationQuestions.eventId, scenario.event.id));
    await insertFreeSeedRegistrationAcquisitions(database, [
      {
        acquiredAt: earliestServerOrWallNow(),
        currency: scenario.tenant.currency,
        eventId: scenario.event.id,
        guestCount: answered.guestCount,
        ownerUserId: answered.userId,
        registrationId: answered.id,
        tenantId: scenario.tenant.id,
      },
    ]);

    await page.setViewportSize({ height: 800, width: 375 });
    await page.goto(`/events/${scenario.event.id}/organize`);
    const section = page.getByTestId('event-registration-answers');
    await expect(
      section.getByRole('heading', {
        exact: true,
        level: 2,
        name: 'Registration answers',
      }),
    ).toBeVisible({ timeout: 20_000 });
    const question = section.getByRole('button', { name: longQuestion });
    await expect(question).toBeVisible();
    // A long question wraps on a phone instead of being cut off.
    expect(
      await question.evaluate((header) =>
        [header, ...header.querySelectorAll('.mat-content')].every(
          (element) => element.scrollHeight <= element.clientHeight + 1,
        ),
      ),
    ).toBe(true);
    await expect(section).toContainText('1 of 2 answered');
    await expect(section).toContainText(scenario.formulaAnswer);
    await expect(section).toContainText(
      `${scenario.questionAnswer.firstName} ${scenario.questionAnswer.lastName}`,
    );

    await section.getByRole('radio', { name: 'By attendee' }).click();
    const answeredName = `${scenario.questionAnswer.firstName} ${scenario.questionAnswer.lastName}`;
    await expect(
      section.getByRole('heading', { level: 3, name: answeredName }),
    ).toBeVisible();
    await expect(section.getByText('Not answered')).toHaveCount(1);
    await expect(section.getByText(scenario.formulaAnswer)).toBeVisible();
    await expect(section).not.toContainText(
      scenario.questionAnswer.communicationEmail,
    );

    const accessibility = await makeAxeBuilder()
      .include('[data-testid="event-registration-answers"]')
      .analyze();
    expect(accessibility.violations).toEqual([]);

    const overflows = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
    expect(overflows).toBe(false);

    const cancelledName = `${scenario.cancelled.firstName} ${scenario.cancelled.lastName}`;
    await expect(section.getByText(cancelledName)).toHaveCount(0);

    // The answers follow a cancellation on this page without a reload.
    const cancel = page
      .getByRole('region', { name: 'Attendee sign-ups' })
      .locator('div.border-b')
      .filter({ has: page.getByText(answeredName, { exact: true }) })
      .getByRole('button', { exact: true, name: 'Cancel ticket' });
    await expect(cancel).toBeEnabled();
    await expect(cancel).not.toHaveAttribute('jsaction', /click/, {
      timeout: 20_000,
    });
    await cancel.click();
    await page
      .getByRole('dialog')
      .getByRole('button', { exact: true, name: 'Cancel ticket' })
      .click();
    await expect(
      page.getByText('Ticket cancelled', { exact: true }),
    ).toBeVisible();
    await expect(
      section.getByRole('heading', { level: 3, name: answeredName }),
    ).toHaveCount(0);
    await expect(section.getByText(scenario.formulaAnswer)).toHaveCount(0);
  });
});

test('a member without organizer access cannot read the answers', async ({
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
  if (!baseURL) throw new Error('Expected a configured Playwright baseURL.');

  const member = await openAuthenticatedTestPage({
    baseUrl: baseURL,
    browser,
    storageState: userStateFile,
    tenantDomain: scenario.tenant.domain,
    testClock,
  });
  try {
    await member.page.goto('/events');
    const response = await member.page.evaluate(
      (eventId) =>
        fetch('/rpc', {
          body: JSON.stringify({
            _tag: 'Request',
            headers: [],
            id: '1',
            payload: { eventId },
            tag: 'events.getRegistrationAnswers',
          }),
          headers: { 'Content-Type': 'application/json' },
          method: 'POST',
        }).then(async (result) => result.text()),
      scenario.event.id,
    );
    expect(response).toContain('RpcForbiddenError');
    expect(response).not.toContain(scenario.formulaAnswer);
    expect(response).not.toContain(scenario.questionTitle);
  } finally {
    await member.close();
  }
});

test('a receipt manager sees receipts but cannot read answers by either route @permissions', async ({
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
  if (!baseURL) throw new Error('Expected a configured Playwright baseURL.');
  const regularUser = usersToAuthenticate.find(
    (candidate) => candidate.roles === 'user',
  );
  if (!regularUser) throw new Error('Expected the canonical regular user.');
  const membership = await database.query.usersToTenants.findFirst({
    columns: { id: true },
    where: { tenantId: scenario.tenant.id, userId: regularUser.id },
  });
  if (!membership) throw new Error('Expected a membership in the section.');

  // This test's own section, so the extra grant affects no other test.
  const roleId = getId();
  await database.insert(schema.roles).values({
    description: 'Receipt access only',
    id: roleId,
    name: `Receipts ${roleId}`,
    permissions: ['finance:manageReceipts'],
    tenantId: scenario.tenant.id,
  });
  await database.insert(schema.rolesToTenantUsers).values({
    roleId,
    tenantId: scenario.tenant.id,
    userTenantId: membership.id,
  });
  registerDatabaseCleanup(async () => {
    await database
      .delete(schema.rolesToTenantUsers)
      .where(eq(schema.rolesToTenantUsers.roleId, roleId));
    await database.delete(schema.roles).where(eq(schema.roles.id, roleId));
  });

  const receiptManager = await openAuthenticatedTestPage({
    baseUrl: baseURL,
    browser,
    storageState: userStateFile,
    tenantDomain: scenario.tenant.domain,
    testClock,
  });
  try {
    const { page } = receiptManager;
    await page.goto(`/events/${scenario.event.id}/organize`);
    await expect(
      page.getByRole('heading', { level: 2, name: 'Receipts' }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      page.getByRole('heading', { name: 'Registration answers' }),
    ).toHaveCount(0);
    await page.getByRole('button', { name: 'Open event actions' }).click();
    await expect(
      page.getByRole('menuitem', { name: 'Download roster', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('menuitem', {
        name: 'Download roster with registration answers',
      }),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');

    const direct = await page.evaluate(async (eventId) => {
      const rpc = await fetch('/rpc', {
        body: JSON.stringify({
          _tag: 'Request',
          headers: [],
          id: '1',
          payload: { eventId },
          tag: 'events.getRegistrationAnswers',
        }),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      }).then(async (result) => result.text());
      const exportUrl = `/exports/events/${eventId}/registrations.xlsx`;
      const withAnswers = await fetch(
        `${exportUrl}?includeRegistrationAnswers=true`,
      );
      const plain = await fetch(exportUrl);
      return {
        plainStatus: plain.status,
        rpc,
        withAnswersBody: await withAnswers.text(),
        withAnswersStatus: withAnswers.status,
      };
    }, scenario.event.id);

    expect(direct.rpc).toContain('RpcForbiddenError');
    expect(direct.rpc).not.toContain(scenario.formulaAnswer);
    expect(direct.rpc).not.toContain(scenario.questionTitle);
    expect(direct.withAnswersStatus).toBe(403);
    expect(direct.withAnswersBody).not.toContain(scenario.formulaAnswer);
    expect(direct.plainStatus).toBe(200);
  } finally {
    await receiptManager.close();
  }
});
