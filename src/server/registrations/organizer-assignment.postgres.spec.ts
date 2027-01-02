import type Stripe from 'stripe';

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
} from '@effect/vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { ConfigProvider, Effect, Layer } from 'effect';
import * as Headers from 'effect/http/Headers';
import { Rpc, RpcMessage } from 'effect/rpc';
import { Settings } from 'luxon';
import { Pool } from 'pg';
import StripeClientLibrary from 'stripe';

import { createId } from '../../db/create-id';
import { databaseLayer } from '../../db/database.layer';
import { createNodePgPoolConfig } from '../../db/pg-connection-config';
import { relations } from '../../db/relations';
import {
  addonToEventRegistrationOptions,
  emailOutbox,
  eventAddons,
  eventInstances,
  eventRegistrationAddonPurchaseLots,
  eventRegistrationAddonPurchases,
  eventRegistrationOptions,
  eventRegistrationQuestionAnswers,
  eventRegistrationQuestions,
  eventRegistrations,
  eventTemplateCategories,
  eventTemplates,
  registrationAcquisitionComponents,
  registrationAcquisitionPayments,
  registrationAcquisitions,
  roles,
  rolesToTenantUsers,
  tenants,
  transactions,
  users,
  usersToTenants,
} from '../../db/schema';
import {
  ALL_PERMISSIONS,
  type Permission,
} from '../../shared/permissions/permissions';
import {
  AppRpcs,
  RpcRequestContext,
  RpcRequestContextMiddleware,
  type RpcRequestContextShape,
} from '../../shared/rpc-contracts/app-rpcs';
import { EventRegistrationService } from '../effect/rpc/handlers/events/event-registration.service';
import { eventQueryHandlers } from '../effect/rpc/handlers/events/events-query.handlers';
import { eventRegistrationHandlers } from '../effect/rpc/handlers/events/events-registration.handlers';
import { RpcAccess } from '../effect/rpc/handlers/shared/rpc-access.service';
import { StripeClient } from '../stripe-client';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for PostgreSQL integration tests');
}

type TestDatabase = NodePgDatabase<typeof relations>;

/** Nothing in these tests may reach Stripe: organizer sign-ups are free. */
class UnreachableStripeHttpClient extends StripeClientLibrary.HttpClient {
  override getClientName(): string {
    return 'evorto-organizer-assignment-test';
  }

  override makeRequest(): Promise<never> {
    return Promise.reject(new Error('Unexpected Stripe request'));
  }
}

const DAY = 24 * 60 * 60 * 1000;

interface Member {
  communicationEmail: string;
  firstName: string;
  id: string;
  lastName: string;
}

interface World {
  adminId: string;
  categoryId: string;
  domain: string;
  eventId: string;
  eventTitle: string;
  organizerOptionId: string;
  participantOptionId: string;
  roleId: string;
  suffix: string;
  templateId: string;
  tenantId: string;
  userIds: string[];
}

const makeConfigLayer = (url: string) =>
  ConfigProvider.layer(
    ConfigProvider.fromEnv({
      env: Object.fromEntries([
        ['BASE_URL', 'https://organizers.example'],
        ['CLIENT_ID', 'client-id'],
        ['CLIENT_SECRET', 'client-secret'],
        ['DATABASE_TLS_REQUIRED', 'false'],
        ['DATABASE_URL', url],
        ['ISSUER_BASE_URL', 'https://issuer.example'],
        ['SECRET', 'test-secret'],
      ]),
    }),
  );

const makeServiceLayer = (url: string, stripe: Stripe) => {
  const configLayer = makeConfigLayer(url);
  return Layer.mergeAll(
    configLayer,
    databaseLayer.pipe(Layer.provide(configLayer)),
    Layer.succeed(StripeClient, stripe),
    EventRegistrationService.Default,
    RpcAccess.Default,
  );
};

const rpcOptions = (tag: string) => {
  const rpc = [...AppRpcs.requests.values()].find(
    (candidate) => candidate._tag === tag,
  );
  if (!rpc) throw new Error(`Missing RPC ${tag}`);
  return {
    client: new Rpc.ServerClient(1),
    headers: Headers.empty,
    requestId: RpcMessage.RequestId(1),
    rpc: rpc.middleware(RpcRequestContextMiddleware),
  };
};

const makeContext = ({
  authenticated = true,
  permissions,
  userId,
  world,
}: {
  authenticated?: boolean;
  permissions: readonly Permission[];
  userId: string;
  world: World;
}) =>
  ({
    authData: {},
    authenticated,
    permissions,
    tenant: {
      cancellationDeadlineHoursBeforeStart: 120,
      currency: 'EUR',
      defaultLocation: undefined,
      discountProviders: { esnCard: { config: {}, status: 'disabled' } },
      domain: world.domain,
      emailSenderEmail: undefined,
      emailSenderName: undefined,
      faviconUrl: undefined,
      id: world.tenantId,
      legalNoticeText: undefined,
      legalNoticeUrl: undefined,
      logoUrl: undefined,
      maxActiveRegistrationsPerUser: 0,
      name: `Organizers ${world.suffix}`,
      privacyPolicyText: undefined,
      privacyPolicyUrl: undefined,
      receiptSettings: { allowOther: false, receiptCountries: ['DE'] },
      refundFeesOnCancellation: true,
      seoDescription: undefined,
      seoTitle: undefined,
      stripeAccountId: undefined,
      termsText: undefined,
      termsUrl: undefined,
      theme: 'evorto',
      timezone: 'Europe/Berlin',
      transferDeadlineHoursBeforeStart: 0,
    },
    user: {
      auth0Id: `auth0|${userId}`,
      communicationEmail: `${userId}.admin@example.com`,
      email: `${userId}.login@example.com`,
      firstName: 'Admin',
      homeTenantId: world.tenantId,
      homeTenantName: `Organizers ${world.suffix}`,
      iban: undefined,
      id: userId,
      lastName: 'Tester',
      paypalEmail: undefined,
      permissions,
      roleIds: [],
    },
    userAssigned: true,
  }) satisfies RpcRequestContextShape;

type Outcome<A> =
  | { error: { _tag: string; message: string }; status: 'failure' }
  | { status: 'success'; value: A };

describe('organizer assignment against PostgreSQL', () => {
  let database: TestDatabase;
  let pool: Pool;
  let serviceLayer: ReturnType<typeof makeServiceLayer>;
  const worlds: World[] = [];

  beforeAll(() => {
    pool = new Pool(createNodePgPoolConfig({ databaseUrl }));
    database = drizzle({ client: pool, relations });
    serviceLayer = makeServiceLayer(
      databaseUrl,
      new StripeClientLibrary('sk_test_unused', {
        httpClient: new UnreachableStripeHttpClient(),
      }),
    );
  });

  afterEach(async () => {
    // Worlds are independent; clean them as soon as a test is done.
    for (const world of worlds.splice(0)) {
      await cleanWorld(database, world);
    }
  });

  afterAll(async () => {
    await pool.end();
  });

  const seedWorld = async ({
    eventEnd = new Date(Date.now() + 8 * DAY),
    eventStart = new Date(Date.now() + 7 * DAY),
    optionOverrides = {},
    spots = 2,
  }: {
    eventEnd?: Date;
    eventStart?: Date;
    optionOverrides?: Partial<typeof eventRegistrationOptions.$inferInsert>;
    spots?: number;
  } = {}): Promise<World> => {
    const suffix = createId().slice(0, 10);
    const world: World = {
      adminId: createId(),
      categoryId: createId(),
      domain: `${suffix}.organizers.example`,
      eventId: createId(),
      eventTitle: `Organizer fixture ${suffix}`,
      organizerOptionId: createId(),
      participantOptionId: createId(),
      roleId: createId(),
      suffix,
      templateId: createId(),
      tenantId: createId(),
      userIds: [],
    };
    worlds.push(world);
    await database.transaction(async (tx) => {
      await tx.insert(tenants).values({
        domain: world.domain,
        id: world.tenantId,
        name: `Organizers ${suffix}`,
      });
      await tx.insert(users).values({
        auth0Id: `auth0|${world.adminId}`,
        communicationEmail: `${world.adminId}.admin@example.com`,
        email: `${world.adminId}.login@example.com`,
        firstName: 'Admin',
        id: world.adminId,
        lastName: 'Tester',
      });
      world.userIds.push(world.adminId);
      await tx.insert(usersToTenants).values({
        tenantId: world.tenantId,
        userId: world.adminId,
      });
      await tx.insert(roles).values({
        id: world.roleId,
        name: `Helpers ${suffix}`,
        tenantId: world.tenantId,
      });
      await tx.insert(eventTemplateCategories).values({
        icon: { iconColor: 0, iconName: 'circle' },
        id: world.categoryId,
        tenantId: world.tenantId,
        title: 'Organizer tests',
      });
      await tx.insert(eventTemplates).values({
        categoryId: world.categoryId,
        description: 'Organizer fixture template',
        icon: { iconColor: 0, iconName: 'circle' },
        id: world.templateId,
        tenantId: world.tenantId,
        title: 'Organizer fixture',
      });
      await tx.insert(eventInstances).values({
        creatorId: world.adminId,
        description: 'Organizer fixture event',
        end: eventEnd,
        icon: { iconColor: 0, iconName: 'circle' },
        id: world.eventId,
        reviewedAt: new Date(),
        reviewedBy: world.adminId,
        start: eventStart,
        status: 'APPROVED',
        templateId: world.templateId,
        tenantId: world.tenantId,
        title: world.eventTitle,
      });
      await tx.insert(eventRegistrationOptions).values([
        {
          closeRegistrationTime: new Date(Date.now() + 6 * DAY),
          eventId: world.eventId,
          id: world.organizerOptionId,
          isPaid: false,
          openRegistrationTime: new Date(Date.now() - DAY),
          organizingRegistration: true,
          price: 0,
          registrationMode: 'fcfs',
          roleIds: [world.roleId],
          spots,
          title: 'Helpers',
          ...optionOverrides,
        },
        {
          closeRegistrationTime: new Date(Date.now() + 6 * DAY),
          eventId: world.eventId,
          id: world.participantOptionId,
          isPaid: false,
          openRegistrationTime: new Date(Date.now() - DAY),
          organizingRegistration: false,
          price: 0,
          registrationMode: 'fcfs',
          spots: 10,
          title: 'Participants',
        },
      ]);
    });
    return world;
  };

  const seedMember = async (
    world: World,
    {
      firstName = 'Member',
      memberOfTenant = world,
      roleIds = [world.roleId],
    }: {
      firstName?: string;
      memberOfTenant?: World;
      roleIds?: readonly string[];
    } = {},
  ): Promise<Member> => {
    const id = createId();
    const member: Member = {
      communicationEmail: `${id}.contact@example.com`,
      firstName,
      id,
      lastName: `Lastname${world.suffix}`,
    };
    await database.transaction(async (tx) => {
      await tx.insert(users).values({
        auth0Id: `auth0|${id}`,
        communicationEmail: member.communicationEmail,
        email: `${id}.login@example.com`,
        firstName,
        id,
        lastName: member.lastName,
      });
      const [membership] = await tx
        .insert(usersToTenants)
        .values({ tenantId: memberOfTenant.tenantId, userId: id })
        .returning({ id: usersToTenants.id });
      if (!membership) throw new Error('Membership was not created');
      if (roleIds.length > 0) {
        await tx.insert(rolesToTenantUsers).values(
          roleIds.map((roleId) => ({
            roleId,
            tenantId: memberOfTenant.tenantId,
            userTenantId: membership.id,
          })),
        );
      }
    });
    world.userIds.push(id);
    return member;
  };

  const seedParticipantRegistration = async (world: World, member: Member) => {
    await database.insert(eventRegistrations).values({
      basePriceAtRegistration: 0,
      discountAmount: 0,
      eventId: world.eventId,
      registrationOptionId: world.participantOptionId,
      status: 'CONFIRMED',
      tenantId: world.tenantId,
      userId: member.id,
    });
    await database
      .update(eventRegistrationOptions)
      .set({ confirmedSpots: 1 })
      .where(eq(eventRegistrationOptions.id, world.participantOptionId));
  };

  const unpublish = (world: World) =>
    database
      .update(eventInstances)
      .set({ reviewedAt: null, reviewedBy: null, status: 'DRAFT' })
      .where(eq(eventInstances.id, world.eventId));

  const adminPermissions = [
    'events:organizeAll',
    'users:viewAll',
    'organizers:modify',
  ] as const;

  const addOrganizer = (
    world: World,
    userId: string,
    {
      asUserId = world.adminId,
      authenticated = true,
      optionId = world.organizerOptionId,
      permissions = adminPermissions,
    }: {
      asUserId?: string;
      authenticated?: boolean;
      optionId?: string;
      permissions?: readonly Permission[];
    } = {},
  ): Promise<Outcome<void>> =>
    Effect.runPromise(
      eventRegistrationHandlers['events.addOrganizer'](
        {
          eventId: world.eventId,
          registrationOptionId: optionId,
          userId,
        },
        rpcOptions('events.addOrganizer'),
      ).pipe(
        Effect.match({
          onFailure: (error) => ({ error, status: 'failure' as const }),
          onSuccess: (value) => ({ status: 'success' as const, value }),
        }),
        Effect.provide(serviceLayer),
        Effect.provideService(
          RpcRequestContext,
          makeContext({
            authenticated,
            permissions,
            userId: asUserId,
            world,
          }),
        ),
      ),
    );

  const removeOrganizer = (
    world: World,
    registrationId: string,
    expectedUserId: string,
    permissions: readonly Permission[] = adminPermissions,
  ): Promise<Outcome<void>> =>
    Effect.runPromise(
      eventRegistrationHandlers['events.removeOrganizer'](
        { eventId: world.eventId, expectedUserId, registrationId },
        rpcOptions('events.removeOrganizer'),
      ).pipe(
        Effect.match({
          onFailure: (error) => ({ error, status: 'failure' as const }),
          onSuccess: (value) => ({ status: 'success' as const, value }),
        }),
        Effect.provide(serviceLayer),
        Effect.provideService(
          RpcRequestContext,
          makeContext({ permissions, userId: world.adminId, world }),
        ),
      ),
    );

  const findCandidates = (
    world: World,
    search: string,
    {
      authenticated = true,
      eventId = world.eventId,
      optionId = world.organizerOptionId,
      permissions = adminPermissions,
    }: {
      authenticated?: boolean;
      eventId?: string;
      optionId?: string;
      permissions?: readonly Permission[];
    } = {},
  ) =>
    Effect.runPromise(
      eventQueryHandlers['events.findOrganizerCandidates'](
        { eventId, registrationOptionId: optionId, search },
        rpcOptions('events.findOrganizerCandidates'),
      ).pipe(
        Effect.match({
          onFailure: (error) => ({ error, status: 'failure' as const }),
          onSuccess: (value) => ({ status: 'success' as const, value }),
        }),
        Effect.provide(serviceLayer),
        Effect.provideService(
          RpcRequestContext,
          makeContext({
            authenticated,
            permissions,
            userId: world.adminId,
            world,
          }),
        ),
      ),
    );

  const registrationsOf = (world: World, userId?: string) =>
    database.query.eventRegistrations.findMany({
      where: {
        eventId: world.eventId,
        tenantId: world.tenantId,
        ...(userId && { userId }),
      },
    });

  const confirmedSpotsOf = (optionId: string) =>
    database.query.eventRegistrationOptions
      .findFirst({ columns: { confirmedSpots: true }, where: { id: optionId } })
      .then((option) => option?.confirmedSpots);

  const firstStatusOf = (world: World, userId: string) =>
    registrationsOf(world, userId).then((rows) => rows[0]?.status);

  const added = (...input: Parameters<typeof addOrganizer>) =>
    addOrganizer(...input).then((outcome) => outcome.status);

  const mailsOf = (world: World) =>
    database.query.emailOutbox.findMany({
      where: { tenantId: world.tenantId },
    });

  const expectFailure = (outcome: Outcome<unknown>, tag: string) => {
    expect(outcome.status).toBe('failure');
    if (outcome.status !== 'failure') throw new Error('Expected a failure');
    expect(outcome.error._tag).toBe(tag);
    return outcome.error;
  };

  const waitForBlockedRequest = async (writerPid: number) => {
    await expect
      .poll(
        async () => {
          const blocked = await pool.query(
            `SELECT 1 FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
               AND $1::int = ANY(pg_blocking_pids(pid))`,
            [writerPid],
          );
          return blocked.rowCount;
        },
        { timeout: 3000 },
      )
      .toBe(1);
  };

  for (const action of ['add', 'remove'] as const) {
    it.each(['before the request', 'during the lock wait'] as const)(
      `queues one organizer ${action} notice to the current address when the profile changes %s`,
      async (timing) => {
        const world = await seedWorld();
        const member = await seedMember(world);
        if (action === 'remove') {
          expect(await added(world, member.id)).toBe('success');
        }
        const [registration] = await registrationsOf(world, member.id);
        const runAction = () => {
          if (action === 'add') return added(world, member.id);
          if (!registration) throw new Error('Missing organizer registration');
          return removeOrganizer(world, registration.id, member.id).then(
            (outcome) => outcome.status,
          );
        };
        const currentEmail = `${member.id}.updated@example.com`;
        const updateContact = async () => {
          await database
            .update(users)
            .set({ communicationEmail: currentEmail })
            .where(eq(users.id, member.id));
          expect(
            await database.query.users.findFirst({
              columns: { communicationEmail: true },
              where: { id: member.id },
            }),
          ).toEqual({ communicationEmail: currentEmail });
        };

        if (timing === 'before the request') {
          await updateContact();
          expect(await runAction()).toBe('success');
        } else {
          let pending: ReturnType<typeof runAction> | undefined;
          try {
            await database.transaction(async (tx) => {
              const [writer] = await tx
                .select({ pid: sql<number>`pg_backend_pid()` })
                .from(eventRegistrationOptions)
                .where(eq(eventRegistrationOptions.id, world.organizerOptionId))
                .for('update');
              if (!writer) throw new Error('Missing option lock');
              pending = runAction();
              await waitForBlockedRequest(writer.pid);
              // Commit on another connection before releasing the option.
              await updateContact();
              await waitForBlockedRequest(writer.pid);
            });
            expect(await pending).toBe('success');
          } finally {
            await pending;
          }
        }

        const adding = action === 'add';
        expect(await registrationsOf(world, member.id)).toMatchObject([
          { status: adding ? 'CONFIRMED' : 'CANCELLED' },
        ]);
        expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(
          adding ? 1 : 0,
        );
        const kind = adding ? 'registrationConfirmed' : 'registrationCancelled';
        const notices = await mailsOf(world);
        expect(notices).toHaveLength(adding ? 1 : 2);
        expect(notices.filter((notice) => notice.kind === kind)).toMatchObject([
          { attempts: 0, status: 'queued', toEmail: currentEmail },
        ]);
      },
    );
  }

  it('refuses removal when the locked organizer choice becomes a participant choice', async () => {
    const world = await seedWorld();
    const member = await seedMember(world);
    expect(await added(world, member.id)).toBe('success');
    const before = await registrationsOf(world, member.id);
    const [registration] = before;
    if (!registration) throw new Error('Registration missing');
    const mails = await mailsOf(world);
    const option = () =>
      database.query.eventRegistrationOptions.findFirst({
        columns: {
          confirmedSpots: true,
          organizingRegistration: true,
          reservedSpots: true,
          spots: true,
        },
        where: { id: world.organizerOptionId },
      });
    const original = await option();
    expect(original).toMatchObject({
      confirmedSpots: 1,
      organizingRegistration: true,
    });
    let pending: Promise<Outcome<void>> | undefined;
    try {
      await database.transaction(async (tx) => {
        const [writer] = await tx
          .select({ pid: sql<number>`pg_backend_pid()` })
          .from(eventRegistrationOptions)
          .where(eq(eventRegistrationOptions.id, world.organizerOptionId))
          .for('update');
        if (!writer) throw new Error('Missing option lock');
        // The manager has the three organizer grants without ticket cancellation.
        pending = removeOrganizer(world, registration.id, member.id);
        await waitForBlockedRequest(writer.pid);
        await tx
          .update(eventRegistrationOptions)
          .set({ organizingRegistration: false })
          .where(eq(eventRegistrationOptions.id, world.organizerOptionId));
      });
      if (!pending) throw new Error('Missing organizer request');
      const error = expectFailure(
        await pending,
        'EventRegistrationConflictError',
      );
      expect(error.message).toContain('no longer a confirmed organizer');
      expect(await registrationsOf(world, member.id)).toEqual(before);
      expect(await option()).toEqual({
        ...original,
        organizingRegistration: false,
      });
      expect(await mailsOf(world)).toEqual(mails);
    } finally {
      await pending;
    }
  });

  it.each(['add', 'remove'] as const)(
    'refuses organizer %s when the rescheduled cutoff is reached during a lock wait',
    async (operation) => {
      const removing = operation === 'remove';
      const cutoff = Date.now() + DAY;
      const world = await seedWorld({
        eventEnd: new Date(cutoff + 2 * DAY),
        eventStart: new Date(removing ? cutoff + DAY : cutoff - DAY),
      });
      const member = await seedMember(world);
      if (removing) expect(await added(world, member.id)).toBe('success');
      const before = await registrationsOf(world, member.id);
      const mails = await mailsOf(world);
      const previousNow = Settings.now;
      let now = cutoff - 1;
      let pending: Promise<Outcome<void>> | undefined;
      try {
        Settings.now = () => now;
        await database.transaction(async (tx) => {
          const [writer] = await tx
            .select({ pid: sql<number>`pg_backend_pid()` })
            .from(tenants)
            .where(eq(tenants.id, world.tenantId))
            .for('update');
          if (!writer) throw new Error('Missing tenant lock');
          const [registration] = before;
          if (removing && !registration)
            throw new Error('Registration missing');
          pending = registration
            ? removeOrganizer(world, registration.id, member.id)
            : addOrganizer(world, member.id);

          // Wait for the RPC to pass preflight. Neither a fresh clock alone
          // nor a fresh event alone can detect this cutoff.
          await waitForBlockedRequest(writer.pid);
          await tx
            .update(eventInstances)
            .set(
              removing
                ? { start: new Date(cutoff) }
                : { end: new Date(cutoff) },
            )
            .where(eq(eventInstances.id, world.eventId));
          now = cutoff;
        });
        if (!pending) throw new Error('Missing organizer request');
        const error = expectFailure(
          await pending,
          'EventRegistrationConflictError',
        );
        expect(error.message).toContain(
          removing ? 'can no longer be cancelled' : 'already ended',
        );
        expect(await registrationsOf(world, member.id)).toEqual(before);
        expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(
          removing ? 1 : 0,
        );
        expect(await mailsOf(world)).toEqual(mails);
      } finally {
        Settings.now = previousNow;
        await pending;
      }
    },
  );

  it('excludes the acting admin and reserves direct changes to their sign-up for another manager', async () => {
    const world = await seedWorld({ optionOverrides: { roleIds: [] } });
    const manager = await seedMember(world);
    const other = { ...world, adminId: manager.id };
    const email = world.adminId + '.login@example.com';
    expect(
      await findCandidates(world, email, { permissions: ALL_PERMISSIONS }),
    ).toEqual({ status: 'success', value: [] });
    expect(await findCandidates(other, email)).toMatchObject({
      status: 'success',
      value: [{ id: world.adminId }],
    });
    expectFailure(
      await addOrganizer(world, world.adminId, {
        permissions: ALL_PERMISSIONS,
      }),
      'RpcForbiddenError',
    );
    expect(await registrationsOf(world)).toEqual([]);
    expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(0);
    expect(await mailsOf(world)).toEqual([]);

    expect(await added(other, world.adminId)).toBe('success');
    const [registration] = await registrationsOf(world);
    if (!registration) throw new Error('Registration missing');
    const mails = await mailsOf(world);
    expectFailure(
      await removeOrganizer(
        world,
        registration.id,
        world.adminId,
        ALL_PERMISSIONS,
      ),
      'RpcForbiddenError',
    );
    expectFailure(
      await removeOrganizer(
        world,
        registration.id,
        manager.id,
        ALL_PERMISSIONS,
      ),
      'EventRegistrationNotFoundError',
    );
    expect(await registrationsOf(world)).toEqual([registration]);
    expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(1);
    expect(await mailsOf(world)).toEqual(mails);
    const removal = await removeOrganizer(
      other,
      registration.id,
      world.adminId,
    );
    expect(removal.status).toBe('success');
    expect(await firstStatusOf(world, world.adminId)).toBe('CANCELLED');
    expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(0);
  });

  describe('adding an organizer', () => {
    it('confirms the person, takes the place, records the acquisition and mails the added person', async () => {
      const world = await seedWorld();
      const member = await seedMember(world);

      const outcome = await addOrganizer(world, member.id);

      expect(outcome.status).toBe('success');
      const [registration] = await registrationsOf(world, member.id);
      expect(registration).toMatchObject({
        guestCount: 0,
        registrationOptionId: world.organizerOptionId,
        status: 'CONFIRMED',
      });
      expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(1);
      const acquisitions =
        await database.query.registrationAcquisitions.findMany({
          where: { registrationId: registration?.id ?? '' },
        });
      expect(acquisitions).toHaveLength(1);
      expect(acquisitions[0]).toMatchObject({
        kind: 'initial',
        ownerUserId: member.id,
        spotCount: 1,
      });
      const mails = await mailsOf(world);
      expect(mails).toHaveLength(1);
      expect(mails[0]).toMatchObject({
        kind: 'registrationConfirmed',
        subject: `You were added as an organizer: ${world.eventTitle}`,
        toEmail: member.communicationEmail,
      });
      expect(mails[0]?.html).toContain('You&#x27;re on the organizer team');
    });

    it('lets exactly one of two administrators take the last place', async () => {
      const world = await seedWorld({ spots: 1 });
      const first = await seedMember(world, { firstName: 'First' });
      const second = await seedMember(world, { firstName: 'Second' });

      const outcomes = await Promise.all([
        addOrganizer(world, first.id),
        addOrganizer(world, second.id),
      ]);

      expect(
        outcomes.filter(({ status }) => status === 'success'),
      ).toHaveLength(1);
      const failure = outcomes.find(({ status }) => status === 'failure');
      if (failure?.status !== 'failure') throw new Error('Expected a failure');
      expect(failure.error).toMatchObject({
        _tag: 'EventRegistrationConflictError',
        message: 'There are no places left in this organizer choice.',
      });
      expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(1);
      expect(
        await registrationsOf(world).then((rows) =>
          rows.filter(({ status }) => status === 'CONFIRMED'),
        ),
      ).toHaveLength(1);
    });

    it('creates one sign-up when the same person is added twice at once', async () => {
      const world = await seedWorld({ spots: 3 });
      const member = await seedMember(world);

      const outcomes = await Promise.all([
        addOrganizer(world, member.id),
        addOrganizer(world, member.id),
      ]);

      expect(
        outcomes.filter(({ status }) => status === 'success'),
      ).toHaveLength(1);
      const failure = outcomes.find(({ status }) => status === 'failure');
      if (failure?.status !== 'failure') throw new Error('Expected a failure');
      expect(failure.error.message).toBe(
        'This person already has a sign-up for this event. A person can only have one, so end that sign-up first.',
      );
      expect(await registrationsOf(world, member.id)).toHaveLength(1);
      expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(1);
      expect(await mailsOf(world)).toHaveLength(1);
    });

    it('refuses a person who already has a participant sign-up', async () => {
      const world = await seedWorld();
      const member = await seedMember(world);
      await seedParticipantRegistration(world, member);

      const outcome = await addOrganizer(world, member.id);

      expect(
        expectFailure(outcome, 'EventRegistrationConflictError').message,
      ).toContain('already has a sign-up');
      expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(0);
    });

    it('adds a member whose roles do not include the choice', async () => {
      const world = await seedWorld();
      const member = await seedMember(world, { roleIds: [] });

      expect(await added(world, member.id)).toBe('success');

      const [registration] = await registrationsOf(world, member.id);
      expect(registration).toMatchObject({ status: 'CONFIRMED' });
      expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(1);
      expect(await mailsOf(world)).toHaveLength(1);
    });

    it('refuses a user of another organization and an option of another organization', async () => {
      const world = await seedWorld();
      const other = await seedWorld();
      const foreignMember = await seedMember(other, {
        memberOfTenant: other,
        roleIds: [other.roleId],
      });
      const member = await seedMember(world);

      const outsider = await addOrganizer(world, foreignMember.id);
      expect(
        expectFailure(outsider, 'EventRegistrationNotFoundError').message,
      ).toBe('This person is not a member of this organization.');

      // The administrator belongs to `world`; the option belongs to `other`.
      const foreignOption = await addOrganizer(world, member.id, {
        optionId: other.organizerOptionId,
      });
      expectFailure(foreignOption, 'EventRegistrationNotFoundError');
      expect(await registrationsOf(other)).toHaveLength(0);
      expect(await confirmedSpotsOf(other.organizerOptionId)).toBe(0);
    });

    it('refuses a paid organizer choice', async () => {
      const world = await seedWorld({
        optionOverrides: { isPaid: true, price: 500 },
      });
      const member = await seedMember(world);
      expectFailure(
        await findCandidates(world, member.communicationEmail),
        'EventRegistrationNotFoundError',
      );

      const outcome = await addOrganizer(world, member.id);

      expect(
        expectFailure(outcome, 'EventRegistrationConflictError').message,
      ).toContain('free organizer choices');
      expect(await registrationsOf(world, member.id)).toHaveLength(0);
    });

    it('refuses a participant choice', async () => {
      const world = await seedWorld();
      const member = await seedMember(world, { roleIds: [] });

      const outcome = await addOrganizer(world, member.id, {
        optionId: world.participantOptionId,
      });

      expectFailure(outcome, 'EventRegistrationConflictError');
      expect(await registrationsOf(world, member.id)).toHaveLength(0);
    });

    it('allows adding after the sign-up window closed but not after the event ended', async () => {
      const closed = await seedWorld({
        optionOverrides: {
          closeRegistrationTime: new Date(Date.now() - 2 * DAY),
          openRegistrationTime: new Date(Date.now() - 4 * DAY),
        },
      });
      const closedMember = await seedMember(closed);
      expect(await added(closed, closedMember.id)).toBe('success');

      const ended = await seedWorld({
        eventEnd: new Date(Date.now() - DAY),
        eventStart: new Date(Date.now() - 2 * DAY),
      });
      const endedMember = await seedMember(ended);
      const outcome = await addOrganizer(ended, endedMember.id);
      expect(
        expectFailure(outcome, 'EventRegistrationConflictError').message,
      ).toContain('already ended');
      expect(await registrationsOf(ended)).toHaveLength(0);
    });

    it('refuses an event that is not published', async () => {
      const world = await seedWorld();
      await unpublish(world);
      const member = await seedMember(world);

      const outcome = await addOrganizer(world, member.id);

      expectFailure(outcome, 'EventRegistrationConflictError');
      expect(await registrationsOf(world)).toHaveLength(0);
    });

    it('confirms an application-mode choice directly', async () => {
      const world = await seedWorld({
        optionOverrides: { registrationMode: 'application' },
      });
      const member = await seedMember(world);

      const outcome = await addOrganizer(world, member.id);

      expect(outcome.status).toBe('success');
      const [registration] = await registrationsOf(world, member.id);
      expect(registration?.status).toBe('CONFIRMED');
      expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(1);
      const [mail] = await mailsOf(world);
      expect(mail?.kind).toBe('registrationConfirmed');
    });

    it.each([true, false])(
      'refuses lookup and a stale assignment after adding a question (required: %s)',
      async (required) => {
        const world = await seedWorld();
        const member = await seedMember(world);
        const before = await findCandidates(world, member.communicationEmail);
        expect(
          before.status === 'success' && before.value.map(({ id }) => id),
        ).toEqual([member.id]);
        await database.insert(eventRegistrationQuestions).values({
          eventId: world.eventId,
          registrationOptionId: world.organizerOptionId,
          required,
          title: 'Dietary needs',
        });
        expectFailure(
          await findCandidates(world, member.communicationEmail),
          'EventRegistrationNotFoundError',
        );
        expect(
          expectFailure(
            await addOrganizer(world, member.id),
            'EventRegistrationConflictError',
          ).message,
        ).toContain('sign-up questions');
        expect(await registrationsOf(world)).toHaveLength(0);
        expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(0);
        expect(await mailsOf(world)).toHaveLength(0);
      },
    );

    it('takes included add-ons out of stock', async () => {
      const world = await seedWorld();
      const addOnId = createId();
      await database.insert(eventAddons).values({
        allowMultiple: false,
        allowPurchaseBeforeEvent: false,
        allowPurchaseDuringEvent: false,
        allowPurchaseDuringRegistration: false,
        eventId: world.eventId,
        id: addOnId,
        isPaid: false,
        maxQuantityPerUser: 1,
        price: 0,
        title: 'Helper shirt',
        totalAvailableQuantity: 3,
      });
      await database.insert(addonToEventRegistrationOptions).values({
        addonId: addOnId,
        eventId: world.eventId,
        includedQuantity: 1,
        optionalPurchaseQuantity: 0,
        registrationOptionId: world.organizerOptionId,
      });
      const member = await seedMember(world);

      const outcome = await addOrganizer(world, member.id);

      expect(outcome.status).toBe('success');
      const addOn = await database.query.eventAddons.findFirst({
        where: { id: addOnId },
      });
      expect(addOn?.totalAvailableQuantity).toBe(2);
      const purchases =
        await database.query.eventRegistrationAddonPurchases.findMany({
          where: { tenantId: world.tenantId },
        });
      expect(purchases).toHaveLength(1);
      expect(purchases[0]).toMatchObject({
        addonId: addOnId,
        includedQuantity: 1,
        purchasedQuantity: 0,
      });
    });

    it('finds and adds a member without a sign-up role who reached the personal limit, once', async () => {
      const world = await seedWorld();
      const token = `Lim${world.suffix}`;
      const member = await seedMember(world, { firstName: token, roleIds: [] });
      // Another event of the same organization with a current sign-up.
      const otherEventId = createId();
      const otherOptionId = createId();
      await database.insert(eventInstances).values({
        creatorId: world.adminId,
        description: 'Second event',
        end: new Date(Date.now() + 10 * DAY),
        icon: { iconColor: 0, iconName: 'circle' },
        id: otherEventId,
        reviewedAt: new Date(),
        reviewedBy: world.adminId,
        start: new Date(Date.now() + 9 * DAY),
        status: 'APPROVED',
        templateId: world.templateId,
        tenantId: world.tenantId,
        title: 'Second event',
      });
      await database.insert(eventRegistrationOptions).values({
        closeRegistrationTime: new Date(Date.now() + 6 * DAY),
        eventId: otherEventId,
        id: otherOptionId,
        isPaid: false,
        openRegistrationTime: new Date(Date.now() - DAY),
        organizingRegistration: false,
        price: 0,
        registrationMode: 'fcfs',
        spots: 5,
        title: 'Elsewhere',
      });
      await database.insert(eventRegistrations).values({
        basePriceAtRegistration: 0,
        discountAmount: 0,
        eventId: otherEventId,
        registrationOptionId: otherOptionId,
        status: 'CONFIRMED',
        tenantId: world.tenantId,
        userId: member.id,
      });
      await database
        .update(tenants)
        .set({ maxActiveRegistrationsPerUser: 1 })
        .where(eq(tenants.id, world.tenantId));

      const search = await findCandidates(world, token);
      expect(
        search.status === 'success' &&
          search.value.map(({ alreadySignedUp, id }) => [id, alreadySignedUp]),
      ).toEqual([[member.id, false]]);

      expect(await added(world, member.id)).toBe('success');
      const registrations = await registrationsOf(world, member.id);
      expect(registrations).toHaveLength(1);
      expect(registrations[0]).toMatchObject({ status: 'CONFIRMED' });
      expect(await mailsOf(world)).toHaveLength(1);

      // A second assignment is a duplicate and changes nothing.
      const duplicate = await addOrganizer(world, member.id);
      expect(
        expectFailure(duplicate, 'EventRegistrationConflictError').message,
      ).toContain('already has a sign-up');
      expect(await registrationsOf(world, member.id)).toHaveLength(1);
      expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(1);
      expect(await mailsOf(world)).toHaveLength(1);
    });

    it('rejects anonymous callers and does not grant assignment through a confirmed sign-up', async () => {
      const world = await seedWorld();
      const member = await seedMember(world);

      expectFailure(
        await addOrganizer(world, member.id, { permissions: [] }),
        'RpcForbiddenError',
      );
      expectFailure(
        await addOrganizer(world, member.id, {
          authenticated: false,
          permissions: [],
        }),
        'RpcUnauthorizedError',
      );
      expect(await registrationsOf(world)).toHaveLength(0);

      // A confirmed organizer has no organizer-management rights of their own.
      const organizer = await seedMember(world, { firstName: 'Organizer' });
      expect(await added(world, organizer.id)).toBe('success');
      const another = await seedMember(world, { firstName: 'Another' });
      expectFailure(
        await addOrganizer(world, another.id, {
          asUserId: organizer.id,
          permissions: [],
        }),
        'RpcForbiddenError',
      );
      expect(await registrationsOf(world, another.id)).toHaveLength(0);
    });
  });

  describe('removing an organizer', () => {
    it('frees the place once when two removals race, sends one mail and allows adding again', async () => {
      const world = await seedWorld({ spots: 1 });
      const member = await seedMember(world);
      expect(await added(world, member.id)).toBe('success');
      const [registration] = await registrationsOf(world, member.id);
      if (!registration) throw new Error('Registration missing');

      const outcomes = await Promise.all([
        removeOrganizer(world, registration.id, member.id),
        removeOrganizer(world, registration.id, member.id),
      ]);

      // The loser either sees the finished removal (a no-op success) or a
      // typed refusal; neither frees a second place or sends a second mail.
      expect(
        outcomes.filter(({ status }) => status === 'success').length,
      ).toBeGreaterThanOrEqual(1);
      for (const outcome of outcomes) {
        if (outcome.status === 'failure') {
          expect([
            'EventRegistrationConflictError',
            'EventRegistrationNotFoundError',
          ]).toContain(outcome.error._tag);
        }
      }
      expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(0);
      expect(await firstStatusOf(world, member.id)).toBe('CANCELLED');
      const mails = await mailsOf(world);
      const cancellationMails = mails.filter(
        ({ kind }) => kind === 'registrationCancelled',
      );
      expect(cancellationMails).toHaveLength(1);
      expect(cancellationMails[0]).toMatchObject({
        subject: `Removed from the organizer team: ${world.eventTitle}`,
        toEmail: member.communicationEmail,
      });
      expect(cancellationMails[0]?.text).toContain(
        'You were removed from the organizer team',
      );
      expect(cancellationMails[0]?.text).not.toContain('refund');

      const again = await addOrganizer(world, member.id);
      expect(again.status).toBe('success');
      expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(1);
    });

    it('refuses a participant sign-up and a mismatched person', async () => {
      const world = await seedWorld();
      const participant = await seedMember(world, { roleIds: [] });
      await seedParticipantRegistration(world, participant);
      const [participantRegistration] = await registrationsOf(
        world,
        participant.id,
      );
      if (!participantRegistration) throw new Error('Registration missing');

      const refused = await removeOrganizer(
        world,
        participantRegistration.id,
        participant.id,
      );
      expectFailure(refused, 'EventRegistrationConflictError');

      const organizer = await seedMember(world);
      expect(await added(world, organizer.id)).toBe('success');
      const [registration] = await registrationsOf(world, organizer.id);
      if (!registration) throw new Error('Registration missing');
      const wrongPerson = await removeOrganizer(
        world,
        registration.id,
        participant.id,
      );
      expectFailure(wrongPerson, 'EventRegistrationNotFoundError');
      expect(await firstStatusOf(world, organizer.id)).toBe('CONFIRMED');
    });

    it('rejects removal without management grants', async () => {
      const world = await seedWorld();
      const member = await seedMember(world);
      expect(await added(world, member.id)).toBe('success');
      const [registration] = await registrationsOf(world, member.id);
      if (!registration) throw new Error('Registration missing');

      const outcome = await removeOrganizer(
        world,
        registration.id,
        member.id,
        [],
      );

      expectFailure(outcome, 'RpcForbiddenError');
      expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(1);
    });

    it('needs the cancellation permission when the sign-up includes a payment', async () => {
      const world = await seedWorld();
      const member = await seedMember(world);
      expect(await added(world, member.id)).toBe('success');
      const [registration] = await registrationsOf(world, member.id);
      if (!registration) throw new Error('Registration missing');
      await database.insert(transactions).values({
        amount: 500,
        appFee: 0,
        comment: 'Paid add-on',
        currency: 'EUR',
        eventId: world.eventId,
        eventRegistrationId: registration.id,
        executiveUserId: member.id,
        method: 'stripe',
        status: 'successful',
        targetUserId: member.id,
        tenantId: world.tenantId,
        type: 'addon',
      });

      const outcome = await removeOrganizer(world, registration.id, member.id);

      expect(
        expectFailure(outcome, 'EventRegistrationConflictError').message,
      ).toContain('includes a payment');
      expect(await firstStatusOf(world, member.id)).toBe('CONFIRMED');
      expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(1);
    });

    it('leaves the mail of an ordinary ticket cancellation unchanged', async () => {
      const world = await seedWorld();
      const member = await seedMember(world);
      expect(await added(world, member.id)).toBe('success');
      const [registration] = await registrationsOf(world, member.id);
      if (!registration) throw new Error('Registration missing');

      await Effect.runPromise(
        eventRegistrationHandlers['events.cancelEventRegistration'](
          {
            eventId: world.eventId,
            expectedPaymentPending: false,
            expectedStatus: 'CONFIRMED',
            expectedUserId: member.id,
            registrationId: registration.id,
          },
          rpcOptions('events.cancelEventRegistration'),
        ).pipe(
          Effect.provide(serviceLayer),
          Effect.provideService(
            RpcRequestContext,
            makeContext({
              permissions: ['events:organizeAll', 'events:cancelRegistrations'],
              userId: world.adminId,
              world,
            }),
          ),
        ),
      );

      const mails = await mailsOf(world);
      const cancellation = mails.find(
        ({ kind }) => kind === 'registrationCancelled',
      );
      expect(cancellation?.text).toContain(
        'An organizer cancelled your ticket',
      );
      expect(cancellation?.text).not.toContain('organizer team');
    });
  });

  describe('finding candidates', () => {
    it('matches names with or without accents and both emails after profile edits', async () => {
      const world = await seedWorld();
      const member = await seedMember(world, { firstName: 'Sofía' });
      await database
        .update(users)
        .set({ lastName: 'Müller' })
        .where(eq(users.id, member.id));

      for (const search of [
        'Sofía',
        'Muller',
        'MÜLLER',
        'sofia muller',
        member.communicationEmail,
        `${member.id}.login@example.com`,
      ]) {
        const result = await findCandidates(world, search);
        expect(
          result.status === 'success' && result.value.map(({ id }) => id),
          search,
        ).toEqual([member.id]);
      }
      const oldName = await findCandidates(world, member.lastName);
      expect(oldName.status === 'success' && oldName.value).toEqual([]);
    });

    it('searches only this organization without a role filter, escapes wildcards and marks sign-ups', async () => {
      const world = await seedWorld();
      const other = await seedWorld();
      const token = `Zq${world.suffix}`;
      const eligible = await seedMember(world, { firstName: `${token}a` });
      const signedUp = await seedMember(world, { firstName: `${token}b` });
      const roleless = await seedMember(world, {
        firstName: `${token}c`,
        roleIds: [],
      });
      await seedMember(other, {
        firstName: `${token}d`,
        memberOfTenant: other,
      });
      expect(await added(world, signedUp.id)).toBe('success');

      const outcome = await findCandidates(world, token);

      expect(outcome.status).toBe('success');
      if (outcome.status !== 'success') return;
      expect(
        outcome.value.map(({ alreadySignedUp, id }) => [id, alreadySignedUp]),
      ).toEqual([
        [eligible.id, false],
        [signedUp.id, true],
        [roleless.id, false],
      ]);
      expect(outcome.value[0]).toMatchObject({
        email: eligible.communicationEmail,
        firstName: `${token}a`,
        lastName: eligible.lastName,
      });

      const percent = await seedMember(world, {
        firstName: `Pc!%_${world.suffix}`,
      });
      await seedMember(world, { firstName: `Pc!XY${world.suffix}` });
      // A full-width percent folds to a literal percent before LIKE escaping.
      const escaped = await findCandidates(world, `Pc!％_${world.suffix}`);
      expect(
        escaped.status === 'success' && escaped.value.map(({ id }) => id),
      ).toEqual([percent.id]);
    });

    it('lists a person once whatever roles they and the choice have', async () => {
      const world = await seedWorld();
      const secondRoleId = createId();
      await database.insert(roles).values({
        id: secondRoleId,
        name: `Second ${world.suffix}`,
        tenantId: world.tenantId,
      });
      await database
        .update(eventRegistrationOptions)
        .set({ roleIds: [world.roleId, secondRoleId] })
        .where(eq(eventRegistrationOptions.id, world.organizerOptionId));
      const token = `Mr${world.suffix}`;
      const both = await seedMember(world, {
        firstName: token,
        roleIds: [world.roleId, secondRoleId],
      });
      const roleless = await seedMember(world, {
        firstName: `${token}x`,
        roleIds: [],
      });

      const outcome = await findCandidates(world, token);
      expect(
        outcome.status === 'success' &&
          outcome.value.map(({ id }) => id).toSorted(),
      ).toEqual([both.id, roleless.id].toSorted());
    });

    it('returns at most ten people', async () => {
      const world = await seedWorld();
      const token = `Many${world.suffix}`;
      for (let index = 0; index < 12; index += 1) {
        await seedMember(world, { firstName: `${token}${index}` });
      }
      const outcome = await findCandidates(world, token);
      expect(outcome.status === 'success' && outcome.value).toHaveLength(10);
    });

    it('is not found for a participant choice, another event or another organization', async () => {
      const world = await seedWorld();
      const other = await seedWorld();
      expectFailure(
        await findCandidates(world, 'Member', {
          optionId: world.participantOptionId,
        }),
        'EventRegistrationNotFoundError',
      );
      expectFailure(
        await findCandidates(world, 'Member', {
          eventId: other.eventId,
          optionId: other.organizerOptionId,
        }),
        'EventRegistrationNotFoundError',
      );
    });

    it('rejects anonymous callers and members without management grants', async () => {
      const world = await seedWorld();
      expectFailure(
        await findCandidates(world, 'Member', { permissions: [] }),
        'RpcForbiddenError',
      );
      expectFailure(
        await findCandidates(world, 'Member', {
          authenticated: false,
          permissions: [],
        }),
        'RpcUnauthorizedError',
      );
    });
  });

  describe('organize overview', () => {
    const overview = (
      world: World,
      permissions: readonly Permission[] = adminPermissions,
    ) =>
      Effect.runPromise(
        eventQueryHandlers['events.getOrganizeOverview'](
          { eventId: world.eventId },
          rpcOptions('events.getOrganizeOverview'),
        ).pipe(
          Effect.provide(serviceLayer),
          Effect.provideService(
            RpcRequestContext,
            makeContext({ permissions, userId: world.adminId, world }),
          ),
        ),
      );

    const issueOf = (world: World) =>
      overview(world).then(
        ({ organizerAssignment }) => organizerAssignment?.issue,
      );

    it.each(adminPermissions)(
      'withholds management and denies all three RPCs without %s',
      async (missing) => {
        const world = await seedWorld({ spots: 2 });
        const organizer = await seedMember(world);
        const candidate = await seedMember(world);
        expect(await added(world, organizer.id)).toBe('success');
        const [registration] = await registrationsOf(world, organizer.id);
        if (!registration) throw new Error('Registration missing');
        const permissions: Permission[] = [
          ...adminPermissions.filter((grant) => grant !== missing),
          'events:cancelRegistrations',
          'finance:manageReceipts',
        ];
        const result = await overview(world, permissions);
        expect(result.organizerAssignment).toBeNull();
        expect(result.registrationOptions).toContainEqual(
          expect.objectContaining({
            canCancelRegistrations: missing !== 'events:organizeAll',
            canRemoveOrganizers: false,
            registrationOptionId: world.organizerOptionId,
          }),
        );
        for (const outcome of [
          await findCandidates(world, candidate.communicationEmail, {
            permissions,
          }),
          await addOrganizer(world, candidate.id, { permissions }),
          await removeOrganizer(
            world,
            registration.id,
            organizer.id,
            permissions,
          ),
        ]) {
          expect(expectFailure(outcome, 'RpcForbiddenError')).toMatchObject({
            permission: missing,
          });
        }
        expect(await registrationsOf(world, candidate.id)).toHaveLength(0);
        expect(await firstStatusOf(world, organizer.id)).toBe('CONFIRMED');
        expect(await confirmedSpotsOf(world.organizerOptionId)).toBe(1);
      },
    );

    it('offers only free choices without questions and still allows removal after questions are added', async () => {
      const world = await seedWorld({ spots: 3 });
      const optionalId = createId();
      const requiredId = createId();
      await database.insert(eventRegistrationOptions).values(
        [optionalId, requiredId].map((id) => ({
          closeRegistrationTime: new Date(Date.now() + 6 * DAY),
          eventId: world.eventId,
          id,
          isPaid: false,
          openRegistrationTime: new Date(Date.now() - DAY),
          organizingRegistration: true,
          price: 0,
          registrationMode: 'fcfs' as const,
          spots: 4,
          title: id === optionalId ? 'Welcome' : 'Set-up',
        })),
      );
      await database.insert(eventRegistrationQuestions).values(
        [optionalId, requiredId].map((registrationOptionId) => ({
          eventId: world.eventId,
          registrationOptionId,
          required: registrationOptionId === requiredId,
          title: 'Anything to know?',
        })),
      );
      await database.insert(eventRegistrationOptions).values({
        closeRegistrationTime: new Date(Date.now() + 6 * DAY),
        eventId: world.eventId,
        id: createId(),
        isPaid: true,
        openRegistrationTime: new Date(Date.now() - DAY),
        organizingRegistration: true,
        price: 500,
        registrationMode: 'fcfs',
        spots: 4,
        title: 'Paid helpers',
      });
      const member = await seedMember(world);
      expect(await added(world, member.id)).toBe('success');

      const asAdmin = await overview(world);

      expect(asAdmin.organizerAssignment).toEqual({
        issue: null,
        options: [
          {
            availableSpots: 2,
            registrationOptionId: world.organizerOptionId,
            title: 'Helpers',
          },
        ],
      });
      const helpers = asAdmin.registrationOptions.find(
        ({ registrationOptionId }) =>
          registrationOptionId === world.organizerOptionId,
      );
      expect(helpers?.canRemoveOrganizers).toBe(true);
      expect(helpers?.users).toHaveLength(1);

      await database.insert(eventRegistrationQuestions).values({
        eventId: world.eventId,
        registrationOptionId: world.organizerOptionId,
        required: false,
        title: 'Arrival time?',
      });
      const excluded = await overview(world);
      expect(excluded.organizerAssignment).toEqual({
        issue: 'noAssignableOrganizerOption',
        options: [],
      });
      expect(
        excluded.registrationOptions.find(
          (option) => option.registrationOptionId === world.organizerOptionId,
        )?.canRemoveOrganizers,
      ).toBe(true);

      // Viewing the overview without organizing rights is refused elsewhere;
      // a receipts manager sees it but cannot manage organizers.
      const asFinance = await overview(world, ['finance:manageReceipts']);
      expect(asFinance.organizerAssignment).toBeNull();
      expect(
        asFinance.registrationOptions.every(
          ({ canRemoveOrganizers }) => !canRemoveOrganizers,
        ),
      ).toBe(true);
      const [registration] = await registrationsOf(world, member.id);
      if (!registration) throw new Error('Registration missing');
      const removal = await removeOrganizer(world, registration.id, member.id);
      expect(removal.status).toBe('success');
      expect(await firstStatusOf(world, member.id)).toBe('CANCELLED');
    });

    it('explains why nobody can be added', async () => {
      const unpublished = await seedWorld();
      await unpublish(unpublished);
      expect(await issueOf(unpublished)).toBe('eventNotPublished');

      const ended = await seedWorld({
        eventEnd: new Date(Date.now() - DAY),
        eventStart: new Date(Date.now() - 2 * DAY),
      });
      expect(await issueOf(ended)).toBe('eventEnded');

      const noFreeChoice = await seedWorld({
        optionOverrides: { isPaid: true, price: 500 },
      });
      const { organizerAssignment } = await overview(noFreeChoice);
      expect(organizerAssignment).toEqual({
        issue: 'noAssignableOrganizerOption',
        options: [],
      });
    });
  });
});

const cleanWorld = async (database: TestDatabase, world: World) => {
  const events = await database
    .select({ id: eventInstances.id })
    .from(eventInstances)
    .where(eq(eventInstances.tenantId, world.tenantId));
  const eventIds = events.map(({ id }) => id);
  const clean = async (...operations: Promise<unknown>[]) => {
    await Promise.all(operations);
  };
  await clean(
    database
      .delete(emailOutbox)
      .where(eq(emailOutbox.tenantId, world.tenantId)),
  );
  await clean(
    database
      .delete(registrationAcquisitionComponents)
      .where(eq(registrationAcquisitionComponents.tenantId, world.tenantId)),
  );
  await clean(
    database
      .delete(registrationAcquisitionPayments)
      .where(eq(registrationAcquisitionPayments.tenantId, world.tenantId)),
  );
  await clean(
    database
      .delete(registrationAcquisitions)
      .where(eq(registrationAcquisitions.tenantId, world.tenantId)),
  );
  await clean(
    database
      .delete(transactions)
      .where(eq(transactions.tenantId, world.tenantId)),
  );
  await clean(
    database
      .delete(eventRegistrationAddonPurchaseLots)
      .where(eq(eventRegistrationAddonPurchaseLots.tenantId, world.tenantId)),
  );
  await clean(
    database
      .delete(eventRegistrationAddonPurchases)
      .where(eq(eventRegistrationAddonPurchases.tenantId, world.tenantId)),
  );
  await clean(
    database
      .delete(eventRegistrationQuestionAnswers)
      .where(eq(eventRegistrationQuestionAnswers.tenantId, world.tenantId)),
  );
  await clean(
    database
      .delete(eventRegistrations)
      .where(eq(eventRegistrations.tenantId, world.tenantId)),
  );
  if (eventIds.length > 0) {
    await clean(
      database
        .delete(addonToEventRegistrationOptions)
        .where(inArray(addonToEventRegistrationOptions.eventId, eventIds)),
    );
    await clean(
      database
        .delete(eventAddons)
        .where(inArray(eventAddons.eventId, eventIds)),
    );
    await clean(
      database
        .delete(eventRegistrationQuestions)
        .where(inArray(eventRegistrationQuestions.eventId, eventIds)),
    );
    await clean(
      database
        .delete(eventRegistrationOptions)
        .where(inArray(eventRegistrationOptions.eventId, eventIds)),
    );
    await clean(
      database
        .delete(eventInstances)
        .where(inArray(eventInstances.id, eventIds)),
    );
  }
  await clean(
    database
      .delete(eventTemplates)
      .where(eq(eventTemplates.tenantId, world.tenantId)),
  );
  await clean(
    database
      .delete(eventTemplateCategories)
      .where(eq(eventTemplateCategories.tenantId, world.tenantId)),
  );
  await clean(
    database
      .delete(rolesToTenantUsers)
      .where(eq(rolesToTenantUsers.tenantId, world.tenantId)),
  );
  await clean(
    database
      .delete(usersToTenants)
      .where(
        and(
          eq(usersToTenants.tenantId, world.tenantId),
          inArray(usersToTenants.userId, world.userIds),
        ),
      ),
  );
  await clean(database.delete(roles).where(eq(roles.tenantId, world.tenantId)));
  await clean(database.delete(users).where(inArray(users.id, world.userIds)));
  await clean(database.delete(tenants).where(eq(tenants.id, world.tenantId)));
};
