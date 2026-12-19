import type { Page } from '@playwright/test';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { and, eq } from 'drizzle-orm';

import { getId } from '../../../helpers/get-id';
import { adminStateFile, userStateFile } from '../../../helpers/user-data';
import { relations } from '../../../src/db/relations';
import * as schema from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/axe-test';

test.setTimeout(120_000);

const seedMemberWithOnboardingAnswers = async ({
  database,
  tenant,
}: {
  database: NodePgDatabase<typeof relations>;
  tenant: { id: string };
}) => {
  const userId = getId();
  const userTenantId = getId();
  const retiredQuestionId = getId();
  const user = {
    email: `onboarding-answers-${userId}@evorto.test`,
    firstName: 'Riley',
    lastName: 'Answers',
  };
  const retiredPrompt = `Retired question ${retiredQuestionId}`;
  const latestAnswer = `Through the welcome week team ${'x'.repeat(60)}`;

  await database.transaction(async (transaction) => {
    await transaction.insert(schema.users).values({
      auth0Id: `onboarding-answers|${userId}`,
      communicationEmail: user.email,
      email: user.email,
      firstName: user.firstName,
      id: userId,
      lastName: user.lastName,
    });
    await transaction.insert(schema.usersToTenants).values({
      id: userTenantId,
      tenantId: tenant.id,
      userId,
    });
    // Retired, so no member of the shared tenant has to onboard again.
    await transaction.insert(schema.tenantOnboardingQuestions).values({
      id: retiredQuestionId,
      prompt: retiredPrompt,
      retiredAt: new Date('2026-01-01T00:00:00.000Z'),
      tenantId: tenant.id,
      type: 'shortText',
    });
    await transaction.insert(schema.tenantOnboardingQuestionAnswers).values([
      {
        answer: 'A friend told me',
        answeredAt: new Date('2025-12-01T10:00:00.000Z'),
        questionId: retiredQuestionId,
        tenantId: tenant.id,
        userId,
      },
      {
        answer: latestAnswer,
        answeredAt: new Date('2025-12-15T10:00:00.000Z'),
        questionId: retiredQuestionId,
        tenantId: tenant.id,
        userId,
      },
    ]);
  });

  const cleanup = async (): Promise<void> => {
    await database.transaction(async (transaction) => {
      await transaction
        .delete(schema.tenantOnboardingQuestionAnswers)
        .where(
          and(
            eq(schema.tenantOnboardingQuestionAnswers.tenantId, tenant.id),
            eq(schema.tenantOnboardingQuestionAnswers.userId, userId),
          ),
        );
      await transaction
        .delete(schema.tenantOnboardingQuestions)
        .where(eq(schema.tenantOnboardingQuestions.id, retiredQuestionId));
      await transaction
        .delete(schema.usersToTenants)
        .where(eq(schema.usersToTenants.id, userTenantId));
      await transaction.delete(schema.users).where(eq(schema.users.id, userId));
    });
  };

  return { cleanup, latestAnswer, retiredPrompt, user };
};

const openMemberList = async (page: Page, email: string) => {
  await page.goto('/admin/users');
  await expect(
    page.getByRole('heading', { name: 'All members' }),
  ).toBeVisible();
  await expect(page.locator('[ngh]')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByRole('table')).toBeVisible({ timeout: 15_000 });
  const searchInput = page.getByPlaceholder('Name or email');
  // The hydration markers can disappear before event replay has finished.
  await expect(searchInput).not.toHaveAttribute('jsaction', /input/, {
    timeout: 20_000,
  });
  await searchInput.fill(email);
  await expect(searchInput).toHaveValue(email);
  const row = page
    .getByRole('row')
    .filter({ has: page.getByText(email, { exact: true }) });
  await expect(row).toBeVisible({ timeout: 15_000 });
  return row;
};

test.describe('with users:viewAll', () => {
  test.use({ storageState: adminStateFile });

  test('an admin reads the latest onboarding answers of a member, including retired questions @admin @permissions', async ({
    database,
    makeAxeBuilder,
    page,
    registerDatabaseCleanup,
    tenant,
  }) => {
    const scenario = await seedMemberWithOnboardingAnswers({
      database,
      tenant,
    });
    registerDatabaseCleanup(scenario.cleanup);

    await page.setViewportSize({ height: 812, width: 375 });
    const row = await openMemberList(page, scenario.user.email);
    const openButton = row.getByRole('button', {
      name: `View answers to onboarding questions: ${scenario.user.firstName} ${scenario.user.lastName}`,
    });
    await expect(openButton).toHaveText('View answers');
    const name = row.getByText(
      `${scenario.user.firstName} ${scenario.user.lastName}`,
      { exact: true },
    );
    await expect(name).toBeInViewport({ ratio: 1 });
    await expect(openButton).toBeInViewport({ ratio: 1 });
    await expect(row.getByRole('cell').first().getByRole('button')).toHaveText(
      'View answers',
    );
    await openButton.click();

    const dialog = page.getByRole('dialog', { name: 'Onboarding answers' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(
      `${scenario.user.firstName} ${scenario.user.lastName}`,
    );
    await expect(dialog.getByText(scenario.retiredPrompt)).toBeVisible();
    await expect(dialog.getByText('Retired', { exact: true })).toBeVisible();
    await expect(dialog.getByText(scenario.latestAnswer)).toBeVisible();
    await expect(dialog.getByText('A friend told me')).toHaveCount(0);
    await expect(dialog).toContainText('Answered');

    // Measure contrast after the Material dialog has finished fading in.
    await dialog.evaluate(async (element) => {
      await Promise.all(
        element
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished),
      );
    });
    expect((await makeAxeBuilder().analyze()).violations).toEqual([]);

    const dialogOverflows = await dialog.evaluate(
      (element) =>
        element.scrollWidth > element.clientWidth ||
        document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
    );
    expect(dialogOverflows).toBe(false);

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(openButton).toBeFocused();

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(
      page.getByRole('columnheader', { name: 'Onboarding' }),
    ).toBeVisible();
    await expect(row.getByRole('cell').last().getByRole('button')).toHaveText(
      'View answers',
    );
    await expect(openButton).toHaveCount(1);
  });
});

test.describe('without users:viewAll', () => {
  test.use({ storageState: userStateFile });

  test('a signed-in member without users:viewAll cannot open the member list @permissions', async ({
    page,
  }) => {
    await page.goto('/admin/users');
    await expect(page).toHaveURL(/\/403/);
    await expect(
      page.getByRole('button', {
        name: /View answers to onboarding questions/,
      }),
    ).toHaveCount(0);
  });
});
