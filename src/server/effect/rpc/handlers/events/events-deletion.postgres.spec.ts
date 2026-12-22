import { createId } from '@db/create-id';
import { databaseLayer } from '@db/database.layer';
import { createNodePgPoolConfig } from '@db/pg-connection-config';
import { relations } from '@db/relations';
import {
  addonToEventRegistrationOptions,
  emailOutbox,
  eventAddons,
  eventInstances,
  eventRegistrationAddonPurchaseLots,
  eventRegistrationAddonPurchases,
  eventRegistrationOptionDiscounts,
  eventRegistrationOptions,
  eventRegistrationQuestions,
  eventRegistrations,
  eventTemplateCategories,
  eventTemplates,
  financeReceipts,
  financeReceiptUploads,
  registrationAcquisitionComponents,
  registrationAcquisitionPayments,
  registrationAcquisitions,
  tenants,
  transactions,
  users,
  usersToTenants,
} from '@db/schema';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
} from '@effect/vitest';
import { eq } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { ConfigProvider, Effect, Layer } from 'effect';
import * as Headers from 'effect/http/Headers';
import { Rpc, RpcMessage } from 'effect/rpc';
import { Pool, type PoolClient } from 'pg';
import Stripe from 'stripe';

import { type Permission } from '../../../../../shared/permissions/permissions';
import {
  RpcRequestContext,
  RpcRequestContextMiddleware,
  type RpcRequestContextShape,
} from '../../../../../shared/rpc-contracts/app-rpcs';
import { EventsDelete } from '../../../../../shared/rpc-contracts/app-rpcs/events.rpcs';
import { StripeClient } from '../../../../stripe-client';
import { RpcAccess } from '../shared/rpc-access.service';
import { EventRegistrationService } from './event-registration.service';
import { eventDeletionHandlers } from './events-deletion.handlers';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for PostgreSQL integration tests');
}

interface Fixture {
  addonId: string;
  categoryId: string;
  creatorId: string;
  eventId: string;
  memberId: string;
  optionId: string;
  questionId: string;
  templateId: string;
  tenantId: string;
}

type TestDatabase = NodePgDatabase<typeof relations>;

const messages = {
  receipt:
    "This event can't be deleted because receipts were submitted for it.",
  registrations:
    "This event can't be deleted because people have signed up for it. Cancelled sign-ups count too.",
  storedUpload:
    "This event can't be deleted yet because an unused receipt upload is still stored for it. It is removed automatically; try again later.",
  transactions:
    "This event can't be deleted because payments are recorded for it.",
  upload:
    "This event can't be deleted because a receipt is still being uploaded for it. Try again later.",
} as const;

const configLayer = ConfigProvider.layer(
  ConfigProvider.fromEnv({
    env: Object.fromEntries([
      ['BASE_URL', 'https://deletion.example'],
      ['CLIENT_ID', 'client-id'],
      ['CLIENT_SECRET', 'client-secret'],
      ['DATABASE_TLS_REQUIRED', 'false'],
      ['DATABASE_URL', databaseUrl],
      ['ISSUER_BASE_URL', 'https://issuer.example'],
      ['SECRET', 'test-secret'],
    ]),
  }),
);

const serviceLayer = Layer.mergeAll(
  configLayer,
  databaseLayer.pipe(Layer.provide(configLayer)),
  Layer.succeed(StripeClient, new Stripe('sk_test_event_deletion')),
);

const insertFixture = async (
  database: TestDatabase,
  status: 'APPROVED' | 'DRAFT',
): Promise<Fixture> => {
  const fixture = {
    addonId: createId(),
    categoryId: createId(),
    creatorId: createId(),
    eventId: createId(),
    memberId: createId(),
    optionId: createId(),
    questionId: createId(),
    templateId: createId(),
    tenantId: createId(),
  } satisfies Fixture;
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;

  await database.insert(tenants).values({
    domain: `${fixture.tenantId}.deletion.example`,
    id: fixture.tenantId,
    name: 'Event deletion',
  });
  for (const [userId, firstName] of [
    [fixture.creatorId, 'Creator'],
    [fixture.memberId, 'Member'],
  ] as const) {
    await database.insert(users).values({
      auth0Id: `auth0|${userId}`,
      communicationEmail: `${userId}.contact@example.com`,
      email: `${userId}.login@example.com`,
      firstName,
      id: userId,
      lastName: 'Tester',
    });
    await database
      .insert(usersToTenants)
      .values({ tenantId: fixture.tenantId, userId });
  }
  await database.insert(eventTemplateCategories).values({
    icon: { iconColor: 0, iconName: 'circle' },
    id: fixture.categoryId,
    tenantId: fixture.tenantId,
    title: 'Deletion tests',
  });
  await database.insert(eventTemplates).values({
    categoryId: fixture.categoryId,
    description: 'Deletion fixture template',
    icon: { iconColor: 0, iconName: 'circle' },
    id: fixture.templateId,
    tenantId: fixture.tenantId,
    title: 'Deletion fixture template',
  });
  await database.insert(eventInstances).values({
    creatorId: fixture.creatorId,
    description: 'Deletion fixture event',
    end: new Date(now + 8 * day),
    icon: { iconColor: 0, iconName: 'circle' },
    id: fixture.eventId,
    ...(status === 'APPROVED' && {
      reviewedAt: new Date(now),
      reviewedBy: fixture.creatorId,
    }),
    start: new Date(now + 7 * day),
    status,
    templateId: fixture.templateId,
    tenantId: fixture.tenantId,
    title: 'Deletion fixture event',
  });
  await database.insert(eventRegistrationOptions).values({
    closeRegistrationTime: new Date(now + 6 * day),
    eventId: fixture.eventId,
    id: fixture.optionId,
    isPaid: false,
    openRegistrationTime: new Date(now - day),
    organizingRegistration: false,
    price: 0,
    registrationMode: 'fcfs',
    spots: 10,
    title: 'Participant',
  });
  await database.insert(eventRegistrationQuestions).values({
    eventId: fixture.eventId,
    id: fixture.questionId,
    registrationOptionId: fixture.optionId,
    required: false,
    title: 'Dietary needs',
  });
  await database.insert(eventRegistrationOptionDiscounts).values({
    discountedPrice: 0,
    discountType: 'esnCard',
    eventId: fixture.eventId,
    registrationOptionId: fixture.optionId,
  });
  await database.insert(eventAddons).values({
    allowMultiple: false,
    allowPurchaseBeforeEvent: false,
    allowPurchaseDuringEvent: false,
    allowPurchaseDuringRegistration: true,
    eventId: fixture.eventId,
    id: fixture.addonId,
    isPaid: false,
    maxQuantityPerUser: 1,
    price: 0,
    title: 'T-shirt',
    totalAvailableQuantity: 5,
  });
  await database.insert(addonToEventRegistrationOptions).values({
    addonId: fixture.addonId,
    eventId: fixture.eventId,
    includedQuantity: 1,
    optionalPurchaseQuantity: 0,
    registrationOptionId: fixture.optionId,
  });
  return fixture;
};

const cleanFixture = async (database: TestDatabase, fixture: Fixture) => {
  const { tenantId } = fixture;
  await database.delete(emailOutbox).where(eq(emailOutbox.tenantId, tenantId));
  await database
    .delete(registrationAcquisitionComponents)
    .where(eq(registrationAcquisitionComponents.tenantId, tenantId));
  await database
    .delete(registrationAcquisitionPayments)
    .where(eq(registrationAcquisitionPayments.tenantId, tenantId));
  await database
    .delete(registrationAcquisitions)
    .where(eq(registrationAcquisitions.tenantId, tenantId));
  await database
    .delete(financeReceipts)
    .where(eq(financeReceipts.tenantId, tenantId));
  await database
    .delete(financeReceiptUploads)
    .where(eq(financeReceiptUploads.tenantId, tenantId));
  await database
    .delete(transactions)
    .where(eq(transactions.tenantId, tenantId));
  await database
    .delete(eventRegistrationAddonPurchaseLots)
    .where(eq(eventRegistrationAddonPurchaseLots.tenantId, tenantId));
  await database
    .delete(eventRegistrationAddonPurchases)
    .where(eq(eventRegistrationAddonPurchases.tenantId, tenantId));
  await database
    .delete(eventRegistrations)
    .where(eq(eventRegistrations.tenantId, tenantId));
  await database
    .delete(eventRegistrationOptions)
    .where(eq(eventRegistrationOptions.eventId, fixture.eventId));
  await database
    .delete(eventAddons)
    .where(eq(eventAddons.eventId, fixture.eventId));
  await database
    .delete(eventInstances)
    .where(eq(eventInstances.tenantId, tenantId));
  await database
    .delete(eventTemplates)
    .where(eq(eventTemplates.tenantId, tenantId));
  await database
    .delete(eventTemplateCategories)
    .where(eq(eventTemplateCategories.tenantId, tenantId));
  await database
    .delete(usersToTenants)
    .where(eq(usersToTenants.tenantId, tenantId));
  await database.delete(users).where(eq(users.id, fixture.creatorId));
  await database.delete(users).where(eq(users.id, fixture.memberId));
  await database.delete(tenants).where(eq(tenants.id, tenantId));
};

const requestContext = (
  fixture: Fixture,
  userId: string,
  permissions: readonly Permission[],
) =>
  ({
    authData: {},
    authenticated: true,
    permissions,
    tenant: {
      cancellationDeadlineHoursBeforeStart: 120,
      currency: 'EUR',
      defaultLocation: undefined,
      discountProviders: { esnCard: { config: {}, status: 'disabled' } },
      domain: `${fixture.tenantId}.deletion.example`,
      id: fixture.tenantId,
      maxActiveRegistrationsPerUser: 0,
      name: 'Event deletion',
      receiptSettings: { allowOther: false, receiptCountries: ['DE'] },
      refundFeesOnCancellation: true,
      stripeAccountId: null,
      theme: 'evorto',
      timezone: 'Europe/Berlin',
      transferDeadlineHoursBeforeStart: 0,
    },
    user: {
      auth0Id: `auth0|${userId}`,
      communicationEmail: `${userId}.contact@example.com`,
      email: `${userId}.login@example.com`,
      firstName: 'Tester',
      homeTenantId: undefined,
      homeTenantName: undefined,
      iban: undefined,
      id: userId,
      lastName: 'Tester',
      paypalEmail: undefined,
      permissions,
      roleIds: [],
    },
    userAssigned: true,
  }) satisfies RpcRequestContextShape;

const deleteEvent = (context: RpcRequestContextShape, eventId: string) =>
  Effect.runPromise(
    eventDeletionHandlers['events.delete'](
      { eventId },
      {
        client: new Rpc.ServerClient(1),
        headers: Headers.empty,
        requestId: RpcMessage.RequestId(1),
        rpc: EventsDelete.middleware(RpcRequestContextMiddleware),
      },
    ).pipe(
      Effect.match({
        onFailure: (error) => ({ error, status: 'failure' as const }),
        onSuccess: () => ({ status: 'success' as const }),
      }),
      Effect.provide(
        Layer.mergeAll(
          serviceLayer,
          RpcAccess.Default,
          Layer.succeed(RpcRequestContext, context),
        ),
      ),
    ),
  );

const signUp = (fixture: Fixture) =>
  Effect.runPromise(
    EventRegistrationService.registerForEvent({
      addOns: [],
      eventId: fixture.eventId,
      guestCount: 0,
      registrationOptionId: fixture.optionId,
      tenant: {
        currency: 'EUR',
        domain: `${fixture.tenantId}.deletion.example`,
        emailSenderEmail: undefined,
        emailSenderName: undefined,
        id: fixture.tenantId,
        maxActiveRegistrationsPerUser: 0,
        name: 'Event deletion',
        stripeAccountId: undefined,
      },
      user: {
        communicationEmail: `${fixture.memberId}.contact@example.com`,
        email: `${fixture.memberId}.login@example.com`,
        id: fixture.memberId,
        roleIds: [],
      },
    }).pipe(
      Effect.match({
        onFailure: (error) => ({ error, status: 'failure' as const }),
        onSuccess: () => ({ status: 'success' as const }),
      }),
      Effect.provide(EventRegistrationService.Default),
      Effect.provide(serviceLayer),
    ),
  );

const insertRegistration = (
  database: TestDatabase,
  fixture: Fixture,
  status: 'CANCELLED' | 'CONFIRMED',
) =>
  database.insert(eventRegistrations).values({
    basePriceAtRegistration: 0,
    discountAmount: 0,
    eventId: fixture.eventId,
    registrationOptionId: fixture.optionId,
    status,
    tenantId: fixture.tenantId,
    userId: fixture.memberId,
  });

const insertTransaction = (database: TestDatabase, fixture: Fixture) =>
  database.insert(transactions).values({
    amount: 500,
    currency: 'EUR',
    eventId: fixture.eventId,
    method: 'cash',
    status: 'successful',
    tenantId: fixture.tenantId,
    type: 'other',
  });

const insertReceiptUpload = async (
  database: TestDatabase,
  fixture: Fixture,
  status: 'consumed' | 'pending' | 'rejected',
) => {
  const uploadId = createId();
  await database.insert(financeReceiptUploads).values({
    eventId: fixture.eventId,
    fileName: 'receipt.pdf',
    id: uploadId,
    mimeType: 'application/pdf',
    sizeBytes: 1024,
    status,
    storageKey: `receipts/${uploadId}`,
    tenantId: fixture.tenantId,
    uploadedByUserId: fixture.memberId,
  });
  return uploadId;
};

const insertReceipt = async (database: TestDatabase, fixture: Fixture) => {
  const uploadId = await insertReceiptUpload(database, fixture, 'consumed');
  await database.insert(financeReceipts).values({
    alcoholAmount: 0,
    attachmentFileName: 'receipt.pdf',
    attachmentUploadId: uploadId,
    currency: 'EUR',
    depositAmount: 0,
    eventId: fixture.eventId,
    hasAlcohol: false,
    hasDeposit: false,
    purchaseCountry: 'DE',
    receiptDate: '2026-01-01',
    submittedByUserId: fixture.memberId,
    taxAmount: 0,
    tenantId: fixture.tenantId,
    totalAmount: 1000,
  });
};

const readEventState = async (database: TestDatabase, fixture: Fixture) => ({
  addons: await database.query.eventAddons.findMany({
    where: { eventId: fixture.eventId },
  }),
  discounts: await database.query.eventRegistrationOptionDiscounts.findMany({
    where: { eventId: fixture.eventId },
  }),
  event: await database.query.eventInstances.findFirst({
    where: { id: fixture.eventId },
  }),
  mappings: await database.query.addonToEventRegistrationOptions.findMany({
    where: { eventId: fixture.eventId },
  }),
  options: await database.query.eventRegistrationOptions.findMany({
    where: { eventId: fixture.eventId },
  }),
  questions: await database.query.eventRegistrationQuestions.findMany({
    where: { eventId: fixture.eventId },
  }),
  registrations: await database.query.eventRegistrations.findMany({
    where: { eventId: fixture.eventId },
  }),
});

const waitFor = async (
  predicate: () => Promise<boolean>,
  message: string,
  timeoutMs = 10_000,
) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(message);
};

/** Waits until a statement containing the fragment is waiting for a lock. */
const waitForBlockedStatement = (pool: Pool, fragment: string) =>
  waitFor(async () => {
    const blocked = await pool.query<{ count: string }>(
      `
        SELECT count(*)::text AS count
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock'
          AND query ILIKE $1
      `,
      [`%${fragment}%`],
    );
    return Number(blocked.rows[0]?.count ?? 0) >= 1;
  }, `Timed out waiting for a blocked statement containing ${fragment}`);

const holdLock = async (
  pool: Pool,
  statement: string,
  parameters: string[],
) => {
  const client: PoolClient = await pool.connect();
  let open = false;
  try {
    await client.query('BEGIN');
    open = true;
    await client.query(statement, parameters);
  } catch (error) {
    if (open) await client.query('ROLLBACK');
    client.release();
    throw error;
  }
  return {
    release: async () => {
      try {
        await client.query('COMMIT');
      } finally {
        client.release();
      }
    },
  };
};

describe('event deletion against PostgreSQL', () => {
  let database: TestDatabase;
  let pool: Pool;
  const fixtures: Fixture[] = [];

  const newFixture = async (status: 'APPROVED' | 'DRAFT' = 'APPROVED') => {
    const fixture = await insertFixture(database, status);
    fixtures.push(fixture);
    return fixture;
  };

  beforeAll(() => {
    pool = new Pool(createNodePgPoolConfig({ databaseUrl }));
    database = drizzle({ client: pool, relations });
  });

  afterEach(async () => {
    for (const fixture of fixtures.toReversed()) {
      await cleanFixture(database, fixture);
    }
    fixtures.length = 0;
  });

  afterAll(async () => {
    await pool.end();
  });

  it.each(['DRAFT', 'APPROVED'] as const)(
    'deletes an unused %s event together with its setup',
    async (status) => {
      const fixture = await newFixture(status);
      const before = await readEventState(database, fixture);
      expect(before.options).toHaveLength(1);
      expect(before.questions).toHaveLength(1);
      expect(before.discounts).toHaveLength(1);
      expect(before.addons).toHaveLength(1);
      expect(before.mappings).toHaveLength(1);

      const outcome = await deleteEvent(
        requestContext(fixture, fixture.creatorId, ['events:editAll']),
        fixture.eventId,
      );

      expect(outcome).toEqual({ status: 'success' });
      const after = await readEventState(database, fixture);
      expect(after.event).toBeUndefined();
      expect(after.options).toEqual([]);
      expect(after.questions).toEqual([]);
      expect(after.discounts).toEqual([]);
      expect(after.addons).toEqual([]);
      expect(after.mappings).toEqual([]);
      // The template the event came from is not touched.
      expect(
        await database.query.eventTemplates.findFirst({
          where: { id: fixture.templateId },
        }),
      ).toBeDefined();
    },
    30_000,
  );

  it('lets the creator delete their own draft but not their approved event', async () => {
    const draft = await newFixture('DRAFT');
    const approved = await newFixture('APPROVED');

    expect(
      await deleteEvent(
        requestContext(draft, draft.creatorId, []),
        draft.eventId,
      ),
    ).toEqual({ status: 'success' });
    expect(
      await deleteEvent(
        requestContext(approved, approved.creatorId, []),
        approved.eventId,
      ),
    ).toMatchObject({
      error: { _tag: 'RpcForbiddenError' },
      status: 'failure',
    });

    const draftState = await readEventState(database, draft);
    const approvedState = await readEventState(database, approved);
    expect(draftState.event).toBeUndefined();
    expect(approvedState.event).toBeDefined();
  }, 30_000);

  it('refuses a member who is not the creator, without revealing usage', async () => {
    const fixture = await newFixture('DRAFT');
    await insertRegistration(database, fixture, 'CONFIRMED');

    const outcome = await deleteEvent(
      requestContext(fixture, fixture.memberId, ['events:create']),
      fixture.eventId,
    );

    expect(outcome).toMatchObject({
      error: {
        _tag: 'RpcForbiddenError',
        message: 'You do not have permission to delete this event.',
      },
      status: 'failure',
    });
    const state = await readEventState(database, fixture);
    expect(state.event).toBeDefined();
  }, 30_000);

  const guards = [
    {
      block: (database: TestDatabase, fixture: Fixture) =>
        insertRegistration(database, fixture, 'CONFIRMED'),
      message: messages.registrations,
      name: 'a confirmed sign-up',
    },
    {
      block: (database: TestDatabase, fixture: Fixture) =>
        insertRegistration(database, fixture, 'CANCELLED'),
      message: messages.registrations,
      name: 'a cancelled sign-up',
    },
    {
      block: (database: TestDatabase, fixture: Fixture) =>
        insertTransaction(database, fixture),
      message: messages.transactions,
      name: 'a payment without a sign-up',
    },
    {
      block: (database: TestDatabase, fixture: Fixture) =>
        insertReceipt(database, fixture),
      message: messages.receipt,
      name: 'a submitted receipt',
    },
    {
      block: (database: TestDatabase, fixture: Fixture) =>
        insertReceiptUpload(database, fixture, 'pending'),
      message: messages.upload,
      name: 'a pending receipt upload',
    },
    {
      block: (database: TestDatabase, fixture: Fixture) =>
        insertReceiptUpload(database, fixture, 'rejected'),
      message: messages.storedUpload,
      name: 'a rejected receipt upload',
    },
  ] as const;

  it.each(guards)(
    'refuses to delete an event with $name and leaves everything untouched',
    async ({ block, message }) => {
      const fixture = await newFixture('APPROVED');
      await block(database, fixture);
      const before = await readEventState(database, fixture);

      const outcome = await deleteEvent(
        requestContext(fixture, fixture.creatorId, ['events:editAll']),
        fixture.eventId,
      );

      expect(outcome).toMatchObject({
        error: { _tag: 'EventConflictError', message },
        status: 'failure',
      });
      expect(await readEventState(database, fixture)).toEqual(before);
      expect(before.event).toBeDefined();
      expect(before.options).toHaveLength(1);
      expect(before.addons).toHaveLength(1);
      // The blocking row survives.
      const blockingRows = [
        ...(await database.query.eventRegistrations.findMany({
          where: { eventId: fixture.eventId },
        })),
        ...(await database.query.transactions.findMany({
          where: { eventId: fixture.eventId },
        })),
        ...(await database.query.financeReceiptUploads.findMany({
          where: { eventId: fixture.eventId },
        })),
      ];
      expect(blockingRows.length).toBeGreaterThan(0);
    },
    30_000,
  );

  it('reports an event of another organization as not found and keeps it', async () => {
    const own = await newFixture('DRAFT');
    const other = await newFixture('DRAFT');

    const outcome = await deleteEvent(
      requestContext(own, own.creatorId, ['events:editAll']),
      other.eventId,
    );

    expect(outcome).toMatchObject({
      error: { _tag: 'EventNotFoundError' },
      status: 'failure',
    });
    expect(await readEventState(database, other)).toMatchObject({
      event: expect.objectContaining({ id: other.eventId }),
      options: [expect.anything()],
    });
    const ownState = await readEventState(database, own);
    expect(ownState.event).toBeDefined();
  }, 30_000);

  it('waits for an uncommitted sign-up and then refuses because of it', async () => {
    const fixture = await newFixture('APPROVED');
    // Hold the member's membership row: the real sign-up takes the tenant and
    // event locks first and then waits here, before inserting its registration.
    const membershipLock = await holdLock(
      pool,
      'SELECT id FROM users_to_tenants WHERE "tenantId" = $1 AND "userId" = $2 FOR UPDATE',
      [fixture.tenantId, fixture.memberId],
    );
    let released = false;
    const releaseOnce = async () => {
      if (released) return;
      released = true;
      await membershipLock.release();
    };
    try {
      const signUpOutcome = signUp(fixture);
      await waitForBlockedStatement(pool, 'users_to_tenants');

      let deleteSettled = false;
      const deleteOutcome = deleteEvent(
        requestContext(fixture, fixture.creatorId, ['events:editAll']),
        fixture.eventId,
      ).finally(() => {
        deleteSettled = true;
      });
      // The deletion is waiting for the event lock the sign-up holds.
      await waitForBlockedStatement(pool, 'creatorId');
      expect(deleteSettled).toBe(false);

      await releaseOnce();
      expect(await signUpOutcome).toEqual({ status: 'success' });
      expect(await deleteOutcome).toMatchObject({
        error: {
          _tag: 'EventConflictError',
          message: messages.registrations,
        },
        status: 'failure',
      });
      const after = await readEventState(database, fixture);
      expect(after.event).toBeDefined();
      expect(after.registrations).toEqual([
        expect.objectContaining({ status: 'CONFIRMED' }),
      ]);
    } finally {
      await releaseOnce();
    }
  }, 30_000);

  it('makes a sign-up wait for a running deletion and then report the choice as unavailable', async () => {
    const fixture = await newFixture('APPROVED');
    // Hold the option row so the deletion stops after taking the event lock,
    // at the statement that removes the sign-up choices.
    const optionLock = await holdLock(
      pool,
      'SELECT id FROM event_registration_options WHERE id = $1 FOR UPDATE',
      [fixture.optionId],
    );
    let released = false;
    const releaseOnce = async () => {
      if (released) return;
      released = true;
      await optionLock.release();
    };
    try {
      const deleteOutcome = deleteEvent(
        requestContext(fixture, fixture.creatorId, ['events:editAll']),
        fixture.eventId,
      );
      await waitForBlockedStatement(
        pool,
        'delete from "event_registration_options"',
      );

      let signUpSettled = false;
      const signUpOutcome = signUp(fixture).finally(() => {
        signUpSettled = true;
      });
      // The sign-up is waiting for the event lock the deletion holds.
      await waitForBlockedStatement(pool, '"event_instances"');
      expect(signUpSettled).toBe(false);

      await releaseOnce();
      expect(await deleteOutcome).toEqual({ status: 'success' });
      expect(await signUpOutcome).toMatchObject({
        error: {
          _tag: 'EventRegistrationNotFoundError',
          message: 'The selected sign-up choice is no longer available.',
        },
        status: 'failure',
      });
      const after = await readEventState(database, fixture);
      expect(after.event).toBeUndefined();
      expect(after.registrations).toEqual([]);
    } finally {
      await releaseOnce();
    }
  }, 30_000);

  const uncommittedInserts = [
    {
      insert: (transaction: TestDatabase, fixture: Fixture) =>
        insertTransaction(transaction, fixture),
      message: messages.transactions,
      name: 'a payment',
    },
    {
      insert: (transaction: TestDatabase, fixture: Fixture) =>
        insertReceiptUpload(transaction, fixture, 'pending'),
      message: messages.upload,
      name: 'a receipt upload',
    },
    {
      insert: (transaction: TestDatabase, fixture: Fixture) =>
        insertReceipt(transaction, fixture),
      message: messages.receipt,
      name: 'a submitted receipt',
    },
  ] as const;

  it.each(uncommittedInserts)(
    'waits for an uncommitted insert of $name and then refuses because of it',
    async ({ insert, message }) => {
      const fixture = await newFixture('APPROVED');
      // A second connection inserts a row for the event and stays open. The
      // foreign key takes a key-share lock on the event row.
      const client: PoolClient = await pool.connect();
      let open = false;
      const finish = async (statement: 'COMMIT' | 'ROLLBACK') => {
        if (!open) return;
        open = false;
        try {
          await client.query(statement);
        } finally {
          client.release();
        }
      };
      try {
        await client.query('BEGIN');
        open = true;
        await insert(drizzle({ client, relations }), fixture);

        let deleteSettled = false;
        const deleteOutcome = deleteEvent(
          requestContext(fixture, fixture.creatorId, ['events:editAll']),
          fixture.eventId,
        ).finally(() => {
          deleteSettled = true;
        });
        await waitForBlockedStatement(pool, 'creatorId');
        expect(deleteSettled).toBe(false);

        await finish('COMMIT');
        expect(await deleteOutcome).toMatchObject({
          error: { _tag: 'EventConflictError', message },
          status: 'failure',
        });
        const after = await readEventState(database, fixture);
        expect(after.event).toBeDefined();
        expect(after.options).toHaveLength(1);
        expect(after.addons).toHaveLength(1);
      } finally {
        await finish('ROLLBACK');
      }
    },
    30_000,
  );
});
