import { afterAll, beforeAll, describe, expect, it } from '@effect/vitest';
import { eq, inArray } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { ConfigProvider, Effect, Layer } from 'effect';
import * as Headers from 'effect/http/Headers';
import { Rpc, RpcMessage } from 'effect/rpc';
import { Pool, type PoolClient } from 'pg';

import { databaseLayer } from '../../../../../db';
import { createId } from '../../../../../db/create-id';
import { createNodePgPoolConfig } from '../../../../../db/pg-connection-config';
import { relations } from '../../../../../db/relations';
import {
  eventInstances,
  eventRegistrationOptionDiscounts,
  eventRegistrationOptions,
  eventRegistrations,
  eventTemplateCategories,
  eventTemplates,
  roles,
  rolesToTenantUsers,
  tenants,
  userDiscountCards,
  users,
  usersToTenants,
} from '../../../../../db/schema';
import { type Permission } from '../../../../../shared/permissions/permissions';
import {
  RpcRequestContext,
  RpcRequestContextMiddleware,
  type RpcRequestContextShape,
} from '../../../../../shared/rpc-contracts/app-rpcs';
import { AdminRolesDelete } from '../../../../../shared/rpc-contracts/app-rpcs/admin.rpcs';
import {
  EventsEventList,
  EventsFindOne,
  EventsGetRegistrationStatus,
  EventsUpdateAnnouncementDiscovery,
} from '../../../../../shared/rpc-contracts/app-rpcs/events.rpcs';
import { adminHandlers } from '../admin.handlers';
import { RpcAccess } from '../shared/rpc-access.service';
import { eventLifecycleHandlers } from './events-lifecycle.handlers';
import { eventQueryHandlers } from './events-query.handlers';
import { eventRegistrationHandlers } from './events-registration.handlers';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for PostgreSQL integration tests');
}

type TestDatabase = NodePgDatabase<typeof relations>;

const tenantId = createId();
const otherTenantId = createId();
const creatorId = createId();
const otherCreatorId = createId();
const matchingUserId = createId();
const nonmatchingUserId = createId();
const defaultRoleId = createId();
const matchingRoleId = createId();
const nonmatchingRoleId = createId();
const raceRoleId = createId();
const otherTenantRoleId = createId();
const categoryId = createId();
const otherCategoryId = createId();
const templateId = createId();
const otherTemplateId = createId();
const defaultAnnouncementId = createId();
const matchingAnnouncementId = createId();
const linkOnlyAnnouncementId = createId();
const raceAnnouncementId = createId();
const optionfulMatchingId = createId();
const optionfulUnrestrictedId = createId();
const optionfulDefaultRoleId = createId();
const draftRestrictedId = createId();
const otherTenantAnnouncementId = createId();
const optionfulMatchingOptionId = createId();
const optionfulUnrestrictedOptionId = createId();
const optionfulDefaultRoleOptionId = createId();
const draftRestrictedOptionId = createId();
const membershipIds = [createId(), createId()] as const;
const eventIds = [
  defaultAnnouncementId,
  matchingAnnouncementId,
  linkOnlyAnnouncementId,
  raceAnnouncementId,
  optionfulMatchingId,
  optionfulUnrestrictedId,
  optionfulDefaultRoleId,
  draftRestrictedId,
  otherTenantAnnouncementId,
] as const;
const userIds = [
  creatorId,
  otherCreatorId,
  matchingUserId,
  nonmatchingUserId,
] as const;
const createRpcOptions = <R extends Rpc.Any>(rpc: R) => ({
  client: new Rpc.ServerClient(1),
  headers: Headers.empty,
  remoteParentSpan: undefined,
  requestId: RpcMessage.RequestId(1),
  rpc,
});

const tenantContext = {
  cancellationDeadlineHoursBeforeStart: 120,
  currency: 'EUR' as const,
  defaultLocation: undefined,
  discountProviders: {
    esnCard: { config: {}, status: 'disabled' as const },
  },
  domain: `${tenantId}.announcement-discovery.example`,
  id: tenantId,
  maxActiveRegistrationsPerUser: 0,
  name: 'Announcement discovery',
  receiptSettings: {
    allowOther: false,
    receiptCountries: ['NL'],
  },
  refundFeesOnCancellation: true,
  stripeAccountId: null,
  theme: 'evorto' as const,
  timezone: 'Europe/Berlin',
  transferDeadlineHoursBeforeStart: 0,
} satisfies RpcRequestContextShape['tenant'];

const anonymousContext = {
  authData: {},
  authenticated: false,
  permissions: [],
  tenant: tenantContext,
  user: null,
  userAssigned: false,
} satisfies RpcRequestContextShape;

const authenticatedContext = ({
  permissions = [],
  roleIds,
  userId,
}: {
  permissions?: readonly Permission[];
  roleIds: readonly string[];
  userId: string;
}) =>
  ({
    authData: {},
    authenticated: true,
    permissions,
    tenant: tenantContext,
    user: {
      auth0Id: `auth0|${userId}`,
      communicationEmail: `${userId}@example.com`,
      email: `${userId}@example.com`,
      firstName: 'Announcement',
      homeTenantId: undefined,
      homeTenantName: undefined,
      iban: undefined,
      id: userId,
      lastName: 'Viewer',
      paypalEmail: undefined,
      permissions,
      roleIds,
    },
    userAssigned: true,
  }) satisfies RpcRequestContextShape;

const roleGraphAdministratorContext = authenticatedContext({
  permissions: ['admin:manageRoles', 'events:changeAnnouncementDiscovery'],
  roleIds: [],
  userId: 'announcement-role-administrator',
});

const configLayer = ConfigProvider.layer(
  ConfigProvider.fromEnv({
    env: {
      DATABASE_TLS_REQUIRED: 'false',
      DATABASE_URL: databaseUrl,
    },
  }),
);
const handlerLayer = Layer.mergeAll(
  databaseLayer.pipe(Layer.provide(configLayer)),
  RpcAccess.Default,
);

const runEventList = (
  context: RpcRequestContextShape,
  status: readonly ('APPROVED' | 'DRAFT' | 'PENDING_REVIEW')[] = ['APPROVED'],
  endedBefore?: string,
) =>
  Effect.runPromise(
    eventQueryHandlers['events.eventList'](
      {
        endedBefore,
        limit: 100,
        offset: 0,
        startAfter: '2099-01-01T00:00:00.000Z',
        status: [...status],
      },
      createRpcOptions(EventsEventList.middleware(RpcRequestContextMiddleware)),
    ).pipe(
      Effect.provideService(RpcRequestContext, context),
      Effect.provide(handlerLayer),
    ),
  );

const listedEventIds = (
  days: Awaited<ReturnType<typeof runEventList>>,
): string[] =>
  days.flatMap((day) => day.events.map((event) => event.id)).toSorted();

const runFindOne = (context: RpcRequestContextShape, id: string) =>
  Effect.runPromise(
    eventQueryHandlers['events.findOne'](
      { id },
      createRpcOptions(EventsFindOne.middleware(RpcRequestContextMiddleware)),
    ).pipe(
      Effect.provideService(RpcRequestContext, context),
      Effect.provide(handlerLayer),
      Effect.provide(configLayer),
    ),
  );

const runGetRegistrationStatus = (
  context: RpcRequestContextShape,
  eventId: string,
) =>
  Effect.runPromise(
    eventRegistrationHandlers['events.getRegistrationStatus'](
      { eventId },
      createRpcOptions(
        EventsGetRegistrationStatus.middleware(RpcRequestContextMiddleware),
      ),
    ).pipe(
      Effect.provideService(RpcRequestContext, context),
      Effect.provide(handlerLayer),
    ),
  );

const runAnnouncementDiscoveryUpdate = (
  eventId: string,
  announcementRoleIds: readonly string[],
) =>
  Effect.runPromise(
    eventLifecycleHandlers['events.updateAnnouncementDiscovery'](
      { announcementRoleIds: [...announcementRoleIds], eventId },
      createRpcOptions(
        EventsUpdateAnnouncementDiscovery.middleware(
          RpcRequestContextMiddleware,
        ),
      ),
    ).pipe(
      Effect.match({
        onFailure: (error) => ({ error, status: 'failure' as const }),
        onSuccess: () => ({ status: 'success' as const }),
      }),
      Effect.provideService(RpcRequestContext, roleGraphAdministratorContext),
      Effect.provide(handlerLayer),
    ),
  );

const runRoleDeletion = () =>
  Effect.runPromise(
    adminHandlers['admin.roles.delete'](
      { id: raceRoleId },
      createRpcOptions(
        AdminRolesDelete.middleware(RpcRequestContextMiddleware),
      ),
    ).pipe(
      Effect.match({
        onFailure: (error) => ({ error, status: 'failure' as const }),
        onSuccess: () => ({ status: 'success' as const }),
      }),
      Effect.provideService(RpcRequestContext, roleGraphAdministratorContext),
      Effect.provide(handlerLayer),
    ),
  );

const waitForBlockedRoleGraphLocks = async (
  pool: Pool,
  minimumCount: number,
  ensureWorkersUnsettled: () => void,
) => {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    ensureWorkersUnsettled();
    const blocked = await pool.query<{ count: string }>(`
      SELECT count(*)::text AS count
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND wait_event_type = 'Lock'
        AND query ILIKE '%pg_advisory_xact_lock%'
    `);
    ensureWorkersUnsettled();
    if (Number(blocked.rows[0]?.count ?? 0) >= minimumCount) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(
    `Timed out waiting for ${minimumCount} blocked role-graph locks`,
  );
};

const lockTenantRoleGraph = async (
  client: PoolClient,
  targetTenantId: string,
) => {
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `evorto:tenant-role-graph:${targetTenantId}`,
  ]);
};

describe('optionless announcement discovery', () => {
  let database: TestDatabase;
  let pool: Pool;
  let cleanupDatabase: TestDatabase | undefined;
  let cleanupPool: Pool | undefined;

  beforeAll(async () => {
    pool = new Pool(createNodePgPoolConfig({ databaseUrl }));
    cleanupPool = pool;
    database = drizzle({ client: pool, relations });
    cleanupDatabase = database;

    await database.insert(tenants).values([
      {
        domain: tenantContext.domain,
        id: tenantId,
        name: tenantContext.name,
      },
      {
        domain: `${otherTenantId}.announcement-discovery.example`,
        id: otherTenantId,
        name: 'Other announcement tenant',
      },
    ]);
    await database.insert(users).values([
      {
        auth0Id: `auth0|${creatorId}`,
        communicationEmail: `${creatorId}@example.com`,
        email: `${creatorId}@example.com`,
        firstName: 'Primary',
        id: creatorId,
        lastName: 'Creator',
      },
      {
        auth0Id: `auth0|${otherCreatorId}`,
        communicationEmail: `${otherCreatorId}@example.com`,
        email: `${otherCreatorId}@example.com`,
        firstName: 'Other',
        id: otherCreatorId,
        lastName: 'Creator',
      },
      {
        auth0Id: `auth0|${matchingUserId}`,
        communicationEmail: `${matchingUserId}@example.com`,
        email: `${matchingUserId}@example.com`,
        firstName: 'Matching',
        id: matchingUserId,
        lastName: 'Viewer',
      },
      {
        auth0Id: `auth0|${nonmatchingUserId}`,
        communicationEmail: `${nonmatchingUserId}@example.com`,
        email: `${nonmatchingUserId}@example.com`,
        firstName: 'Nonmatching',
        id: nonmatchingUserId,
        lastName: 'Viewer',
      },
    ]);
    await database.insert(usersToTenants).values([
      {
        id: membershipIds[0],
        tenantId,
        userId: matchingUserId,
      },
      {
        id: membershipIds[1],
        tenantId,
        userId: nonmatchingUserId,
      },
    ]);
    await database.insert(roles).values([
      {
        defaultUserRole: true,
        id: defaultRoleId,
        name: 'Default announcement viewer',
        tenantId,
      },
      {
        id: matchingRoleId,
        name: 'Matching announcement viewer',
        tenantId,
      },
      {
        id: nonmatchingRoleId,
        name: 'Nonmatching announcement viewer',
        tenantId,
      },
      {
        id: raceRoleId,
        name: 'Concurrent announcement viewer',
        tenantId,
      },
      {
        defaultUserRole: true,
        id: otherTenantRoleId,
        name: 'Other tenant announcement viewer',
        tenantId: otherTenantId,
      },
    ]);
    await database.insert(rolesToTenantUsers).values([
      {
        roleId: matchingRoleId,
        tenantId,
        userTenantId: membershipIds[0],
      },
      {
        roleId: nonmatchingRoleId,
        tenantId,
        userTenantId: membershipIds[1],
      },
    ]);
    await database.insert(eventTemplateCategories).values([
      {
        icon: { iconColor: 0, iconName: 'circle' },
        id: categoryId,
        tenantId,
        title: 'Announcement discovery',
      },
      {
        icon: { iconColor: 0, iconName: 'circle' },
        id: otherCategoryId,
        tenantId: otherTenantId,
        title: 'Other announcement discovery',
      },
    ]);
    await database.insert(eventTemplates).values([
      {
        categoryId,
        description: 'Announcement discovery fixture',
        icon: { iconColor: 0, iconName: 'circle' },
        id: templateId,
        tenantId,
        title: 'Announcement discovery',
      },
      {
        categoryId: otherCategoryId,
        description: 'Other tenant announcement fixture',
        icon: { iconColor: 0, iconName: 'circle' },
        id: otherTemplateId,
        tenantId: otherTenantId,
        title: 'Other announcement discovery',
      },
    ]);

    const start = new Date('2100-01-02T10:00:00.000Z');
    const end = new Date('2100-01-02T12:00:00.000Z');
    const primaryEvents: (typeof eventInstances.$inferInsert)[] = [
      {
        announcementRoleIds: [defaultRoleId],
        creatorId,
        description: 'Default-role announcement',
        end,
        icon: { iconColor: 0, iconName: 'circle' },
        id: defaultAnnouncementId,
        reviewedAt: new Date('2099-12-01T00:00:00.000Z'),
        reviewedBy: creatorId,
        start,
        status: 'APPROVED',
        templateId,
        tenantId,
        title: 'Default-role announcement',
      },
      {
        announcementRoleIds: [matchingRoleId],
        creatorId,
        description: 'Matching-role announcement',
        end,
        icon: { iconColor: 0, iconName: 'circle' },
        id: matchingAnnouncementId,
        reviewedAt: new Date('2099-12-01T00:00:00.000Z'),
        reviewedBy: creatorId,
        start,
        status: 'APPROVED',
        templateId,
        tenantId,
        title: 'Matching-role announcement',
      },
      {
        announcementRoleIds: [],
        creatorId,
        description: 'Link-only announcement',
        end,
        icon: { iconColor: 0, iconName: 'circle' },
        id: linkOnlyAnnouncementId,
        reviewedAt: new Date('2099-12-01T00:00:00.000Z'),
        reviewedBy: creatorId,
        start,
        status: 'APPROVED',
        templateId,
        tenantId,
        title: 'Link-only announcement',
      },
      {
        announcementRoleIds: [],
        creatorId,
        description: 'Concurrent role announcement',
        end,
        icon: { iconColor: 0, iconName: 'circle' },
        id: raceAnnouncementId,
        reviewedAt: new Date('2099-12-01T00:00:00.000Z'),
        reviewedBy: creatorId,
        start,
        status: 'APPROVED',
        templateId,
        tenantId,
        title: 'Concurrent role announcement',
      },
      {
        creatorId,
        description: 'Matching optionful event',
        end,
        icon: { iconColor: 0, iconName: 'circle' },
        id: optionfulMatchingId,
        reviewedAt: new Date('2099-12-01T00:00:00.000Z'),
        reviewedBy: creatorId,
        start,
        status: 'APPROVED',
        templateId,
        tenantId,
        title: 'Matching optionful event',
      },
      {
        creatorId,
        description: 'Unrestricted optionful event',
        end,
        icon: { iconColor: 0, iconName: 'circle' },
        id: optionfulUnrestrictedId,
        reviewedAt: new Date('2099-12-01T00:00:00.000Z'),
        reviewedBy: creatorId,
        start,
        status: 'APPROVED',
        templateId,
        tenantId,
        title: 'Unrestricted optionful event',
      },
      {
        creatorId,
        description: 'Default-role optionful event',
        end,
        icon: { iconColor: 0, iconName: 'circle' },
        id: optionfulDefaultRoleId,
        reviewedAt: new Date('2099-12-01T00:00:00.000Z'),
        reviewedBy: creatorId,
        start,
        status: 'APPROVED',
        templateId,
        tenantId,
        title: 'Default-role optionful event',
      },
      {
        creatorId,
        description: 'Restricted draft event',
        end,
        icon: { iconColor: 0, iconName: 'circle' },
        id: draftRestrictedId,
        start,
        status: 'DRAFT',
        templateId,
        tenantId,
        title: 'Restricted draft event',
      },
    ];
    await database.insert(eventInstances).values([
      ...primaryEvents,
      {
        announcementRoleIds: [otherTenantRoleId],
        creatorId: otherCreatorId,
        description: 'Other tenant announcement',
        end,
        icon: { iconColor: 0, iconName: 'circle' },
        id: otherTenantAnnouncementId,
        reviewedAt: new Date('2099-12-01T00:00:00.000Z'),
        reviewedBy: otherCreatorId,
        start,
        status: 'APPROVED',
        templateId: otherTemplateId,
        tenantId: otherTenantId,
        title: 'Other tenant announcement',
      },
    ]);
    await database.insert(eventRegistrationOptions).values([
      {
        closeRegistrationTime: new Date('2100-01-01T23:00:00.000Z'),
        eventId: optionfulMatchingId,
        id: optionfulMatchingOptionId,
        isPaid: false,
        openRegistrationTime: new Date('2099-12-01T00:00:00.000Z'),
        organizingRegistration: false,
        price: 0,
        registrationMode: 'fcfs',
        roleIds: [matchingRoleId],
        spots: 20,
        title: 'Matching participant',
      },
      {
        closeRegistrationTime: new Date('2100-01-01T23:00:00.000Z'),
        eventId: optionfulUnrestrictedId,
        id: optionfulUnrestrictedOptionId,
        isPaid: false,
        openRegistrationTime: new Date('2099-12-01T00:00:00.000Z'),
        organizingRegistration: false,
        price: 0,
        registrationMode: 'fcfs',
        roleIds: [],
        spots: 20,
        title: 'Unrestricted participant',
      },
      {
        closeRegistrationTime: new Date('2100-01-01T23:00:00.000Z'),
        eventId: optionfulDefaultRoleId,
        id: optionfulDefaultRoleOptionId,
        isPaid: false,
        openRegistrationTime: new Date('2099-12-01T00:00:00.000Z'),
        organizingRegistration: false,
        price: 0,
        registrationMode: 'fcfs',
        roleIds: [defaultRoleId],
        spots: 20,
        title: 'Default-role participant',
      },
      {
        closeRegistrationTime: new Date('2100-01-01T23:00:00.000Z'),
        eventId: draftRestrictedId,
        id: draftRestrictedOptionId,
        isPaid: false,
        openRegistrationTime: new Date('2099-12-01T00:00:00.000Z'),
        organizingRegistration: false,
        price: 0,
        registrationMode: 'fcfs',
        roleIds: [matchingRoleId],
        spots: 20,
        title: 'Restricted draft participant',
      },
    ]);
  });

  afterAll(async () => {
    const databaseToClean = cleanupDatabase;
    const poolToEnd = cleanupPool;
    cleanupDatabase = undefined;
    cleanupPool = undefined;
    const failures: unknown[] = [];
    for (const cleanup of [
      ...(databaseToClean
        ? [
            () =>
              databaseToClean
                .delete(eventRegistrationOptions)
                .where(
                  inArray(eventRegistrationOptions.id, [
                    optionfulMatchingOptionId,
                    optionfulUnrestrictedOptionId,
                    optionfulDefaultRoleOptionId,
                    draftRestrictedOptionId,
                  ]),
                ),
            () =>
              databaseToClean
                .delete(eventInstances)
                .where(inArray(eventInstances.id, eventIds)),
            () =>
              databaseToClean
                .delete(eventTemplates)
                .where(
                  inArray(eventTemplates.id, [templateId, otherTemplateId]),
                ),
            () =>
              databaseToClean
                .delete(eventTemplateCategories)
                .where(
                  inArray(eventTemplateCategories.id, [
                    categoryId,
                    otherCategoryId,
                  ]),
                ),
            () =>
              databaseToClean
                .delete(rolesToTenantUsers)
                .where(
                  inArray(rolesToTenantUsers.tenantId, [
                    tenantId,
                    otherTenantId,
                  ]),
                ),
            () =>
              databaseToClean
                .delete(usersToTenants)
                .where(
                  inArray(usersToTenants.tenantId, [tenantId, otherTenantId]),
                ),
            () =>
              databaseToClean
                .delete(roles)
                .where(inArray(roles.tenantId, [tenantId, otherTenantId])),
            () =>
              databaseToClean.delete(users).where(inArray(users.id, userIds)),
            () =>
              databaseToClean
                .delete(tenants)
                .where(inArray(tenants.id, [tenantId, otherTenantId])),
          ]
        : []),
      () => poolToEnd?.end(),
    ]) {
      try {
        await cleanup();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(
        failures,
        'Announcement discovery fixture cleanup failed',
        { cause: failures[0] },
      );
    }
  });

  it('withholds the meeting point from public event payloads for visitors and members', async () => {
    await database
      .update(eventInstances)
      .set({
        location: {
          address: 'Private Court 17',
          coordinates: { lat: 48, lng: 11 },
          name: 'Private ticket entrance',
          type: 'coordinate',
        },
      })
      .where(eq(eventInstances.id, optionfulDefaultRoleId));
    for (const context of [
      anonymousContext,
      authenticatedContext({
        roleIds: [matchingRoleId],
        userId: matchingUserId,
      }),
    ]) {
      const details = await runFindOne(context, optionfulDefaultRoleId);
      expect(details.location).toBeNull();
      expect(JSON.stringify(details)).not.toContain('Private Court 17');
    }
  });

  it('uses only this tenant’s default user roles for signed-out choices', async () => {
    const choices = async (eventId: string) => {
      const event = await runFindOne(anonymousContext, eventId);
      return event.registrationOptions;
    };
    const setDefault = (id: string, defaultUserRole: boolean) =>
      database.update(roles).set({ defaultUserRole }).where(eq(roles.id, id));

    try {
      expect(await choices(optionfulUnrestrictedId)).toHaveLength(1);
      expect(await choices(optionfulMatchingId)).toHaveLength(0);
      await setDefault(matchingRoleId, true);
      expect(await choices(optionfulMatchingId)).toHaveLength(1);
      expect(await choices(optionfulDefaultRoleId)).toHaveLength(1);

      await setDefault(matchingRoleId, false);
      await setDefault(defaultRoleId, false);
      expect(await choices(optionfulUnrestrictedId)).toHaveLength(0);
      expect(await choices(optionfulDefaultRoleId)).toHaveLength(0);
    } finally {
      await setDefault(defaultRoleId, true);
      await setDefault(matchingRoleId, false);
    }
  });

  it('returns sign-up choice details only to the people they are meant for', async () => {
    const eventId = optionfulUnrestrictedId;
    const participantOptionId = optionfulUnrestrictedOptionId;
    const organizerOptionId = createId();
    const registrationId = createId();
    const details = {
      organizerAfter: 'Organizer group chat invitation',
      organizerBefore: 'Organizers prepare the venue',
      participantAfter: 'Participant group chat invitation',
      participantBefore: 'Participants bring a blanket',
    };
    const visitor = anonymousContext;
    const member = authenticatedContext({
      roleIds: [nonmatchingRoleId],
      userId: nonmatchingUserId,
    });
    const potentialOrganizer = authenticatedContext({
      roleIds: [matchingRoleId],
      userId: matchingUserId,
    });
    // Everything the event page loads for this viewer, not only the fields
    // that are expected to carry the texts.
    const visibleDetails = async (context: RpcRequestContextShape) => {
      const payload = JSON.stringify([
        await runFindOne(context, eventId),
        await runGetRegistrationStatus(context, eventId),
      ]);
      return Object.entries(details)
        .filter(([, text]) => payload.includes(text))
        .map(([name]) => name)
        .toSorted();
    };
    const register = (
      userId: string,
      registrationOptionId: string,
      status: 'CANCELLED' | 'CONFIRMED' | 'PENDING' | 'WAITLIST',
    ) =>
      database
        .insert(eventRegistrations)
        .values({
          basePriceAtRegistration: 0,
          discountAmount: 0,
          eventId,
          id: registrationId,
          registrationOptionId,
          status,
          tenantId,
          userId,
        })
        .onConflictDoUpdate({
          set: { registrationOptionId, status, userId },
          target: eventRegistrations.id,
        });

    try {
      await database
        .update(eventRegistrationOptions)
        .set({
          description: details.participantBefore,
          registeredDescription: details.participantAfter,
        })
        .where(eq(eventRegistrationOptions.id, participantOptionId));
      await database.insert(eventRegistrationOptions).values({
        closeRegistrationTime: new Date('2100-01-01T23:00:00.000Z'),
        description: details.organizerBefore,
        eventId,
        id: organizerOptionId,
        isPaid: false,
        openRegistrationTime: new Date('2099-12-01T00:00:00.000Z'),
        organizingRegistration: true,
        price: 0,
        registeredDescription: details.organizerAfter,
        registrationMode: 'application',
        roleIds: [matchingRoleId],
        spots: 2,
        title: 'Organizer',
      });

      expect(await visibleDetails(visitor)).toEqual(['participantBefore']);
      expect(await visibleDetails(member)).toEqual(['participantBefore']);
      expect(await visibleDetails(potentialOrganizer)).toEqual([
        'organizerBefore',
        'participantBefore',
      ]);

      await register(nonmatchingUserId, participantOptionId, 'CONFIRMED');
      expect(await visibleDetails(member)).toEqual([
        'participantAfter',
        'participantBefore',
      ]);
      expect(await visibleDetails(visitor)).toEqual(['participantBefore']);
      expect(await visibleDetails(potentialOrganizer)).toEqual([
        'organizerBefore',
        'participantBefore',
      ]);

      for (const status of ['WAITLIST', 'CANCELLED'] as const) {
        await register(nonmatchingUserId, participantOptionId, status);
        expect(await visibleDetails(member)).toEqual(['participantBefore']);
      }

      await register(matchingUserId, organizerOptionId, 'PENDING');
      expect(await visibleDetails(potentialOrganizer)).toEqual([
        'organizerBefore',
        'participantBefore',
      ]);
      await register(matchingUserId, organizerOptionId, 'CONFIRMED');
      expect(await visibleDetails(potentialOrganizer)).toEqual([
        'organizerAfter',
        'organizerBefore',
        'participantBefore',
      ]);
    } finally {
      await database
        .delete(eventRegistrations)
        .where(eq(eventRegistrations.id, registrationId));
      await database
        .delete(eventRegistrationOptions)
        .where(eq(eventRegistrationOptions.id, organizerOptionId));
      await database
        .update(eventRegistrationOptions)
        .set({ description: null, registeredDescription: null })
        .where(eq(eventRegistrationOptions.id, participantOptionId));
    }
  });

  it('returns recent eligible events newest first without exposing other roles or tenants', async () => {
    const upcoming = await runEventList(anonymousContext);
    const recent = await runEventList(
      anonymousContext,
      ['APPROVED'],
      '2100-01-03T00:00:00.000Z',
    );
    expect(
      recent.flatMap((day) => day.events.map((event) => event.id)),
    ).toEqual(
      upcoming
        .flatMap((day) => day.events.map((event) => event.id))
        .toReversed(),
    );
    expect(listedEventIds(recent)).toEqual(
      [optionfulDefaultRoleId, optionfulUnrestrictedId].toSorted(),
    );
    expect(
      await runEventList(
        anonymousContext,
        ['APPROVED'],
        '2100-01-02T11:59:00.000Z',
      ),
    ).toEqual([]);
  });

  it('summarizes only the registration options the viewer may see', async () => {
    const expectedSummary = {
      organizerSlots: null,
      participantSignUp: {
        highestPrice: 0,
        lowestPrice: 0,
        windows: [
          {
            closesAt: '2100-01-01T23:00:00.000Z',
            exactSpots: null,
            opensAt: '2099-12-01T00:00:00.000Z',
          },
        ],
      },
    };
    const findListed = (
      days: Awaited<ReturnType<typeof runEventList>>,
      id: string,
    ) => days.flatMap((day) => day.events).find((event) => event.id === id);

    const anonymous = await runEventList(anonymousContext);
    expect(findListed(anonymous, optionfulUnrestrictedId)).toMatchObject(
      expectedSummary,
    );

    const matching = await runEventList(
      authenticatedContext({
        roleIds: [matchingRoleId],
        userId: matchingUserId,
      }),
    );
    expect(findListed(matching, optionfulMatchingId)).toMatchObject(
      expectedSummary,
    );
    // Announcement-only event: no options, so no sign-up summaries.
    expect(findListed(matching, matchingAnnouncementId)).toMatchObject({
      hasRegistrationOptions: false,
      organizerSlots: null,
      participantSignUp: null,
    });
  });

  it('quotes eligible choices including a sold-out discounted option', async () => {
    const eventId = optionfulUnrestrictedId;
    const openChoice = {
      closeRegistrationTime: new Date('2099-01-01T00:00:00Z'),
      eventId,
      isPaid: true,
      openRegistrationTime: new Date('2000-01-01T00:00:00Z'),
      organizingRegistration: false,
      registrationMode: 'fcfs' as const,
      spots: 4,
    };
    const applicationId = createId();
    const soldOutId = createId();
    const restrictedId = createId();
    const otherOpenId = createId();
    const cardId = createId();

    try {
      await database
        .update(eventRegistrationOptions)
        .set({ isPaid: true, price: 1200 })
        .where(eq(eventRegistrationOptions.id, optionfulUnrestrictedOptionId));
      await database.insert(eventRegistrationOptions).values([
        {
          ...openChoice,
          confirmedSpots: 4,
          id: applicationId,
          price: 1600,
          registrationMode: 'application',
          title: 'Application',
        },
        {
          ...openChoice,
          confirmedSpots: 4,
          id: soldOutId,
          price: 500,
          title: 'Sold out',
        },
        {
          ...openChoice,
          closeRegistrationTime: new Date('2101-01-01T00:00:00Z'),
          id: restrictedId,
          openRegistrationTime: new Date('1999-01-01T00:00:00Z'),
          price: 100,
          roleIds: [nonmatchingRoleId],
          title: 'Restricted',
        },
        { ...openChoice, id: otherOpenId, price: 1400, title: 'Open' },
      ]);
      await database.insert(eventRegistrationOptionDiscounts).values({
        discountedPrice: 200,
        discountType: 'esnCard',
        eventId,
        registrationOptionId: soldOutId,
      });
      await database.insert(userDiscountCards).values({
        id: cardId,
        identifier: cardId,
        status: 'verified',
        type: 'esnCard',
        userId: matchingUserId,
        validFrom: new Date('2099-01-01T00:00:00Z'),
        validTo: new Date('2101-01-01T00:00:00Z'),
      });

      const viewer = authenticatedContext({
        roleIds: [matchingRoleId],
        userId: matchingUserId,
      });
      const discountedViewer: RpcRequestContextShape = {
        ...viewer,
        tenant: {
          ...tenantContext,
          discountProviders: { esnCard: { config: {}, status: 'enabled' } },
        },
      };
      const summaryFor = async (context: RpcRequestContextShape) => {
        const days = await runEventList(context);
        return days
          .flatMap((day) => day.events)
          .find((event) => event.id === eventId)?.participantSignUp;
      };

      expect(await summaryFor(discountedViewer)).toMatchObject({
        highestPrice: 1600,
        lowestPrice: 200,
      });
      const inspector = authenticatedContext({
        permissions: ['globalAdmin:manageTenants'],
        roleIds: [matchingRoleId],
        userId: matchingUserId,
      });
      expect(await summaryFor(inspector)).toMatchObject({ lowestPrice: 500 });
      expect(await summaryFor(viewer)).toMatchObject({
        highestPrice: 1600,
        lowestPrice: 500,
        windows: [
          {
            closesAt: '2099-01-01T00:00:00.000Z',
            exactSpots: null,
            fillLevel: 'some',
            opensAt: '2000-01-01T00:00:00.000Z',
          },
          {
            closesAt: '2100-01-01T23:00:00.000Z',
            exactSpots: null,
            opensAt: '2099-12-01T00:00:00.000Z',
          },
        ],
      });
      expect(
        await summaryFor({
          ...anonymousContext,
          tenant: discountedViewer.tenant,
        }),
      ).toMatchObject({
        highestPrice: 1600,
        lowestPrice: 500,
      });
    } finally {
      await database
        .update(eventRegistrationOptions)
        .set({ isPaid: false, price: 0 })
        .where(eq(eventRegistrationOptions.id, optionfulUnrestrictedOptionId));
      await database
        .delete(eventRegistrationOptions)
        .where(
          inArray(eventRegistrationOptions.id, [
            applicationId,
            soldOutId,
            restrictedId,
            otherOpenId,
          ]),
        );
      await database
        .delete(userDiscountCards)
        .where(eq(userDiscountCards.id, cardId));
    }
  });

  it('keeps announcement targeting separate from option eligibility and preserves direct links', async () => {
    expect(listedEventIds(await runEventList(anonymousContext))).toEqual(
      [optionfulDefaultRoleId, optionfulUnrestrictedId].toSorted(),
    );

    const matchingContext = authenticatedContext({
      roleIds: [matchingRoleId],
      userId: matchingUserId,
    });
    expect(listedEventIds(await runEventList(matchingContext))).toEqual(
      [
        matchingAnnouncementId,
        optionfulMatchingId,
        optionfulUnrestrictedId,
      ].toSorted(),
    );

    const nonmatchingContext = authenticatedContext({
      roleIds: [nonmatchingRoleId],
      userId: nonmatchingUserId,
    });
    expect(listedEventIds(await runEventList(nonmatchingContext))).toEqual([
      optionfulUnrestrictedId,
    ]);

    const rolelessContext = authenticatedContext({
      roleIds: [],
      userId: matchingUserId,
    });
    expect(listedEventIds(await runEventList(rolelessContext))).toEqual([
      optionfulUnrestrictedId,
    ]);

    const ineligibleDirectLinkEvent = await runFindOne(
      nonmatchingContext,
      optionfulMatchingId,
    );
    expect(ineligibleDirectLinkEvent).toMatchObject({
      hasRegistrationOptions: true,
      id: optionfulMatchingId,
      registrationOptions: [],
      registrationOptionsHiddenByEligibility: true,
    });

    const anonymousOptionfulEvent = await runFindOne(
      anonymousContext,
      optionfulDefaultRoleId,
    );
    expect(anonymousOptionfulEvent).toMatchObject({
      announcementRoleCount: 0,
      announcementRoleIds: null,
      reviewer: null,
      statusComment: null,
      userIsCreator: false,
    });
    expect(anonymousOptionfulEvent.registrationOptions).toHaveLength(1);
    expect(anonymousOptionfulEvent.registrationOptions[0]).not.toHaveProperty(
      'checkedInSpots',
    );
    expect(anonymousOptionfulEvent.registrationOptions[0]).not.toHaveProperty(
      'registeredDescription',
    );
    expect(anonymousOptionfulEvent.registrationOptions[0]).not.toHaveProperty(
      'roleIds',
    );
    expect(anonymousOptionfulEvent.registrationOptions[0]).not.toHaveProperty(
      'stripeTaxRateId',
    );

    const anonymousAnnouncement = await runFindOne(
      anonymousContext,
      defaultAnnouncementId,
    );
    expect(anonymousAnnouncement).toMatchObject({
      announcementRoleCount: 1,
      announcementRoleIds: null,
      reviewer: null,
      statusComment: null,
      userIsCreator: false,
    });

    const announcementEditorContext = authenticatedContext({
      permissions: ['events:changeAnnouncementDiscovery'],
      roleIds: [matchingRoleId],
      userId: matchingUserId,
    });
    const editableAnnouncement = await runFindOne(
      announcementEditorContext,
      matchingAnnouncementId,
    );
    expect(editableAnnouncement).toMatchObject({
      announcementRoleCount: 1,
      announcementRoleIds: [matchingRoleId],
      userIsCreator: false,
    });

    const creatorContext = authenticatedContext({
      roleIds: [],
      userId: creatorId,
    });
    expect(
      await runFindOne(creatorContext, linkOnlyAnnouncementId),
    ).toMatchObject({
      announcementRoleIds: null,
      userIsCreator: true,
    });

    const directLinkEvent = await runFindOne(
      nonmatchingContext,
      linkOnlyAnnouncementId,
    );
    expect(directLinkEvent).toMatchObject({
      announcementRoleCount: 0,
      announcementRoleIds: null,
      hasRegistrationOptions: false,
      id: linkOnlyAnnouncementId,
      userIsCreator: false,
    });
    await expect(
      runFindOne(nonmatchingContext, otherTenantAnnouncementId),
    ).rejects.toMatchObject({
      _tag: 'EventNotFoundError',
      id: otherTenantAnnouncementId,
    });
  });

  it('offers link previews for exactly the events in the signed-out event list', async () => {
    const listed = listedEventIds(await runEventList(anonymousContext));
    expect(listed).toEqual(
      [optionfulDefaultRoleId, optionfulUnrestrictedId].toSorted(),
    );
    for (const id of [
      defaultAnnouncementId,
      linkOnlyAnnouncementId,
      matchingAnnouncementId,
      optionfulDefaultRoleId,
      optionfulMatchingId,
      optionfulUnrestrictedId,
    ]) {
      const { linkPreview } = await runFindOne(anonymousContext, id);
      expect(linkPreview).toEqual(
        listed.includes(id)
          ? {
              imageUrl: null,
              url: `https://${tenantContext.domain}/events/${id}`,
            }
          : null,
      );
    }
    for (const id of [draftRestrictedId, otherTenantAnnouncementId]) {
      await expect(runFindOne(anonymousContext, id)).rejects.toMatchObject({
        _tag: 'EventNotFoundError',
      });
    }

    const { linkPreview: memberPreview } = await runFindOne(
      authenticatedContext({
        roleIds: [defaultRoleId],
        userId: matchingUserId,
      }),
      optionfulUnrestrictedId,
    );
    expect(memberPreview).toBeNull();
  });

  it.each([
    {
      imageUrl: `https://${tenantContext.domain}/tenant-assets/${tenantId}/logo/logo.png`,
      logoUrl: `/tenant-assets/${tenantId}/logo/logo.png`,
    },
    {
      imageUrl: 'https://cdn.example.org/logo.png',
      logoUrl: 'https://cdn.example.org/logo.png',
    },
  ])('uses the section logo $logoUrl in link previews', async (logo) => {
    const { linkPreview } = await runFindOne(
      {
        ...anonymousContext,
        tenant: { ...tenantContext, logoUrl: logo.logoUrl },
      },
      optionfulUnrestrictedId,
    );
    expect(linkPreview?.imageUrl).toBe(logo.imageUrl);
  });

  it('lists own drafts and submitted events without exposing unpublished events to other viewers or tenants', async () => {
    const statuses = ['APPROVED', 'DRAFT', 'PENDING_REVIEW'] as const;
    const creator = authenticatedContext({ roleIds: [], userId: creatorId });
    const otherViewer = authenticatedContext({
      roleIds: [],
      userId: matchingUserId,
    });
    const foreignTenantCreator = {
      ...creator,
      tenant: { ...tenantContext, id: otherTenantId },
    };
    try {
      for (const status of ['DRAFT', 'PENDING_REVIEW'] as const) {
        await database
          .update(eventInstances)
          .set({ status })
          .where(eq(eventInstances.id, draftRestrictedId));
        expect(listedEventIds(await runEventList(creator, statuses))).toContain(
          draftRestrictedId,
        );
        expect(await runFindOne(creator, draftRestrictedId)).toMatchObject({
          status,
          userIsCreator: true,
        });
        for (const viewer of [
          anonymousContext,
          otherViewer,
          foreignTenantCreator,
        ]) {
          expect(
            listedEventIds(await runEventList(viewer, statuses)),
          ).not.toContain(draftRestrictedId);
          await expect(
            runFindOne(viewer, draftRestrictedId),
          ).rejects.toMatchObject({ _tag: 'EventNotFoundError' });
        }
        for (const permission of [
          'events:seeDrafts',
          'events:review',
          'events:editAll',
        ] as const) {
          expect(
            listedEventIds(
              await runEventList(
                authenticatedContext({
                  permissions: [permission],
                  roleIds: [],
                  userId: matchingUserId,
                }),
                statuses,
              ),
            ),
          ).toContain(draftRestrictedId);
        }
      }
      expect(
        listedEventIds(await runEventList(creator, ['APPROVED'])),
      ).not.toContain(draftRestrictedId);
    } finally {
      await database
        .update(eventInstances)
        .set({ status: 'DRAFT' })
        .where(eq(eventInstances.id, draftRestrictedId));
    }
  });

  it('bypasses eligibility for unpublished rows with draft-viewing permission', async () => {
    const draftViewerContext = authenticatedContext({
      permissions: ['events:seeDrafts'],
      roleIds: [nonmatchingRoleId],
      userId: nonmatchingUserId,
    });

    expect(
      listedEventIds(
        await runEventList(draftViewerContext, ['APPROVED', 'DRAFT']),
      ),
    ).toEqual([draftRestrictedId, optionfulUnrestrictedId].toSorted());

    const draft = await runFindOne(draftViewerContext, draftRestrictedId);
    expect(draft).toMatchObject({
      hasRegistrationOptions: true,
      id: draftRestrictedId,
      registrationOptionsHiddenByEligibility: false,
    });
    expect(draft.registrationOptions.map((option) => option.id)).toEqual([
      draftRestrictedOptionId,
    ]);
    expect(draft.registrationOptions[0]).not.toHaveProperty('roleIds');

    const approved = await runFindOne(draftViewerContext, optionfulMatchingId);
    expect(approved).toMatchObject({
      registrationOptions: [],
      registrationOptionsHiddenByEligibility: true,
    });
  });

  it('serializes announcement updates with role deletion', async () => {
    const foreignRoleUpdate = await runAnnouncementDiscoveryUpdate(
      raceAnnouncementId,
      [otherTenantRoleId],
    );
    expect(foreignRoleUpdate).toMatchObject({
      error: {
        _tag: 'RpcBadRequestError',
        reason: 'invalidAnnouncementRole',
      },
      status: 'failure',
    });

    const optionfulUpdate = await runAnnouncementDiscoveryUpdate(
      optionfulMatchingId,
      [],
    );
    expect(optionfulUpdate).toMatchObject({
      error: {
        _tag: 'RpcBadRequestError',
        reason: 'announcementRolesRequireOptionlessEvent',
      },
      status: 'failure',
    });

    const lockClient = await pool.connect();
    let lockReleased = false;
    let discardLockClient = false;
    const failures: unknown[] = [];
    const operations: Promise<unknown>[] = [];
    const workers: { name: string; settled: boolean }[] = [];
    const recordFailure = (error: unknown) => {
      if (!failures.includes(error)) failures.push(error);
    };
    const observeWorker = <Result>(
      name: string,
      operation: Promise<Result>,
    ) => {
      const worker = { name, settled: false };
      workers.push(worker);
      operations.push(operation);
      // Observe immediately, before waiting for either lock barrier.
      void operation.then(
        () => {
          worker.settled = true;
        },
        (error: unknown) => {
          worker.settled = true;
          recordFailure(error);
        },
      );
      return operation;
    };
    const ensureWorkersUnsettled = () => {
      if (failures.length > 0) throw failures[0];
      const completed = workers.find((worker) => worker.settled);
      if (completed) {
        throw new Error(
          `${completed.name} completed before its role-graph lock was observed`,
        );
      }
    };
    try {
      await lockTenantRoleGraph(lockClient, tenantId);
      const updatePromise = observeWorker(
        'Announcement update',
        runAnnouncementDiscoveryUpdate(raceAnnouncementId, [raceRoleId]),
      );
      await waitForBlockedRoleGraphLocks(pool, 1, ensureWorkersUnsettled);
      const deletePromise = observeWorker('Role deletion', runRoleDeletion());
      await waitForBlockedRoleGraphLocks(pool, 2, ensureWorkersUnsettled);
      await lockClient.query('COMMIT');
      lockReleased = true;

      const [updateResult, deleteResult] = await Promise.all([
        updatePromise,
        deletePromise,
      ]);

      const [storedEvent] = await database
        .select({ announcementRoleIds: eventInstances.announcementRoleIds })
        .from(eventInstances)
        .where(eq(eventInstances.id, raceAnnouncementId));
      const storedRole = await database.query.roles.findFirst({
        columns: { id: true },
        where: { id: raceRoleId, tenantId },
      });

      if (updateResult.status === 'success') {
        expect(deleteResult).toMatchObject({
          error: {
            _tag: 'RpcBadRequestError',
            reason: 'roleInUseByEventAnnouncement',
          },
          status: 'failure',
        });
        expect(storedEvent?.announcementRoleIds).toEqual([raceRoleId]);
        expect(storedRole).toEqual({ id: raceRoleId });
      } else {
        expect(updateResult.error).toMatchObject({
          _tag: 'RpcBadRequestError',
          reason: 'invalidAnnouncementRole',
        });
        expect(deleteResult).toEqual({ status: 'success' });
        expect(storedEvent?.announcementRoleIds).toEqual([]);
        expect(storedRole).toBeUndefined();
      }
    } catch (error) {
      recordFailure(error);
    } finally {
      if (!lockReleased) {
        try {
          await lockClient.query('ROLLBACK');
          lockReleased = true;
        } catch (error) {
          discardLockClient = true;
          recordFailure(error);
        }
      }
      try {
        // Destroy a client after a failed rollback so it cannot retain the lock.
        lockClient.release(discardLockClient);
      } catch (error) {
        recordFailure(error);
      }
      const settlements = await Promise.allSettled(operations);
      for (const settlement of settlements) {
        if (settlement.status === 'rejected') recordFailure(settlement.reason);
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(
        failures,
        'Announcement discovery role-lock scenario failed',
        { cause: failures[0] },
      );
    }
  });
});
