import { afterAll, beforeAll, describe, expect, it } from '@effect/vitest';
import { eq, inArray } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Cause, ConfigProvider, Effect, Exit, Layer } from 'effect';
import * as Headers from 'effect/http/Headers';
import { Rpc, RpcMessage } from 'effect/rpc';
import { Pool } from 'pg';

import { databaseLayer } from '../../../../../db';
import { createId } from '../../../../../db/create-id';
import { createNodePgPoolConfig } from '../../../../../db/pg-connection-config';
import { relations } from '../../../../../db/relations';
import {
  eventInstances,
  eventRegistrationOptions,
  eventRegistrations,
  eventTemplateCategories,
  eventTemplates,
  tenants,
  users,
  usersToTenants,
} from '../../../../../db/schema';
import { type Permission } from '../../../../../shared/permissions/permissions';
import {
  RpcRequestContext,
  RpcRequestContextMiddleware,
  type RpcRequestContextShape,
} from '../../../../../shared/rpc-contracts/app-rpcs';
import {
  EventContactsAttendeePhoneNumbers,
  EventContactsOrganizers,
} from '../../../../../shared/rpc-contracts/app-rpcs/event-contacts.rpcs';
import {
  EventsEventList,
  EventsFindOne,
  EventsGetOrganizeOverview,
} from '../../../../../shared/rpc-contracts/app-rpcs/events.rpcs';
import {
  UsersFindMany,
  UsersUpdateProfile,
  type UsersUpdateProfileInput,
} from '../../../../../shared/rpc-contracts/app-rpcs/users.rpcs';
import { RpcAccess } from '../shared/rpc-access.service';
import { userHandlers } from '../users.handlers';
import { eventContactsHandlers } from './event-contacts.handlers';
import { eventQueryHandlers } from './events-query.handlers';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for PostgreSQL integration tests');
}

type RegistrationStatus = typeof eventRegistrations.$inferInsert.status;
type TestDatabase = NodePgDatabase<typeof relations>;

const tenantId = createId();
const otherTenantId = createId();
const categoryId = createId();
const otherCategoryId = createId();
const templateId = createId();
const otherTemplateId = createId();
const eventId = createId();
const siblingEventId = createId();
const consentEventId = createId();
const foreignEventId = createId();
const participantOptionId = createId();
const crewOptionId = createId();
const siblingCrewOptionId = createId();
const consentParticipantOptionId = createId();
const consentCrewOptionId = createId();
const foreignParticipantOptionId = createId();
const foreignCrewOptionId = createId();
const tenantIds = [tenantId, otherTenantId];
const eventIds = [eventId, siblingEventId, consentEventId, foreignEventId];

// UK Ofcom drama range: these numbers never reach a real phone.
const fakeNumber = (index: number) =>
  `+447700900${String(index).padStart(3, '0')}`;

interface FixtureUser {
  firstName: string;
  lastName: string;
  phone: 'none' | 'private' | 'shared';
}

const fixtureUsers = {
  admin: { firstName: 'Ada', lastName: 'Admin', phone: 'shared' },
  consentCrew: { firstName: 'Cora', lastName: 'Consent', phone: 'shared' },
  consentParticipant: { firstName: 'Cleo', lastName: 'Guest', phone: 'shared' },
  crewCancelled: { firstName: 'Cancel', lastName: 'Crew', phone: 'shared' },
  crewHidden: { firstName: 'Bruno', lastName: 'Crew', phone: 'private' },
  crewPending: { firstName: 'Pending', lastName: 'Crew', phone: 'shared' },
  crewSameFirstName: { firstName: 'Anna', lastName: 'Adler', phone: 'none' },
  crewShared: { firstName: 'Anna', lastName: 'Crew', phone: 'shared' },
  finance: { firstName: 'Fiona', lastName: 'Finance', phone: 'shared' },
  foreignAdmin: { firstName: 'Faye', lastName: 'Admin', phone: 'shared' },
  foreignCrew: { firstName: 'Farid', lastName: 'Crew', phone: 'shared' },
  foreignParticipant: {
    firstName: 'Fritz',
    lastName: 'Guest',
    phone: 'shared',
  },
  participant: { firstName: 'Paula', lastName: 'Guest', phone: 'shared' },
  participantCancelled: {
    firstName: 'Carl',
    lastName: 'Cancelled',
    phone: 'shared',
  },
  participantHidden: { firstName: 'Hugo', lastName: 'Guest', phone: 'private' },
  participantPending: {
    firstName: 'Pia',
    lastName: 'Pending',
    phone: 'shared',
  },
  participantWaitlisted: {
    firstName: 'Wanda',
    lastName: 'Waiting',
    phone: 'shared',
  },
  siblingCrew: { firstName: 'Sibyl', lastName: 'Crew', phone: 'shared' },
  siblingTwin: { firstName: 'Sibyl', lastName: 'Crew', phone: 'none' },
  staleEditor: { firstName: 'Sam', lastName: 'Editor', phone: 'shared' },
  viewer: { firstName: 'Vera', lastName: 'Viewer', phone: 'shared' },
} satisfies Record<string, FixtureUser>;

type FixtureName = keyof typeof fixtureUsers;

const fixtureNames = Object.keys(fixtureUsers).toSorted() as FixtureName[];
const userId = Object.fromEntries(
  fixtureNames.map((name) => [name, createId()]),
) as Record<FixtureName, string>;
const registrationId = Object.fromEntries(
  fixtureNames.map((name) => [name, createId()]),
) as Record<FixtureName, string>;
const emailOf = (name: FixtureName) => `${name.toLowerCase()}@example.com`;
const phoneNumberOf = (name: FixtureName) =>
  fakeNumber(fixtureNames.indexOf(name) + 1);
const allFixtureNumbers = fixtureNames.map((name) => phoneNumberOf(name));

const tenantContext = {
  cancellationDeadlineHoursBeforeStart: 120,
  currency: 'EUR' as const,
  defaultLocation: undefined,
  discountProviders: {
    esnCard: { config: {}, status: 'disabled' as const },
  },
  domain: `${tenantId}.event-contacts.example`,
  id: tenantId,
  maxActiveRegistrationsPerUser: 0,
  name: 'Event contacts',
  receiptSettings: { allowOther: false, receiptCountries: ['NL'] },
  refundFeesOnCancellation: true,
  stripeAccountId: null,
  theme: 'evorto' as const,
  timezone: 'Europe/Berlin',
  transferDeadlineHoursBeforeStart: 0,
} satisfies RpcRequestContextShape['tenant'];

const otherTenantContext = {
  ...tenantContext,
  domain: `${otherTenantId}.event-contacts.example`,
  id: otherTenantId,
  name: 'Other event contacts',
} satisfies RpcRequestContextShape['tenant'];

const anonymousContext = {
  authData: {},
  authenticated: false,
  permissions: [],
  tenant: tenantContext,
  user: null,
  userAssigned: false,
} satisfies RpcRequestContextShape;

const contextFor = (
  name: FixtureName,
  {
    permissions = [],
    tenant = tenantContext,
  }: {
    permissions?: readonly Permission[];
    tenant?: RpcRequestContextShape['tenant'];
  } = {},
) =>
  ({
    authData: {},
    authenticated: true,
    permissions,
    tenant,
    user: {
      auth0Id: `auth0|${userId[name]}`,
      communicationEmail: emailOf(name),
      email: emailOf(name),
      firstName: fixtureUsers[name].firstName,
      homeTenantId: undefined,
      homeTenantName: undefined,
      iban: undefined,
      id: userId[name],
      lastName: fixtureUsers[name].lastName,
      paypalEmail: undefined,
      permissions,
      roleIds: [],
    },
    userAssigned: true,
  }) satisfies RpcRequestContextShape;

const createRpcOptions = <R extends Rpc.Any>(rpc: R) => ({
  client: new Rpc.ServerClient(1),
  headers: Headers.empty,
  requestId: RpcMessage.RequestId(1),
  rpc,
});

const handlerLayer = Layer.mergeAll(
  databaseLayer.pipe(
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: { DATABASE_TLS_REQUIRED: 'false', DATABASE_URL: databaseUrl },
        }),
      ),
    ),
  ),
  RpcAccess.Default,
);

const settle = <A, E>(effect: Effect.Effect<A, E, never>) =>
  effect.pipe(
    Effect.match({
      onFailure: (error) => ({ error, status: 'failure' as const }),
      onSuccess: (value) => ({ status: 'success' as const, value }),
    }),
  );

const organizers = (context: RpcRequestContextShape, targetEventId: string) =>
  Effect.runPromise(
    settle(
      eventContactsHandlers['eventContacts.organizers'](
        { eventId: targetEventId },
        createRpcOptions(
          EventContactsOrganizers.middleware(RpcRequestContextMiddleware),
        ),
      ).pipe(
        Effect.provideService(RpcRequestContext, context),
        Effect.provide(handlerLayer),
      ),
    ),
  );

const attendeePhoneNumbers = (
  context: RpcRequestContextShape,
  targetEventId: string,
) =>
  Effect.runPromise(
    settle(
      eventContactsHandlers['eventContacts.attendeePhoneNumbers'](
        { eventId: targetEventId },
        createRpcOptions(
          EventContactsAttendeePhoneNumbers.middleware(
            RpcRequestContextMiddleware,
          ),
        ),
      ).pipe(
        Effect.provideService(RpcRequestContext, context),
        Effect.provide(handlerLayer),
      ),
    ),
  );

interface PhoneEdit {
  expectedPhone: NonNullable<UsersUpdateProfileInput['expectedPhone']>;
  phoneNumber: null | string;
  sharePhoneNumber?: boolean;
}

const profileUpdate = (
  name: FixtureName,
  phone?: PhoneEdit,
  firstName = fixtureUsers[name].firstName,
) =>
  userHandlers['users.updateProfile'](
    {
      communicationEmail: emailOf(name),
      firstName,
      lastName: fixtureUsers[name].lastName,
      ...phone,
    },
    createRpcOptions(
      UsersUpdateProfile.middleware(RpcRequestContextMiddleware),
    ),
  ).pipe(
    Effect.provideService(RpcRequestContext, contextFor(name)),
    Effect.provide(handlerLayer),
  );

const saveProfile = (name: FixtureName, phone?: PhoneEdit) =>
  Effect.runPromise(profileUpdate(name, phone));

const failureOf = (result: {
  error?: unknown;
  status: 'failure' | 'success';
}) => {
  expect(result.status).toBe('failure');
  return result.error;
};

const messageOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'message' in error
    ? String(error.message)
    : '';

describe('event contact details', () => {
  let database: TestDatabase;
  let pool: Pool;

  const phoneColumns = async (name: FixtureName) => {
    const [row] = await database
      .select({
        phoneNumber: users.phoneNumber,
        phoneNumberSharedAt: users.phoneNumberSharedAt,
      })
      .from(users)
      .where(eq(users.id, userId[name]));
    return row;
  };

  beforeAll(async () => {
    pool = new Pool(createNodePgPoolConfig({ databaseUrl }));
    database = drizzle({ client: pool, relations });

    await database.insert(tenants).values([
      {
        domain: tenantContext.domain,
        id: tenantId,
        name: tenantContext.name,
        timezone: 'Europe/Berlin',
      },
      {
        domain: otherTenantContext.domain,
        id: otherTenantId,
        name: otherTenantContext.name,
        timezone: 'Europe/Berlin',
      },
    ]);
    await database.insert(users).values(
      fixtureNames.map((name) => {
        const { firstName, lastName, phone } = fixtureUsers[name];
        return {
          auth0Id: `auth0|${userId[name]}`,
          communicationEmail: emailOf(name),
          email: emailOf(name),
          firstName,
          id: userId[name],
          lastName,
          phoneNumber: phone === 'none' ? null : phoneNumberOf(name),
          phoneNumberSharedAt:
            phone === 'shared' ? new Date('2026-09-01T00:00:00.000Z') : null,
        };
      }),
    );
    await database.insert(usersToTenants).values(
      (['participant', 'crewShared', 'admin'] as const).map((name) => ({
        tenantId,
        userId: userId[name],
      })),
    );
    await database.insert(eventTemplateCategories).values([
      {
        icon: { iconColor: 0, iconName: 'circle' },
        id: categoryId,
        tenantId,
        title: 'Contacts',
      },
      {
        icon: { iconColor: 0, iconName: 'circle' },
        id: otherCategoryId,
        tenantId: otherTenantId,
        title: 'Other contacts',
      },
    ]);
    await database.insert(eventTemplates).values([
      {
        categoryId,
        description: 'Contacts fixture',
        icon: { iconColor: 0, iconName: 'circle' },
        id: templateId,
        tenantId,
        title: 'Contacts',
      },
      {
        categoryId: otherCategoryId,
        description: 'Other contacts fixture',
        icon: { iconColor: 0, iconName: 'circle' },
        id: otherTemplateId,
        tenantId: otherTenantId,
        title: 'Other contacts',
      },
    ]);
    const eventBase = {
      creatorId: userId.admin,
      description: 'Contacts event',
      end: new Date('2100-01-02T12:00:00.000Z'),
      icon: { iconColor: 0, iconName: 'circle' },
      reviewedAt: new Date('2099-12-01T00:00:00.000Z'),
      reviewedBy: userId.admin,
      start: new Date('2100-01-02T10:00:00.000Z'),
      status: 'APPROVED' as const,
    };
    await database.insert(eventInstances).values([
      {
        ...eventBase,
        id: eventId,
        templateId,
        tenantId,
        title: 'Main contacts event',
      },
      {
        ...eventBase,
        id: siblingEventId,
        templateId,
        tenantId,
        title: 'Sibling contacts event',
      },
      {
        ...eventBase,
        id: consentEventId,
        templateId,
        tenantId,
        title: 'Consent contacts event',
      },
      {
        ...eventBase,
        creatorId: userId.foreignAdmin,
        id: foreignEventId,
        reviewedBy: userId.foreignAdmin,
        templateId: otherTemplateId,
        tenantId: otherTenantId,
        title: 'Foreign contacts event',
      },
    ]);
    const optionBase = {
      closeRegistrationTime: new Date('2100-01-01T23:00:00.000Z'),
      isPaid: false,
      openRegistrationTime: new Date('2099-12-01T00:00:00.000Z'),
      price: 0,
      registrationMode: 'fcfs' as const,
      roleIds: [],
      spots: 50,
    };
    await database.insert(eventRegistrationOptions).values([
      {
        ...optionBase,
        eventId,
        id: participantOptionId,
        organizingRegistration: false,
        title: 'Participants',
      },
      {
        ...optionBase,
        eventId,
        id: crewOptionId,
        organizingRegistration: true,
        title: 'Crew',
      },
      {
        ...optionBase,
        eventId: siblingEventId,
        id: siblingCrewOptionId,
        organizingRegistration: true,
        title: 'Sibling crew',
      },
      {
        ...optionBase,
        eventId: consentEventId,
        id: consentParticipantOptionId,
        organizingRegistration: false,
        title: 'Consent participants',
      },
      {
        ...optionBase,
        eventId: consentEventId,
        id: consentCrewOptionId,
        organizingRegistration: true,
        title: 'Consent crew',
      },
      {
        ...optionBase,
        eventId: foreignEventId,
        id: foreignParticipantOptionId,
        organizingRegistration: false,
        title: 'Foreign participants',
      },
      {
        ...optionBase,
        eventId: foreignEventId,
        id: foreignCrewOptionId,
        organizingRegistration: true,
        title: 'Foreign crew',
      },
    ]);

    const registration = (
      name: FixtureName,
      status: RegistrationStatus,
      target: {
        eventId: string;
        registrationOptionId: string;
        tenantId: string;
      },
    ) => ({
      basePriceAtRegistration: 0,
      discountAmount: 0,
      id: registrationId[name],
      status,
      userId: userId[name],
      ...target,
    });
    const main = (registrationOptionId: string) => ({
      eventId,
      registrationOptionId,
      tenantId,
    });
    const participantOption = main(participantOptionId);
    const crewOption = main(crewOptionId);
    await database.insert(eventRegistrations).values([
      registration('participant', 'CONFIRMED', participantOption),
      {
        ...registration('participant', 'CANCELLED', crewOption),
        id: createId(),
      },
      {
        ...registration('crewShared', 'CANCELLED', crewOption),
        id: createId(),
      },
      registration('participantHidden', 'CONFIRMED', participantOption),
      registration('participantPending', 'PENDING', participantOption),
      registration('participantWaitlisted', 'WAITLIST', participantOption),
      registration('participantCancelled', 'CANCELLED', participantOption),
      registration('crewShared', 'CONFIRMED', crewOption),
      registration('crewHidden', 'CONFIRMED', crewOption),
      registration('crewSameFirstName', 'CONFIRMED', crewOption),
      registration('crewPending', 'PENDING', crewOption),
      registration('crewCancelled', 'CANCELLED', crewOption),
      registration('siblingTwin', 'CONFIRMED', {
        eventId: siblingEventId,
        registrationOptionId: siblingCrewOptionId,
        tenantId,
      }),
      registration('siblingCrew', 'CONFIRMED', {
        eventId: siblingEventId,
        registrationOptionId: siblingCrewOptionId,
        tenantId,
      }),
      registration('consentParticipant', 'CONFIRMED', {
        eventId: consentEventId,
        registrationOptionId: consentParticipantOptionId,
        tenantId,
      }),
      registration('consentCrew', 'CONFIRMED', {
        eventId: consentEventId,
        registrationOptionId: consentCrewOptionId,
        tenantId,
      }),
      registration('foreignParticipant', 'CONFIRMED', {
        eventId: foreignEventId,
        registrationOptionId: foreignParticipantOptionId,
        tenantId: otherTenantId,
      }),
      registration('foreignCrew', 'CONFIRMED', {
        eventId: foreignEventId,
        registrationOptionId: foreignCrewOptionId,
        tenantId: otherTenantId,
      }),
    ]);
  });

  afterAll(async () => {
    const failures: unknown[] = [];
    for (const cleanup of [
      () =>
        database
          .delete(eventRegistrations)
          .where(inArray(eventRegistrations.tenantId, tenantIds)),
      () =>
        database
          .delete(eventRegistrationOptions)
          .where(inArray(eventRegistrationOptions.eventId, eventIds)),
      () =>
        database
          .delete(eventInstances)
          .where(inArray(eventInstances.id, eventIds)),
      () =>
        database
          .delete(eventTemplates)
          .where(inArray(eventTemplates.id, [templateId, otherTemplateId])),
      () =>
        database
          .delete(eventTemplateCategories)
          .where(
            inArray(eventTemplateCategories.id, [categoryId, otherCategoryId]),
          ),
      () =>
        database
          .delete(usersToTenants)
          .where(inArray(usersToTenants.tenantId, tenantIds)),
      () =>
        database.delete(users).where(inArray(users.id, Object.values(userId))),
      () => database.delete(tenants).where(inArray(tenants.id, tenantIds)),
      () => pool.end(),
    ]) {
      try {
        await cleanup();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, 'Event contacts cleanup failed', {
        cause: failures[0],
      });
    }
  });

  const deniedForOrganizers: readonly {
    context: () => RpcRequestContextShape;
    label: string;
  }[] = [
    {
      context: () => contextFor('viewer'),
      label: 'a signed-in person without a sign-up',
    },
    {
      context: () => contextFor('participantPending'),
      label: 'a pending participant',
    },
    {
      context: () => contextFor('participantWaitlisted'),
      label: 'a waitlisted participant',
    },
    {
      context: () => contextFor('participantCancelled'),
      label: 'a cancelled participant',
    },
    {
      context: () => contextFor('crewPending'),
      label: 'a pending organizer',
    },
    {
      context: () => contextFor('crewCancelled'),
      label: 'a cancelled organizer',
    },
    {
      context: () =>
        contextFor('admin', { permissions: ['events:organizeAll'] }),
      label: 'events:organizeAll without a sign-up',
    },
    {
      context: () =>
        contextFor('finance', { permissions: ['finance:manageReceipts'] }),
      label: 'finance:manageReceipts without a sign-up',
    },
    {
      context: () => contextFor('siblingCrew'),
      label: 'an organizer of another event in the same tenant',
    },
    {
      context: () => contextFor('foreignCrew'),
      label: 'an organizer of an event in another tenant',
    },
    {
      context: () => contextFor('foreignCrew', { tenant: otherTenantContext }),
      label: 'a confirmed organizer asking from another tenant',
    },
    {
      context: () =>
        contextFor('foreignAdmin', {
          permissions: ['events:organizeAll'],
          tenant: otherTenantContext,
        }),
      label: 'an administrator of another tenant',
    },
    {
      context: () => contextFor('participant', { tenant: otherTenantContext }),
      label: 'a confirmed participant asking from another tenant',
    },
  ];

  describe('eventContacts.organizers', () => {
    it('rejects anonymous callers as unauthorized', async () => {
      const result = await organizers(anonymousContext, eventId);
      expect(failureOf(result)).toMatchObject({ _tag: 'RpcUnauthorizedError' });
    });

    it('denies everyone without a confirmed sign-up with one neutral error', async () => {
      const messages = new Set<string>();
      for (const { context, label } of deniedForOrganizers) {
        const result = await organizers(context(), eventId);
        const error = failureOf(result);
        expect(error, label).toMatchObject({ _tag: 'RpcForbiddenError' });
        messages.add(messageOf(error));
      }
      expect(messages.size).toBe(1);

      const unknown = failureOf(
        await organizers(contextFor('participant'), createId()),
      );
      expect(unknown).toMatchObject({ _tag: 'RpcForbiddenError' });
      expect(messages.has(messageOf(unknown))).toBe(true);
    });

    it('lists confirmed organizers by name for participants and organizers', async () => {
      const expected = {
        status: 'success',
        value: [
          {
            firstName: 'Anna',
            lastName: 'Adler',
            phoneNumber: null,
          },
          {
            firstName: 'Anna',
            lastName: 'Crew',
            phoneNumber: phoneNumberOf('crewShared'),
          },
          {
            firstName: 'Bruno',
            lastName: 'Crew',
            phoneNumber: null,
          },
        ],
      };
      for (const caller of [
        'participant',
        'participantHidden',
        'crewShared',
        'crewHidden',
      ] as const) {
        expect(
          await organizers(contextFor(caller), eventId),
          caller,
        ).toStrictEqual(expected);
      }
    });

    it('keeps identical names in registration order without exposing IDs', async () => {
      const name = { firstName: 'Sibyl', lastName: 'Crew' };
      const shared = { ...name, phoneNumber: phoneNumberOf('siblingCrew') };
      const hidden = { ...name, phoneNumber: null };
      expect(
        await organizers(contextFor('siblingTwin'), siblingEventId),
      ).toStrictEqual({
        status: 'success',
        value:
          registrationId.siblingCrew < registrationId.siblingTwin
            ? [shared, hidden]
            : [hidden, shared],
      });
    });

    it('does not exempt events:organizeAll from the sign-up rule', async () => {
      const result = await organizers(
        contextFor('crewShared', { permissions: ['events:organizeAll'] }),
        eventId,
      );
      expect(result.status).toBe('success');
      expect(
        await organizers(
          contextFor('admin', { permissions: ['events:organizeAll'] }),
          eventId,
        ),
      ).toMatchObject({ status: 'failure' });
    });

    it('never exposes numbers that are not shared or belong to others', async () => {
      const result = await organizers(contextFor('participant'), eventId);
      const body = JSON.stringify(result);
      expect(body).toContain(phoneNumberOf('crewShared'));
      for (const name of fixtureNames) {
        if (name === 'crewShared') continue;
        expect(body, name).not.toContain(phoneNumberOf(name));
      }
    });
  });

  describe('eventContacts.attendeePhoneNumbers', () => {
    const sharedAttendees = () =>
      [
        {
          phoneNumber: phoneNumberOf('crewShared'),
          registrationId: registrationId.crewShared,
        },
        {
          phoneNumber: phoneNumberOf('participant'),
          registrationId: registrationId.participant,
        },
      ].toSorted((left, right) =>
        left.registrationId.localeCompare(right.registrationId),
      );

    const sorted = (
      result: Awaited<ReturnType<typeof attendeePhoneNumbers>>,
    ) =>
      result.status === 'success'
        ? result.value.toSorted((left, right) =>
            left.registrationId.localeCompare(right.registrationId),
          )
        : result;

    it('rejects anonymous callers as unauthorized', async () => {
      const result = await attendeePhoneNumbers(anonymousContext, eventId);
      expect(failureOf(result)).toMatchObject({ _tag: 'RpcUnauthorizedError' });
    });

    it('denies everyone but organizers with one neutral error', async () => {
      const denied = [
        ...deniedForOrganizers.filter(
          ({ label }) =>
            !label.includes('events:organizeAll') &&
            !label.includes('administrator of another tenant'),
        ),
        {
          context: () => contextFor('participant'),
          label: 'a confirmed participant',
        },
        {
          context: () => contextFor('participantHidden'),
          label: 'a confirmed participant who shares nothing',
        },
      ];
      const messages = new Set<string>();
      for (const { context, label } of denied) {
        const error = failureOf(await attendeePhoneNumbers(context(), eventId));
        expect(error, label).toMatchObject({ _tag: 'RpcForbiddenError' });
        messages.add(messageOf(error));
      }
      expect(messages.size).toBe(1);
      expect(
        await attendeePhoneNumbers(contextFor('crewShared'), createId()),
      ).toMatchObject({ status: 'failure' });
    });

    it('does not let finance:manageReceipts see numbers', async () => {
      const result = await attendeePhoneNumbers(
        contextFor('finance', { permissions: ['finance:manageReceipts'] }),
        eventId,
      );
      expect(failureOf(result)).toMatchObject({ _tag: 'RpcForbiddenError' });
    });

    it('returns only opted-in numbers of confirmed sign-ups to organizers', async () => {
      for (const caller of ['crewShared', 'crewHidden'] as const) {
        const result = await attendeePhoneNumbers(contextFor(caller), eventId);
        expect(sorted(result), caller).toEqual(sharedAttendees());
        const body = JSON.stringify(result);
        for (const name of [
          'crewCancelled',
          'crewHidden',
          'crewPending',
          'participantCancelled',
          'participantHidden',
          'participantPending',
          'participantWaitlisted',
          'siblingCrew',
          'foreignCrew',
          'viewer',
        ] as const) {
          expect(body, name).not.toContain(phoneNumberOf(name));
        }
      }
    });

    it('lets events:organizeAll see the same numbers without a sign-up', async () => {
      const result = await attendeePhoneNumbers(
        contextFor('admin', { permissions: ['events:organizeAll'] }),
        eventId,
      );
      expect(sorted(result)).toEqual(sharedAttendees());
    });

    it('stays inside the tenant, also for events:organizeAll', async () => {
      const foreignAdmin = contextFor('foreignAdmin', {
        permissions: ['events:organizeAll'],
        tenant: otherTenantContext,
      });
      expect(await attendeePhoneNumbers(foreignAdmin, eventId)).toEqual({
        status: 'success',
        value: [],
      });
      expect(
        await attendeePhoneNumbers(
          contextFor('admin', { permissions: ['events:organizeAll'] }),
          foreignEventId,
        ),
      ).toEqual({ status: 'success', value: [] });
      expect(
        sorted(
          await attendeePhoneNumbers(
            contextFor('foreignCrew', { tenant: otherTenantContext }),
            foreignEventId,
          ),
        ),
      ).toEqual(
        [
          {
            phoneNumber: phoneNumberOf('foreignParticipant'),
            registrationId: registrationId.foreignParticipant,
          },
          {
            phoneNumber: phoneNumberOf('foreignCrew'),
            registrationId: registrationId.foreignCrew,
          },
        ].toSorted((left, right) =>
          left.registrationId.localeCompare(right.registrationId),
        ),
      );
    });

    it('does not treat a sibling event organizer as an organizer here', async () => {
      expect(
        await attendeePhoneNumbers(contextFor('siblingCrew'), eventId),
      ).toMatchObject({ status: 'failure' });
      expect(
        sorted(
          await attendeePhoneNumbers(contextFor('siblingCrew'), siblingEventId),
        ),
      ).toEqual([
        {
          phoneNumber: phoneNumberOf('siblingCrew'),
          registrationId: registrationId.siblingCrew,
        },
      ]);
    });
  });

  describe('consent changes', () => {
    const crewViewsAttendees = async () =>
      attendeePhoneNumbers(contextFor('consentCrew'), consentEventId);
    const participantViewsOrganizers = async () =>
      organizers(contextFor('consentParticipant'), consentEventId);
    const crewNumberSeenByParticipant = async () => {
      const result = await participantViewsOrganizers();
      return result.status === 'success'
        ? result.value.map(({ phoneNumber }) => phoneNumber)
        : result;
    };
    const attendeeNumbersSeenByCrew = async () => {
      const result = await crewViewsAttendees();
      return result.status === 'success'
        ? result.value.map(({ phoneNumber }) => phoneNumber)
        : result;
    };

    it('starts with both people visible to each other', async () => {
      expect(await attendeeNumbersSeenByCrew()).toEqual(
        expect.arrayContaining([
          phoneNumberOf('consentParticipant'),
          phoneNumberOf('consentCrew'),
        ]),
      );
      expect(await crewNumberSeenByParticipant()).toEqual([
        phoneNumberOf('consentCrew'),
      ]);
    });

    it('hides a number on the very next call once the opt-in is withdrawn', async () => {
      await saveProfile('consentParticipant', {
        expectedPhone: {
          number: phoneNumberOf('consentParticipant'),
          shared: true,
        },
        phoneNumber: phoneNumberOf('consentParticipant'),
        sharePhoneNumber: false,
      });
      expect(await attendeeNumbersSeenByCrew()).toEqual([
        phoneNumberOf('consentCrew'),
      ]);
      expect(await phoneColumns('consentParticipant')).toEqual({
        phoneNumber: phoneNumberOf('consentParticipant'),
        phoneNumberSharedAt: null,
      });

      await saveProfile('consentCrew', {
        expectedPhone: { number: phoneNumberOf('consentCrew'), shared: true },
        phoneNumber: phoneNumberOf('consentCrew'),
      });
      expect(await crewNumberSeenByParticipant()).toEqual([null]);
      expect(await attendeeNumbersSeenByCrew()).toEqual([]);
    });

    it('shares again only on an explicit opt-in', async () => {
      await saveProfile('consentCrew', {
        expectedPhone: { number: phoneNumberOf('consentCrew'), shared: false },
        phoneNumber: phoneNumberOf('consentCrew'),
        sharePhoneNumber: true,
      });
      expect(await crewNumberSeenByParticipant()).toEqual([
        phoneNumberOf('consentCrew'),
      ]);
      const columns = await phoneColumns('consentCrew');
      expect(columns?.phoneNumberSharedAt).toEqual(expect.any(Date));
    });

    it('keeps number and consent when a save leaves the phone fields out', async () => {
      const before = await phoneColumns('consentCrew');
      await saveProfile('consentCrew');
      expect(await phoneColumns('consentCrew')).toEqual(before);
      expect(await crewNumberSeenByParticipant()).toEqual([
        phoneNumberOf('consentCrew'),
      ]);
    });

    it('keeps the date of the choice through later saves', async () => {
      const before = await phoneColumns('consentCrew');
      await saveProfile('consentCrew', {
        expectedPhone: { number: phoneNumberOf('consentCrew'), shared: true },
        phoneNumber: phoneNumberOf('consentCrew'),
        sharePhoneNumber: true,
      });
      expect(before?.phoneNumberSharedAt).toEqual(expect.any(Date));
      expect(await phoneColumns('consentCrew')).toEqual(before);
    });

    it('rejects a stale replacement after withdrawal without saving any profile fields', async () => {
      const number = phoneNumberOf('staleEditor');
      const expectedPhone = { number, shared: true };
      await saveProfile('staleEditor', {
        expectedPhone,
        phoneNumber: number,
        sharePhoneNumber: false,
      });

      const result = await Effect.runPromise(
        settle(
          profileUpdate(
            'staleEditor',
            {
              expectedPhone,
              phoneNumber: fakeNumber(998),
              sharePhoneNumber: true,
            },
            'Changed',
          ),
        ),
      );
      expect(failureOf(result)).toMatchObject({
        _tag: 'RpcBadRequestError',
        reason: 'phoneNumberConflict',
      });
      const persisted = await database.query.users.findFirst({
        columns: {
          firstName: true,
          phoneNumber: true,
          phoneNumberSharedAt: true,
        },
        where: { id: userId.staleEditor },
      });
      expect(persisted).toEqual({
        firstName: fixtureUsers.staleEditor.firstName,
        phoneNumber: number,
        phoneNumberSharedAt: null,
      });
    });

    it('keeps contact and payout details out of a failed save', async () => {
      const phoneNumber = phoneNumberOf('consentCrew');
      const iban = 'NL91ABNA0417164300';
      const exit = await Effect.runPromiseExit(
        userHandlers['users.updateProfile'](
          {
            communicationEmail: emailOf('consentCrew'),
            expectedPhone: { number: phoneNumber, shared: true },
            // PostgreSQL rejects a NUL character in text.
            firstName: 'Broken\0Name',
            iban,
            lastName: fixtureUsers.consentCrew.lastName,
            phoneNumber: fakeNumber(999),
            sharePhoneNumber: true,
          },
          createRpcOptions(
            UsersUpdateProfile.middleware(RpcRequestContextMiddleware),
          ),
        ).pipe(
          Effect.provideService(RpcRequestContext, contextFor('consentCrew')),
          Effect.provide(handlerLayer),
        ),
      );

      const report = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : '';
      expect(report).toContain('Saving the profile failed');
      expect(report).not.toContain(phoneNumber);
      expect(report).not.toContain(fakeNumber(999));
      expect(report).not.toContain(iban);
      expect(report).not.toContain(emailOf('consentCrew'));
    });

    it('clears the consent together with the number', async () => {
      await saveProfile('consentCrew', {
        expectedPhone: { number: phoneNumberOf('consentCrew'), shared: true },
        phoneNumber: null,
        sharePhoneNumber: true,
      });
      expect(await phoneColumns('consentCrew')).toEqual({
        phoneNumber: null,
        phoneNumberSharedAt: null,
      });
      expect(await crewNumberSeenByParticipant()).toEqual([null]);

      await saveProfile('consentCrew', {
        expectedPhone: { number: null, shared: false },
        phoneNumber: phoneNumberOf('consentCrew'),
      });
      expect(await crewNumberSeenByParticipant()).toEqual([null]);
    });

    it('never returns the number of a cancelled or pending registration', async () => {
      await database
        .update(eventRegistrations)
        .set({ status: 'CANCELLED' })
        .where(eq(eventRegistrations.id, registrationId.consentParticipant));
      await saveProfile('consentParticipant', {
        expectedPhone: {
          number: phoneNumberOf('consentParticipant'),
          shared: false,
        },
        phoneNumber: phoneNumberOf('consentParticipant'),
        sharePhoneNumber: true,
      });
      expect(await attendeeNumbersSeenByCrew()).toEqual([]);

      await database
        .update(eventRegistrations)
        .set({ status: 'PENDING' })
        .where(eq(eventRegistrations.id, registrationId.consentParticipant));
      expect(await attendeeNumbersSeenByCrew()).toEqual([]);

      await database
        .update(eventRegistrations)
        .set({ status: 'CONFIRMED' })
        .where(eq(eventRegistrations.id, registrationId.consentParticipant));
      expect(await attendeeNumbersSeenByCrew()).toEqual([
        phoneNumberOf('consentParticipant'),
      ]);
    });
  });

  it('distinguishes empty contact lists from denied reads after cancellation', async () => {
    const participant = contextFor('consentParticipant');
    const crew = contextFor('consentCrew');
    const empty = { status: 'success', value: [] };
    const forbidden = { _tag: 'RpcForbiddenError' };
    await database
      .update(users)
      .set({ phoneNumberSharedAt: null })
      .where(
        inArray(users.id, [userId.consentCrew, userId.consentParticipant]),
      );
    expect(await attendeePhoneNumbers(crew, consentEventId)).toStrictEqual(
      empty,
    );
    expect(await organizers(participant, consentEventId)).toStrictEqual({
      status: 'success',
      value: [{ firstName: 'Cora', lastName: 'Consent', phoneNumber: null }],
    });
    await database
      .update(eventRegistrations)
      .set({ status: 'CANCELLED' })
      .where(eq(eventRegistrations.id, registrationId.consentCrew));
    expect(
      failureOf(await attendeePhoneNumbers(crew, consentEventId)),
    ).toMatchObject(forbidden);
    expect(await organizers(participant, consentEventId)).toStrictEqual(empty);
    await database
      .update(eventRegistrations)
      .set({ status: 'CANCELLED' })
      .where(eq(eventRegistrations.id, registrationId.consentParticipant));
    expect(
      failureOf(await organizers(participant, consentEventId)),
    ).toMatchObject(forbidden);
  });

  describe('other payloads', () => {
    const organizeAll = ['events:organizeAll', 'users:viewAll'] as const;

    const expectNoFixtureNumbers = (label: string, payload: unknown) => {
      const body = JSON.stringify(payload);
      expect(body.length, label).toBeGreaterThan(2);
      for (const phoneNumber of allFixtureNumbers) {
        expect(body, label).not.toContain(phoneNumber);
        expect(body, label).not.toContain(phoneNumber.slice(1));
      }
    };

    it('keeps shared numbers out of event, overview and user listings', async () => {
      const participant = contextFor('participant');
      const admin = contextFor('admin', { permissions: organizeAll });

      const findOne = await Effect.runPromise(
        eventQueryHandlers['events.findOne'](
          { id: eventId },
          createRpcOptions(
            EventsFindOne.middleware(RpcRequestContextMiddleware),
          ),
        ).pipe(
          Effect.provideService(RpcRequestContext, participant),
          Effect.provide(handlerLayer),
        ),
      );
      expectNoFixtureNumbers('events.findOne', findOne);

      const eventList = await Effect.runPromise(
        eventQueryHandlers['events.eventList'](
          {
            limit: 100,
            offset: 0,
            startAfter: '2099-01-01T00:00:00.000Z',
            status: ['APPROVED'],
          },
          createRpcOptions(
            EventsEventList.middleware(RpcRequestContextMiddleware),
          ),
        ).pipe(
          Effect.provideService(RpcRequestContext, participant),
          Effect.provide(handlerLayer),
        ),
      );
      expectNoFixtureNumbers('events.eventList', eventList);

      const overview = await Effect.runPromise(
        eventQueryHandlers['events.getOrganizeOverview'](
          { eventId },
          createRpcOptions(
            EventsGetOrganizeOverview.middleware(RpcRequestContextMiddleware),
          ),
        ).pipe(
          Effect.provideService(RpcRequestContext, admin),
          Effect.provide(handlerLayer),
        ),
      );
      expect(
        overview.registrationOptions.flatMap((option) => option.users),
      ).not.toHaveLength(0);
      expectNoFixtureNumbers('events.getOrganizeOverview', overview);

      const userList = await Effect.runPromise(
        userHandlers['users.findMany'](
          { limit: 100, offset: 0 },
          createRpcOptions(
            UsersFindMany.middleware(RpcRequestContextMiddleware),
          ),
        ).pipe(
          Effect.provideService(RpcRequestContext, admin),
          Effect.provide(handlerLayer),
        ),
      );
      expect(userList.users.length).toBeGreaterThan(0);
      expectNoFixtureNumbers('users.findMany', userList);
    });
  });
});
