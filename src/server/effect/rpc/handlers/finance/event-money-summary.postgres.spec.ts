import { afterAll, beforeAll, describe, expect, it } from '@effect/vitest';
import { inArray } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { ConfigProvider, Effect, Layer } from 'effect';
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
import {
  AppRpcs,
  RpcRequestContext,
  RpcRequestContextMiddleware,
  type RpcRequestContextShape,
} from '../../../../../shared/rpc-contracts/app-rpcs';
import { RpcAccess } from '../shared/rpc-access.service';
import { financeHandlers } from './finance.handlers';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for PostgreSQL integration tests');
}

type TestDatabase = NodePgDatabase<typeof relations>;
type TransactionValues = typeof transactions.$inferInsert;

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
const summaryOptions = rpcOptions('finance.transactions.summaryByEvent');
const findManyOptions = rpcOptions('finance.transactions.findMany');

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

describe('event money summary', () => {
  let database: TestDatabase;
  let pool: Pool;
  const suffix = randomUUID().replaceAll('-', '').slice(0, 6);
  const tenantId = `ems-t1-${suffix}`;
  const otherTenantId = `ems-t2-${suffix}`;
  const tenantIds = [tenantId, otherTenantId];
  const userIds: string[] = [];
  const categoryIds: string[] = [];
  const templateIds: string[] = [];
  const eventIds: string[] = [];
  const optionIds: string[] = [];
  const uploadIds: string[] = [];

  // Event A carries every money case; B shares the tenant, C belongs to another tenant.
  const eventA = `ems-a-${suffix}`;
  const eventB = `ems-b-${suffix}`;
  const eventFree = `ems-f-${suffix}`;
  const eventOther = `ems-c-${suffix}`;
  // Ids of every transaction seeded for event A (reimbursement included).
  const eventATransactionIds: string[] = [];
  const reimbursedAloneAmount = 600;
  let expiredTransactionId = '';

  const requestContext = {
    authData: {},
    authenticated: true,
    permissions: ['events:organizeAll', 'finance:viewTransactions'],
    tenant: {
      cancellationDeadlineHoursBeforeStart: 120,
      currency: 'EUR' as const,
      defaultLocation: undefined,
      discountProviders: {
        esnCard: { config: {}, status: 'disabled' as const },
      },
      domain: `${suffix}.money-summary.example`,
      id: tenantId,
      maxActiveRegistrationsPerUser: 0,
      name: `Money summary ${suffix}`,
      receiptSettings: { allowOther: false, receiptCountries: ['NL'] },
      refundFeesOnCancellation: true,
      stripeAccountId: null,
      theme: 'evorto' as const,
      timezone: 'Europe/Berlin',
      transferDeadlineHoursBeforeStart: 0,
    },
    user: {
      auth0Id: `auth0|ems-viewer-${suffix}`,
      communicationEmail: `ems-viewer-${suffix}@example.com`,
      email: `ems-viewer-${suffix}@example.com`,
      firstName: 'Viewer',
      homeTenantId: undefined,
      homeTenantName: undefined,
      iban: undefined,
      id: `ems-viewer-${suffix}`,
      lastName: 'Only',
      paypalEmail: undefined,
      permissions: ['events:organizeAll', 'finance:viewTransactions'],
      roleIds: [],
    },
    userAssigned: true,
  } satisfies RpcRequestContextShape;
  const handlerLayer = Layer.mergeAll(
    RpcAccess.Default,
    Layer.succeed(RpcRequestContext, requestContext),
    databaseServiceLayer,
  );

  const summaryFor = (eventId: string) =>
    Effect.runPromise(
      financeHandlers['finance.transactions.summaryByEvent'](
        { eventId },
        summaryOptions,
      ).pipe(Effect.provide(handlerLayer)),
    );
  const listTransactions = () =>
    Effect.runPromise(
      financeHandlers['finance.transactions.findMany'](
        { limit: 500, offset: 0 },
        findManyOptions,
      ).pipe(Effect.provide(handlerLayer)),
    );

  const seedUser = async (homeTenantId: string, label: string) => {
    const id = `ems-u${userIds.length}-${suffix}`;
    userIds.push(id);
    await database.insert(users).values({
      auth0Id: `auth0|${id}`,
      communicationEmail: `${id}@example.com`,
      email: `${id}@example.com`,
      firstName: 'Money',
      homeTenantId,
      id,
      lastName: label,
    });
    return id;
  };

  const seedEvent = async (
    eventId: string,
    owner: { templateId: string; tenantId: string; userId: string },
  ) => {
    eventIds.push(eventId);
    await database.insert(eventInstances).values({
      creatorId: owner.userId,
      description: 'Money summary event',
      end: new Date('2026-08-01T12:00:00.000Z'),
      icon: { iconColor: 0, iconName: 'circle' },
      id: eventId,
      reviewedAt: new Date(),
      start: new Date('2026-08-01T10:00:00.000Z'),
      status: 'APPROVED',
      templateId: owner.templateId,
      tenantId: owner.tenantId,
      title: `Money summary ${eventId}`,
    });
  };

  const seedOption = async (eventId: string, isPaid: boolean) => {
    const id = createId();
    optionIds.push(id);
    await database.insert(eventRegistrationOptions).values({
      closeRegistrationTime: new Date('2026-07-31T23:00:00Z'),
      eventId,
      id,
      isPaid,
      openRegistrationTime: new Date('2026-07-01T00:00:00Z'),
      organizingRegistration: false,
      price: isPaid ? 1000 : 0,
      registrationMode: 'fcfs',
      spots: 50,
      title: isPaid ? 'Paid admission' : 'Free admission',
    });
    return id;
  };

  const seedRegistration = async (input: {
    eventId: string;
    optionId: string;
    status: 'CANCELLED' | 'CONFIRMED' | 'PENDING';
    tenantId: string;
    userId: string;
  }) => {
    const id = createId();
    await database.insert(eventRegistrations).values({
      basePriceAtRegistration: 1000,
      discountAmount: 0,
      eventId: input.eventId,
      id,
      registrationOptionId: input.optionId,
      status: input.status,
      tenantId: input.tenantId,
      userId: input.userId,
    });
    return id;
  };

  const seedTransaction = async (values: TransactionValues) => {
    const id = values.id ?? createId();
    await database.insert(transactions).values({ ...values, id });
    if (values.eventId === eventA) eventATransactionIds.push(id);
    return id;
  };

  const seedReceipt = async (input: {
    eventId: string;
    refundTransactionId?: string;
    status: 'approved' | 'refunded' | 'rejected' | 'submitted';
    totalAmount: number;
    userId: string;
  }) => {
    const uploadId = createId();
    uploadIds.push(uploadId);
    await database.insert(financeReceiptUploads).values({
      consumedAt: new Date('2026-07-31T00:00:00.000Z'),
      eventId: input.eventId,
      fileName: 'receipt.png',
      id: uploadId,
      mimeType: 'image/png',
      sizeBytes: 7,
      status: 'consumed',
      storageKey: `ems/${suffix}/${uploadId}`,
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
      purchaseCountry: 'NL',
      receiptDate: '2026-07-31',
      refundTransactionId: input.refundTransactionId,
      status: input.status,
      submittedByUserId: input.userId,
      taxAmount: 0,
      tenantId,
      totalAmount: input.totalAmount,
    });
  };

  const stripePayment = (
    eventId: string,
    registrationId: string,
    userId: string,
    values: Partial<TransactionValues> &
      Pick<TransactionValues, 'amount' | 'type'>,
  ) =>
    ({
      currency: 'EUR',
      eventId,
      eventRegistrationId: registrationId,
      method: 'stripe',
      status: 'successful',
      stripeAccountId: `acct_${suffix}`,
      targetUserId: userId,
      tenantId,
      ...values,
    }) satisfies TransactionValues;

  const stripeRefund = (
    payment: { eventId: string; registrationId: string; sourceId: string },
    amount: number,
    values: Partial<TransactionValues>,
  ) =>
    ({
      amount: -amount,
      currency: 'EUR',
      eventId: payment.eventId,
      eventRegistrationId: payment.registrationId,
      manuallyCreated: false,
      method: 'stripe',
      refundOperationKey: `ems:${createId()}`,
      sourceTransactionId: payment.sourceId,
      status: 'successful',
      stripeAccountId: `acct_${suffix}`,
      stripeRefundApplicationFee: true,
      tenantId,
      type: 'refund',
      ...values,
    }) satisfies TransactionValues;

  beforeAll(async () => {
    pool = new Pool(createNodePgPoolConfig({ databaseUrl }));
    database = drizzle({ client: pool, relations });

    for (const id of tenantIds) {
      await database.insert(tenants).values({
        currency: 'EUR',
        domain: `${id}.money-summary.example`,
        id,
        name: `Money summary ${id}`,
      });
    }
    const owner = await seedUser(tenantId, 'owner');
    const otherOwner = await seedUser(otherTenantId, 'other');
    const scopes: { owner: string; templateId: string; tenantId: string }[] =
      [];
    for (const [scopeTenantId, scopeOwner] of [
      [tenantId, owner],
      [otherTenantId, otherOwner],
    ] as const) {
      const categoryId = createId();
      const templateId = createId();
      categoryIds.push(categoryId);
      templateIds.push(templateId);
      await database.insert(eventTemplateCategories).values({
        icon: { iconColor: 0, iconName: 'circle' },
        id: categoryId,
        tenantId: scopeTenantId,
        title: 'Money summary category',
      });
      await database.insert(eventTemplates).values({
        categoryId,
        description: 'Money summary template',
        icon: { iconColor: 0, iconName: 'circle' },
        id: templateId,
        tenantId: scopeTenantId,
        title: 'Money summary template',
      });
      scopes.push({
        owner: scopeOwner,
        templateId,
        tenantId: scopeTenantId,
      });
    }
    const [scope, otherScope] = scopes;
    if (!scope || !otherScope) throw new Error('Missing seed scope');
    await seedEvent(eventA, {
      templateId: scope.templateId,
      tenantId,
      userId: owner,
    });
    await seedEvent(eventB, {
      templateId: scope.templateId,
      tenantId,
      userId: owner,
    });
    await seedEvent(eventFree, {
      templateId: scope.templateId,
      tenantId,
      userId: owner,
    });
    await seedEvent(eventOther, {
      templateId: otherScope.templateId,
      tenantId: otherTenantId,
      userId: otherOwner,
    });
    const optionA = await seedOption(eventA, true);
    const freeOptionA = await seedOption(eventA, false);
    const optionB = await seedOption(eventB, true);
    const optionFree = await seedOption(eventFree, false);
    const optionOther = await seedOption(eventOther, true);

    const registerPaid = async (label: string, eventId = eventA) => {
      const userId = await seedUser(tenantId, label);
      const registrationId = await seedRegistration({
        eventId,
        optionId: eventId === eventA ? optionA : optionB,
        status:
          label === 'cancelled' || label === 'expired'
            ? 'CANCELLED'
            : 'CONFIRMED',
        tenantId,
        userId,
      });
      return { registrationId, userId };
    };

    // Paid registration with an add-on payment, both with fees.
    const paid = await registerPaid('paid');
    await seedTransaction(
      stripePayment(eventA, paid.registrationId, paid.userId, {
        amount: 2000,
        appFee: 60,
        stripeFee: 70,
        type: 'registration',
      }),
    );
    await seedTransaction(
      stripePayment(eventA, paid.registrationId, paid.userId, {
        amount: 500,
        appFee: 15,
        stripeFee: 20,
        type: 'addon',
      }),
    );

    // Ticket transfer: the source payment is refunded in full with its
    // application fee, the recipient pays on the same registration.
    const transfer = await registerPaid('transfer');
    const transferSourceId = await seedTransaction(
      stripePayment(eventA, transfer.registrationId, transfer.userId, {
        amount: 1200,
        appFee: 36,
        stripeFee: 40,
        type: 'registration',
      }),
    );
    await seedTransaction(
      stripeRefund(
        {
          eventId: eventA,
          registrationId: transfer.registrationId,
          sourceId: transferSourceId,
        },
        1200,
        { stripeRefundApplicationFee: true, targetUserId: transfer.userId },
      ),
    );
    await seedTransaction(
      stripePayment(eventA, transfer.registrationId, transfer.userId, {
        amount: 1500,
        appFee: 45,
        stripeFee: 50,
        type: 'registration',
      }),
    );

    // Cancelled registration, partly refunded; the fee was not returned.
    const cancelled = await registerPaid('cancelled');
    const cancelledSourceId = await seedTransaction(
      stripePayment(eventA, cancelled.registrationId, cancelled.userId, {
        amount: 1000,
        appFee: 30,
        stripeFee: 35,
        type: 'registration',
      }),
    );
    await seedTransaction(
      stripeRefund(
        {
          eventId: eventA,
          registrationId: cancelled.registrationId,
          sourceId: cancelledSourceId,
        },
        700,
        { stripeRefundApplicationFee: false, targetUserId: cancelled.userId },
      ),
    );

    // A refund that is still pending.
    const pendingRefund = await registerPaid('pendingrefund');
    const pendingRefundSourceId = await seedTransaction(
      stripePayment(
        eventA,
        pendingRefund.registrationId,
        pendingRefund.userId,
        { amount: 800, appFee: 24, stripeFee: 28, type: 'registration' },
      ),
    );
    await seedTransaction(
      stripeRefund(
        {
          eventId: eventA,
          registrationId: pendingRefund.registrationId,
          sourceId: pendingRefundSourceId,
        },
        800,
        {
          status: 'pending',
          stripeRefundStatus: 'pending',
          targetUserId: pendingRefund.userId,
        },
      ),
    );

    // Completed payment whose Stripe fee is not recorded yet.
    const missingFee = await registerPaid('missingfee');
    await seedTransaction(
      stripePayment(eventA, missingFee.registrationId, missingFee.userId, {
        amount: 600,
        appFee: 18,
        stripeFee: null,
        type: 'registration',
      }),
    );

    // Open checkout.
    const openCheckoutUser = await seedUser(tenantId, 'checkout');
    const openCheckoutRegistration = await seedRegistration({
      eventId: eventA,
      optionId: optionA,
      status: 'PENDING',
      tenantId,
      userId: openCheckoutUser,
    });
    await seedTransaction(
      stripePayment(eventA, openCheckoutRegistration, openCheckoutUser, {
        amount: 900,
        appFee: 27,
        status: 'pending',
        type: 'registration',
      }),
    );

    // Expired checkout.
    const expired = await registerPaid('expired');
    expiredTransactionId = await seedTransaction(
      stripePayment(eventA, expired.registrationId, expired.userId, {
        amount: 700,
        appFee: 21,
        status: 'cancelled',
        type: 'registration',
      }),
    );

    // Free registration: no transaction at all.
    await seedRegistration({
      eventId: eventA,
      optionId: freeOptionA,
      status: 'CONFIRMED',
      tenantId,
      userId: await seedUser(tenantId, 'free'),
    });

    // Receipts: open ones, a rejected one, one reimbursed alone and one
    // reimbursed together with a receipt of event B.
    const reimbursement = (values: Partial<TransactionValues>) =>
      ({
        currency: 'EUR',
        manuallyCreated: true,
        method: 'transfer',
        status: 'successful',
        targetUserId: owner,
        tenantId,
        type: 'refund',
        ...values,
      }) satisfies Partial<TransactionValues>;
    const aloneTransactionId = await seedTransaction({
      amount: -reimbursedAloneAmount,
      eventId: eventA,
      ...reimbursement({}),
    });
    const sharedTransactionId = await seedTransaction({
      amount: -600,
      eventId: null,
      ...reimbursement({}),
    });
    await seedReceipt({
      eventId: eventA,
      status: 'submitted',
      totalAmount: 300,
      userId: owner,
    });
    await seedReceipt({
      eventId: eventA,
      status: 'approved',
      totalAmount: 400,
      userId: owner,
    });
    await seedReceipt({
      eventId: eventA,
      status: 'rejected',
      totalAmount: 500,
      userId: owner,
    });
    await seedReceipt({
      eventId: eventA,
      refundTransactionId: aloneTransactionId,
      status: 'refunded',
      totalAmount: reimbursedAloneAmount,
      userId: owner,
    });
    await seedReceipt({
      eventId: eventA,
      refundTransactionId: sharedTransactionId,
      status: 'refunded',
      totalAmount: 250,
      userId: owner,
    });
    await seedReceipt({
      eventId: eventB,
      refundTransactionId: sharedTransactionId,
      status: 'refunded',
      totalAmount: 350,
      userId: owner,
    });

    // Event B and the other tenant must never leak into event A.
    const registrationB = await registerPaid('eventb', eventB);
    await seedTransaction(
      stripePayment(
        eventB,
        registrationB.registrationId,
        registrationB.userId,
        {
          amount: 5000,
          appFee: 150,
          stripeFee: 160,
          type: 'registration',
        },
      ),
    );
    const otherUser = await seedUser(otherTenantId, 'othertenant');
    const otherRegistration = await seedRegistration({
      eventId: eventOther,
      optionId: optionOther,
      status: 'CONFIRMED',
      tenantId: otherTenantId,
      userId: otherUser,
    });
    await database.insert(transactions).values({
      amount: 7000,
      appFee: 210,
      currency: 'EUR',
      eventId: eventOther,
      eventRegistrationId: otherRegistration,
      method: 'stripe',
      status: 'successful',
      stripeAccountId: `acct_other_${suffix}`,
      stripeFee: 220,
      targetUserId: otherUser,
      tenantId: otherTenantId,
      type: 'registration',
    });

    // Event with a free registration only.
    await seedRegistration({
      eventId: eventFree,
      optionId: optionFree,
      status: 'CONFIRMED',
      tenantId,
      userId: await seedUser(tenantId, 'freeonly'),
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
      .where(inArray(eventRegistrationOptions.id, optionIds));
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

  it('summarizes every kind of money movement of the event', async () => {
    expect(await summaryFor(eventA)).toEqual({
      applicationFees: { charged: 228, returned: 36 },
      collected: { amount: 7600, count: 7 },
      currency: 'EUR',
      netAmount: 5265,
      paymentsWithPendingFees: 1,
      pendingPayments: { amount: 900, count: 1 },
      pendingRefunds: { amount: 800, count: 1 },
      receipts: {
        approved: { amount: 400, count: 1 },
        reimbursed: { amount: 850, count: 2 },
        submitted: { amount: 300, count: 1 },
      },
      refunds: { amount: 1900, count: 2 },
      stripeFees: 243,
    });
  });

  it('agrees with the rows the transaction list shows', async () => {
    const summary = await summaryFor(eventA);
    const list = await listTransactions();
    const rows = list.data.filter((row) =>
      eventATransactionIds.includes(row.id),
    );
    const successful = rows.filter((row) => row.status === 'successful');
    const pending = rows.filter((row) => row.status === 'pending');
    const sum = (values: readonly (null | number)[]) =>
      values.reduce<number>((total, value) => total + (value ?? 0), 0);

    // The list is signed: refunds and reimbursements are negative.
    expect(sum(successful.map((row) => row.amount))).toBe(
      summary.collected.amount - summary.refunds.amount - reimbursedAloneAmount,
    );
    expect(sum(pending.map((row) => row.amount))).toBe(
      summary.pendingPayments.amount - summary.pendingRefunds.amount,
    );
    expect(sum(successful.map((row) => row.stripeFee))).toBe(
      summary.stripeFees,
    );
    expect(sum(successful.map((row) => row.appFee))).toBe(
      summary.applicationFees.charged,
    );
    // The list leaves out the expired checkout, which the summary ignores too.
    expect(rows.map((row) => row.id)).not.toContain(expiredTransactionId);
    expect(rows).toHaveLength(eventATransactionIds.length - 1);
  });

  it('reports zeros for an event with only a free registration', async () => {
    expect(await summaryFor(eventFree)).toEqual({
      applicationFees: { charged: 0, returned: 0 },
      collected: { amount: 0, count: 0 },
      currency: 'EUR',
      netAmount: 0,
      paymentsWithPendingFees: 0,
      pendingPayments: { amount: 0, count: 0 },
      pendingRefunds: { amount: 0, count: 0 },
      receipts: {
        approved: { amount: 0, count: 0 },
        reimbursed: { amount: 0, count: 0 },
        submitted: { amount: 0, count: 0 },
      },
      refunds: { amount: 0, count: 0 },
      stripeFees: 0,
    });
  });

  it('does not reveal events of other tenants', async () => {
    const error = await Effect.runPromise(
      financeHandlers['finance.transactions.summaryByEvent'](
        { eventId: eventOther },
        summaryOptions,
      ).pipe(Effect.flip, Effect.provide(handlerLayer)),
    );
    expect(error).toMatchObject({
      _tag: 'FinanceResourceNotFoundError',
      id: eventOther,
      resource: 'event',
    });
  });
});
