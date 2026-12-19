import { afterAll, beforeAll, describe, expect, it } from '@effect/vitest';
import { inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { ConfigProvider, Effect, Layer, Result, Schema } from 'effect';
import * as Headers from 'effect/http/Headers';
import { Rpc, RpcMessage } from 'effect/rpc';
import { Pool } from 'pg';

import { databaseLayer } from '../../../../db';
import { createId } from '../../../../db/create-id';
import { createNodePgPoolConfig } from '../../../../db/pg-connection-config';
import { relations } from '../../../../db/relations';
import {
  tenantOnboardingQuestionAnswers,
  tenantOnboardingQuestions,
  tenants,
  users,
  usersToTenants,
} from '../../../../db/schema';
import { type Permission } from '../../../../shared/permissions/permissions';
import {
  RpcRequestContext,
  RpcRequestContextMiddleware,
} from '../../../../shared/rpc-contracts/app-rpcs';
import { UsersGetOnboardingAnswers } from '../../../../shared/rpc-contracts/app-rpcs/users.rpcs';
import { Tenant } from '../../../../types/custom/tenant';
import { User } from '../../../../types/custom/user';
import { RpcAccess } from './shared/rpc-access.service';
import { userHandlers } from './users.handlers';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for PostgreSQL integration tests');
}
const pool = new Pool(createNodePgPoolConfig({ databaseUrl }));
const database = drizzle({ client: pool, relations });

const tenantId = createId();
const otherTenantId = createId();
const tenantIds = [tenantId, otherTenantId];
const adminId = createId();
const memberId = createId();
const outsiderId = createId();
const userIds = [adminId, memberId, outsiderId];

const questionIds = {
  currentAnswered: createId(),
  currentUnanswered: createId(),
  otherTenant: createId(),
  retiredAnswered: createId(),
  retiredNewer: createId(),
  retiredUnanswered: createId(),
};

const createTenant = (id: string) =>
  Schema.decodeUnknownSync(Tenant)({
    cancellationDeadlineHoursBeforeStart: 120,
    currency: 'EUR',
    defaultLocation: null,
    discountProviders: { esnCard: { config: {}, status: 'disabled' } },
    domain: `${id}.member-answers.example`,
    id,
    maxActiveRegistrationsPerUser: 0,
    name: 'Member answers tenant',
    receiptSettings: { allowOther: false, receiptCountries: ['NL'] },
    refundFeesOnCancellation: true,
    stripeAccountId: null,
    theme: 'evorto',
    timezone: 'Europe/Berlin',
    transferDeadlineHoursBeforeStart: 0,
  });

const adminUser = Schema.decodeUnknownSync(User)({
  auth0Id: `auth0|${adminId}`,
  communicationEmail: `${adminId}@example.com`,
  email: `${adminId}@example.com`,
  firstName: 'Admin',
  id: adminId,
  lastName: 'Reader',
  permissions: [],
  roleIds: [],
});

const readAnswers = (input: {
  permissions: readonly Permission[];
  targetUserId: string;
  tenantId: string;
}) =>
  Effect.runPromise(
    userHandlers['users.getOnboardingAnswers'](
      { userId: input.targetUserId },
      {
        client: new Rpc.ServerClient(1),
        headers: Headers.empty,
        requestId: RpcMessage.RequestId(1),
        rpc: UsersGetOnboardingAnswers.middleware(RpcRequestContextMiddleware),
      },
    ).pipe(
      Effect.result,
      Effect.provide(
        Layer.mergeAll(
          databaseLayer.pipe(
            Layer.provide(
              ConfigProvider.layer(
                ConfigProvider.fromEnv({
                  env: {
                    DATABASE_TLS_REQUIRED: 'false',
                    DATABASE_URL: databaseUrl,
                  },
                }),
              ),
            ),
          ),
          RpcAccess.Default,
          Layer.succeed(RpcRequestContext, {
            authData: {},
            authenticated: true,
            permissions: input.permissions,
            platformAuthority: null,
            tenant: createTenant(input.tenantId),
            user: adminUser,
            userAssigned: true,
          }),
        ),
      ),
    ),
  );

const at = (iso: string) => new Date(iso);

describe('member onboarding answers', () => {
  beforeAll(async () => {
    await database.insert(tenants).values(
      tenantIds.map((id) => ({
        domain: `${id}.member-answers.example`,
        id,
        name: 'Member answers tenant',
      })),
    );
    await database.insert(users).values(
      userIds.map((id) => ({
        auth0Id: `auth0|${id}`,
        communicationEmail: `${id}@example.com`,
        email: `${id}@example.com`,
        firstName: 'Member',
        id,
        lastName: id,
      })),
    );
    await database.insert(usersToTenants).values([
      { tenantId, userId: adminId },
      { tenantId, userId: memberId },
      { tenantId: otherTenantId, userId: memberId },
      { tenantId: otherTenantId, userId: outsiderId },
    ]);
    await database.insert(tenantOnboardingQuestions).values([
      {
        createdAt: at('2026-01-01T00:00:00.000Z'),
        id: questionIds.currentUnanswered,
        prompt: 'Which university?',
        sortOrder: 2,
        tenantId,
        type: 'shortText',
      },
      {
        createdAt: at('2026-01-02T00:00:00.000Z'),
        id: questionIds.currentAnswered,
        prompt: 'How did you hear about us?',
        sortOrder: 1,
        tenantId,
        type: 'shortText',
      },
      {
        createdAt: at('2026-01-03T00:00:00.000Z'),
        id: questionIds.retiredAnswered,
        prompt: 'Old question',
        retiredAt: at('2026-02-01T00:00:00.000Z'),
        sortOrder: 0,
        tenantId,
        type: 'shortText',
      },
      {
        createdAt: at('2026-01-04T00:00:00.000Z'),
        id: questionIds.retiredNewer,
        prompt: 'Newer retired question',
        retiredAt: at('2026-03-01T00:00:00.000Z'),
        sortOrder: 0,
        tenantId,
        type: 'shortText',
      },
      {
        createdAt: at('2026-01-05T00:00:00.000Z'),
        id: questionIds.retiredUnanswered,
        prompt: 'Retired and never answered',
        retiredAt: at('2026-03-02T00:00:00.000Z'),
        sortOrder: 0,
        tenantId,
        type: 'shortText',
      },
      {
        id: questionIds.otherTenant,
        prompt: 'Other organization question',
        tenantId: otherTenantId,
        type: 'shortText',
      },
    ]);
    await database.insert(tenantOnboardingQuestionAnswers).values([
      {
        answer: 'First answer',
        answeredAt: at('2026-01-10T00:00:00.000Z'),
        questionId: questionIds.currentAnswered,
        tenantId,
        userId: memberId,
      },
      {
        answer: 'Latest answer',
        answeredAt: at('2026-01-20T00:00:00.000Z'),
        questionId: questionIds.currentAnswered,
        tenantId,
        userId: memberId,
      },
      {
        answer: 'Answer to the old question',
        answeredAt: at('2026-01-11T00:00:00.000Z'),
        questionId: questionIds.retiredAnswered,
        tenantId,
        userId: memberId,
      },
      {
        answer: 'Answer to the newer retired question',
        answeredAt: at('2026-01-12T00:00:00.000Z'),
        questionId: questionIds.retiredNewer,
        tenantId,
        userId: memberId,
      },
      {
        answer: 'Answer in the other organization',
        answeredAt: at('2026-01-13T00:00:00.000Z'),
        questionId: questionIds.otherTenant,
        tenantId: otherTenantId,
        userId: memberId,
      },
    ]);
  });

  afterAll(async () => {
    try {
      await database
        .delete(tenantOnboardingQuestionAnswers)
        .where(inArray(tenantOnboardingQuestionAnswers.tenantId, tenantIds));
      await database
        .delete(tenantOnboardingQuestions)
        .where(inArray(tenantOnboardingQuestions.tenantId, tenantIds));
      await database
        .delete(usersToTenants)
        .where(inArray(usersToTenants.tenantId, tenantIds));
      await database.delete(users).where(inArray(users.id, userIds));
      await database.delete(tenants).where(inArray(tenants.id, tenantIds));
    } finally {
      await pool.end();
    }
  });

  it('lists current questions first, then answered retired ones, with the latest answers', async () => {
    const result = await readAnswers({
      permissions: ['users:viewAll'],
      targetUserId: memberId,
      tenantId,
    });

    expect(Result.isSuccess(result)).toBe(true);
    if (!Result.isSuccess(result)) {
      return;
    }
    expect(result.success.questions).toEqual([
      {
        answer: 'Latest answer',
        answeredAt: '2026-01-20T00:00:00.000Z',
        id: questionIds.currentAnswered,
        prompt: 'How did you hear about us?',
        retired: false,
      },
      {
        answer: null,
        answeredAt: null,
        id: questionIds.currentUnanswered,
        prompt: 'Which university?',
        retired: false,
      },
      {
        answer: 'Answer to the newer retired question',
        answeredAt: '2026-01-12T00:00:00.000Z',
        id: questionIds.retiredNewer,
        prompt: 'Newer retired question',
        retired: true,
      },
      {
        answer: 'Answer to the old question',
        answeredAt: '2026-01-11T00:00:00.000Z',
        id: questionIds.retiredAnswered,
        prompt: 'Old question',
        retired: true,
      },
    ]);
  });

  it('never shows answers or questions of another organization', async () => {
    const result = await readAnswers({
      permissions: ['users:viewAll'],
      targetUserId: memberId,
      tenantId: otherTenantId,
    });

    expect(Result.isSuccess(result)).toBe(true);
    if (!Result.isSuccess(result)) {
      return;
    }
    expect(result.success.questions).toEqual([
      {
        answer: 'Answer in the other organization',
        answeredAt: '2026-01-13T00:00:00.000Z',
        id: questionIds.otherTenant,
        prompt: 'Other organization question',
        retired: false,
      },
    ]);
  });

  it('refuses a user who is not a member of the current organization', async () => {
    const result = await readAnswers({
      permissions: ['users:viewAll'],
      targetUserId: outsiderId,
      tenantId,
    });

    expect(Result.isFailure(result)).toBe(true);
    if (!Result.isFailure(result)) {
      return;
    }
    expect(result.failure._tag).toBe('UserOnboardingAnswersNotFoundError');
  });

  it('refuses callers without users:viewAll', async () => {
    const result = await readAnswers({
      permissions: [],
      targetUserId: memberId,
      tenantId,
    });

    expect(Result.isFailure(result)).toBe(true);
    if (!Result.isFailure(result)) {
      return;
    }
    expect(result.failure._tag).toBe('RpcForbiddenError');
  });
});
