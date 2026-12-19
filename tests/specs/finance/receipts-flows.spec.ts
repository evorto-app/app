import path from 'node:path';

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { and, desc, eq, inArray } from 'drizzle-orm';

import { addAvailableConsumedFinanceReceiptUpload } from '../../../helpers/add-finance-receipt-upload';
import { getId } from '../../../helpers/get-id';
import {
  adminStateFile,
  organizerStateFile,
  usersToAuthenticate,
} from '../../../helpers/user-data';
import { relations } from '../../../src/db/relations';
import * as schema from '../../../src/db/schema';
import { ROLE_GRANTABLE_PERMISSIONS } from '../../../src/shared/permissions/permissions';
import type { SupportedTenantCurrency } from '../../../src/types/custom/tenant';
import { expect, test } from '../../support/fixtures/parallel-test';
import { openAuthenticatedTestPage } from '../../support/utils/authenticated-test-page';
import {
  completeReceiptSubmissionForm,
  expectReceiptPdfPreviewAvailable,
  formatTenantCurrency,
  openOrganizerReceiptsFromNavigation,
  openReceiptSubmissionDialog,
} from '../../support/utils/receipt-submission';

test.use({ storageState: adminStateFile });

const seedPendingReceiptForApproval = async ({
  currency,
  database,
  eventId,
  receiptFileName,
  receiptId,
  uploadId,
  seedDate,
  submittedByUserId,
  tenantId,
}: {
  currency: SupportedTenantCurrency;
  database: NodePgDatabase<typeof relations>;
  eventId: string;
  receiptFileName: string;
  receiptId: string;
  uploadId: string;
  seedDate: Date;
  submittedByUserId: string;
  tenantId: string;
}) => {
  const receiptUpload = await addAvailableConsumedFinanceReceiptUpload(
    database,
    {
      eventId,
      uploadId,
      fileName: receiptFileName,
      mimeType: 'application/pdf',
      sourceFilePath: path.resolve('tests/fixtures/sample-receipt.pdf'),
      tenantId,
      uploadedByUserId: submittedByUserId,
    },
  );
  await database.insert(schema.financeReceipts).values({
    alcoholAmount: 150,
    attachmentFileName: receiptFileName,
    attachmentUploadId: receiptUpload.id,
    currency,
    depositAmount: 150,
    eventId,
    hasAlcohol: true,
    hasDeposit: true,
    id: receiptId,
    purchaseCountry: 'DE',
    receiptDate: new Date(seedDate.getTime() - 1000 * 60 * 60 * 24 * 2)
      .toISOString()
      .slice(0, 10),
    status: 'submitted',
    submittedByUserId,
    taxAmount: 0,
    tenantId,
    totalAmount: 1450,
  });

  return receiptUpload.id;
};

test('submit receipt through Events and organizer navigation', async ({
  database,
  page,
  registerDatabaseCleanup,
  seeded,
  tenant,
}) => {
  const currency = 'AUD';
  const eventId = seeded.scenario.events.freeOpen.eventId;
  const receiptFile = path.resolve('tests/fixtures/sample-receipt.pdf');
  const [event] = await database
    .select()
    .from(schema.eventInstances)
    .where(eq(schema.eventInstances.id, eventId))
    .limit(1);
  if (!event) {
    throw new Error(
      'Expected seeded discoverable event for receipt submission flow',
    );
  }
  const submitter = usersToAuthenticate.find((user) => user.roles === 'admin');
  if (!submitter) {
    throw new Error('Expected seeded administrator for receipt submission');
  }
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase.transaction(async (transaction) => {
      const deletedReceipts = await transaction
        .delete(schema.financeReceipts)
        .where(
          and(
            eq(schema.financeReceipts.tenantId, tenant.id),
            eq(schema.financeReceipts.eventId, eventId),
            eq(schema.financeReceipts.submittedByUserId, submitter.id),
            eq(
              schema.financeReceipts.attachmentFileName,
              path.basename(receiptFile),
            ),
          ),
        )
        .returning({
          attachmentUploadId: schema.financeReceipts.attachmentUploadId,
        });
      const uploadIds = deletedReceipts.map(
        (receipt) => receipt.attachmentUploadId,
      );
      if (uploadIds.length > 0) {
        await transaction
          .delete(schema.financeReceiptUploads)
          .where(
            and(
              inArray(schema.financeReceiptUploads.id, uploadIds),
              eq(schema.financeReceiptUploads.tenantId, tenant.id),
              eq(schema.financeReceiptUploads.eventId, eventId),
              eq(schema.financeReceiptUploads.uploadedByUserId, submitter.id),
            ),
          );
      }
    });
  });

  await database
    .update(schema.tenants)
    .set({ currency })
    .where(eq(schema.tenants.id, tenant.id));

  const receiptSection = await openOrganizerReceiptsFromNavigation({
    eventId,
    eventTitle: event.title,
    page,
  });
  const receiptDialog = await openReceiptSubmissionDialog({
    page,
    receiptSection,
  });
  await completeReceiptSubmissionForm({
    alcoholAmount: '1.50',
    currency,
    depositAmount: '2.50',
    dialog: receiptDialog,
    page,
    receiptFile,
    taxAmount: '2.10',
    totalAmount: '14.50',
  });
  await receiptDialog.getByRole('button', { name: 'Submit receipt' }).click();
  await expect(receiptDialog).not.toBeVisible();
  await expect(page.getByText('Receipt submitted')).toBeVisible({
    timeout: 20_000,
  });
  await expect(
    receiptSection.getByText(path.basename(receiptFile), { exact: true }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    receiptSection.getByText(`Total: ${formatTenantCurrency(1450, currency)}`),
  ).toBeVisible();

  const [submittedReceipt] = await database
    .select()
    .from(schema.financeReceipts)
    .where(
      and(
        eq(schema.financeReceipts.eventId, eventId),
        eq(
          schema.financeReceipts.attachmentFileName,
          path.basename(receiptFile),
        ),
      ),
    )
    .orderBy(desc(schema.financeReceipts.createdAt))
    .limit(1);
  if (!submittedReceipt) {
    throw new Error('Expected submitted receipt after upload flow');
  }
  expect(submittedReceipt).toEqual(
    expect.objectContaining({
      alcoholAmount: 150,
      currency,
      depositAmount: 250,
      hasAlcohol: true,
      hasDeposit: true,
      purchaseCountry: 'DE',
      status: 'submitted',
      taxAmount: 210,
      tenantId: tenant.id,
      totalAmount: 1450,
    }),
  );

  const uploadedReceipt = await database.query.financeReceiptUploads.findFirst({
    where: { id: submittedReceipt.attachmentUploadId },
  });
  expect(uploadedReceipt).toEqual(
    expect.objectContaining({
      consumedAt: expect.any(Date),
      eventId,
      id: submittedReceipt.attachmentUploadId,
      tenantId: submittedReceipt.tenantId,
      uploadedAt: expect.any(Date),
      uploadedByUserId: submittedReceipt.submittedByUserId,
    }),
  );
});

test('approve and record receipt reimbursements in finance', async ({
  database,
  page,
  registerDatabaseCleanup,
  seedDate,
  seeded,
  tenant,
}) => {
  const currency = 'CZK';
  const seededEventId = seeded.scenario.events.past.eventId;
  const reimbursementUserId = getId();
  const receiptId = getId();
  const receiptFileName = `approval-reimbursement-${seedDate.getTime()}.pdf`;
  const receiptUploadId = getId();
  let refundTransactionId: string | undefined;
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(schema.users)
      .where(eq(schema.users.id, reimbursementUserId));
  });
  registerDatabaseCleanup(async (cleanupDatabase) => {
    if (refundTransactionId) {
      await cleanupDatabase
        .delete(schema.transactions)
        .where(
          and(
            eq(schema.transactions.id, refundTransactionId),
            eq(schema.transactions.tenantId, tenant.id),
          ),
        );
    }
  });
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(schema.financeReceiptUploads)
      .where(eq(schema.financeReceiptUploads.id, receiptUploadId));
  });
  registerDatabaseCleanup(async (cleanupDatabase) => {
    const [deletedReceipt] = await cleanupDatabase
      .delete(schema.financeReceipts)
      .where(
        and(
          eq(schema.financeReceipts.id, receiptId),
          eq(schema.financeReceipts.tenantId, tenant.id),
        ),
      )
      .returning({
        refundTransactionId: schema.financeReceipts.refundTransactionId,
      });
    refundTransactionId = deletedReceipt?.refundTransactionId ?? undefined;
  });

  await database
    .update(schema.tenants)
    .set({ currency })
    .where(eq(schema.tenants.id, tenant.id));
  await database.insert(schema.users).values({
    auth0Id: `test|receipt-reimbursement-${reimbursementUserId}`,
    communicationEmail: `delivered+receipt-flow-${receiptId}@notifications.example.test`,
    email: `receipt-flow-${reimbursementUserId}@example.test`,
    firstName: 'Receipt',
    iban: 'DE89370400440532013000',
    id: reimbursementUserId,
    lastName: 'Recipient',
    paypalEmail: 'organizer-refunds@example.com',
  });

  await seedPendingReceiptForApproval({
    uploadId: receiptUploadId,
    currency,
    database,
    eventId: seededEventId,
    receiptFileName,
    receiptId,
    seedDate,
    submittedByUserId: reimbursementUserId,
    tenantId: tenant.id,
  });

  const escapedReceiptFileName = receiptFileName.replace(
    /[.*+?^${}()|[\]\\]/g,
    '\\$&',
  );
  await page.goto('/finance/receipts-approval');
  const pendingReceipt = page.getByRole('link', {
    name: new RegExp(escapedReceiptFileName),
  });
  await expect(pendingReceipt).toHaveAttribute(
    'href',
    `/finance/receipts-approval/${receiptId}`,
  );
  await expect(
    pendingReceipt.getByText(formatTenantCurrency(1450, currency)),
  ).toBeVisible();
  await pendingReceipt.click();
  await expect(page.getByLabel(`Total amount (${currency})`)).toHaveValue(
    '14.5',
  );
  await expectReceiptPdfPreviewAvailable({ page });
  const approveButton = page.getByRole('button', { name: 'Approve' });
  await expect(approveButton).toBeEnabled();
  await approveButton.click();
  await expect(page).toHaveURL(/\/finance\/receipts-approval$/);

  await page.goto('/finance/receipts-refunds');
  await expect(
    page.getByText(
      'This only records that you paid the reimbursement. Evorto does not transfer the money.',
    ),
  ).toBeVisible();
  await expect(
    page.getByText('No approved receipts are waiting for reimbursement.'),
  ).not.toBeVisible();

  const refundList = page.locator('app-receipt-refund-list');
  await expect(refundList).not.toHaveAttribute('ngh', /.*/);
  const refundSection = refundList.locator('section', {
    has: page.getByText(receiptFileName),
  });
  await expect(refundSection).toBeVisible();

  await expect(refundSection.locator('table[mat-table]')).toBeVisible();
  const receiptCheckbox = refundSection.getByRole('checkbox', {
    name: new RegExp(escapedReceiptFileName),
  });
  await receiptCheckbox.check();
  await expect(receiptCheckbox).toBeChecked();
  await expect(
    refundSection.getByText(
      `Selected total: ${formatTenantCurrency(1450, currency)}`,
    ),
  ).toBeVisible();

  const issueRefundButton = refundSection.getByRole('button', {
    name: 'Record reimbursement',
  });
  await expect(issueRefundButton).toBeEnabled();
  await issueRefundButton.click();

  const confirmationDialog = page.getByRole('dialog', {
    name: 'Record reimbursement?',
  });
  await expect(confirmationDialog).toBeVisible();
  await expect(
    confirmationDialog.getByText('Bank transfer · DE89370400440532013000'),
  ).toBeVisible();
  await confirmationDialog
    .getByRole('button', { name: 'Record reimbursement' })
    .click();

  await expect(
    page.getByText('Reimbursement recorded', { exact: true }),
  ).toBeVisible();

  await expect
    .poll(() =>
      database.query.financeReceipts.findFirst({
        where: {
          id: receiptId,
          tenantId: tenant.id,
        },
      }),
    )
    .toMatchObject({
      refundTransactionId: expect.any(String),
      status: 'refunded',
    });
  const refundedReceipt = await database.query.financeReceipts.findFirst({
    where: {
      id: receiptId,
      tenantId: tenant.id,
    },
  });
  if (!refundedReceipt?.refundTransactionId) {
    throw new Error('Expected seeded receipt after reimbursement recording');
  }
  const createdRefundTransactionId = refundedReceipt.refundTransactionId;
  await expect
    .poll(() =>
      database.query.transactions.findFirst({
        where: { id: createdRefundTransactionId, tenantId: tenant.id },
      }),
    )
    .toMatchObject({
      currency,
      status: 'successful',
    });
});

test('receipt dialog shows Other option when tenant allows it', async ({
  database,
  page,
  seeded,
  tenant,
}) => {
  const existingTenant = await database.query.tenants.findFirst({
    where: { id: tenant.id },
  });
  if (!existingTenant) {
    throw new Error('Expected tenant fixture before receipt settings update');
  }

  await database
    .update(schema.tenants)
    .set({
      discountProviders: existingTenant.discountProviders,
      receiptSettings: {
        allowOther: true,
        receiptCountries: ['DE'],
      },
    })
    .where(eq(schema.tenants.id, tenant.id));

  const eventId = seeded.scenario.events.past.eventId;
  await page.goto(`/events/${eventId}/organize`);
  await page.getByRole('button', { name: 'Add receipt' }).click();
  await page.getByLabel('Purchase country').click();
  const otherCountryOption = page.getByRole('option', {
    name: 'Other country',
  });
  await expect(otherCountryOption).toBeVisible();
});

test('blocks self-approval until explicitly granted and shows the changed amount to the submitter', async ({
  baseURL,
  browser,
  database,
  page,
  registerDatabaseCleanup,
  seedDate,
  seeded,
  tenant,
  testClock,
}) => {
  // Section Admins hold every permission, so the submitter is an organizer
  // with a custom approver role. The Section Admin page edits that role.
  const submitter = usersToAuthenticate.find(
    (user) => user.roles === 'organizer',
  );
  if (!submitter || !baseURL) {
    throw new Error('Expected seeded organizer and base URL for self-approval');
  }
  const submitterRecord = await database.query.users.findFirst({
    where: { id: submitter.id },
  });
  const existingTenant = await database.query.tenants.findFirst({
    where: { id: tenant.id },
  });
  const submitterTenant = await database.query.usersToTenants.findFirst({
    where: { tenantId: tenant.id, userId: submitter.id },
  });
  if (!submitterRecord || !existingTenant || !submitterTenant) {
    throw new Error('Expected organizer and tenant before self-approval');
  }
  const currency = existingTenant.currency;
  const role = {
    id: getId(),
    name: `Receipt approver ${getId()}`,
    permissions: ROLE_GRANTABLE_PERMISSIONS.filter(
      (permission) => permission !== 'receipts:approveOwn',
    ),
  };
  await database.insert(schema.roles).values({ ...role, tenantId: tenant.id });
  await database.insert(schema.rolesToTenantUsers).values({
    roleId: role.id,
    tenantId: tenant.id,
    userTenantId: submitterTenant.id,
  });
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(schema.rolesToTenantUsers)
      .where(eq(schema.rolesToTenantUsers.roleId, role.id));
    await cleanupDatabase
      .delete(schema.roles)
      .where(
        and(eq(schema.roles.id, role.id), eq(schema.roles.tenantId, tenant.id)),
      );
  });
  const receiptId = getId();
  const receiptUploadId = getId();
  const receiptFileName = `self-approval-${seedDate.getTime()}.pdf`;
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(schema.emailOutbox)
      .where(
        and(
          eq(schema.emailOutbox.tenantId, tenant.id),
          eq(
            schema.emailOutbox.idempotencyKey,
            `receipt-reviewed/${tenant.id}/${receiptId}/approved`,
          ),
        ),
      );
  });
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(schema.financeReceiptUploads)
      .where(eq(schema.financeReceiptUploads.id, receiptUploadId));
  });
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(schema.financeReceipts)
      .where(
        and(
          eq(schema.financeReceipts.id, receiptId),
          eq(schema.financeReceipts.tenantId, tenant.id),
        ),
      );
  });

  await seedPendingReceiptForApproval({
    currency,
    database,
    eventId: seeded.scenario.events.past.eventId,
    receiptFileName,
    receiptId,
    seedDate,
    submittedByUserId: submitter.id,
    tenantId: tenant.id,
    uploadId: receiptUploadId,
  });

  const submitterSession = await openAuthenticatedTestPage({
    baseUrl: baseURL,
    browser,
    storageState: organizerStateFile,
    tenantDomain: tenant.domain,
    testClock,
  });
  registerDatabaseCleanup(submitterSession.close);
  const submitterPage = submitterSession.page;

  await submitterPage.goto(`/finance/receipts-approval/${receiptId}`);
  await expectReceiptPdfPreviewAvailable({ page: submitterPage });
  await expect(
    submitterPage.getByText(
      'You submitted this receipt. Another approver must approve it.',
      { exact: false },
    ),
  ).toBeVisible();
  await expect(
    submitterPage.getByRole('button', { name: 'Approve' }),
  ).toBeDisabled();

  await page.goto(`/admin/roles/${role.id}/edit`);
  const ownApproval = page.getByRole('checkbox', {
    name: 'Approve own receipts',
    exact: true,
  });
  await expect(ownApproval).not.toBeChecked();
  await ownApproval.check();
  await page.getByRole('button', { name: 'Save role' }).click();
  await expect(page).toHaveURL(
    new URL(`/admin/roles/${role.id}`, page.url()).href,
  );
  await expect(
    page.getByText('Approve own receipts', { exact: true }),
  ).toBeVisible();
  await submitterPage.goto(`/finance/receipts-approval/${receiptId}`);
  await expectReceiptPdfPreviewAvailable({ page: submitterPage });
  await expect(submitterPage.getByTestId('self-approval-note')).toHaveCount(0);
  await submitterPage.getByLabel(`Total amount (${currency})`).fill('12');
  const approveButton = submitterPage.getByRole('button', { name: 'Approve' });
  await expect(approveButton).toBeEnabled();
  await approveButton.click();
  await expect(submitterPage).toHaveURL(/\/finance\/receipts-approval$/);

  await expect
    .poll(() =>
      database.query.financeReceipts.findFirst({
        where: { id: receiptId, tenantId: tenant.id },
      }),
    )
    .toMatchObject({
      reviewedByUserId: submitter.id,
      status: 'approved',
      submittedTotalAmount: 1450,
      totalAmount: 1200,
    });

  await submitterPage.goto('/profile/receipts');
  const receiptCard = submitterPage.locator('article', {
    hasText: receiptFileName,
  });
  await expect(receiptCard.getByText('Amount changed')).toBeVisible();
  await receiptCard.getByText('Details').click();
  const details = receiptCard.getByTestId('receipt-details');
  await expect(
    details.getByText(formatTenantCurrency(1450, currency)),
  ).toBeVisible();
  await expect(
    details.getByText(formatTenantCurrency(1200, currency)),
  ).toBeVisible();
  await expect(details.getByText('Approved by')).toBeVisible();
  await expect(
    details.getByText(
      `${submitterRecord.firstName} ${submitterRecord.lastName}`,
      { exact: false },
    ),
  ).toBeVisible();
});
