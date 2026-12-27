import { describe, expect, it, vi } from '@effect/vitest';
import { EventsGetRegistrationAnswers } from '@shared/rpc-contracts/app-rpcs/events.rpcs';
import {
  createDefaultTenantDiscountProviders,
  DEFAULT_TENANT_RECEIPT_ALLOW_OTHER,
  DEFAULT_TENANT_RECEIPT_COUNTRIES,
} from '@shared/tenant-config';
import { Effect, Layer } from 'effect';
import * as Headers from 'effect/http/Headers';
import { Rpc, RpcMessage } from 'effect/rpc';

import { type Permission } from '../../../../../shared/permissions/permissions';
import {
  RpcRequestContext,
  RpcRequestContextMiddleware,
  type RpcRequestContextShape,
} from '../../../../../shared/rpc-contracts/app-rpcs';
import { createRegistrationDatabaseTestLayer } from '../../../../testing/registration-database';
import { RpcAccess } from '../shared/rpc-access.service';
import { eventRegistrationAnswerHandlers } from './event-registration-answers.handlers';

const createRpcOptions = <R extends Rpc.Any>(rpc: R) => ({
  client: new Rpc.ServerClient(1),
  headers: Headers.empty,
  requestId: RpcMessage.RequestId(1),
  rpc,
});

const tenant = {
  cancellationDeadlineHoursBeforeStart: 120,
  currency: 'EUR' as const,
  defaultLocation: undefined,
  discountProviders: createDefaultTenantDiscountProviders(),
  domain: 'tenant.example.com',
  id: 'tenant-1',
  maxActiveRegistrationsPerUser: 0,
  name: 'Tenant',
  receiptSettings: {
    allowOther: DEFAULT_TENANT_RECEIPT_ALLOW_OTHER,
    receiptCountries: [...DEFAULT_TENANT_RECEIPT_COUNTRIES],
  },
  refundFeesOnCancellation: true,
  stripeAccountId: null,
  theme: 'evorto' as const,
  timezone: 'Europe/Amsterdam',
  transferDeadlineHoursBeforeStart: 0,
} satisfies RpcRequestContextShape['tenant'];

const createUser = (permissions: readonly Permission[] = []) => ({
  auth0Id: 'auth0|user-1',
  communicationEmail: 'member@example.com',
  email: 'member@example.com',
  firstName: 'Tenant',
  homeTenantId: undefined,
  homeTenantName: undefined,
  iban: undefined,
  id: 'user-1',
  lastName: 'Member',
  paypalEmail: undefined,
  permissions,
  roleIds: [],
});

const createContextLayer = ({
  databaseLayer,
  user,
}: {
  databaseLayer: ReturnType<typeof createRegistrationDatabaseTestLayer>;
  user: null | ReturnType<typeof createUser>;
}) => {
  const context = user
    ? ({
        authData: {},
        authenticated: true,
        permissions: user.permissions,
        tenant,
        user,
        userAssigned: true,
      } satisfies RpcRequestContextShape)
    : ({
        authData: {},
        authenticated: false,
        permissions: [],
        tenant,
        user: null,
        userAssigned: false,
      } satisfies RpcRequestContextShape);

  return Layer.mergeAll(
    RpcAccess.Default,
    Layer.succeed(RpcRequestContext, context),
    databaseLayer,
  );
};

const createFixtureDatabase = ({
  hasQuestions = true,
  organizerRegistration = false,
}: { hasQuestions?: boolean; organizerRegistration?: boolean } = {}) => {
  const organizerLookup = vi.fn<(parameters: readonly unknown[]) => void>();
  const eventLookup = vi.fn<(parameters: readonly unknown[]) => void>();
  const dataQuery = vi.fn<(statement: string) => void>();
  const databaseLayer = createRegistrationDatabaseTestLayer({
    executeValues: (statement, parameters) =>
      Effect.sync(() => {
        if (
          statement.includes('from "event_registrations" inner join') &&
          statement.includes('"organizingRegistration" = $5')
        ) {
          organizerLookup(parameters);
          return organizerRegistration ? [['registration-1']] : [];
        }
        dataQuery(statement);
        if (statement.includes('from "event_instances" as "d0"')) {
          eventLookup(parameters);
          return [['event-1']];
        }
        if (statement.includes('from "event_registration_options" as "d0"')) {
          return [
            ['option-1', false, 'fcfs', 'Participant'],
            ['option-2', true, 'fcfs', 'Helper'],
          ];
        }
        if (statement.includes('from "event_registration_questions"')) {
          if (!hasQuestions) return [];
          return [
            ['question-1', 'option-1', true, 0, 'Dietary needs'],
            ['question-2', 'option-2', false, 0, 'Shirt size'],
          ];
        }
        if (statement.includes('from "event_registrations" as "d0"')) {
          return [
            [
              'registration-2',
              'option-1',
              'CONFIRMED',
              [{ answer: 'Vegan', questionId: 'question-1' }],
              { firstName: 'Zoe', lastName: 'Adams' },
            ],
            [
              'registration-1',
              'option-2',
              'CONFIRMED',
              [],
              { firstName: 'Alice', lastName: 'Doe' },
            ],
          ];
        }
        throw new Error(`Unexpected registration answers SQL: ${statement}`);
      }),
  });

  return { databaseLayer, dataQuery, eventLookup, organizerLookup };
};

const runHandler = (layer: ReturnType<typeof createContextLayer>) =>
  eventRegistrationAnswerHandlers['events.getRegistrationAnswers'](
    { eventId: 'event-1' },
    createRpcOptions(
      EventsGetRegistrationAnswers.middleware(RpcRequestContextMiddleware),
    ),
  ).pipe(Effect.provide(layer));

describe('registration answers authorization', () => {
  it.effect('rejects anonymous callers before any query', () =>
    Effect.gen(function* () {
      const { databaseLayer, dataQuery, organizerLookup } =
        createFixtureDatabase();

      const error = yield* runHandler(
        createContextLayer({ databaseLayer, user: null }),
      ).pipe(Effect.flip);

      expect(error._tag).toBe('RpcUnauthorizedError');
      expect(organizerLookup).not.toHaveBeenCalled();
      expect(dataQuery).not.toHaveBeenCalled();
    }),
  );

  it.effect('denies a member without access before reading any answers', () =>
    Effect.gen(function* () {
      const { databaseLayer, dataQuery, organizerLookup } =
        createFixtureDatabase();

      const error = yield* runHandler(
        createContextLayer({ databaseLayer, user: createUser() }),
      ).pipe(Effect.flip);

      expect(error._tag).toBe('RpcForbiddenError');
      expect(error).toMatchObject({ permission: 'events:organizeAll' });
      expect(organizerLookup).toHaveBeenCalledOnce();
      expect(dataQuery).not.toHaveBeenCalled();
    }),
  );

  it.effect(
    'returns ordered questions and attendees to a confirmed organizer',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, eventLookup } = createFixtureDatabase({
          organizerRegistration: true,
        });

        const result = yield* runHandler(
          createContextLayer({ databaseLayer, user: createUser() }),
        );

        expect(eventLookup).toHaveBeenCalledOnce();
        expect(result.questions.map((question) => question.id)).toEqual([
          'question-2',
          'question-1',
        ]);
        expect(result.questions[0]).toEqual({
          id: 'question-2',
          registrationOptionId: 'option-2',
          registrationOptionTitle: 'Helper',
          required: false,
          title: 'Shirt size',
        });
        expect(result.registrations.map((entry) => entry.firstName)).toEqual([
          'Alice',
          'Zoe',
        ]);
        expect(result.registrations[1]?.answers).toEqual([
          { answer: 'Vegan', questionId: 'question-1' },
        ]);
        expect(JSON.stringify(result)).not.toContain('@');
      }),
  );

  it.effect('returns no roster when the entire event has no questions', () =>
    Effect.gen(function* () {
      const { databaseLayer, dataQuery } = createFixtureDatabase({
        hasQuestions: false,
        organizerRegistration: true,
      });
      const result = yield* runHandler(
        createContextLayer({ databaseLayer, user: createUser() }),
      );
      expect(result).toEqual({ questions: [], registrations: [] });
      expect(dataQuery).not.toHaveBeenCalledWith(
        expect.stringContaining('from "event_registrations"'),
      );
    }),
  );

  it.effect('allows events:organizeAll without an organizer registration', () =>
    Effect.gen(function* () {
      const { databaseLayer, organizerLookup } = createFixtureDatabase();

      const result = yield* runHandler(
        createContextLayer({
          databaseLayer,
          user: createUser(['events:organizeAll']),
        }),
      );

      expect(organizerLookup).not.toHaveBeenCalled();
      expect(result.registrations).toHaveLength(2);
    }),
  );

  it.effect(
    'denies finance:manageReceipts alone, although it opens the overview',
    () =>
      Effect.gen(function* () {
        const { databaseLayer, dataQuery, organizerLookup } =
          createFixtureDatabase();

        const error = yield* runHandler(
          createContextLayer({
            databaseLayer,
            user: createUser(['finance:manageReceipts']),
          }),
        ).pipe(Effect.flip);

        expect(error._tag).toBe('RpcForbiddenError');
        expect(organizerLookup).toHaveBeenCalledOnce();
        expect(dataQuery).not.toHaveBeenCalled();
      }),
  );
});
