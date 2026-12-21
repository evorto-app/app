import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { and, eq, inArray } from 'drizzle-orm';

import { getId } from '../../../helpers/get-id';
import type { SeedTenantResult } from '../../../helpers/seed-tenant';
import {
  adminStateFile,
  emptyStateFile,
  organizerStateFile,
  usersToAuthenticate,
} from '../../../helpers/user-data';
import type { relations } from '../../../src/db/relations';
import {
  eventAddons,
  eventInstances,
  eventRegistrationAddonFulfillmentAllocations,
  eventRegistrationAddonFulfillmentEvents,
  eventRegistrationAddonPurchaseLots,
  eventRegistrationAddonPurchases,
  eventRegistrationAddonRefundAllocations,
  eventRegistrationOptions,
  eventRegistrations,
  users,
  usersToTenants,
} from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/parallel-test';
import { installMockCamera } from '../../support/utils/mock-camera';
import {
  fillScannerGuestCheckInCount,
  waitForScannerAddonFulfillment,
} from '../../support/utils/scanner-result-page';
import {
  cleanupScannerRegistrationAcquisition,
  seedScannerFulfillmentAddon,
  seedScannerRegistrationAcquisition,
} from '../../support/utils/seed-scanner-fulfillment';

test.use({ storageState: adminStateFile });

type TestDatabase = NodePgDatabase<typeof relations>;
type RegisterDatabaseCleanup = (
  cleanup: (database: TestDatabase) => Promise<void>,
) => void;
type RegistrationPriceSnapshot = Pick<
  typeof eventRegistrations.$inferInsert,
  | 'basePriceAtRegistration'
  | 'discountAmount'
  | 'stripeTaxRateId'
  | 'taxRateDisplayName'
  | 'taxRateInclusive'
  | 'taxRatePercentage'
>;

const openScannerEventCheckInWindow = async ({
  database,
  eventId,
  now,
  registerDatabaseCleanup,
}: {
  database: TestDatabase;
  eventId: string;
  now: Date;
  registerDatabaseCleanup: RegisterDatabaseCleanup;
}) => {
  const [eventBefore] = await database
    .select({
      end: eventInstances.end,
      start: eventInstances.start,
    })
    .from(eventInstances)
    .where(eq(eventInstances.id, eventId));
  if (!eventBefore) {
    throw new Error(`Expected scanner event "${eventId}"`);
  }

  registerDatabaseCleanup(async () => {
    const restoredEvents = await database
      .update(eventInstances)
      .set(eventBefore)
      .where(eq(eventInstances.id, eventId))
      .returning({ id: eventInstances.id });
    if (restoredEvents.length !== 1) {
      throw new Error(`Could not restore scanner event "${eventId}"`);
    }
  });

  const activatedEvents = await database
    .update(eventInstances)
    .set({
      end: new Date(now.getTime() + 30 * 60 * 1000),
      start: new Date(now.getTime() - 30 * 60 * 1000),
    })
    .where(eq(eventInstances.id, eventId))
    .returning({ id: eventInstances.id });
  if (activatedEvents.length !== 1) {
    throw new Error(`Could not activate scanner event "${eventId}"`);
  }
};

const requireScannerFixture = async ({
  database,
  registerDatabaseCleanup,
  seeded,
}: {
  database: TestDatabase;
  registerDatabaseCleanup: RegisterDatabaseCleanup;
  seeded: SeedTenantResult;
}) => {
  const eventId = seeded.scenario.events.past.eventId;
  const event = seeded.events.find((seededEvent) => seededEvent.id === eventId);
  if (!event) {
    throw new Error('Expected seeded past event for scanner coverage');
  }

  const registrationOption = event.registrationOptions.find(
    (option) => !option.organizingRegistration && !option.isPaid,
  );
  if (!registrationOption) {
    throw new Error(
      'Expected participant registration option for scanner coverage',
    );
  }
  if (registrationOption.isPaid && !registrationOption.stripeTaxRateId) {
    throw new Error(
      `Paid registration option "${registrationOption.id}" is missing its Stripe tax rate`,
    );
  }
  if (!registrationOption.isPaid && registrationOption.stripeTaxRateId) {
    throw new Error(
      `Free registration option "${registrationOption.id}" unexpectedly has a Stripe tax rate`,
    );
  }

  const taxRate = registrationOption.stripeTaxRateId
    ? await database.query.tenantStripeTaxRates.findFirst({
        columns: {
          active: true,
          displayName: true,
          inclusive: true,
          percentage: true,
          stripeAccountId: true,
        },
        where: {
          stripeTaxRateId: registrationOption.stripeTaxRateId,
          tenantId: seeded.tenant.id,
        },
      })
    : undefined;
  if (
    registrationOption.stripeTaxRateId &&
    (!taxRate ||
      !taxRate.active ||
      taxRate.percentage === null ||
      taxRate.stripeAccountId !== seeded.tenant.stripeAccountId)
  ) {
    throw new Error(
      `Registration option "${registrationOption.id}" does not reference an active, complete tax rate for its tenant Stripe account`,
    );
  }
  const registrationPriceSnapshot = {
    basePriceAtRegistration: registrationOption.price,
    discountAmount: 0,
    stripeTaxRateId: registrationOption.stripeTaxRateId,
    taxRateDisplayName: taxRate?.displayName ?? null,
    taxRateInclusive: taxRate?.inclusive ?? null,
    taxRatePercentage: taxRate?.percentage ?? null,
  } satisfies RegistrationPriceSnapshot;

  const [optionBefore] = await database
    .select({
      checkedInSpots: eventRegistrationOptions.checkedInSpots,
      confirmedSpots: eventRegistrationOptions.confirmedSpots,
      reservedSpots: eventRegistrationOptions.reservedSpots,
      spots: eventRegistrationOptions.spots,
    })
    .from(eventRegistrationOptions)
    .where(
      and(
        eq(eventRegistrationOptions.eventId, eventId),
        eq(eventRegistrationOptions.id, registrationOption.id),
      ),
    );
  if (!optionBefore) {
    throw new Error(
      `Expected registration option "${registrationOption.id}" for seeded scanner event`,
    );
  }

  const scannerUserId = getId();
  const scannerTenantUserId = getId();
  const scannerUserEmail = `scanner-${scannerUserId}@example.test`;
  registerDatabaseCleanup(async () => {
    await database.delete(users).where(eq(users.id, scannerUserId));
  });
  registerDatabaseCleanup(async () => {
    await database
      .delete(usersToTenants)
      .where(eq(usersToTenants.id, scannerTenantUserId));
  });
  await database.transaction(async (transaction) => {
    await transaction.insert(users).values({
      auth0Id: `test|scanner-${scannerUserId}`,
      communicationEmail: scannerUserEmail,
      email: scannerUserEmail,
      firstName: 'Scanner',
      id: scannerUserId,
      lastName: 'Fixture',
    });
    await transaction.insert(usersToTenants).values({
      id: scannerTenantUserId,
      tenantId: seeded.tenant.id,
      userId: scannerUserId,
    });
  });

  const insertConfirmedRegistration = async (input: {
    checkedInGuestCount?: number;
    checkInTime?: Date;
    guestCount: number;
    registrationId: string;
  }) => {
    const checkedInGuestCount = input.checkedInGuestCount ?? 0;
    if (
      checkedInGuestCount < 0 ||
      checkedInGuestCount > input.guestCount ||
      (!input.checkInTime && checkedInGuestCount !== 0)
    ) {
      throw new Error(
        `Scanner registration "${input.registrationId}" has inconsistent checked-in guest state`,
      );
    }

    const registrationSpotCount = input.guestCount + 1;
    const initialCheckedInSpotCount = input.checkInTime
      ? checkedInGuestCount + 1
      : 0;
    const confirmedSpots = optionBefore.confirmedSpots + registrationSpotCount;
    const checkedInSpots =
      optionBefore.checkedInSpots + initialCheckedInSpotCount;
    if (
      confirmedSpots + optionBefore.reservedSpots > optionBefore.spots ||
      checkedInSpots > confirmedSpots
    ) {
      throw new Error(
        `Registration option "${registrationOption.id}" lacks coherent capacity for scanner fixture "${input.registrationId}"`,
      );
    }

    await database.transaction(async (transaction) => {
      const updatedOptions = await transaction
        .update(eventRegistrationOptions)
        .set({ checkedInSpots, confirmedSpots })
        .where(
          and(
            eq(eventRegistrationOptions.eventId, eventId),
            eq(eventRegistrationOptions.id, registrationOption.id),
            eq(
              eventRegistrationOptions.checkedInSpots,
              optionBefore.checkedInSpots,
            ),
            eq(
              eventRegistrationOptions.confirmedSpots,
              optionBefore.confirmedSpots,
            ),
          ),
        )
        .returning({ id: eventRegistrationOptions.id });
      if (updatedOptions.length !== 1) {
        throw new Error(
          `Registration option "${registrationOption.id}" counters changed before scanner fixture setup`,
        );
      }

      await transaction.insert(eventRegistrations).values({
        ...registrationPriceSnapshot,
        checkedInGuestCount,
        ...(input.checkInTime && { checkInTime: input.checkInTime }),
        eventId,
        guestCount: input.guestCount,
        id: input.registrationId,
        registrationOptionId: registrationOption.id,
        status: 'CONFIRMED',
        tenantId: seeded.tenant.id,
        userId: scannerUserId,
      });
    });

    return checkedInSpots;
  };

  return {
    eventId,
    insertConfirmedRegistration,
    optionBefore,
    registrationOptionId: registrationOption.id,
    restoreOptionCounters: async () => {
      await database
        .update(eventRegistrationOptions)
        .set({
          checkedInSpots: optionBefore.checkedInSpots,
          confirmedSpots: optionBefore.confirmedSpots,
        })
        .where(
          and(
            eq(eventRegistrationOptions.eventId, eventId),
            eq(eventRegistrationOptions.id, registrationOption.id),
          ),
        );
    },
    tenantId: seeded.tenant.id,
    userId: scannerUserId,
  };
};

test('scanner starts a first-party camera allowed by the response policy', async ({
  page,
}) => {
  await installMockCamera(page, 'allowed');

  const response = await page.goto('/scan');

  expect(response?.headers()['permissions-policy']).toBe(
    'camera=(self), geolocation=(), microphone=()',
  );
  await expect(
    page.getByRole('heading', { level: 1, name: 'Scanner' }),
  ).toBeVisible();
  await expect(
    page.getByRole('status').filter({ hasText: 'Camera ready.' }),
  ).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect
    .poll(() =>
      page
        .getByLabel('Camera preview for ticket scanning')
        .evaluate((video: HTMLVideoElement) => Boolean(video.srcObject)),
    )
    .toBe(true);
});

test('scanner explains a denied camera and offers a retry', async ({
  page,
}) => {
  await installMockCamera(page, 'denied');

  await page.goto('/scan');

  await expect(page.getByRole('alert')).toContainText('Camera unavailable');
  await expect(page.getByRole('alert')).toContainText(
    'The camera could not be started.',
  );
  await expect(
    page.getByRole('button', { name: 'Try camera again' }),
  ).toBeEnabled();
});

test.describe('without organizer scanner capability', () => {
  test.use({ storageState: emptyStateFile });

  test('scanner checks access without requesting the camera', async ({
    page,
  }) => {
    await installMockCamera(page, 'allowed');

    await page.goto('/scan');

    await expect(page.getByRole('alert')).toContainText('Scanner unavailable');
    const cameraPreview = page.getByLabel('Camera preview for ticket scanning');
    await expect(cameraPreview).toBeHidden();
    await expect
      .poll(() =>
        cameraPreview.evaluate((video: HTMLVideoElement) =>
          Boolean(video.srcObject),
        ),
      )
      .toBe(false);
  });
});

test('scanner hands out, immediately undoes, and cancels add-on quantities with explicit refund handling', async ({
  database,
  page,
  seeded,

  registerDatabaseCleanup,
}) => {
  test.slow();

  const scannerFixture = await requireScannerFixture({
    database,
    registerDatabaseCleanup,
    seeded,
  });
  const registrationId = getId();
  const acquisitionId = getId();
  const toteAddOnId = getId();
  const totePurchaseId = getId();
  const totePurchaseLotId = getId();
  const voucherAddOnId = getId();
  const voucherPurchaseId = getId();
  const voucherPurchaseLotId = getId();
  const checklistAddOnId = getId();
  const checklistPurchaseId = getId();
  const checklistPurchaseLotId = getId();
  const toteTitle = 'Welcome tote';
  const voucherTitle = 'Drink voucher';
  const checklistTitle = 'Photo acknowledgement';

  registerDatabaseCleanup(async () => {
    await scannerFixture.restoreOptionCounters();
  });
  registerDatabaseCleanup(async () => {
    await database
      .delete(eventAddons)
      .where(
        inArray(eventAddons.id, [
          toteAddOnId,
          voucherAddOnId,
          checklistAddOnId,
        ]),
      );
  });
  registerDatabaseCleanup(async () => {
    await database
      .delete(eventRegistrations)
      .where(eq(eventRegistrations.id, registrationId));
  });
  registerDatabaseCleanup(async () => {
    await cleanupScannerRegistrationAcquisition({ acquisitionId, database });
  });
  registerDatabaseCleanup(async () => {
    await database
      .delete(eventRegistrationAddonFulfillmentEvents)
      .where(
        inArray(eventRegistrationAddonFulfillmentEvents.purchaseId, [
          totePurchaseId,
          voucherPurchaseId,
          checklistPurchaseId,
        ]),
      );
  });
  {
    await scannerFixture.insertConfirmedRegistration({
      guestCount: 0,
      registrationId,
    });
    await seedScannerRegistrationAcquisition({
      acquisitionId,
      database,
      eventId: scannerFixture.eventId,
      registrationId,
      tenant: seeded.tenant,
    });
    await seedScannerFulfillmentAddon({
      acquisitionId,
      addOnId: toteAddOnId,
      database,
      eventId: scannerFixture.eventId,
      includedQuantity: 1,
      optionalQuantity: 2,
      purchaseId: totePurchaseId,
      purchaseLotId: totePurchaseLotId,
      registrationId,
      registrationOptionId: scannerFixture.registrationOptionId,
      tenant: seeded.tenant,
      title: toteTitle,
    });
    await seedScannerFulfillmentAddon({
      acquisitionId,
      addOnId: voucherAddOnId,
      database,
      eventId: scannerFixture.eventId,
      includedQuantity: 0,
      optionalQuantity: 1,
      purchaseId: voucherPurchaseId,
      purchaseLotId: voucherPurchaseLotId,
      registrationId,
      registrationOptionId: scannerFixture.registrationOptionId,
      tenant: seeded.tenant,
      title: voucherTitle,
    });
    await seedScannerFulfillmentAddon({
      acquisitionId,
      addOnId: checklistAddOnId,
      database,
      eventId: scannerFixture.eventId,
      includedQuantity: 1,
      optionalQuantity: 0,
      purchaseId: checklistPurchaseId,
      purchaseLotId: checklistPurchaseLotId,
      registrationId,
      registrationOptionId: scannerFixture.registrationOptionId,
      tenant: seeded.tenant,
      title: checklistTitle,
    });

    await page.goto(`/scan/registration/${registrationId}`);
    await waitForScannerAddonFulfillment(page);

    const tote = page.locator('article').filter({ hasText: toteTitle });
    const voucher = page.locator('article').filter({ hasText: voucherTitle });
    const checklist = page
      .locator('article')
      .filter({ hasText: checklistTitle });
    await expect(tote).toContainText('1 included · 2 purchased');
    await expect(
      tote.getByText('Handed out', { exact: true }).locator('..'),
    ).toContainText('0');
    await expect(
      tote.getByText('Cancelled', { exact: true }).locator('..'),
    ).toContainText('0');
    await expect(
      tote.getByText('Ready to hand out', { exact: true }).locator('..'),
    ).toContainText('3');
    await expect(tote.getByText('No refund requested')).toBeVisible();

    await tote.getByRole('button', { name: 'Cancel remaining items' }).click();
    const allocationPreviewDialog = page.getByRole('dialog');
    await expect(allocationPreviewDialog).toContainText(
      'You are cancelling: 1 bought separately, 0 included with the ticket.',
    );
    await expect(allocationPreviewDialog).toContainText(
      'Items bought separately are cancelled first and can be refunded. Items included with the ticket cannot be refunded.',
    );
    const previewQuantity = allocationPreviewDialog.getByRole('spinbutton', {
      name: 'Quantity to cancel',
      exact: true,
    });
    await allocationPreviewDialog
      .getByRole('button', { name: 'Increase Quantity to cancel' })
      .click();
    await expect(previewQuantity).toHaveValue('2');
    await expect(allocationPreviewDialog).toContainText(
      'You are cancelling: 2 bought separately, 0 included with the ticket.',
    );
    await previewQuantity.fill('1.5');
    await previewQuantity.blur();
    await expect(allocationPreviewDialog).toContainText(
      'Enter a whole number from 1 to 3.',
    );
    await expect(
      allocationPreviewDialog.getByRole('button', {
        name: 'Cancel selected items',
      }),
    ).toBeDisabled();
    await previewQuantity.fill('1');
    await allocationPreviewDialog
      .getByRole('button', { name: 'Keep items' })
      .click();

    await tote.getByRole('button', { name: 'Hand out 1' }).click();
    await expect(
      tote.getByText('Handed out', { exact: true }).locator('..'),
    ).toContainText('1', { timeout: 15_000 });
    await expect(page.getByText(`${toteTitle} handed out.`)).toBeVisible();
    await tote.getByRole('button', { name: 'Undo last handout' }).click();
    await expect(
      tote.getByText('Handed out', { exact: true }).locator('..'),
    ).toContainText('0', { timeout: 15_000 });
    await expect(
      page.getByText(`Last ${toteTitle} handout undone.`),
    ).toBeVisible();
    await expect(
      tote.getByRole('button', { name: 'Undo last handout' }),
    ).toHaveCount(0);

    await tote.getByRole('button', { name: 'Hand out 1' }).click();
    await expect(
      tote.getByText('Handed out', { exact: true }).locator('..'),
    ).toContainText('1', { timeout: 15_000 });
    await tote.getByRole('button', { name: 'Hand out 1' }).click();
    await expect(
      tote.getByText('Handed out', { exact: true }).locator('..'),
    ).toContainText('2', { timeout: 15_000 });

    await tote.getByRole('button', { name: 'Cancel remaining items' }).click();
    const refundDialog = page.getByRole('dialog');
    await expect(refundDialog).toContainText('1 unused item available');
    await expect(refundDialog).toContainText(
      'These items were bought separately for free, so there is nothing to refund.',
    );
    await refundDialog
      .getByLabel('Cancellation reason')
      .fill('The attendee no longer needs the remaining tote.');
    await refundDialog
      .getByRole('radio', { name: 'Cancel free items' })
      .click();
    await refundDialog
      .getByRole('button', { name: 'Cancel selected items' })
      .click();
    await expect(
      tote.getByText('Cancelled', { exact: true }).locator('..'),
    ).toContainText('1', { timeout: 15_000 });
    await expect(
      page.getByText('The items were cancelled. No refund was needed.'),
    ).toBeVisible();
    await expect(
      tote.getByText('Ready to hand out', { exact: true }).locator('..'),
    ).toContainText('0');
    await expect(tote.getByText('No refund needed')).toBeVisible();
    await expect(tote.getByRole('button', { name: 'Hand out 1' })).toHaveCount(
      0,
    );
    await expect(
      tote.getByRole('button', { name: 'Cancel remaining items' }),
    ).toHaveCount(0);

    await voucher
      .getByRole('button', { name: 'Cancel remaining items' })
      .click();
    const noRefundDialog = page.getByRole('dialog');
    await noRefundDialog
      .getByLabel('Cancellation reason')
      .fill('The attendee declined the voucher.');
    await noRefundDialog
      .getByRole('radio', { name: 'Cancel without a refund' })
      .click();
    await noRefundDialog
      .getByRole('button', { name: 'Cancel selected items' })
      .click();
    await expect(
      voucher.getByText('Cancelled', { exact: true }).locator('..'),
    ).toContainText('1', { timeout: 15_000 });
    await expect(voucher.getByText('Cancelled without refund')).toBeVisible();

    await checklist
      .getByRole('button', { name: 'Cancel remaining items' })
      .click();
    const includedDialog = page.getByRole('dialog');
    await expect(includedDialog).toContainText('1 unused item available');
    await expect(includedDialog).toContainText(
      'Only items included with the ticket remain. They cannot be refunded.',
    );
    await expect(includedDialog).toContainText(
      'Only items included with the ticket are being cancelled, so there is no refund.',
    );
    await expect(includedDialog.getByRole('radio')).toHaveCount(0);
    await includedDialog
      .getByLabel('Cancellation reason')
      .fill('The checklist item is no longer needed.');
    await includedDialog
      .getByRole('button', { name: 'Cancel selected items' })
      .click();
    await expect(
      checklist.getByText('Cancelled', { exact: true }).locator('..'),
    ).toContainText('1', { timeout: 15_000 });
    await expect(
      checklist.getByText('Ready to hand out', { exact: true }).locator('..'),
    ).toContainText('0');
    await expect(checklist.getByText('No refund needed')).toBeVisible();

    const fulfillmentEvents = await database
      .select({
        id: eventRegistrationAddonFulfillmentEvents.id,
        purchaseId: eventRegistrationAddonFulfillmentEvents.purchaseId,
        reason: eventRegistrationAddonFulfillmentEvents.reason,
        refundDisposition:
          eventRegistrationAddonFulfillmentEvents.refundDisposition,
        refundRequested:
          eventRegistrationAddonFulfillmentEvents.refundRequested,
        reversesEventId:
          eventRegistrationAddonFulfillmentEvents.reversesEventId,
        type: eventRegistrationAddonFulfillmentEvents.type,
      })
      .from(eventRegistrationAddonFulfillmentEvents)
      .where(
        inArray(eventRegistrationAddonFulfillmentEvents.purchaseId, [
          totePurchaseId,
          voucherPurchaseId,
          checklistPurchaseId,
        ]),
      );
    expect(fulfillmentEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          purchaseId: checklistPurchaseId,
          refundRequested: false,
          type: 'cancelled',
        }),
        expect.objectContaining({
          purchaseId: totePurchaseId,
          refundRequested: true,
          type: 'cancelled',
        }),
        expect.objectContaining({
          purchaseId: voucherPurchaseId,
          refundRequested: false,
          type: 'cancelled',
        }),
        expect.objectContaining({
          purchaseId: totePurchaseId,
          type: 'redemption_undone',
        }),
      ]),
    );

    const toteEvents = fulfillmentEvents.filter(
      ({ purchaseId }) => purchaseId === totePurchaseId,
    );
    const toteRedemptions = toteEvents.filter(
      ({ type }) => type === 'redeemed',
    );
    const toteUndo = toteEvents.find(
      ({ type }) => type === 'redemption_undone',
    );
    expect(toteRedemptions).toHaveLength(3);
    expect(new Set(toteRedemptions.map(({ id }) => id)).size).toBe(3);
    expect(toteUndo?.reversesEventId).not.toBeNull();
    expect(
      toteRedemptions.filter(({ id }) => id !== toteUndo?.reversesEventId),
    ).toHaveLength(2);

    const cancellationEventByPurchaseId = new Map(
      fulfillmentEvents
        .filter(({ type }) => type === 'cancelled')
        .map((event) => [event.purchaseId, event]),
    );
    const toteCancellation = cancellationEventByPurchaseId.get(totePurchaseId);
    const voucherCancellation =
      cancellationEventByPurchaseId.get(voucherPurchaseId);
    const checklistCancellation =
      cancellationEventByPurchaseId.get(checklistPurchaseId);
    if (!toteCancellation || !voucherCancellation || !checklistCancellation) {
      throw new Error('Expected one cancellation event for each seeded add-on');
    }
    expect(toteCancellation.refundDisposition).toBe(
      'no_monetary_refund_required',
    );
    expect(voucherCancellation.refundDisposition).toBe('not_requested');
    expect(checklistCancellation.refundDisposition).toBe('not_requested');

    const inventoryRows = await database
      .select({
        id: eventAddons.id,
        totalAvailableQuantity: eventAddons.totalAvailableQuantity,
      })
      .from(eventAddons)
      .where(
        inArray(eventAddons.id, [
          toteAddOnId,
          voucherAddOnId,
          checklistAddOnId,
        ]),
      );
    expect(
      Object.fromEntries(
        inventoryRows.map(({ id, totalAvailableQuantity }) => [
          id,
          totalAvailableQuantity,
        ]),
      ),
    ).toEqual({
      [checklistAddOnId]: 10,
      [toteAddOnId]: 8,
      [voucherAddOnId]: 10,
    });

    const purchaseRows = await database
      .select({
        cancelledQuantity: eventRegistrationAddonPurchases.cancelledQuantity,
        id: eventRegistrationAddonPurchases.id,
        redeemedQuantity: eventRegistrationAddonPurchases.redeemedQuantity,
        refundAllocatedPurchasedQuantity:
          eventRegistrationAddonPurchases.refundAllocatedPurchasedQuantity,
      })
      .from(eventRegistrationAddonPurchases)
      .where(
        inArray(eventRegistrationAddonPurchases.id, [
          totePurchaseId,
          voucherPurchaseId,
          checklistPurchaseId,
        ]),
      );
    expect(
      Object.fromEntries(
        purchaseRows.map(({ id, ...counters }) => [id, counters]),
      ),
    ).toEqual({
      [checklistPurchaseId]: {
        cancelledQuantity: 1,
        redeemedQuantity: 0,
        refundAllocatedPurchasedQuantity: 0,
      },
      [totePurchaseId]: {
        cancelledQuantity: 1,
        redeemedQuantity: 2,
        refundAllocatedPurchasedQuantity: 0,
      },
      [voucherPurchaseId]: {
        cancelledQuantity: 1,
        redeemedQuantity: 0,
        refundAllocatedPurchasedQuantity: 0,
      },
    });

    const purchaseLotRows = await database
      .select({
        cancelledQuantity: eventRegistrationAddonPurchaseLots.cancelledQuantity,
        id: eventRegistrationAddonPurchaseLots.id,
        redeemedQuantity: eventRegistrationAddonPurchaseLots.redeemedQuantity,
        refundAllocatedQuantity:
          eventRegistrationAddonPurchaseLots.refundAllocatedQuantity,
      })
      .from(eventRegistrationAddonPurchaseLots)
      .where(
        inArray(eventRegistrationAddonPurchaseLots.id, [
          totePurchaseLotId,
          voucherPurchaseLotId,
        ]),
      );
    expect(
      Object.fromEntries(
        purchaseLotRows.map(({ id, ...counters }) => [id, counters]),
      ),
    ).toEqual({
      [totePurchaseLotId]: {
        cancelledQuantity: 1,
        redeemedQuantity: 1,
        refundAllocatedQuantity: 0,
      },
      [voucherPurchaseLotId]: {
        cancelledQuantity: 1,
        redeemedQuantity: 0,
        refundAllocatedQuantity: 0,
      },
    });

    const cancellationAllocations = await database
      .select({
        fulfillmentEventId:
          eventRegistrationAddonFulfillmentAllocations.fulfillmentEventId,
        purchaseLotId:
          eventRegistrationAddonFulfillmentAllocations.purchaseLotId,
        quantity: eventRegistrationAddonFulfillmentAllocations.quantity,
        source: eventRegistrationAddonFulfillmentAllocations.source,
      })
      .from(eventRegistrationAddonFulfillmentAllocations)
      .where(
        inArray(
          eventRegistrationAddonFulfillmentAllocations.fulfillmentEventId,
          [
            toteCancellation.id,
            voucherCancellation.id,
            checklistCancellation.id,
          ],
        ),
      );
    expect(cancellationAllocations).toHaveLength(3);
    expect(cancellationAllocations).toEqual(
      expect.arrayContaining([
        {
          fulfillmentEventId: toteCancellation.id,
          purchaseLotId: totePurchaseLotId,
          quantity: 1,
          source: 'purchased',
        },
        {
          fulfillmentEventId: voucherCancellation.id,
          purchaseLotId: voucherPurchaseLotId,
          quantity: 1,
          source: 'purchased',
        },
        {
          fulfillmentEventId: checklistCancellation.id,
          purchaseLotId: null,
          quantity: 1,
          source: 'included',
        },
      ]),
    );

    const refundAllocations = await database
      .select({ id: eventRegistrationAddonRefundAllocations.id })
      .from(eventRegistrationAddonRefundAllocations)
      .where(
        inArray(eventRegistrationAddonRefundAllocations.purchaseId, [
          totePurchaseId,
          voucherPurchaseId,
          checklistPurchaseId,
        ]),
      );
    expect(refundAllocations).toEqual([]);
  }
});

test.describe('organizer add-on cancellation permissions', () => {
  test.use({ storageState: organizerStateFile });

  test('keeps handout available while explaining and enforcing separate cancellation access', async ({
    database,
    page,
    permissionOverride,
    seeded,

    registerDatabaseCleanup,
  }) => {
    test.slow();

    const scannerFixture = await requireScannerFixture({
      database,
      registerDatabaseCleanup,
      seeded,
    });
    const registrationId = getId();
    const acquisitionId = getId();
    const addOnId = getId();
    const purchaseId = getId();
    const purchaseLotId = getId();
    const title = 'Permission-scoped welcome pack';

    registerDatabaseCleanup(async () => {
      await scannerFixture.restoreOptionCounters();
    });
    registerDatabaseCleanup(async () => {
      await database.delete(eventAddons).where(eq(eventAddons.id, addOnId));
    });
    registerDatabaseCleanup(async () => {
      await database
        .delete(eventRegistrations)
        .where(eq(eventRegistrations.id, registrationId));
    });
    registerDatabaseCleanup(async () => {
      await cleanupScannerRegistrationAcquisition({ acquisitionId, database });
    });
    {
      await permissionOverride({
        add: ['events:organizeAll'],
        remove: ['events:cancelRegistrations'],
        roleName: 'Section member',
      });
      await scannerFixture.insertConfirmedRegistration({
        guestCount: 0,
        registrationId,
      });
      await seedScannerRegistrationAcquisition({
        acquisitionId,
        database,
        eventId: scannerFixture.eventId,
        registrationId,
        tenant: seeded.tenant,
      });
      await seedScannerFulfillmentAddon({
        acquisitionId,
        addOnId,
        database,
        eventId: scannerFixture.eventId,
        includedQuantity: 1,
        optionalQuantity: 1,
        purchaseId,
        purchaseLotId,
        registrationId,
        registrationOptionId: scannerFixture.registrationOptionId,
        tenant: seeded.tenant,
        title,
      });

      await page.goto('/scan/registration/' + registrationId);
      await waitForScannerAddonFulfillment(page);
      const addOn = page.locator('article').filter({ hasText: title });
      await expect(
        addOn.getByRole('button', { name: 'Hand out 1' }),
      ).toBeVisible();
      await expect(
        addOn.getByRole('button', { name: 'Cancel remaining items' }),
      ).toHaveCount(0);
      await expect(addOn).toContainText(
        'You cannot cancel these items. Ask someone who manages tickets and add-ons for this event.',
      );

      const handoutAction = addOn.getByRole('button', { name: 'Hand out 1' });
      // The SSR control is visible before its live click handler is attached.
      await expect(handoutAction).not.toHaveAttribute('jsaction', /click/, {
        timeout: 20_000,
      });
      await handoutAction.click();
      await expect(
        addOn.getByRole('button', { name: 'Undo last handout' }),
      ).toBeVisible({ timeout: 15_000 });
      await addOn.getByRole('button', { name: 'Undo last handout' }).click();
      await expect(
        addOn.getByText('Handed out', { exact: true }).locator('..'),
      ).toContainText('0', { timeout: 15_000 });

      await permissionOverride({
        add: ['events:cancelRegistrations'],
        roleName: 'Section member',
      });
      await page.reload();
      await waitForScannerAddonFulfillment(page);
      await expect(
        addOn.getByRole('button', { name: 'Cancel remaining items' }),
      ).toBeVisible();
      await expect(addOn).not.toContainText(
        'You cannot cancel these items. Ask someone who manages tickets and add-ons for this event.',
      );
    }
  });
});

test('scan confirmed ticket checks in the attendee', async ({
  database,
  page,
  seeded,
  testClock,

  registerDatabaseCleanup,
}) => {
  const scannerFixture = await requireScannerFixture({
    database,
    registerDatabaseCleanup,
    seeded,
  });
  const registrationId = getId();
  await openScannerEventCheckInWindow({
    database,
    eventId: scannerFixture.eventId,
    now: testClock.toJSDate(),
    registerDatabaseCleanup,
  });

  registerDatabaseCleanup(async () => {
    await scannerFixture.restoreOptionCounters();
  });
  registerDatabaseCleanup(async () => {
    await database
      .delete(eventRegistrations)
      .where(eq(eventRegistrations.id, registrationId));
  });
  {
    await scannerFixture.insertConfirmedRegistration({
      guestCount: 2,
      registrationId,
    });

    await page.goto(`/scan/registration/${registrationId}`);
    await expect(
      page.getByRole('heading', { name: 'Ticket scanned' }),
    ).toBeVisible();
    await expect(
      page.getByText('Check-in closed', { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText('Check-in not open', { exact: true }),
    ).toHaveCount(0);
    const confirmCheckIn = await fillScannerGuestCheckInCount(page, {
      guestCount: 2,
      includeAttendee: true,
    });
    await confirmCheckIn.click();
    await expect(page.getByText('Check-in complete')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Checked in' }),
    ).toBeDisabled();

    await expect
      .poll(async () => {
        const [registration] = await database
          .select({
            checkedInGuestCount: eventRegistrations.checkedInGuestCount,
            checkInTime: eventRegistrations.checkInTime,
          })
          .from(eventRegistrations)
          .where(eq(eventRegistrations.id, registrationId));
        const [option] = await database
          .select({ checkedInSpots: eventRegistrationOptions.checkedInSpots })
          .from(eventRegistrationOptions)
          .where(
            eq(
              eventRegistrationOptions.id,
              scannerFixture.registrationOptionId,
            ),
          );

        return {
          checkedIn: registration?.checkInTime !== null,
          checkedInGuestCount: registration?.checkedInGuestCount,
          checkedInSpots: option?.checkedInSpots,
        };
      })
      .toEqual({
        checkedIn: true,
        checkedInGuestCount: 2,
        checkedInSpots: scannerFixture.optionBefore.checkedInSpots + 3,
      });

    await page.goto(`/events/${scannerFixture.eventId}/organize`);
    await expect(page.getByTestId('event-organize-checked-in-stat')).toHaveText(
      String(scannerFixture.optionBefore.checkedInSpots + 3),
      { timeout: 15_000 },
    );
  }
});

test('organizer checks in an attendee, then the guests who arrive later, from the organize list', async ({
  database,
  page,
  seeded,
  testClock,

  registerDatabaseCleanup,
}) => {
  const scannerFixture = await requireScannerFixture({
    database,
    registerDatabaseCleanup,
    seeded,
  });
  const registrationId = getId();
  const attendeeName = 'Scanner Fixture';
  await openScannerEventCheckInWindow({
    database,
    eventId: scannerFixture.eventId,
    now: testClock.toJSDate(),
    registerDatabaseCleanup,
  });

  registerDatabaseCleanup(async () => {
    await scannerFixture.restoreOptionCounters();
  });
  registerDatabaseCleanup(async () => {
    await database
      .delete(eventRegistrations)
      .where(eq(eventRegistrations.id, registrationId));
  });
  {
    await scannerFixture.insertConfirmedRegistration({
      guestCount: 2,
      registrationId,
    });

    const readCheckInState = async () => {
      const [registration] = await database
        .select({
          checkedInGuestCount: eventRegistrations.checkedInGuestCount,
          checkInTime: eventRegistrations.checkInTime,
        })
        .from(eventRegistrations)
        .where(eq(eventRegistrations.id, registrationId));
      const [option] = await database
        .select({ checkedInSpots: eventRegistrationOptions.checkedInSpots })
        .from(eventRegistrationOptions)
        .where(
          eq(eventRegistrationOptions.id, scannerFixture.registrationOptionId),
        );

      return {
        checkedInGuestCount: registration?.checkedInGuestCount,
        checkedInSpots: option?.checkedInSpots,
        checkInTime: registration?.checkInTime ?? null,
      };
    };

    // Step 1: check in the attendee only.
    await page.goto(`/events/${scannerFixture.eventId}/organize`);
    const checkInButton = page.getByRole('button', {
      exact: true,
      name: `Check in ${attendeeName}`,
    });
    await expect(checkInButton).toBeVisible({ timeout: 15_000 });
    await checkInButton.click();

    const attendeeDialog = page.getByRole('dialog', {
      exact: true,
      name: `Check in ${attendeeName}`,
    });
    await expect(attendeeDialog).toBeVisible();
    await expect(attendeeDialog.getByText('Check-in closed')).toHaveCount(0);
    await expect(attendeeDialog.getByText('Check-in not open')).toHaveCount(0);
    const confirmAttendee = await fillScannerGuestCheckInCount(attendeeDialog, {
      guestCount: 0,
      includeAttendee: true,
    });
    await confirmAttendee.click();

    await expect(attendeeDialog).toBeHidden();
    await expect(page.getByText(`${attendeeName} is checked in`)).toBeVisible();
    await expect(checkInButton).toHaveCount(0);
    const attendeeRow = page
      .getByTestId('event-organize-registration')
      .filter({ hasText: attendeeName });
    await expect(attendeeRow).toContainText('Checked in');

    await expect
      .poll(async () => {
        const state = await readCheckInState();
        return {
          checkedIn: state.checkInTime !== null,
          checkedInGuestCount: state.checkedInGuestCount,
          checkedInSpots: state.checkedInSpots,
        };
      })
      .toEqual({
        checkedIn: true,
        checkedInGuestCount: 0,
        checkedInSpots: scannerFixture.optionBefore.checkedInSpots + 1,
      });
    const attendeeCheckInTime = (await readCheckInState()).checkInTime;
    if (!attendeeCheckInTime) {
      throw new Error('Expected the attendee check-in time to be recorded');
    }

    // Step 2: one of two guests arrives later; the action stays.
    const checkInGuestsButton = page.getByRole('button', {
      exact: true,
      name: `Check in guests of ${attendeeName}`,
    });
    await expect(checkInGuestsButton).toBeVisible();
    await expect(checkInButton).toHaveCount(0);
    await checkInGuestsButton.click();

    const guestsDialog = page.getByRole('dialog', {
      exact: true,
      name: `Check in guests of ${attendeeName}`,
    });
    await expect(guestsDialog).toBeVisible();
    const guestCount = guestsDialog.getByRole('spinbutton');
    await expect(guestCount).toHaveValue('1');
    const increase = guestsDialog.getByRole('button', {
      name: 'Increase Guests to check in now',
    });
    await increase.press('Enter');
    await expect(guestCount).toHaveValue('2');
    await expect(increase).toBeDisabled();
    await guestsDialog
      .getByRole('button', {
        name: 'Decrease Guests to check in now',
      })
      .click();
    await expect(guestCount).toHaveValue('1');
    const confirmFirstGuest = await fillScannerGuestCheckInCount(guestsDialog, {
      guestCount: 1,
      includeAttendee: false,
    });

    const rpcUrl = (url: URL) => url.pathname.replace(/\/+$/u, '') === '/rpc';
    const checkInAttempts: unknown[] = [];
    let deliverResponse = false;
    let committedGuestState: null | Awaited<
      ReturnType<typeof readCheckInState>
    > = null;
    await page.route(rpcUrl, async (route) => {
      const request = route.request();
      if (request.method() !== 'POST') {
        await route.fallback();
        return;
      }
      const data: unknown = request.postDataJSON();
      const messages: readonly unknown[] = Array.isArray(data) ? data : [data];
      const checkIn = messages.find(
        (message) =>
          typeof message === 'object' &&
          message !== null &&
          'tag' in message &&
          message.tag === 'events.checkInRegistration' &&
          'payload' in message,
      );
      if (!checkIn) {
        await route.fallback();
        return;
      }
      checkInAttempts.push(checkIn.payload);
      if (deliverResponse) {
        await route.fallback();
        return;
      }
      if (checkInAttempts.length === 1) {
        await route.fetch({
          headers: await request.allHeaders(),
          maxRedirects: 0,
        });
        committedGuestState = await readCheckInState();
      }
      await route.abort('failed');
    });
    await confirmFirstGuest.click();
    await expect(guestsDialog.getByText('Check-in not confirmed')).toBeVisible({
      timeout: 20_000,
    });
    expect(committedGuestState).toEqual({
      checkedInGuestCount: 1,
      checkedInSpots: scannerFixture.optionBefore.checkedInSpots + 2,
      checkInTime: attendeeCheckInTime,
    });
    deliverResponse = true;
    await guestsDialog.getByRole('button', { name: 'Try again' }).click();

    await expect(guestsDialog).toBeHidden();
    await expect(
      page.getByText(`1 guest of ${attendeeName} is checked in`),
    ).toBeVisible();
    expect(checkInAttempts.length).toBeGreaterThan(1);
    expect(checkInAttempts[0]).toMatchObject({
      operationKey: expect.any(String),
    });
    for (const attempt of checkInAttempts) {
      expect(attempt).toEqual(checkInAttempts[0]);
    }
    await page.unroute(rpcUrl);
    await expect
      .poll(async () => {
        const state = await readCheckInState();
        return {
          checkedInGuestCount: state.checkedInGuestCount,
          checkedInSpots: state.checkedInSpots,
          checkInTime: state.checkInTime?.getTime(),
        };
      })
      .toEqual({
        checkedInGuestCount: 1,
        checkedInSpots: scannerFixture.optionBefore.checkedInSpots + 2,
        checkInTime: attendeeCheckInTime.getTime(),
      });
    await expect(checkInGuestsButton).toBeVisible();

    // Step 3: reopen the dialog and review the first guest's arrival.
    await checkInGuestsButton.click();
    await expect(guestsDialog).toBeVisible();
    await expect(guestsDialog.locator('time')).toHaveCount(2);
    await expect(guestsDialog.locator('time').first()).toHaveAttribute(
      'datetime',
      attendeeCheckInTime.toISOString(),
    );
    await expect(guestsDialog.locator('time').nth(1)).toHaveAttribute(
      'datetime',
      testClock.toJSDate().toISOString(),
    );
    await expect(guestCount).toHaveValue('1');
    await expect(increase).toBeDisabled();
    const confirmLastGuest = await fillScannerGuestCheckInCount(guestsDialog, {
      guestCount: 1,
      includeAttendee: false,
    });
    await confirmLastGuest.click();

    await expect(guestsDialog).toBeHidden();
    await expect(checkInGuestsButton).toHaveCount(0);
    await expect(checkInButton).toHaveCount(0);
    await page
      .getByRole('button', {
        name: `View check-in history for ${attendeeName}`,
      })
      .click();
    const historyDialog = page.getByRole('dialog', {
      name: `Check-in history for ${attendeeName}`,
    });
    await expect(historyDialog.locator('time')).toHaveCount(3);
    await expect(historyDialog.getByRole('button')).toHaveCount(1);
    await historyDialog.getByRole('button', { name: 'Close' }).click();
    await expect
      .poll(async () => {
        const state = await readCheckInState();
        return {
          checkedInGuestCount: state.checkedInGuestCount,
          checkedInSpots: state.checkedInSpots,
          checkInTime: state.checkInTime?.getTime(),
        };
      })
      .toEqual({
        checkedInGuestCount: 2,
        checkedInSpots: scannerFixture.optionBefore.checkedInSpots + 3,
        checkInTime: attendeeCheckInTime.getTime(),
      });

    await expect(page.getByTestId('event-organize-checked-in-stat')).toHaveText(
      String(scannerFixture.optionBefore.checkedInSpots + 3),
      { timeout: 15_000 },
    );
  }
});

test.describe('organizer without the manual check-in permission', () => {
  test.use({ storageState: organizerStateFile });

  test('scanner-only organizer sees no check-in action on the organize page', async ({
    database,
    page,
    permissionOverride,
    seeded,
    testClock,

    registerDatabaseCleanup,
  }) => {
    const scannerFixture = await requireScannerFixture({
      database,
      registerDatabaseCleanup,
      seeded,
    });
    const organizer = usersToAuthenticate.find(
      (user) => user.stateFile === organizerStateFile,
    );
    if (!organizer) {
      throw new Error('Expected the organizer test user');
    }
    const event = seeded.events.find(
      (seededEvent) => seededEvent.id === scannerFixture.eventId,
    );
    const organizingOption = event?.registrationOptions.find(
      (option) => option.organizingRegistration,
    );
    if (!organizingOption) {
      throw new Error('Expected an organizing option on the scanner event');
    }
    const attendeeRegistrationId = getId();
    const organizerRegistrationId = getId();
    const attendeeName = 'Scanner Fixture';
    await openScannerEventCheckInWindow({
      database,
      eventId: scannerFixture.eventId,
      now: testClock.toJSDate(),
      registerDatabaseCleanup,
    });

    registerDatabaseCleanup(async () => {
      await scannerFixture.restoreOptionCounters();
    });
    registerDatabaseCleanup(async () => {
      await database
        .delete(eventRegistrations)
        .where(
          inArray(eventRegistrations.id, [
            attendeeRegistrationId,
            organizerRegistrationId,
          ]),
        );
    });
    {
      // The organizer reaches the event only through an organizing ticket.
      // Remove every grant that could give broader organize or manual access.
      await permissionOverride({
        remove: ['events:checkInManually', 'events:organizeAll'],
        roleName: [
          'Event manager',
          'Helper',
          'Section Admin',
          'Section member',
        ],
      });
      await scannerFixture.insertConfirmedRegistration({
        guestCount: 1,
        registrationId: attendeeRegistrationId,
      });
      await database.insert(eventRegistrations).values({
        basePriceAtRegistration: organizingOption.price,
        discountAmount: 0,
        eventId: scannerFixture.eventId,
        id: organizerRegistrationId,
        registrationOptionId: organizingOption.id,
        status: 'CONFIRMED',
        tenantId: seeded.tenant.id,
        userId: organizer.id,
      });

      await page.goto(`/events/${scannerFixture.eventId}/organize`);
      const attendeeRow = page
        .getByTestId('event-organize-registration')
        .filter({ hasText: attendeeName });
      await expect(attendeeRow).toBeVisible({ timeout: 15_000 });
      await expect(
        page.getByRole('button', { name: /^Check in / }),
      ).toHaveCount(0);

      await page.goto(`/scan/registration/${attendeeRegistrationId}`);
      const confirmScan = await fillScannerGuestCheckInCount(page, {
        guestCount: 0,
        includeAttendee: true,
      });
      await expect(confirmScan).toBeEnabled();

      // Positive control: with the permission the same row offers the action.
      await permissionOverride({
        add: ['events:checkInManually'],
        roleName: 'Section member',
      });
      await page.goto(`/events/${scannerFixture.eventId}/organize`);
      await expect(
        page.getByRole('button', {
          exact: true,
          name: `Check in ${attendeeName}`,
        }),
      ).toBeVisible({ timeout: 15_000 });
    }
  });
});

test('organize list check-in dialog blocks check-in outside the check-in window', async ({
  database,
  page,
  seeded,
  testClock,

  registerDatabaseCleanup,
}) => {
  const scannerFixture = await requireScannerFixture({
    database,
    registerDatabaseCleanup,
    seeded,
  });
  const registrationId = getId();
  const attendeeName = 'Scanner Fixture';
  // Move the event end more than two hours before the test clock, so the
  // check-in window is closed regardless of the seeded schedule.
  await openScannerEventCheckInWindow({
    database,
    eventId: scannerFixture.eventId,
    now: new Date(testClock.toJSDate().getTime() - 5 * 60 * 60 * 1000),
    registerDatabaseCleanup,
  });

  registerDatabaseCleanup(async () => {
    await scannerFixture.restoreOptionCounters();
  });
  registerDatabaseCleanup(async () => {
    await database
      .delete(eventRegistrations)
      .where(eq(eventRegistrations.id, registrationId));
  });
  {
    await scannerFixture.insertConfirmedRegistration({
      guestCount: 0,
      registrationId,
    });

    await page.goto(`/events/${scannerFixture.eventId}/organize`);
    const checkInButton = page.getByRole('button', {
      name: `Check in ${attendeeName}`,
    });
    await expect(checkInButton).toBeVisible({ timeout: 15_000 });
    await checkInButton.click();

    const dialog = page.getByRole('dialog', {
      name: `Check in ${attendeeName}`,
    });
    await expect(dialog.getByText('Check-in closed')).toBeVisible();
    await expect(
      dialog.getByRole('button', { exact: true, name: 'Confirm check-in' }),
    ).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
  }
});

test('scan checked-in registration records remaining guest arrival', async ({
  database,
  page,
  seedDate,
  seeded,
  testClock,

  registerDatabaseCleanup,
}) => {
  const scannerFixture = await requireScannerFixture({
    database,
    registerDatabaseCleanup,
    seeded,
  });
  const registrationId = getId();
  await openScannerEventCheckInWindow({
    database,
    eventId: scannerFixture.eventId,
    now: testClock.toJSDate(),
    registerDatabaseCleanup,
  });

  registerDatabaseCleanup(async () => {
    await scannerFixture.restoreOptionCounters();
  });
  registerDatabaseCleanup(async () => {
    await database
      .delete(eventRegistrations)
      .where(eq(eventRegistrations.id, registrationId));
  });
  {
    const checkedInBaseline = await scannerFixture.insertConfirmedRegistration({
      checkedInGuestCount: 1,
      checkInTime: seedDate,
      guestCount: 2,
      registrationId,
    });

    await page.goto(`/scan/registration/${registrationId}`);
    await expect(
      page.getByRole('heading', { name: 'Ticket scanned' }),
    ).toBeVisible();
    await expect(page.getByText('1 checked in, 1 remaining.')).toBeVisible();
    await expect(page.getByText('Already checked in')).toHaveCount(0);

    const confirmGuestCheckIn = await fillScannerGuestCheckInCount(page, {
      guestCount: 1,
      includeAttendee: false,
    });
    await confirmGuestCheckIn.click();
    await expect(page.getByText('Check-in complete')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Checked in' }),
    ).toBeDisabled();

    await expect
      .poll(async () => {
        const [registration] = await database
          .select({
            checkedInGuestCount: eventRegistrations.checkedInGuestCount,
            checkInTime: eventRegistrations.checkInTime,
          })
          .from(eventRegistrations)
          .where(eq(eventRegistrations.id, registrationId));
        const [option] = await database
          .select({ checkedInSpots: eventRegistrationOptions.checkedInSpots })
          .from(eventRegistrationOptions)
          .where(
            eq(
              eventRegistrationOptions.id,
              scannerFixture.registrationOptionId,
            ),
          );

        return {
          checkedIn: registration?.checkInTime !== null,
          checkedInGuestCount: registration?.checkedInGuestCount,
          checkedInSpots: option?.checkedInSpots,
        };
      })
      .toEqual({
        checkedIn: true,
        checkedInGuestCount: 2,
        checkedInSpots: checkedInBaseline + 1,
      });

    await page.goto(`/events/${scannerFixture.eventId}/organize`);
    await expect(page.getByTestId('event-organize-checked-in-stat')).toHaveText(
      String(checkedInBaseline + 1),
      { timeout: 15_000 },
    );
  }
});

test('scan check-in retries after the first attempt fails', async ({
  database,
  page,
  seeded,
  testClock,

  registerDatabaseCleanup,
}) => {
  const scannerFixture = await requireScannerFixture({
    database,
    registerDatabaseCleanup,
    seeded,
  });
  const registrationId = getId();
  await openScannerEventCheckInWindow({
    database,
    eventId: scannerFixture.eventId,
    now: testClock.toJSDate(),
    registerDatabaseCleanup,
  });

  registerDatabaseCleanup(async () => {
    await scannerFixture.restoreOptionCounters();
  });
  registerDatabaseCleanup(async () => {
    await database
      .delete(eventRegistrations)
      .where(eq(eventRegistrations.id, registrationId));
  });
  await scannerFixture.insertConfirmedRegistration({
    guestCount: 2,
    registrationId,
  });

  let checkInRequests = 0;
  let interruptedRequests = 0;
  await page.route(
    (url) => new URL(url).pathname.replace(/\/+$/u, '') === '/rpc',
    async (route) => {
      const request = route.request();
      if (
        request.method() !== 'POST' ||
        !(request.postData() ?? '').includes('events.checkInRegistration')
      ) {
        await route.fallback();
        return;
      }
      checkInRequests += 1;
      if (checkInRequests > 1) {
        await route.fallback();
        return;
      }
      interruptedRequests += 1;
      await route.abort('failed');
    },
  );

  await page.goto(`/scan/registration/${registrationId}`);
  await expect(
    page.getByRole('heading', { name: 'Ticket scanned' }),
  ).toBeVisible();
  const confirmCheckIn = await fillScannerGuestCheckInCount(page, {
    guestCount: 2,
    includeAttendee: true,
  });
  await confirmCheckIn.click();
  await expect(page.getByText('Check-in complete')).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole('button', { name: 'Checked in' })).toBeDisabled();
  expect(interruptedRequests).toBe(1);

  await expect
    .poll(async () => {
      const [registration] = await database
        .select({
          checkedInGuestCount: eventRegistrations.checkedInGuestCount,
          checkInTime: eventRegistrations.checkInTime,
        })
        .from(eventRegistrations)
        .where(eq(eventRegistrations.id, registrationId));
      const [option] = await database
        .select({ checkedInSpots: eventRegistrationOptions.checkedInSpots })
        .from(eventRegistrationOptions)
        .where(
          eq(eventRegistrationOptions.id, scannerFixture.registrationOptionId),
        );

      return {
        checkedIn: registration?.checkInTime !== null,
        checkedInGuestCount: registration?.checkedInGuestCount,
        checkedInSpots: option?.checkedInSpots,
      };
    })
    .toEqual({
      checkedIn: true,
      checkedInGuestCount: 2,
      checkedInSpots: scannerFixture.optionBefore.checkedInSpots + 3,
    });
});

test('scan check-in counts a retried check-in once when the first response is lost', async ({
  database,
  page,
  seeded,
  testClock,

  registerDatabaseCleanup,
}) => {
  const scannerFixture = await requireScannerFixture({
    database,
    registerDatabaseCleanup,
    seeded,
  });
  const registrationId = getId();
  await openScannerEventCheckInWindow({
    database,
    eventId: scannerFixture.eventId,
    now: testClock.toJSDate(),
    registerDatabaseCleanup,
  });

  registerDatabaseCleanup(async () => {
    await scannerFixture.restoreOptionCounters();
  });
  registerDatabaseCleanup(async () => {
    await database
      .delete(eventRegistrations)
      .where(eq(eventRegistrations.id, registrationId));
  });
  await scannerFixture.insertConfirmedRegistration({
    guestCount: 2,
    registrationId,
  });

  let checkInRequests = 0;
  let interruptedRequests = 0;
  let firstResponseStatus: null | number = null;
  let committedBeforeAbort: null | {
    checkedIn: boolean;
    checkedInGuestCount: number | undefined;
  } = null;
  await page.route(
    (url) => new URL(url).pathname.replace(/\/+$/u, '') === '/rpc',
    async (route) => {
      const request = route.request();
      if (
        request.method() !== 'POST' ||
        !(request.postData() ?? '').includes('events.checkInRegistration')
      ) {
        await route.fallback();
        return;
      }
      checkInRequests += 1;
      if (checkInRequests > 1) {
        await route.fallback();
        return;
      }
      interruptedRequests += 1;
      // The direct fetch must commit the check-in before the browser response is dropped.
      const response = await route.fetch({
        headers: await request.allHeaders(),
        maxRedirects: 0,
      });
      firstResponseStatus = response.status();
      const [registration] = await database
        .select({
          checkedInGuestCount: eventRegistrations.checkedInGuestCount,
          checkInTime: eventRegistrations.checkInTime,
        })
        .from(eventRegistrations)
        .where(eq(eventRegistrations.id, registrationId));
      committedBeforeAbort = {
        checkedIn:
          registration !== undefined && registration.checkInTime !== null,
        checkedInGuestCount: registration?.checkedInGuestCount,
      };
      await route.abort('failed');
    },
  );

  await page.goto(`/scan/registration/${registrationId}`);
  await expect(
    page.getByRole('heading', { name: 'Ticket scanned' }),
  ).toBeVisible();
  const confirmCheckIn = await fillScannerGuestCheckInCount(page, {
    guestCount: 2,
    includeAttendee: true,
  });
  await confirmCheckIn.click();
  await expect(page.getByText('Check-in complete')).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole('button', { name: 'Checked in' })).toBeDisabled();
  expect(interruptedRequests).toBe(1);
  expect(checkInRequests).toBeGreaterThanOrEqual(2);
  expect(firstResponseStatus).toBe(200);
  expect(committedBeforeAbort).toEqual({
    checkedIn: true,
    checkedInGuestCount: 2,
  });
  await expect
    .poll(async () => {
      const [registration] = await database
        .select({
          checkedInGuestCount: eventRegistrations.checkedInGuestCount,
          checkInTime: eventRegistrations.checkInTime,
        })
        .from(eventRegistrations)
        .where(eq(eventRegistrations.id, registrationId));
      const [option] = await database
        .select({ checkedInSpots: eventRegistrationOptions.checkedInSpots })
        .from(eventRegistrationOptions)
        .where(
          eq(eventRegistrationOptions.id, scannerFixture.registrationOptionId),
        );

      return {
        checkedIn: registration?.checkInTime !== null,
        checkedInGuestCount: registration?.checkedInGuestCount,
        checkedInSpots: option?.checkedInSpots,
      };
    })
    .toEqual({
      checkedIn: true,
      checkedInGuestCount: 2,
      checkedInSpots: scannerFixture.optionBefore.checkedInSpots + 3,
    });
});

test('scan check-in waits while offline and sends once the connection returns', async ({
  database,
  page,
  seeded,
  testClock,

  registerDatabaseCleanup,
}) => {
  const scannerFixture = await requireScannerFixture({
    database,
    registerDatabaseCleanup,
    seeded,
  });
  const registrationId = getId();
  await openScannerEventCheckInWindow({
    database,
    eventId: scannerFixture.eventId,
    now: testClock.toJSDate(),
    registerDatabaseCleanup,
  });

  registerDatabaseCleanup(async () => {
    await scannerFixture.restoreOptionCounters();
  });
  registerDatabaseCleanup(async () => {
    await database
      .delete(eventRegistrations)
      .where(eq(eventRegistrations.id, registrationId));
  });
  await scannerFixture.insertConfirmedRegistration({
    guestCount: 2,
    registrationId,
  });

  const readCheckInState = async () => {
    const [registration] = await database
      .select({
        checkedInGuestCount: eventRegistrations.checkedInGuestCount,
        checkInTime: eventRegistrations.checkInTime,
      })
      .from(eventRegistrations)
      .where(eq(eventRegistrations.id, registrationId));
    const [option] = await database
      .select({ checkedInSpots: eventRegistrationOptions.checkedInSpots })
      .from(eventRegistrationOptions)
      .where(
        eq(eventRegistrationOptions.id, scannerFixture.registrationOptionId),
      );

    return {
      checkedIn: registration?.checkInTime !== null,
      checkedInGuestCount: registration?.checkedInGuestCount,
      checkedInSpots: option?.checkedInSpots,
    };
  };

  await page.goto(`/scan/registration/${registrationId}`);
  await expect(
    page.getByRole('heading', { name: 'Ticket scanned' }),
  ).toBeVisible();
  const confirmCheckIn = await fillScannerGuestCheckInCount(page, {
    guestCount: 2,
    includeAttendee: true,
  });

  await page.context().setOffline(true);
  await confirmCheckIn.click();
  await expect(
    page.getByRole('button', { name: 'Waiting for connection…' }),
  ).toBeDisabled();
  await expect(
    page.getByRole('status').filter({ hasText: 'No connection.' }),
  ).toBeVisible();
  await expect(
    page.getByRole('spinbutton', {
      name: 'Guests to check in now',
      exact: true,
    }),
  ).toBeDisabled();
  for (const action of ['Increase', 'Decrease']) {
    await expect(
      page.getByRole('button', { name: `${action} Guests to check in now` }),
    ).toBeDisabled();
  }
  const backToScanner = page.getByLabel('Back to scanner');
  await expect(backToScanner).toBeDisabled();
  expect(await readCheckInState()).toEqual({
    checkedIn: false,
    checkedInGuestCount: 0,
    checkedInSpots: scannerFixture.optionBefore.checkedInSpots,
  });

  await page.context().setOffline(false);
  await expect(page.getByText('Check-in complete')).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole('button', { name: 'Checked in' })).toBeDisabled();
  await expect(backToScanner).toBeEnabled();
  await expect.poll(readCheckInState).toEqual({
    checkedIn: true,
    checkedInGuestCount: 2,
    checkedInSpots: scannerFixture.optionBefore.checkedInSpots + 3,
  });
});

const seedUncheckedScannerRegistration = async ({
  database,
  registerDatabaseCleanup,
  seeded,
  testClock,
}: {
  database: TestDatabase;
  registerDatabaseCleanup: RegisterDatabaseCleanup;
  seeded: SeedTenantResult;
  testClock: { toJSDate: () => Date };
}) => {
  const scannerFixture = await requireScannerFixture({
    database,
    registerDatabaseCleanup,
    seeded,
  });
  const registrationId = getId();
  await openScannerEventCheckInWindow({
    database,
    eventId: scannerFixture.eventId,
    now: testClock.toJSDate(),
    registerDatabaseCleanup,
  });
  registerDatabaseCleanup(async () => {
    await scannerFixture.restoreOptionCounters();
  });
  registerDatabaseCleanup(async () => {
    await database
      .delete(eventRegistrations)
      .where(eq(eventRegistrations.id, registrationId));
  });
  await scannerFixture.insertConfirmedRegistration({
    guestCount: 0,
    registrationId,
  });
  const readCheckIn = async () => {
    const [registration] = await database
      .select({
        checkedInGuestCount: eventRegistrations.checkedInGuestCount,
        checkInTime: eventRegistrations.checkInTime,
      })
      .from(eventRegistrations)
      .where(eq(eventRegistrations.id, registrationId));
    const [option] = await database
      .select({ checkedInSpots: eventRegistrationOptions.checkedInSpots })
      .from(eventRegistrationOptions)
      .where(
        eq(eventRegistrationOptions.id, scannerFixture.registrationOptionId),
      );
    return {
      checkedIn: registration?.checkInTime !== null,
      checkedInGuestCount: registration?.checkedInGuestCount,
      checkedInSpots: option?.checkedInSpots,
    };
  };
  return {
    readCheckIn,
    registrationId,
    unchanged: {
      checkedIn: false,
      checkedInGuestCount: 0,
      checkedInSpots: scannerFixture.optionBefore.checkedInSpots,
    },
  };
};

test.describe('ticket QR deep links (camera app and in-app scanner)', () => {
  test.describe('signed out', () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test('keeps the ticket link as the sign-in return target without checking in', async ({
      database,
      page,
      registerDatabaseCleanup,
      seeded,
      testClock,
    }) => {
      const fixture = await seedUncheckedScannerRegistration({
        database,
        registerDatabaseCleanup,
        seeded,
        testClock,
      });
      const ticketPath = `/scan/registration/${fixture.registrationId}`;

      const response = await page.request.get(ticketPath, { maxRedirects: 0 });
      expect(response.status()).toBe(303);
      expect(response.headers()['location']).toBe(
        `/forward-login?redirectUrl=${encodeURIComponent(ticketPath)}`,
      );

      // The sign-in entry hands the ticket path on to the login route, which
      // keeps it as the post-sign-in return target.
      const forward = await page.request.get(
        response.headers()['location'] ?? '',
        { maxRedirects: 0 },
      );
      expect(forward.status()).toBe(302);
      expect(forward.headers()['location']).toBe(
        `/login?redirectUrl=${encodeURIComponent(ticketPath)}`,
      );
      expect(await fixture.readCheckIn()).toEqual(fixture.unchanged);
    });
  });

  test.describe('signed-in helper on a phone', () => {
    test.use({
      hasTouch: true,
      isMobile: true,
      // The admin can scan every event; the organizer account needs an
      // event-scoped grant for the fixture event.
      storageState: adminStateFile,
      viewport: { height: 844, width: 390 },
    });

    test('opens the ticket preview and writes only after the confirm button', async ({
      database,
      page,
      registerDatabaseCleanup,
      seeded,
      testClock,
    }) => {
      const fixture = await seedUncheckedScannerRegistration({
        database,
        registerDatabaseCleanup,
        seeded,
        testClock,
      });

      await page.goto(`/scan/registration/${fixture.registrationId}`);
      await expect(
        page.getByRole('heading', { name: 'Scan result' }),
      ).toBeVisible();
      const confirm = page.getByRole('button', {
        exact: true,
        name: 'Confirm check-in',
      });
      await expect(confirm).toBeVisible();
      await expect(confirm).toBeEnabled();

      // The preview itself must not write anything.
      await page.waitForTimeout(1500);
      expect(await fixture.readCheckIn()).toEqual(fixture.unchanged);

      await confirm.tap();
      await expect(page.getByText('Check-in complete')).toBeVisible();
      await expect.poll(fixture.readCheckIn).toEqual({
        checkedIn: true,
        checkedInGuestCount: 0,
        checkedInSpots: fixture.unchanged.checkedInSpots + 1,
      });
    });
  });

  test.describe('signed-in user without scanner access', () => {
    test.use({ storageState: emptyStateFile });

    test('is refused the ticket and nothing is written', async ({
      database,
      page,
      registerDatabaseCleanup,
      seeded,
      testClock,
    }) => {
      const fixture = await seedUncheckedScannerRegistration({
        database,
        registerDatabaseCleanup,
        seeded,
        testClock,
      });

      await page.goto(`/scan/registration/${fixture.registrationId}`);
      await expect(
        page.getByRole('heading', { name: 'Ticket could not be loaded' }),
      ).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Scan result' }),
      ).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: /^Confirm .*check-in/u }),
      ).toHaveCount(0);
      expect(await fixture.readCheckIn()).toEqual(fixture.unchanged);
    });
  });
});
