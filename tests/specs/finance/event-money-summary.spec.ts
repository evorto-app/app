import { and, eq, inArray } from 'drizzle-orm';

import { getId } from '../../../helpers/get-id';
import { adminStateFile } from '../../../helpers/user-data';
import {
  eventInstances,
  eventRegistrationOptions,
  financeReceipts,
  transactions,
} from '../../../src/db/schema';
import { TENANT_FORMATTING_LOCALE } from '../../../src/types/custom/tenant';
import { expect, test } from '../../support/fixtures/parallel-test';

test.setTimeout(120_000);

test.use({ storageState: adminStateFile });

const euros = (minorUnits: number) =>
  new Intl.NumberFormat(TENANT_FORMATTING_LOCALE, {
    currency: 'EUR',
    style: 'currency',
  }).format(minorUnits / 100);

test('organize page shows the event budget and links to the money summary in Finance @finance @events', async ({
  database,
  page,
  registerDatabaseCleanup,
  tenant,
}) => {
  const tenantEvents = await database
    .select({ id: eventInstances.id })
    .from(eventInstances)
    .where(eq(eventInstances.tenantId, tenant.id));
  const eventsWithTransactions = new Set(
    (
      await database
        .select({ eventId: transactions.eventId })
        .from(transactions)
        .where(eq(transactions.tenantId, tenant.id))
    ).map((row) => row.eventId),
  );
  const eventId = tenantEvents.find(
    (candidate) => !eventsWithTransactions.has(candidate.id),
  )?.id;
  if (!eventId) {
    throw new Error('Expected a seeded event without transactions');
  }

  const transactionIds = [getId(), getId()];
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(transactions)
      .where(inArray(transactions.id, transactionIds));
  });
  await database.insert(transactions).values([
    {
      amount: 4200,
      appFee: 210,
      currency: 'EUR',
      eventId,
      id: transactionIds[0],
      method: 'stripe',
      status: 'successful',
      stripeFee: 120,
      tenantId: tenant.id,
      type: 'other',
    },
    {
      amount: 2000,
      currency: 'EUR',
      eventId,
      id: transactionIds[1],
      method: 'stripe',
      status: 'pending',
      tenantId: tenant.id,
      type: 'other',
    },
  ]);

  const options = await database
    .select({
      organizingRegistration: eventRegistrationOptions.organizingRegistration,
      price: eventRegistrationOptions.price,
      spots: eventRegistrationOptions.spots,
    })
    .from(eventRegistrationOptions)
    .where(eq(eventRegistrationOptions.eventId, eventId));
  const expectedIncome = options
    .filter((option) => !option.organizingRegistration)
    .reduce((sum, option) => sum + option.price * option.spots, 0);
  const receipts = await database
    .select({
      status: financeReceipts.status,
      totalAmount: financeReceipts.totalAmount,
    })
    .from(financeReceipts)
    .where(
      and(
        eq(financeReceipts.tenantId, tenant.id),
        eq(financeReceipts.eventId, eventId),
      ),
    );
  const costs = receipts
    .filter((receipt) => receipt.status !== 'rejected')
    .reduce((sum, receipt) => sum + receipt.totalAmount, 0);

  await page.goto(`/events/${eventId}/organize`);
  const budget = page.locator('app-event-budget');
  await expect(
    budget.getByRole('heading', { exact: true, name: 'Budget' }),
  ).toBeVisible();
  const line = (label: string) =>
    budget.locator('dl > div').filter({ hasText: label });

  await expect(line('Expected income')).toContainText(euros(expectedIncome));
  await expect(line('Actual income')).toContainText(euros(4200));
  await expect(line('Actual costs')).toContainText(euros(costs));
  await expect(line('Expected costs')).toContainText(
    /Not available|Based on the last/,
  );

  await budget
    .getByRole('link', { name: 'Open money summary in Finance' })
    .click();
  await expect(page).toHaveURL(`/finance/events/${eventId}`);
  const summary = page.locator('app-event-money-summary');
  await expect(
    summary.getByRole('heading', { exact: true, name: 'Money summary' }),
  ).toBeVisible();
  await expect(
    summary.locator('dl > div').filter({ hasText: 'Collected' }),
  ).toContainText(euros(4200));
  await expect(
    summary.locator('dl > div').filter({ hasText: 'Collected' }),
  ).toContainText(`${euros(2000)} not paid yet`);
  await expect(
    page.getByRole('link', { name: 'Back to organizing' }),
  ).toHaveAttribute('href', `/events/${eventId}/organize`);
});

test('without View transactions an organizer sees the budget but cannot open the Finance summary @finance @events @permissions', async ({
  page,
  permissionOverride,
  seeded,
}) => {
  await permissionOverride({
    remove: ['finance:viewTransactions'],
    roleName: 'Admin',
  });
  const eventId = seeded.scenario.events.freeOpen.eventId;

  await page.goto(`/events/${eventId}/organize`);
  const budget = page.locator('app-event-budget');
  await expect(
    budget.getByRole('heading', { exact: true, name: 'Budget' }),
  ).toBeVisible();
  await expect(
    budget.getByRole('link', { name: 'Open money summary in Finance' }),
  ).toHaveCount(0);

  await page.goto(`/finance/events/${eventId}`);
  await expect(page).toHaveURL(/\/403/);
  await expect(page.locator('app-event-money-summary')).toHaveCount(0);
});
