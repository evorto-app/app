import { and, eq, inArray, ne } from 'drizzle-orm';

import { getId } from '../../../helpers/get-id';
import { adminStateFile } from '../../../helpers/user-data';
import { eventInstances, transactions } from '../../../src/db/schema';
import { TENANT_FORMATTING_LOCALE } from '../../../src/types/custom/tenant';
import { expect, test } from '../../support/fixtures/parallel-test';

test.setTimeout(120_000);

test.use({ storageState: adminStateFile });

const euros = (minorUnits: number) =>
  new Intl.NumberFormat(TENANT_FORMATTING_LOCALE, {
    currency: 'EUR',
    style: 'currency',
  }).format(minorUnits / 100);

test('organize page shows the money of the event with View money received and spent @finance @events', async ({
  database,
  page,
  permissionOverride,
  registerDatabaseCleanup,
  tenant,
}) => {
  await permissionOverride({
    add: ['finance:viewTransactions'],
    roleName: 'Admin',
  });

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

  const transactionIds = [getId(), getId(), getId()];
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
      amount: 1800,
      currency: 'EUR',
      eventId,
      id: transactionIds[1],
      method: 'stripe',
      status: 'successful',
      tenantId: tenant.id,
      type: 'other',
    },
    {
      amount: 2000,
      currency: 'EUR',
      eventId,
      id: transactionIds[2],
      method: 'stripe',
      status: 'pending',
      tenantId: tenant.id,
      type: 'other',
    },
  ]);

  const rows = await database
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.tenantId, tenant.id),
        eq(transactions.eventId, eventId),
        ne(transactions.status, 'cancelled'),
      ),
    );
  const successful = rows.filter((row) => row.status === 'successful');
  const collected = successful.reduce((sum, row) => sum + row.amount, 0);
  const stripeFees = successful.reduce(
    (sum, row) => sum + (row.stripeFee ?? 0),
    0,
  );
  const evortoFees = successful.reduce(
    (sum, row) => sum + (row.appFee ?? 0),
    0,
  );
  const notPaidYet = rows
    .filter((row) => row.status === 'pending')
    .reduce((sum, row) => sum + row.amount, 0);
  const paymentsWithPendingFees = successful.filter(
    (row) => row.stripeFee === null || row.appFee === null,
  ).length;
  expect(paymentsWithPendingFees).toBe(1);

  await page.goto(`/events/${eventId}/organize`);
  const summary = page.locator('app-event-money-summary');
  await expect(
    summary.getByRole('heading', { exact: true, name: 'Money summary' }),
  ).toBeVisible();
  const line = (label: string) =>
    summary.locator('dl > div').filter({ hasText: label });

  await expect(line('Collected')).toContainText(euros(collected));
  await expect(line('Collected')).toContainText(
    `${euros(notPaidYet)} not paid yet`,
  );
  await expect(line('Stripe fees')).toContainText(`−${euros(stripeFees)}`);
  await expect(line('Stripe fees')).toContainText('Fees for 1 payment pending');
  await expect(line('Evorto fees')).toContainText(`−${euros(evortoFees)}`);
  await expect(line('Net before receipts')).toContainText(
    euros(collected - stripeFees - evortoFees),
  );
  await expect(line('Net before receipts')).toContainText('provisional');
});

test('organize page has no money summary without View money received and spent @finance @events @permissions', async ({
  page,
  permissionOverride,
  seeded,
}) => {
  await permissionOverride({
    remove: ['finance:viewTransactions'],
    roleName: 'Admin',
  });

  await page.goto(
    `/events/${seeded.scenario.events.freeOpen.eventId}/organize`,
  );

  await expect(
    page.getByRole('heading', { exact: true, name: 'Overview' }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { exact: true, name: 'Receipts' }),
  ).toBeVisible();
  await expect(page.locator('app-event-money-summary')).toHaveCount(0);
});
