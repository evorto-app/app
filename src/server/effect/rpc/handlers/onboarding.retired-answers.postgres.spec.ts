import { afterAll, beforeAll, describe, expect, it } from '@effect/vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { ConfigProvider, Effect, Exit, Layer } from 'effect';
import { Pool } from 'pg';

import { Database, databaseLayer } from '../../../../db';
import { createId } from '../../../../db/create-id';
import { createNodePgPoolConfig } from '../../../../db/pg-connection-config';
import { relations } from '../../../../db/relations';
import {
  tenantOnboardingQuestionAnswers,
  tenantOnboardingQuestions,
  tenantPrivacyPolicyAcceptances,
  tenantPrivacyPolicyVersions,
  tenants,
  users,
  usersToTenants,
} from '../../../../db/schema';
import {
  RpcRequestContext,
  type RpcRequestContextShape,
} from '../../../../shared/rpc-contracts/app-rpcs';
import { resolveMemberOnboardingAnswers } from '../../../onboarding/tenant-onboarding.service';
import { onboardingHandlers } from './onboarding.handlers';
import { RpcAccess } from './shared/rpc-access.service';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for PostgreSQL integration tests');
}
const pool = new Pool(createNodePgPoolConfig({ databaseUrl }));
const database = drizzle<typeof relations>({ client: pool, relations });

const tenantId = createId();
const otherTenantId = createId();
const tenantIds = [tenantId, otherTenantId];
const policyVersionIds = { other: createId(), section: createId() };
const memberId = createId();
const otherUserId = createId();
const userIds = [memberId, otherUserId];
const questionIds = {
  active: createId(),
  otherSectionRetired: createId(),
  retired: createId(),
};
const answerIds = {
  memberActive: createId(),
  memberOtherSectionRetired: createId(),
  memberRetired: createId(),
  otherUserRetired: createId(),
};

const requestContext = (): RpcRequestContextShape => ({
  authData: {
    email: `${memberId}@example.com`,
    email_verified: true,
    sub: `auth0|${memberId}`,
  },
  authenticated: true,
  permissions: [],
  platformAuthority: null,
  tenant: {
    cancellationDeadlineHoursBeforeStart: 120,
    currency: 'EUR',
    defaultLocation: undefined,
    discountProviders: { esnCard: { config: {}, status: 'disabled' } },
    domain: `${tenantId}.retired-answers.example`,
    id: tenantId,
    maxActiveRegistrationsPerUser: 0,
    name: 'Retired answers section',
    receiptSettings: { allowOther: false, receiptCountries: ['NL'] },
    refundFeesOnCancellation: true,
    stripeAccountId: null,
    theme: 'evorto',
    timezone: 'Europe/Berlin',
    transferDeadlineHoursBeforeStart: 0,
  },
  user: null,
  userAssigned: false,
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

const saveOnboardingAnswers = (activeAnswer: string) =>
  onboardingHandlers['onboarding.complete']({
    acceptedPrivacyPolicy: true,
    answers: [{ questionId: questionIds.active, value: activeAnswer }],
    communicationEmail: `${memberId}@example.com`,
    firstName: 'Retired',
    lastName: 'Answers',
    policyVersionId: policyVersionIds.section,
  }).pipe(
    Effect.provideService(RpcRequestContext, requestContext()),
    Effect.provide(handlerLayer),
  );

const storedAnswerIds = () =>
  Effect.promise(() =>
    database
      .select({ id: tenantOnboardingQuestionAnswers.id })
      .from(tenantOnboardingQuestionAnswers)
      .where(inArray(tenantOnboardingQuestionAnswers.tenantId, tenantIds)),
  ).pipe(Effect.map((rows) => rows.map((row) => row.id).toSorted()));

const storedAcceptances = () =>
  Effect.promise(() =>
    database
      .select({
        policyVersionId: tenantPrivacyPolicyAcceptances.policyVersionId,
        userId: tenantPrivacyPolicyAcceptances.userId,
      })
      .from(tenantPrivacyPolicyAcceptances)
      .where(inArray(tenantPrivacyPolicyAcceptances.tenantId, tenantIds))
      .orderBy(tenantPrivacyPolicyAcceptances.policyVersionId),
  );

const seededAnswerIds = Object.values(answerIds).toSorted();

describe('cleanup of answers to retired onboarding questions', () => {
  beforeAll(async () => {
    await database.insert(tenants).values(
      tenantIds.map((id) => ({
        domain: `${id}.retired-answers.example`,
        id,
        name: 'Retired answers section',
      })),
    );
    await database.insert(users).values(
      userIds.map((id) => ({
        auth0Id: `auth0|${id}`,
        communicationEmail: `${id}@example.com`,
        email: `${id}@example.com`,
        firstName: 'Retired',
        id,
        lastName: 'Answers',
      })),
    );
    await database.insert(usersToTenants).values([
      { tenantId, userId: memberId },
      { tenantId, userId: otherUserId },
      { tenantId: otherTenantId, userId: memberId },
    ]);
    await database.insert(tenantPrivacyPolicyVersions).values([
      {
        id: policyVersionIds.section,
        privacyPolicyText: 'Section policy',
        tenantId,
        version: 1,
      },
      {
        id: policyVersionIds.other,
        privacyPolicyText: 'Other section policy',
        tenantId: otherTenantId,
        version: 1,
      },
    ]);
    await database.insert(tenantPrivacyPolicyAcceptances).values([
      { policyVersionId: policyVersionIds.section, tenantId, userId: memberId },
      {
        policyVersionId: policyVersionIds.other,
        tenantId: otherTenantId,
        userId: memberId,
      },
    ]);
    await database.insert(tenantOnboardingQuestions).values([
      {
        id: questionIds.active,
        prompt: 'Which university?',
        tenantId,
        type: 'shortText',
      },
      {
        id: questionIds.retired,
        prompt: 'Retired question',
        retiredAt: new Date('2026-02-01T00:00:00.000Z'),
        tenantId,
        type: 'shortText',
      },
      {
        id: questionIds.otherSectionRetired,
        prompt: 'Retired in the other section',
        retiredAt: new Date('2026-02-01T00:00:00.000Z'),
        tenantId: otherTenantId,
        type: 'shortText',
      },
    ]);
    await database.insert(tenantOnboardingQuestionAnswers).values([
      {
        answer: 'TUM',
        id: answerIds.memberActive,
        questionId: questionIds.active,
        tenantId,
        userId: memberId,
      },
      {
        answer: 'Member answer to a retired question',
        id: answerIds.memberRetired,
        questionId: questionIds.retired,
        tenantId,
        userId: memberId,
      },
      {
        answer: 'Another user answer to a retired question',
        id: answerIds.otherUserRetired,
        questionId: questionIds.retired,
        tenantId,
        userId: otherUserId,
      },
      {
        answer: 'Member answer in the other section',
        id: answerIds.memberOtherSectionRetired,
        questionId: questionIds.otherSectionRetired,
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
        .delete(tenantPrivacyPolicyAcceptances)
        .where(inArray(tenantPrivacyPolicyAcceptances.tenantId, tenantIds));
      await database
        .delete(tenantPrivacyPolicyVersions)
        .where(inArray(tenantPrivacyPolicyVersions.tenantId, tenantIds));
      await database
        .delete(usersToTenants)
        .where(inArray(usersToTenants.tenantId, tenantIds));
      await database.delete(users).where(inArray(users.id, userIds));
      await database.delete(tenants).where(inArray(tenants.id, tenantIds));
    } finally {
      await pool.end();
    }
  });

  // The cases build on each other: nothing is deleted until the last one.
  it.effect('hides retired answers from a read without deleting them', () =>
    Effect.gen(function* () {
      const read = yield* Database.use((client) =>
        resolveMemberOnboardingAnswers(client, { tenantId, userId: memberId }),
      ).pipe(Effect.provide(handlerLayer));

      expect(read?.questions.map((question) => question.id)).toEqual([
        questionIds.active,
      ]);
      expect(yield* storedAnswerIds()).toEqual(seededAnswerIds);
    }),
  );

  it.effect('keeps every answer when the save fails validation', () =>
    Effect.gen(function* () {
      const error = yield* saveOnboardingAnswers(' '.repeat(3)).pipe(
        Effect.flip,
      );

      expect(error._tag).toBe('TenantOnboardingValidationError');
      expect(yield* storedAnswerIds()).toEqual(seededAnswerIds);
    }),
  );

  it.effect(
    'restores the deleted answers when the save fails after the cleanup',
    () =>
      Effect.gen(function* () {
        // The membership upsert runs after the cleanup in the same
        // transaction. Make it fail for this section only.
        const trigger = `evo70_fail_${tenantId.toLowerCase()}`;
        yield* Effect.promise(() =>
          database.execute(
            sql.raw(`
              CREATE FUNCTION ${trigger}() RETURNS trigger AS $$
              BEGIN
                IF NEW."tenantId" = '${tenantId}' THEN
                  RAISE EXCEPTION 'forced onboarding failure';
                END IF;
                RETURN NEW;
              END $$ LANGUAGE plpgsql;
              CREATE TRIGGER ${trigger} BEFORE INSERT ON users_to_tenants
                FOR EACH ROW EXECUTE FUNCTION ${trigger}();
            `),
          ),
        );
        const exit = yield* saveOnboardingAnswers('LMU').pipe(
          Effect.exit,
          Effect.ensuring(
            Effect.promise(() =>
              database.execute(
                sql.raw(`
                  DROP TRIGGER ${trigger} ON users_to_tenants;
                  DROP FUNCTION ${trigger}();
                `),
              ),
            ),
          ),
        );

        expect(Exit.isFailure(exit)).toBe(true);
        expect(yield* storedAnswerIds()).toEqual(seededAnswerIds);
      }),
  );

  it.effect(
    "deletes only this member's retired answers in this section on a successful save",
    () =>
      Effect.gen(function* () {
        const acceptancesBefore = yield* storedAcceptances();

        yield* saveOnboardingAnswers('LMU');

        const remaining = yield* Effect.promise(() =>
          database
            .select({
              answer: tenantOnboardingQuestionAnswers.answer,
              id: tenantOnboardingQuestionAnswers.id,
            })
            .from(tenantOnboardingQuestionAnswers)
            .where(
              inArray(tenantOnboardingQuestionAnswers.tenantId, tenantIds),
            ),
        );
        const remainingIds = new Set(remaining.map((row) => row.id));
        expect(remainingIds.has(answerIds.memberRetired)).toBe(false);
        expect(remainingIds.has(answerIds.memberActive)).toBe(true);
        expect(remainingIds.has(answerIds.otherUserRetired)).toBe(true);
        expect(remainingIds.has(answerIds.memberOtherSectionRetired)).toBe(
          true,
        );
        expect(remaining).toHaveLength(4);
        expect(remaining.map((row) => row.answer)).toContain('LMU');

        const newActiveAnswers = yield* Effect.promise(() =>
          database
            .select({ id: tenantOnboardingQuestionAnswers.id })
            .from(tenantOnboardingQuestionAnswers)
            .where(
              and(
                eq(tenantOnboardingQuestionAnswers.userId, memberId),
                eq(
                  tenantOnboardingQuestionAnswers.questionId,
                  questionIds.active,
                ),
              ),
            ),
        );
        expect(newActiveAnswers).toHaveLength(2);
        expect(yield* storedAcceptances()).toEqual(acceptancesBefore);
        expect(acceptancesBefore).toHaveLength(2);
      }),
  );
});
