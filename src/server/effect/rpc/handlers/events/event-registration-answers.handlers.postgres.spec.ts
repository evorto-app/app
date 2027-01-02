import { afterAll, beforeAll, describe, expect, it } from '@effect/vitest';
import { inArray } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { ConfigProvider, Effect, Layer } from 'effect';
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
  eventRegistrationQuestionAnswers,
  eventRegistrationQuestions,
  eventRegistrations,
  eventTemplateCategories,
  eventTemplates,
  tenants,
  users,
} from '../../../../../db/schema';
import { type Permission } from '../../../../../shared/permissions/permissions';
import {
  RpcRequestContext,
  RpcRequestContextMiddleware,
  type RpcRequestContextShape,
} from '../../../../../shared/rpc-contracts/app-rpcs';
import { EventsGetRegistrationAnswers } from '../../../../../shared/rpc-contracts/app-rpcs/events.rpcs';
import { RpcAccess } from '../shared/rpc-access.service';
import { eventRegistrationAnswerHandlers } from './event-registration-answers.handlers';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for PostgreSQL integration tests');
}

type TestDatabase = NodePgDatabase<typeof relations>;

const tenantId = createId();
const otherTenantId = createId();
const categoryId = createId();
const templateId = createId();
const eventId = createId();
const otherEventId = createId();
const participantOptionId = createId();
const helperOptionId = createId();
const applicationOptionId = createId();
const walkInOptionId = createId();
const otherEventOptionId = createId();
const dietQuestionId = createId();
const allergyQuestionId = createId();
const shirtQuestionId = createId();
const motivationQuestionId = createId();
const otherEventQuestionId = createId();

const userIds = {
  admin: createId(),
  applicant: createId(),
  cancelled: createId(),
  organizer: createId(),
  otherEventOrganizer: createId(),
  participant: createId(),
  pendingOrganizer: createId(),
  unanswered: createId(),
  walkIn: createId(),
};

const createRpcOptions = <R extends Rpc.Any>(rpc: R) => ({
  client: new Rpc.ServerClient(1),
  headers: Headers.empty,
  requestId: RpcMessage.RequestId(1),
  rpc,
});

const tenantContext = (id: string) =>
  ({
    cancellationDeadlineHoursBeforeStart: 120,
    currency: 'EUR' as const,
    defaultLocation: undefined,
    discountProviders: {
      esnCard: { config: {}, status: 'disabled' as const },
    },
    domain: `${id}.registration-answers.example`,
    id,
    maxActiveRegistrationsPerUser: 0,
    name: 'Registration answers',
    receiptSettings: { allowOther: false, receiptCountries: ['NL'] },
    refundFeesOnCancellation: true,
    stripeAccountId: null,
    theme: 'evorto' as const,
    timezone: 'Europe/Berlin',
    transferDeadlineHoursBeforeStart: 0,
  }) satisfies RpcRequestContextShape['tenant'];

const authenticatedContext = ({
  permissions = [],
  tenantIdOfContext = tenantId,
  userId,
}: {
  permissions?: readonly Permission[];
  tenantIdOfContext?: string;
  userId: string;
}) =>
  ({
    authData: {},
    authenticated: true,
    permissions,
    tenant: tenantContext(tenantIdOfContext),
    user: {
      auth0Id: `auth0|${userId}`,
      communicationEmail: `${userId}@example.com`,
      email: `${userId}@example.com`,
      firstName: 'Viewer',
      homeTenantId: undefined,
      homeTenantName: undefined,
      iban: undefined,
      id: userId,
      lastName: 'Context',
      paypalEmail: undefined,
      permissions,
      roleIds: [],
    },
    userAssigned: true,
  }) satisfies RpcRequestContextShape;

const configLayer = ConfigProvider.layer(
  ConfigProvider.fromEnv({
    env: { DATABASE_TLS_REQUIRED: 'false', DATABASE_URL: databaseUrl },
  }),
);
const handlerLayer = Layer.mergeAll(
  databaseLayer.pipe(Layer.provide(configLayer)),
  RpcAccess.Default,
);

const runQuery = (context: RpcRequestContextShape, targetEventId: string) =>
  Effect.runPromise(
    eventRegistrationAnswerHandlers['events.getRegistrationAnswers'](
      { eventId: targetEventId },
      createRpcOptions(
        EventsGetRegistrationAnswers.middleware(RpcRequestContextMiddleware),
      ),
    ).pipe(
      Effect.match({
        onFailure: (error) => ({ error, status: 'failure' as const }),
        onSuccess: (value) => ({ status: 'success' as const, value }),
      }),
      Effect.provideService(RpcRequestContext, context),
      Effect.provide(handlerLayer),
    ),
  );

const icon = { iconColor: 0, iconName: 'circle' };

describe('registration answers against PostgreSQL', () => {
  let database: TestDatabase;
  let pool: Pool;

  const registrationIds = {
    applicant: createId(),
    cancelled: createId(),
    organizer: createId(),
    otherEventOrganizer: createId(),
    participant: createId(),
    pendingOrganizer: createId(),
    unanswered: createId(),
    walkIn: createId(),
  };

  beforeAll(async () => {
    pool = new Pool(createNodePgPoolConfig({ databaseUrl }));
    database = drizzle({ client: pool, relations });

    await database.insert(tenants).values([
      {
        domain: tenantContext(tenantId).domain,
        id: tenantId,
        name: 'Registration answers',
      },
      {
        domain: tenantContext(otherTenantId).domain,
        id: otherTenantId,
        name: 'Other registration answers',
      },
    ]);
    const userRows: [keyof typeof userIds, string, string][] = [
      ['admin', 'Ada', 'Admin'],
      ['applicant', 'Ben', 'Applicant'],
      ['cancelled', 'Carl', 'Cancelled'],
      ['organizer', 'Olga', 'Organizer'],
      ['otherEventOrganizer', 'Otto', 'Other'],
      ['participant', 'Zoe', 'Zed'],
      ['pendingOrganizer', 'Pia', 'Pending'],
      ['unanswered', 'Alice', 'Able'],
      ['walkIn', 'Walt', 'Walkin'],
    ];
    await database.insert(users).values(
      userRows.map(([key, firstName, lastName]) => ({
        auth0Id: `auth0|${userIds[key]}`,
        communicationEmail: `${userIds[key]}@example.com`,
        email: `${userIds[key]}@example.com`,
        firstName,
        id: userIds[key],
        lastName,
      })),
    );
    await database.insert(eventTemplateCategories).values({
      icon,
      id: categoryId,
      tenantId,
      title: 'Registration answers',
    });
    await database.insert(eventTemplates).values({
      categoryId,
      description: 'Registration answers fixture',
      icon,
      id: templateId,
      tenantId,
      title: 'Registration answers',
    });
    const start = new Date('2100-01-02T10:00:00.000Z');
    const end = new Date('2100-01-02T12:00:00.000Z');
    await database.insert(eventInstances).values(
      [eventId, otherEventId].map((id) => ({
        creatorId: userIds.admin,
        description: 'Registration answers event',
        end,
        icon,
        id,
        reviewedAt: new Date('2099-12-01T00:00:00.000Z'),
        reviewedBy: userIds.admin,
        start,
        status: 'APPROVED' as const,
        templateId,
        tenantId,
        title: 'Registration answers event',
      })),
    );
    const optionBase = {
      closeRegistrationTime: new Date('2100-01-01T23:00:00.000Z'),
      isPaid: false,
      openRegistrationTime: new Date('2099-12-01T00:00:00.000Z'),
      organizingRegistration: false,
      price: 0,
      registrationMode: 'fcfs' as const,
      spots: 20,
    };
    await database.insert(eventRegistrationOptions).values([
      {
        ...optionBase,
        eventId,
        id: participantOptionId,
        title: 'Participant',
      },
      {
        ...optionBase,
        eventId,
        id: helperOptionId,
        organizingRegistration: true,
        title: 'Helper',
      },
      {
        ...optionBase,
        eventId,
        id: applicationOptionId,
        registrationMode: 'application',
        title: 'Application',
      },
      { ...optionBase, eventId, id: walkInOptionId, title: 'Walk-in' },
      {
        ...optionBase,
        eventId: otherEventId,
        id: otherEventOptionId,
        organizingRegistration: true,
        title: 'Other event helper',
      },
    ]);
    await database.insert(eventRegistrationQuestions).values([
      {
        eventId,
        id: allergyQuestionId,
        registrationOptionId: participantOptionId,
        sortOrder: 1,
        title: 'Allergies',
      },
      {
        eventId,
        id: dietQuestionId,
        registrationOptionId: participantOptionId,
        sortOrder: 0,
        title: 'Dietary needs',
      },
      {
        eventId,
        id: shirtQuestionId,
        registrationOptionId: helperOptionId,
        required: false,
        title: 'Shirt size',
      },
      {
        eventId,
        id: motivationQuestionId,
        registrationOptionId: applicationOptionId,
        title: 'Motivation',
      },
      {
        eventId: otherEventId,
        id: otherEventQuestionId,
        registrationOptionId: otherEventOptionId,
        title: 'Other event question',
      },
    ]);
    const registration = (
      key: keyof typeof registrationIds,
      status: 'CANCELLED' | 'CONFIRMED' | 'PENDING',
      registrationOptionId: string,
      targetEventId = eventId,
    ) => ({
      basePriceAtRegistration: 0,
      discountAmount: 0,
      eventId: targetEventId,
      id: registrationIds[key],
      registrationOptionId,
      status,
      tenantId,
      userId: userIds[key],
    });
    await database
      .insert(eventRegistrations)
      .values([
        registration('applicant', 'PENDING', applicationOptionId),
        registration('cancelled', 'CANCELLED', participantOptionId),
        registration('organizer', 'CONFIRMED', helperOptionId),
        registration(
          'otherEventOrganizer',
          'CONFIRMED',
          otherEventOptionId,
          otherEventId,
        ),
        registration('participant', 'CONFIRMED', participantOptionId),
        registration('pendingOrganizer', 'PENDING', helperOptionId),
        registration('unanswered', 'CONFIRMED', participantOptionId),
        registration('walkIn', 'CONFIRMED', walkInOptionId),
      ]);
    const answer = (
      key: keyof typeof registrationIds,
      questionId: string,
      registrationOptionId: string,
      text: string,
    ) => ({
      answer: text,
      eventId,
      questionId,
      registrationId: registrationIds[key],
      registrationOptionId,
      tenantId,
    });
    await database
      .insert(eventRegistrationQuestionAnswers)
      .values([
        answer('participant', dietQuestionId, participantOptionId, 'Vegan'),
        answer('cancelled', dietQuestionId, participantOptionId, 'Secret'),
        answer('applicant', motivationQuestionId, applicationOptionId, 'Keen'),
      ]);
  });

  afterAll(async () => {
    const failures: unknown[] = [];
    const allEventIds = [eventId, otherEventId];
    for (const cleanup of [
      () =>
        database
          .delete(eventRegistrations)
          .where(inArray(eventRegistrations.eventId, allEventIds)),
      () =>
        database
          .delete(eventRegistrationOptions)
          .where(inArray(eventRegistrationOptions.eventId, allEventIds)),
      () =>
        database
          .delete(eventInstances)
          .where(inArray(eventInstances.id, allEventIds)),
      () =>
        database
          .delete(eventTemplates)
          .where(inArray(eventTemplates.id, [templateId])),
      () =>
        database
          .delete(eventTemplateCategories)
          .where(inArray(eventTemplateCategories.id, [categoryId])),
      () =>
        database.delete(users).where(inArray(users.id, Object.values(userIds))),
      () =>
        database
          .delete(tenants)
          .where(inArray(tenants.id, [tenantId, otherTenantId])),
      () => pool.end(),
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
        'Registration answers fixture cleanup failed',
        { cause: failures[0] },
      );
    }
  });

  it('returns ordered questions and attendees to a confirmed organizer', async () => {
    const result = await runQuery(
      authenticatedContext({ userId: userIds.organizer }),
      eventId,
    );

    expect(result.status).toBe('success');
    if (result.status !== 'success') return;
    // Organizing option first, then option title, then sort order.
    expect(result.value.questions.map((question) => question.id)).toEqual([
      shirtQuestionId,
      motivationQuestionId,
      dietQuestionId,
      allergyQuestionId,
    ]);
    expect(result.value.questions[0]).toEqual({
      id: shirtQuestionId,
      registrationOptionId: helperOptionId,
      registrationOptionTitle: 'Helper',
      required: false,
      title: 'Shirt size',
    });
    // Include the walk-in choice even though it asks no questions.
    expect(result.value.registrations.map((entry) => entry.firstName)).toEqual([
      'Alice',
      'Ben',
      'Olga',
      'Walt',
      'Zoe',
    ]);
    expect(JSON.stringify(result.value)).not.toContain('@example.com');
    expect(JSON.stringify(result.value)).not.toContain('Secret');
  });

  it('includes pending applications and omits missing answers', async () => {
    const result = await runQuery(
      authenticatedContext({ userId: userIds.organizer }),
      eventId,
    );

    expect(result.status).toBe('success');
    if (result.status !== 'success') return;
    const byName = new Map(
      result.value.registrations.map((entry) => [entry.firstName, entry]),
    );
    expect(byName.get('Ben')).toMatchObject({
      answers: [{ answer: 'Keen', questionId: motivationQuestionId }],
      status: 'PENDING',
    });
    expect(byName.get('Zoe')).toMatchObject({
      answers: [{ answer: 'Vegan', questionId: dietQuestionId }],
      status: 'CONFIRMED',
    });
    expect(byName.get('Alice')?.answers).toEqual([]);
    expect(byName.has('Carl')).toBe(false);
    expect(byName.has('Pia')).toBe(false);
    expect(byName.get('Walt')).toMatchObject({
      answers: [],
      registrationOptionId: walkInOptionId,
      status: 'CONFIRMED',
    });
  });

  it.each([
    ['a participant', 'participant'],
    ['a pending organizer registration', 'pendingOrganizer'],
    ['the organizer of a different event', 'otherEventOrganizer'],
    ['the creator of the event without an organizer registration', 'admin'],
  ] as const)('denies %s', async (_label, key) => {
    const result = await runQuery(
      authenticatedContext({ userId: userIds[key] }),
      eventId,
    );

    expect(result.status).toBe('failure');
    if (result.status !== 'failure') return;
    expect(result.error._tag).toBe('RpcForbiddenError');
  });

  it('lets events:organizeAll read the event of its own tenant', async () => {
    const result = await runQuery(
      authenticatedContext({
        permissions: ['events:organizeAll'],
        userId: userIds.admin,
      }),
      eventId,
    );

    expect(result.status).toBe('success');
    if (result.status !== 'success') return;
    expect(result.value.registrations).toHaveLength(5);
  });

  it('denies finance:manageReceipts alone, although it opens the overview', async () => {
    const result = await runQuery(
      authenticatedContext({
        permissions: ['finance:manageReceipts'],
        userId: userIds.admin,
      }),
      eventId,
    );

    expect(result.status).toBe('failure');
    if (result.status !== 'failure') return;
    expect(result.error._tag).toBe('RpcForbiddenError');
  });

  it('returns nothing to an organizeAll user of another tenant', async () => {
    const result = await runQuery(
      authenticatedContext({
        permissions: ['events:organizeAll'],
        tenantIdOfContext: otherTenantId,
        userId: userIds.admin,
      }),
      eventId,
    );

    expect(result).toEqual({
      status: 'success',
      value: { questions: [], registrations: [] },
    });
  });
});
