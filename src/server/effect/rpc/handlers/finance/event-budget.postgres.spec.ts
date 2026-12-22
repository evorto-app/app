import { afterAll, beforeAll, describe, expect, it } from '@effect/vitest';
import { eq, inArray } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { ConfigProvider, Effect, Exit, Layer, Option } from 'effect';
import { Headers } from 'effect/http';
import { Rpc, RpcMessage } from 'effect/rpc';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

import { createId } from '../../../../../db/create-id';
import { databaseLayer } from '../../../../../db/database.layer';
import { createNodePgPoolConfig } from '../../../../../db/pg-connection-config';
import { relations } from '../../../../../db/relations';
import {
  eventInstances,
  eventRegistrationOptions,
  eventRegistrations,
  eventTemplateCategories,
  eventTemplates,
  financeReceipts,
  financeReceiptUploads,
  tenants,
  transactions,
  users,
} from '../../../../../db/schema';
import { type Permission } from '../../../../../shared/permissions/permissions';
import {
  AppRpcs,
  RpcRequestContext,
  RpcRequestContextMiddleware,
  type RpcRequestContextShape,
} from '../../../../../shared/rpc-contracts/app-rpcs';
import { eventMoneyAccess } from '../events/events-query.handlers';
import { RpcAccess } from '../shared/rpc-access.service';
import { financeHandlers } from './finance.handlers';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for PostgreSQL integration tests');
}

type TestDatabase = NodePgDatabase<typeof relations>;

const rpcOptions = (tag: string) => {
  const rpc = [...AppRpcs.requests.values()].find(
    (entry) => entry._tag === tag,
  );
  if (!rpc) throw new Error(`${tag} RPC is missing`);
  return {
    client: new Rpc.ServerClient(1),
    headers: Headers.empty,
    requestId: RpcMessage.RequestId(1),
    rpc: rpc.middleware(RpcRequestContextMiddleware),
  };
};
const budgetOptions = rpcOptions('finance.events.budget');
const summaryOptions = rpcOptions('finance.transactions.summaryByEvent');

const databaseServiceLayer = databaseLayer.pipe(
  Layer.provide(
    ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: Object.fromEntries([
          ['DATABASE_TLS_REQUIRED', 'false'],
          ['DATABASE_URL', databaseUrl],
        ]),
      }),
    ),
  ),
);

const PAST = (month: number) => new Date(Date.UTC(2026, month - 1, 10, 12));
const FUTURE = new Date('2099-01-01T12:00:00.000Z');

describe('event budget and finance access', () => {
  let database: TestDatabase;
  let pool: Pool;
  const suffix = randomUUID().replaceAll('-', '').slice(0, 6);
  const tenantId = `eb-t1-${suffix}`;
  const otherTenantId = `eb-t2-${suffix}`;
  const tenantIds = [tenantId, otherTenantId];
  const userIds: string[] = [];
  const categoryIds: string[] = [];
  const templateIds: string[] = [];
  const eventIds: string[] = [];
  const optionIds: string[] = [];
  const uploadIds: string[] = [];

  const targetEvent = `eb-target-${suffix}`;
  const emptyEvent = `eb-empty-${suffix}`;
  const zeroEvent = `eb-zero-${suffix}`;
  const otherTenantEvent = `eb-other-${suffix}`;
  let plainUser = '';
  let organizerUser = '';
  let pendingOrganizerUser = '';
  let participantUser = '';
  let transitionReceiptId = '';

  const contextFor = (
    userId: string,
    permissions: readonly Permission[],
    forTenantId = tenantId,
  ) =>
    ({
      authData: {},
      authenticated: true,
      permissions,
      tenant: {
        cancellationDeadlineHoursBeforeStart: 120,
        currency: 'EUR' as const,
        defaultLocation: undefined,
        discountProviders: {
          esnCard: { config: {}, status: 'disabled' as const },
        },
        domain: `${forTenantId}.budget.example`,
        id: forTenantId,
        maxActiveRegistrationsPerUser: 0,
        name: `Budget ${forTenantId}`,
        receiptSettings: { allowOther: false, receiptCountries: ['NL'] },
        refundFeesOnCancellation: true,
        stripeAccountId: null,
        theme: 'evorto' as const,
        timezone: 'Europe/Berlin',
        transferDeadlineHoursBeforeStart: 0,
      },
      user: {
        auth0Id: `auth0|${userId}`,
        communicationEmail: `${userId}@example.com`,
        email: `${userId}@example.com`,
        firstName: 'Budget',
        homeTenantId: undefined,
        homeTenantName: undefined,
        iban: undefined,
        id: userId,
        lastName: 'Viewer',
        paypalEmail: undefined,
        permissions,
        roleIds: [],
      },
      userAssigned: true,
    }) satisfies RpcRequestContextShape;
  const layerFor = (
    userId: string,
    permissions: readonly Permission[],
    forTenantId = tenantId,
  ) =>
    Layer.mergeAll(
      RpcAccess.Default,
      Layer.succeed(
        RpcRequestContext,
        contextFor(userId, permissions, forTenantId),
      ),
      databaseServiceLayer,
    );

  const budgetExit = (
    eventId: string,
    userId: string,
    permissions: readonly Permission[],
  ) =>
    Effect.runPromise(
      financeHandlers['finance.events.budget']({ eventId }, budgetOptions).pipe(
        Effect.exit,
        Effect.provide(layerFor(userId, permissions)),
      ),
    );
  const summaryExit = (
    eventId: string,
    userId: string,
    permissions: readonly Permission[],
  ) =>
    Effect.runPromise(
      financeHandlers['finance.transactions.summaryByEvent'](
        { eventId },
        summaryOptions,
      ).pipe(Effect.exit, Effect.provide(layerFor(userId, permissions))),
    );
  const budgetFor = async (eventId: string) => {
    const exit = await budgetExit(eventId, plainUser, ['events:organizeAll']);
    if (!Exit.isSuccess(exit)) throw new Error('Budget query failed');
    return exit.value;
  };
  const errorTag = (exit: Exit.Exit<unknown, { _tag: string }>) =>
    Exit.isSuccess(exit)
      ? 'success'
      : Option.match(Exit.findErrorOption(exit), {
          onNone: () => 'defect',
          onSome: (error) => error._tag,
        });

  const seedUser = async (label: string) => {
    const id = `eb-u${userIds.length}-${suffix}`;
    userIds.push(id);
    await database.insert(users).values({
      auth0Id: `auth0|${id}`,
      communicationEmail: `${id}@example.com`,
      email: `${id}@example.com`,
      firstName: 'Budget',
      homeTenantId: tenantId,
      id,
      lastName: label,
    });
    return id;
  };

  const seedTemplate = async (forTenantId: string) => {
    const categoryId = createId();
    const templateId = createId();
    categoryIds.push(categoryId);
    templateIds.push(templateId);
    await database.insert(eventTemplateCategories).values({
      icon: { iconColor: 0, iconName: 'circle' },
      id: categoryId,
      tenantId: forTenantId,
      title: 'Budget category',
    });
    await database.insert(eventTemplates).values({
      categoryId,
      description: 'Budget template',
      icon: { iconColor: 0, iconName: 'circle' },
      id: templateId,
      tenantId: forTenantId,
      title: 'Budget template',
    });
    return templateId;
  };

  const seedEvent = async (input: {
    end: Date;
    id?: string;
    status?: 'APPROVED' | 'DRAFT';
    templateId: string;
    tenantId?: string;
    userId: string;
  }) => {
    const id = input.id ?? createId();
    const status = input.status ?? 'APPROVED';
    eventIds.push(id);
    await database.insert(eventInstances).values({
      creatorId: input.userId,
      description: 'Budget event',
      end: input.end,
      icon: { iconColor: 0, iconName: 'circle' },
      id,
      reviewedAt: status === 'APPROVED' ? new Date() : null,
      start: new Date(input.end.getTime() - 2 * 60 * 60 * 1000),
      status,
      templateId: input.templateId,
      tenantId: input.tenantId ?? tenantId,
      title: `Budget ${id}`,
    });
    return id;
  };

  const seedOption = async (input: {
    confirmedSpots?: number;
    eventId: string;
    organizing?: boolean;
    price: number;
    spots: number;
  }) => {
    const id = createId();
    optionIds.push(id);
    await database.insert(eventRegistrationOptions).values({
      closeRegistrationTime: new Date('2026-07-31T23:00:00Z'),
      confirmedSpots: input.confirmedSpots ?? 0,
      eventId: input.eventId,
      id,
      isPaid: input.price > 0,
      openRegistrationTime: new Date('2026-07-01T00:00:00Z'),
      organizingRegistration: input.organizing ?? false,
      price: input.price,
      registrationMode: 'fcfs',
      spots: input.spots,
      title: input.organizing ? 'Organizers' : `Option ${input.price}`,
    });
    return id;
  };

  const seedRegistration = async (input: {
    eventId: string;
    guestCount?: number;
    optionId: string;
    status: 'CANCELLED' | 'CONFIRMED' | 'PENDING';
    userId: string;
  }) => {
    const id = createId();
    await database.insert(eventRegistrations).values({
      basePriceAtRegistration: 0,
      discountAmount: 0,
      eventId: input.eventId,
      guestCount: input.guestCount ?? 0,
      id,
      registrationOptionId: input.optionId,
      status: input.status,
      tenantId,
      userId: input.userId,
    });
    return id;
  };

  const seedReceipt = async (input: {
    eventId: string;
    status: 'approved' | 'refunded' | 'rejected' | 'submitted';
    totalAmount: number;
    userId: string;
  }) => {
    const uploadId = createId();
    const receiptId = createId();
    uploadIds.push(uploadId);
    await database.insert(financeReceiptUploads).values({
      consumedAt: new Date('2026-07-31T00:00:00.000Z'),
      eventId: input.eventId,
      fileName: 'receipt.png',
      id: uploadId,
      mimeType: 'image/png',
      sizeBytes: 7,
      status: 'consumed',
      storageKey: `eb/${suffix}/${uploadId}`,
      tenantId,
      uploadedAt: new Date('2026-07-31T00:00:00.000Z'),
      uploadedByUserId: input.userId,
    });
    await database.insert(financeReceipts).values({
      alcoholAmount: 0,
      attachmentFileName: 'receipt.png',
      attachmentUploadId: uploadId,
      currency: 'EUR',
      depositAmount: 0,
      eventId: input.eventId,
      hasAlcohol: false,
      hasDeposit: false,
      id: receiptId,
      purchaseCountry: 'NL',
      receiptDate: '2026-07-31',
      status: input.status,
      submittedByUserId: input.userId,
      taxAmount: 0,
      tenantId,
      totalAmount: input.totalAmount,
    });
    return receiptId;
  };

  /** A past, approved run of a template with receipts and confirmed spots. */
  const seedRun = async (input: {
    end: Date;
    headcount: number;
    receipts: readonly {
      status: 'approved' | 'refunded' | 'rejected' | 'submitted';
      totalAmount: number;
    }[];
    status?: 'APPROVED' | 'DRAFT';
    templateId: string;
  }) => {
    const eventId = await seedEvent({
      end: input.end,
      status: input.status,
      templateId: input.templateId,
      userId: plainUser,
    });
    // Two options, so the headcount is a sum over all of them.
    const first = Math.ceil(input.headcount / 2);
    const paidOptionId = await seedOption({
      confirmedSpots: first,
      eventId,
      price: 1000,
      spots: 50,
    });
    await seedOption({
      confirmedSpots: input.headcount - first,
      eventId,
      price: 0,
      spots: 50,
    });
    for (const receipt of input.receipts) {
      await seedReceipt({ ...receipt, eventId, userId: plainUser });
    }
    return { eventId, paidOptionId };
  };

  beforeAll(async () => {
    pool = new Pool(createNodePgPoolConfig({ databaseUrl }));
    database = drizzle({ client: pool, relations });
    for (const id of tenantIds) {
      await database.insert(tenants).values({
        currency: 'EUR',
        domain: `${id}.budget.example`,
        id,
        name: `Budget ${id}`,
      });
    }
    plainUser = await seedUser('plain');
    organizerUser = await seedUser('organizer');
    pendingOrganizerUser = await seedUser('pending');
    participantUser = await seedUser('participant');

    const template = await seedTemplate(tenantId);
    const otherTemplate = await seedTemplate(tenantId);
    const foreignTemplate = await seedTemplate(otherTenantId);

    // The event the budget is for: 40 + 10 paid and 5 free participant places, 5 organizer places.
    await seedEvent({
      end: FUTURE,
      id: targetEvent,
      templateId: template,
      userId: plainUser,
    });
    await seedOption({ eventId: targetEvent, price: 1000, spots: 40 });
    await seedOption({ eventId: targetEvent, price: 500, spots: 10 });
    const organizerOption = await seedOption({
      eventId: targetEvent,
      organizing: true,
      price: 700,
      spots: 5,
    });
    const participantOption = await seedOption({
      eventId: targetEvent,
      price: 0,
      spots: 5,
    });
    await seedRegistration({
      eventId: targetEvent,
      optionId: organizerOption,
      status: 'CONFIRMED',
      userId: organizerUser,
    });
    await seedRegistration({
      eventId: targetEvent,
      optionId: organizerOption,
      status: 'PENDING',
      userId: pendingOrganizerUser,
    });
    const participantRegistration = await seedRegistration({
      eventId: targetEvent,
      optionId: participantOption,
      status: 'CONFIRMED',
      userId: participantUser,
    });

    // Four earlier runs: only the newest three count (March, April, May).
    await seedRun({
      end: PAST(2),
      headcount: 5,
      receipts: [{ status: 'approved', totalAmount: 99_999 }],
      templateId: template,
    });
    await seedRun({
      end: PAST(3),
      headcount: 20,
      receipts: [
        { status: 'approved', totalAmount: 20_000 },
        { status: 'submitted', totalAmount: 6000 },
        { status: 'rejected', totalAmount: 7777 },
      ],
      templateId: template,
    });
    // Thirty people (confirmed spots count guests): one registration brings
    // two guests, so it takes three of those spots.
    const guestRun = await seedRun({
      end: PAST(4),
      headcount: 30,
      receipts: [
        { status: 'refunded', totalAmount: 25_000 },
        { status: 'approved', totalAmount: 5000 },
      ],
      templateId: template,
    });
    await seedRegistration({
      eventId: guestRun.eventId,
      guestCount: 2,
      optionId: guestRun.paidOptionId,
      status: 'CONFIRMED',
      userId: participantUser,
    });
    await seedRun({
      end: PAST(5),
      headcount: 40,
      receipts: [{ status: 'approved', totalAmount: 34_000 }],
      templateId: template,
    });
    // None of these may change the estimate.
    await seedRun({
      end: PAST(6),
      headcount: 5,
      receipts: [{ status: 'approved', totalAmount: 50_000 }],
      status: 'DRAFT',
      templateId: template,
    });
    await seedRun({
      end: FUTURE,
      headcount: 5,
      receipts: [{ status: 'approved', totalAmount: 50_000 }],
      templateId: template,
    });
    await seedRun({
      end: PAST(6),
      headcount: 1,
      receipts: [{ status: 'approved', totalAmount: 1 }],
      templateId: otherTemplate,
    });
    const foreignEvent = await seedEvent({
      end: PAST(6),
      id: otherTenantEvent,
      templateId: foreignTemplate,
      tenantId: otherTenantId,
      userId: plainUser,
    });
    await seedOption({
      confirmedSpots: 1,
      eventId: foreignEvent,
      price: 0,
      spots: 5,
    });

    // An event without history and one whose earlier runs had nobody.
    await seedEvent({
      end: FUTURE,
      id: emptyEvent,
      templateId: await seedTemplate(tenantId),
      userId: plainUser,
    });
    const zeroTemplate = await seedTemplate(tenantId);
    await seedEvent({
      end: FUTURE,
      id: zeroEvent,
      templateId: zeroTemplate,
      userId: plainUser,
    });
    await seedOption({ eventId: zeroEvent, price: 0, spots: 10 });
    await seedRun({
      end: PAST(1),
      headcount: 0,
      receipts: [{ status: 'approved', totalAmount: 100 }],
      templateId: zeroTemplate,
    });

    // Actual figures of the target event.
    await seedReceipt({
      eventId: targetEvent,
      status: 'approved',
      totalAmount: 12_000,
      userId: plainUser,
    });
    await seedReceipt({
      eventId: targetEvent,
      status: 'refunded',
      totalAmount: 6000,
      userId: plainUser,
    });
    transitionReceiptId = await seedReceipt({
      eventId: targetEvent,
      status: 'submitted',
      totalAmount: 4000,
      userId: plainUser,
    });
    await seedReceipt({
      eventId: targetEvent,
      status: 'rejected',
      totalAmount: 1500,
      userId: plainUser,
    });
    const paymentId = createId();
    await database.insert(transactions).values({
      amount: 5000,
      currency: 'EUR',
      eventId: targetEvent,
      eventRegistrationId: participantRegistration,
      id: paymentId,
      method: 'stripe',
      status: 'successful',
      stripeAccountId: `acct_${suffix}`,
      targetUserId: participantUser,
      tenantId,
      type: 'registration',
    });
    await database.insert(transactions).values({
      amount: -1200,
      currency: 'EUR',
      eventId: targetEvent,
      eventRegistrationId: participantRegistration,
      manuallyCreated: false,
      method: 'stripe',
      refundOperationKey: `eb:${createId()}`,
      sourceTransactionId: paymentId,
      status: 'successful',
      stripeAccountId: `acct_${suffix}`,
      stripeRefundApplicationFee: false,
      targetUserId: participantUser,
      tenantId,
      type: 'refund',
    });
    await database.insert(transactions).values({
      amount: 900,
      currency: 'EUR',
      eventId: targetEvent,
      eventRegistrationId: participantRegistration,
      method: 'stripe',
      status: 'pending',
      stripeAccountId: `acct_${suffix}`,
      targetUserId: participantUser,
      tenantId,
      type: 'registration',
    });
  });

  afterAll(async () => {
    await database
      .delete(financeReceipts)
      .where(inArray(financeReceipts.tenantId, tenantIds));
    await database
      .delete(financeReceiptUploads)
      .where(inArray(financeReceiptUploads.id, uploadIds));
    await database
      .delete(transactions)
      .where(inArray(transactions.tenantId, tenantIds));
    await database
      .delete(eventRegistrations)
      .where(inArray(eventRegistrations.tenantId, tenantIds));
    await database
      .delete(eventRegistrationOptions)
      .where(inArray(eventRegistrationOptions.eventId, eventIds));
    await database
      .delete(eventInstances)
      .where(inArray(eventInstances.id, eventIds));
    await database
      .delete(eventTemplates)
      .where(inArray(eventTemplates.id, templateIds));
    await database
      .delete(eventTemplateCategories)
      .where(inArray(eventTemplateCategories.id, categoryIds));
    await database.delete(users).where(inArray(users.id, userIds));
    await database.delete(tenants).where(inArray(tenants.id, tenantIds));
    await pool.end();
  });

  it('estimates costs from the newest three completed runs of the template', async () => {
    const budget = await budgetFor(targetEvent);
    // Costs 26 000 / 30 000 / 34 000 for 20 / 30 / 40 people; 60 places (40 + 10 + 5 free + 5 organizer).
    expect(budget.expectedCosts).toEqual({
      amount: 60_000,
      averageCost: 30_000,
      averageHeadcount: 30,
      capacity: 60,
      sampleSize: 3,
      unavailableReason: null,
    });
  });

  it('counts participant places times price as expected income', async () => {
    // 40 × 1000 + 10 × 500; the organizer and free places add nothing.
    const budget = await budgetFor(targetEvent);
    expect(budget.expectedIncome).toBe(45_000);
  });

  it('reports actual income and costs, leaving rejected receipts out', async () => {
    const budget = await budgetFor(targetEvent);
    expect(budget.currency).toBe('EUR');
    expect(budget.actualIncome).toBe(3800);
    expect(budget.actualCosts).toEqual({ awaitingReview: 4000, total: 22_000 });
  });

  it('keeps the total while a receipt moves through review and reimbursement', async () => {
    for (const status of ['approved', 'refunded'] as const) {
      await database
        .update(financeReceipts)
        .set({ status })
        .where(eq(financeReceipts.id, transitionReceiptId));
      const budget = await budgetFor(targetEvent);
      expect(budget.actualCosts).toEqual({ awaitingReview: 0, total: 22_000 });
    }
    await database
      .update(financeReceipts)
      .set({ status: 'rejected' })
      .where(eq(financeReceipts.id, transitionReceiptId));
    const rejected = await budgetFor(targetEvent);
    expect(rejected.actualCosts).toEqual({ awaitingReview: 0, total: 18_000 });
    await database
      .update(financeReceipts)
      .set({ status: 'submitted' })
      .where(eq(financeReceipts.id, transitionReceiptId));
  });

  it('reports no history for an event whose template never ran before', async () => {
    const budget = await budgetFor(emptyEvent);
    expect(budget.expectedCosts).toMatchObject({
      amount: null,
      averageCost: null,
      averageHeadcount: null,
      sampleSize: 0,
      unavailableReason: 'noHistory',
    });
  });

  it('gives no estimate when the earlier runs had no confirmed people', async () => {
    const budget = await budgetFor(zeroEvent);
    expect(budget.expectedCosts).toEqual({
      amount: null,
      averageCost: 100,
      averageHeadcount: 0,
      capacity: 10,
      sampleSize: 1,
      unavailableReason: 'noConfirmedPeople',
    });
  });

  it.each([
    {
      budget: 'success',
      name: 'a confirmed organizer only',
      permissions: [] as readonly Permission[],
      summary: 'RpcForbiddenError',
      user: () => organizerUser,
    },
    {
      budget: 'success',
      name: 'Organize all events only',
      permissions: ['events:organizeAll'] as readonly Permission[],
      summary: 'RpcForbiddenError',
      user: () => plainUser,
    },
    {
      budget: 'RpcForbiddenError',
      name: 'receipt management only',
      permissions: ['finance:manageReceipts'] as readonly Permission[],
      summary: 'RpcForbiddenError',
      user: () => plainUser,
    },
    {
      budget: 'RpcForbiddenError',
      name: 'transaction viewing only',
      permissions: ['finance:viewTransactions'] as readonly Permission[],
      summary: 'RpcForbiddenError',
      user: () => plainUser,
    },
    {
      budget: 'RpcForbiddenError',
      name: 'a pending organizer registration with transaction viewing',
      permissions: ['finance:viewTransactions'] as readonly Permission[],
      summary: 'RpcForbiddenError',
      user: () => pendingOrganizerUser,
    },
    {
      budget: 'RpcForbiddenError',
      name: 'a confirmed participant with transaction viewing',
      permissions: ['finance:viewTransactions'] as readonly Permission[],
      summary: 'RpcForbiddenError',
      user: () => participantUser,
    },
    {
      budget: 'success',
      name: 'receipt management and transaction viewing',
      permissions: [
        'finance:manageReceipts',
        'finance:viewTransactions',
      ] as readonly Permission[],
      summary: 'success',
      user: () => plainUser,
    },
    {
      budget: 'success',
      name: 'Organize all events and transaction viewing',
      permissions: [
        'events:organizeAll',
        'finance:viewTransactions',
      ] as readonly Permission[],
      summary: 'success',
      user: () => plainUser,
    },
    {
      budget: 'success',
      name: 'a confirmed organizer with transaction viewing',
      permissions: ['finance:viewTransactions'] as readonly Permission[],
      summary: 'success',
      user: () => organizerUser,
    },
  ])(
    'decides the money views for $name',
    async ({ budget, permissions, summary, user }) => {
      expect(errorTag(await budgetExit(targetEvent, user(), permissions))).toBe(
        budget,
      );
      expect(
        errorTag(await summaryExit(targetEvent, user(), permissions)),
      ).toBe(summary);
      // The flags the organize page shows follow the same rule.
      const flags = eventMoneyAccess({
        confirmedOrganizerRegistration: user() === organizerUser,
        permissions,
      });
      expect(flags.canViewBudget).toBe(budget === 'success');
      expect(flags.canViewFinanceSummary).toBe(summary === 'success');
    },
  );

  it('does not reveal events of other tenants on either query', async () => {
    const permissions = [
      'events:organizeAll',
      'finance:viewTransactions',
    ] as const;
    expect(
      errorTag(await budgetExit(otherTenantEvent, plainUser, permissions)),
    ).toBe('FinanceResourceNotFoundError');
    expect(
      errorTag(await summaryExit(otherTenantEvent, plainUser, permissions)),
    ).toBe('FinanceResourceNotFoundError');
  });
});
