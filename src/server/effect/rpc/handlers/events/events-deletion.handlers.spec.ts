import type * as SqlConnection from 'effect/sql/SqlConnection';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import * as Headers from 'effect/http/Headers';
import { Rpc, RpcMessage } from 'effect/rpc';

import { type Permission } from '../../../../../shared/permissions/permissions';
import {
  RpcRequestContext,
  RpcRequestContextMiddleware,
  type RpcRequestContextShape,
} from '../../../../../shared/rpc-contracts/app-rpcs';
import { EventsDelete } from '../../../../../shared/rpc-contracts/app-rpcs/events.rpcs';
import { createRegistrationDatabaseTestLayer } from '../../../../testing/registration-database';
import { RpcAccess } from '../shared/rpc-access.service';
import { eventDeletionHandlers } from './events-deletion.handlers';

const options = () => ({
  client: new Rpc.ServerClient(1),
  headers: Headers.empty,
  requestId: RpcMessage.RequestId(1),
  rpc: EventsDelete.middleware(RpcRequestContextMiddleware),
});

const tenant = {
  cancellationDeadlineHoursBeforeStart: 120,
  currency: 'EUR' as const,
  defaultLocation: undefined,
  discountProviders: { esnCard: { config: {}, status: 'disabled' as const } },
  domain: 'tenant.example.com',
  id: 'tenant-1',
  maxActiveRegistrationsPerUser: 0,
  name: 'Tenant',
  receiptSettings: { allowOther: false, receiptCountries: ['NL'] },
  refundFeesOnCancellation: true,
  stripeAccountId: null,
  theme: 'evorto' as const,
  timezone: 'Europe/Amsterdam',
  transferDeadlineHoursBeforeStart: 0,
};

const createContext = (
  permissions: readonly Permission[],
  authenticated = true,
) =>
  ({
    authData: {},
    authenticated,
    permissions,
    tenant,
    user: {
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
    },
    userAssigned: true,
  }) satisfies RpcRequestContextShape;

/**
 * Scripted database: `event` is what the locking select returns (or nothing
 * when the event does not exist); every statement is recorded.
 */
const databaseFixture = (
  event: undefined | { creatorId: string; status: string },
) => {
  const statements: string[] = [];
  const executeValues: SqlConnection.Connection['executeValues'] = (
    statement,
  ) =>
    Effect.sync(() => {
      const sql = statement.replaceAll(/\s+/g, ' ').trim();
      statements.push(sql);
      if (sql.startsWith('select') && sql.includes('from "event_instances"')) {
        return event ? [[event.creatorId, 'event-1', event.status]] : [];
      }
      if (sql.startsWith('delete from "event_instances"')) {
        return [['event-1']];
      }
      return [];
    });
  return {
    databaseLayer: createRegistrationDatabaseTestLayer({ executeValues }),
    deleted: () =>
      statements.filter((statement) => statement.startsWith('delete')),
    statements,
  };
};

const run = (
  context: RpcRequestContextShape,
  fixture: ReturnType<typeof databaseFixture>,
) =>
  eventDeletionHandlers['events.delete'](
    { eventId: 'event-1' },
    options(),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        RpcAccess.Default,
        Layer.succeed(RpcRequestContext, context),
        fixture.databaseLayer,
      ),
    ),
  );

describe('eventDeletionHandlers events.delete', () => {
  it.effect('rejects anonymous callers before touching the database', () =>
    Effect.gen(function* () {
      const fixture = databaseFixture({ creatorId: 'user-1', status: 'DRAFT' });
      const error = yield* run(createContext([], false), fixture).pipe(
        Effect.flip,
      );
      expect(error._tag).toBe('RpcUnauthorizedError');
      expect(fixture.statements).toEqual([]);
    }),
  );

  it.effect('reports a missing event', () =>
    Effect.gen(function* () {
      const fixture = databaseFixture(undefined);
      const error = yield* run(createContext([]), fixture).pipe(Effect.flip);
      expect(error._tag).toBe('EventNotFoundError');
      expect(fixture.deleted()).toEqual([]);
    }),
  );

  it.effect('lets the creator delete their own draft', () =>
    Effect.gen(function* () {
      const fixture = databaseFixture({ creatorId: 'user-1', status: 'DRAFT' });
      yield* run(createContext([]), fixture);
      expect(fixture.deleted()).toHaveLength(3);
    }),
  );

  it.effect.each(['APPROVED', 'PENDING_REVIEW'] as const)(
    'refuses the creator once their event is %s',
    (status) =>
      Effect.gen(function* () {
        const fixture = databaseFixture({ creatorId: 'user-1', status });
        const error = yield* run(createContext([]), fixture).pipe(Effect.flip);
        expect(error._tag).toBe('RpcForbiddenError');
        expect(error.message).toBe(
          'You do not have permission to delete this event.',
        );
        expect(fixture.deleted()).toEqual([]);
      }),
  );

  it.effect(
    'refuses a member who did not create the draft without checking usage',
    () =>
      Effect.gen(function* () {
        const fixture = databaseFixture({
          creatorId: 'someone-else',
          status: 'DRAFT',
        });
        const error = yield* run(
          createContext(['events:create']),
          fixture,
        ).pipe(Effect.flip);
        expect(error._tag).toBe('RpcForbiddenError');
        expect(
          fixture.statements.filter((statement) =>
            statement.includes('"event_registrations"'),
          ),
        ).toEqual([]);
        expect(fixture.deleted()).toEqual([]);
      }),
  );

  it.effect.each(['DRAFT', 'APPROVED'] as const)(
    'lets events:editAll delete another member’s %s event',
    (status) =>
      Effect.gen(function* () {
        const fixture = databaseFixture({ creatorId: 'someone-else', status });
        yield* run(createContext(['events:editAll']), fixture);
        expect(fixture.deleted()).toHaveLength(3);
      }),
  );

  it.effect('reads the event under a row lock before any other check', () =>
    Effect.gen(function* () {
      const fixture = databaseFixture({ creatorId: 'user-1', status: 'DRAFT' });
      yield* run(createContext([]), fixture);
      const lock = fixture.statements.find((statement) =>
        statement.startsWith('select'),
      );
      expect(lock).toContain('for update');
    }),
  );
});
