import { afterAll, beforeAll, describe, expect, it } from '@effect/vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { ConfigProvider, Effect, Layer, Schema } from 'effect';
import { Pool } from 'pg';

import { databaseLayer } from '../../../../db';
import { createId } from '../../../../db/create-id';
import { createNodePgPoolConfig } from '../../../../db/pg-connection-config';
import { relations } from '../../../../db/relations';
import {
  roles,
  rolesToTenantUsers,
  tenantOnboardingQuestionAnswers,
  tenantOnboardingQuestions,
  tenantPrivacyPolicyAcceptances,
  tenantPrivacyPolicyVersions,
  tenants,
  tenantStripeTaxRates,
  users,
  usersToTenants,
} from '../../../../db/schema';
import {
  RpcRequestContext,
  type RpcRequestContextShape,
} from '../../../../shared/rpc-contracts/app-rpcs';
import { tenantOnboardingSettingsSnapshot } from '../../../../shared/rpc-contracts/app-rpcs/onboarding.rpcs';
import { User } from '../../../../types/custom/user';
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
const settingsTenantId = createId();
const tenantIds = [tenantId, otherTenantId];
const policyVersionId = createId();
const defaultRoleId = createId();
const existingUserId = createId();
const existingMembershipId = createId();
const newMemberUserId = createId();
const userIds = [existingUserId, newMemberUserId];

const createRequestContext = (input: {
  auth0Id: string;
  email: string;
}): RpcRequestContextShape => ({
  authData: {
    email: input.email,
    email_verified: true,
    sub: input.auth0Id,
  },
  authenticated: true,
  permissions: [],
  platformAuthority: null,
  tenant: {
    cancellationDeadlineHoursBeforeStart: 120,
    currency: 'EUR',
    defaultLocation: undefined,
    discountProviders: {
      esnCard: { config: {}, status: 'disabled' },
    },
    domain: `${tenantId}.onboarding.example`,
    id: tenantId,
    maxActiveRegistrationsPerUser: 0,
    name: 'Onboarding role assignment tenant',
    receiptSettings: {
      allowOther: false,
      receiptCountries: ['NL'],
    },
    refundFeesOnCancellation: true,
    stripeAccountId: null,
    theme: 'evorto',
    timezone: 'Europe/Berlin',
    transferDeadlineHoursBeforeStart: 0,
  },
  user: null,
  userAssigned: false,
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

const completeOnboarding = (context: RpcRequestContextShape) =>
  Effect.gen(function* () {
    const communicationEmail = context.authData['email'];
    if (typeof communicationEmail !== 'string' || !context.authData.sub) {
      return yield* Effect.die(
        new Error('Expected onboarding test email and subject'),
      );
    }
    yield* onboardingHandlers['onboarding.complete']({
      acceptedPrivacyPolicy: true,
      answers: [],
      communicationEmail,
      expectedSubject: context.authData.sub,
      expectedTenantId: context.tenant.id,
      firstName: 'Onboarding',
      lastName: 'Member',
      policyVersionId,
    });
  }).pipe(Effect.provideService(RpcRequestContext, context));

describe('tenant onboarding and profile persistence', () => {
  beforeAll(async () => {
    await database.insert(tenants).values({
      domain: `${settingsTenantId}.onboarding.example`,
      id: settingsTenantId,
      name: 'Onboarding settings tenant',
    });
    await database.insert(tenants).values({
      domain: `${tenantId}.onboarding.example`,
      id: tenantId,
      name: 'Onboarding role assignment tenant',
    });
    await database.insert(tenants).values({
      domain: `${otherTenantId}.onboarding.example`,
      id: otherTenantId,
      name: 'Other onboarding tenant',
    });
    await database.insert(users).values([
      {
        auth0Id: `auth0|${existingUserId}`,
        communicationEmail: `${existingUserId}@example.com`,
        email: `${existingUserId}@example.com`,
        firstName: 'Existing',
        id: existingUserId,
        lastName: 'Member',
      },
      {
        auth0Id: `auth0|${newMemberUserId}`,
        communicationEmail: `${newMemberUserId}@example.com`,
        email: `${newMemberUserId}@example.com`,
        firstName: 'New',
        id: newMemberUserId,
        lastName: 'Member',
      },
    ]);
    await database.insert(roles).values({
      defaultUserRole: true,
      id: defaultRoleId,
      name: 'Default member',
      tenantId,
    });
    await database.insert(tenantPrivacyPolicyVersions).values({
      id: policyVersionId,
      privacyPolicyText: 'Onboarding integration test policy',
      tenantId,
      version: 1,
    });
    await database.insert(usersToTenants).values({
      id: existingMembershipId,
      tenantId,
      userId: existingUserId,
    });
    await database.insert(tenantPrivacyPolicyAcceptances).values({
      policyVersionId,
      tenantId,
      userId: existingUserId,
    });
  });

  afterAll(async () => {
    const cleanupIds = [...tenantIds, settingsTenantId];
    await database
      .delete(tenantOnboardingQuestionAnswers)
      .where(inArray(tenantOnboardingQuestionAnswers.tenantId, cleanupIds));
    await database
      .delete(tenantOnboardingQuestions)
      .where(inArray(tenantOnboardingQuestions.tenantId, cleanupIds));
    await database
      .delete(tenantStripeTaxRates)
      .where(inArray(tenantStripeTaxRates.tenantId, cleanupIds));
    await database
      .delete(rolesToTenantUsers)
      .where(inArray(rolesToTenantUsers.tenantId, cleanupIds));
    await database
      .delete(tenantPrivacyPolicyAcceptances)
      .where(inArray(tenantPrivacyPolicyAcceptances.tenantId, cleanupIds));
    await database
      .delete(usersToTenants)
      .where(inArray(usersToTenants.tenantId, cleanupIds));
    await database
      .delete(tenantPrivacyPolicyVersions)
      .where(inArray(tenantPrivacyPolicyVersions.tenantId, cleanupIds));
    await database.delete(roles).where(inArray(roles.tenantId, cleanupIds));
    await database.delete(users).where(inArray(users.id, userIds));
    await database.delete(tenants).where(inArray(tenants.id, cleanupIds));
    await pool.end();
  });

  it('preserves tenant ownership and valid shapes for onboarding questions and policy acceptance', async () => {
    const otherPolicyId = createId();
    await database.insert(tenantPrivacyPolicyVersions).values({
      id: otherPolicyId,
      privacyPolicyText: 'Other policy',
      tenantId: otherTenantId,
      version: 1,
    });
    await expect(
      database.insert(tenantPrivacyPolicyVersions).values({
        privacyPolicyText: 'Duplicate version',
        tenantId: otherTenantId,
        version: 1,
      }),
    ).rejects.toMatchObject({ cause: { code: '23505' } });
    await expect(
      database
        .insert(tenantPrivacyPolicyVersions)
        .values({ tenantId: otherTenantId, version: 2 }),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
    await expect(
      database.insert(tenantPrivacyPolicyAcceptances).values({
        policyVersionId: otherPolicyId,
        tenantId,
        userId: existingUserId,
      }),
    ).rejects.toMatchObject({
      cause: {
        code: '23503',
        constraint: 'tenant_privacy_acceptance_policy_tenant_fk',
      },
    });
    await expect(
      database
        .insert(tenantPrivacyPolicyAcceptances)
        .values({
          policyVersionId: otherPolicyId,
          tenantId: otherTenantId,
          userId: existingUserId,
        })
        .returning({
          policyVersionId: tenantPrivacyPolicyAcceptances.policyVersionId,
          tenantId: tenantPrivacyPolicyAcceptances.tenantId,
        }),
    ).resolves.toEqual([
      { policyVersionId: otherPolicyId, tenantId: otherTenantId },
    ]);

    const questionId = createId();
    await database.insert(tenantOnboardingQuestions).values([
      {
        id: questionId,
        options: [],
        prompt: 'Your university',
        tenantId: otherTenantId,
        type: 'shortText',
      },
      {
        options: ['University A', 'University B'],
        prompt: 'Select a university',
        tenantId: otherTenantId,
        type: 'selection',
      },
    ]);
    for (const invalid of [
      { options: ['Unexpected option'], type: 'shortText' },
      { options: [], type: 'selection' },
      { options: ['Only one'], type: 'selection' },
    ] as const) {
      await expect(
        database.insert(tenantOnboardingQuestions).values({
          ...invalid,
          options: [...invalid.options],
          prompt: 'Invalid question',
          tenantId: otherTenantId,
        }),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
    }
    await expect(
      database.insert(tenantOnboardingQuestionAnswers).values({
        answer: 'University A',
        questionId,
        tenantId,
        userId: existingUserId,
      }),
    ).rejects.toMatchObject({
      cause: {
        code: '23503',
        constraint: 'tenant_onboarding_answer_question_tenant_fk',
      },
    });
    await expect(
      database
        .insert(tenantOnboardingQuestionAnswers)
        .values({
          answer: 'University A',
          questionId,
          tenantId: otherTenantId,
          userId: existingUserId,
        })
        .returning({
          answer: tenantOnboardingQuestionAnswers.answer,
          tenantId: tenantOnboardingQuestionAnswers.tenantId,
        }),
    ).resolves.toEqual([{ answer: 'University A', tenantId: otherTenantId }]);
  });

  it('keeps tax-rate identity tenant scoped and refuses an unowned or reassigned provider ID', async () => {
    const stripeTaxRateId = `txr_${createId()}`;
    await database.insert(tenantStripeTaxRates).values(
      tenantIds.map((id) => ({
        stripeAccountId: `acct_${id}`,
        stripeTaxRateId,
        tenantId: id,
      })),
    );
    await expect(
      database.insert(tenantStripeTaxRates).values({
        stripeAccountId: 'acct_replacement',
        stripeTaxRateId,
        tenantId,
      }),
    ).rejects.toMatchObject({
      cause: {
        code: '23505',
        constraint: 'tenant_stripe_tax_rates_tenant_stripe_unique',
      },
    });
    await expect(
      database.insert(tenantStripeTaxRates).values({
        stripeAccountId: sql`NULL`,
        stripeTaxRateId: `txr_${createId()}`,
        tenantId,
      }),
    ).rejects.toMatchObject({
      cause: { code: '23502', column: 'stripeAccountId' },
    });
    expect(
      await database
        .select({
          account: tenantStripeTaxRates.stripeAccountId,
          tenantId: tenantStripeTaxRates.tenantId,
        })
        .from(tenantStripeTaxRates)
        .where(eq(tenantStripeTaxRates.stripeTaxRateId, stripeTaxRateId))
        .orderBy(tenantStripeTaxRates.tenantId),
    ).toEqual(
      tenantIds
        .toSorted()
        .map((id) => ({ account: `acct_${id}`, tenantId: id })),
    );
  });

  it.effect(
    'keeps each member’s answers by active section ID through publication and resubmission',
    () =>
      Effect.gen(function* () {
        const foreignId = createId();
        const question = {
          id: null,
          options: [],
          prompt: 'Group?',
          type: 'shortText' as const,
        };
        yield* Effect.promise(async () => {
          await database.insert(tenantOnboardingQuestions).values({
            ...question,
            id: foreignId,
            tenantId: otherTenantId,
          });
          await database.insert(tenantOnboardingQuestionAnswers).values({
            answer: 'Other section',
            questionId: foreignId,
            tenantId: otherTenantId,
            userId: existingUserId,
          });
        });

        const contextFor = (id: string) => {
          const email = `${id}@example.com`;
          const auth0Id = `auth0|${id}`;
          const context = createRequestContext({ auth0Id, email });
          return {
            ...context,
            permissions: ['admin:changeSettings'],
            tenant: {
              ...context.tenant,
              domain: `${settingsTenantId}.onboarding.example`,
              id: settingsTenantId,
            },
            user: Schema.decodeUnknownSync(User)({
              auth0Id,
              communicationEmail: email,
              email,
              firstName: 'Test',
              id,
              lastName: 'Member',
              permissions: ['admin:changeSettings'],
              roleIds: [],
            }),
            userAssigned: true,
          } satisfies RpcRequestContextShape;
        };
        const admin = contextFor(existingUserId);
        const otherAdmin = contextFor(newMemberUserId);
        const load = (actor = admin) =>
          onboardingHandlers['onboarding.adminSettings']().pipe(
            Effect.provideService(RpcRequestContext, actor),
          );
        type PublishInput = Parameters<
          (typeof onboardingHandlers)['onboarding.publishSettings']
        >[0];
        const publish = (
          baseline: Parameters<typeof tenantOnboardingSettingsSnapshot>[0],
          questions: PublishInput['questions'],
          privacyPolicyText = 'Section policy',
          actor = admin,
        ) =>
          onboardingHandlers['onboarding.publishSettings']({
            expectedSettings: tenantOnboardingSettingsSnapshot(baseline),
            expectedTenantId: actor.tenant.id,
            expectedUserId: actor.user.id,
            privacyPolicyText,
            privacyPolicyUrl: '',
            questions,
          }).pipe(Effect.provideService(RpcRequestContext, actor));
        const read = (id: string) =>
          onboardingHandlers['onboarding.requirements']().pipe(
            Effect.provideService(RpcRequestContext, contextFor(id)),
          );
        yield* publish(yield* load(), []);
        const empty = yield* load();
        if (!empty.policy)
          return yield* Effect.die(new Error('Missing published policy'));
        const version = empty.policy.id;
        const submit = (
          id: string,
          answers: { questionId: string; value: string }[],
        ) =>
          onboardingHandlers['onboarding.complete']({
            acceptedPrivacyPolicy: true,
            answers,
            communicationEmail: `${id}@example.com`,
            expectedSubject: `auth0|${id}`,
            expectedTenantId: settingsTenantId,
            firstName: 'Test',
            lastName: 'Member',
            policyVersionId: version,
          }).pipe(Effect.provideService(RpcRequestContext, contextFor(id)));
        yield* publish(empty, [question]);
        expect((yield* submit(existingUserId, []).pipe(Effect.flip))._tag).toBe(
          'TenantOnboardingRequirementsChangedError',
        );
        const current = yield* load();
        const stale = yield* load(otherAdmin);
        yield* publish(current, [...current.questions, question, question]);
        expect(
          (yield* submit(existingUserId, [
            { questionId: stale.questions[0].id, value: 'Paris' },
          ]).pipe(Effect.flip))._tag,
        ).toBe('TenantOnboardingRequirementsChangedError');
        const initial = yield* load();
        const [first, second, third] = initial.questions;
        const members = [existingUserId, newMemberUserId];
        for (const id of members) {
          yield* submit(
            id,
            initial.questions.map(({ id: questionId }, index) => ({
              questionId,
              value: `${id}-${index}`,
            })),
          );
        }
        // Both admins saw the first question. A stale policy or question
        // edit must not silently remove the other admin's answered additions.
        for (const proposed of [
          stale.questions,
          [...stale.questions, question],
        ]) {
          const conflict = yield* publish(
            stale,
            proposed,
            'Stale policy',
            otherAdmin,
          ).pipe(Effect.flip);
          expect(conflict._tag).toBe('TenantSettingsConflictError');
        }
        expect((yield* read(existingUserId)).complete).toBe(true);
        for (const invalid of [[first, first], [{ ...first, id: foreignId }]]) {
          const failure = yield* publish(
            initial,
            invalid,
            'Must roll back',
          ).pipe(Effect.flip);
          expect(failure._tag).toBe('TenantOnboardingValidationError');
        }
        expect((yield* read(existingUserId)).policy?.id).toBe(version);
        expect(
          (yield* read(existingUserId)).questions.map((q) => q.id),
        ).toEqual([first.id, second.id, third.id]);
        expect(
          (yield* publish(initial, [second, first, third])).questionsChanged,
        ).toBe(true);
        for (const id of members) {
          const reordered = yield* read(id);
          expect(reordered.complete).toBe(true);
          expect(reordered.questions.map((q) => q.answer)).toEqual([
            `${id}-1`,
            `${id}-0`,
            `${id}-2`,
          ]);
        }
        expect((yield* publish(initial, [first]).pipe(Effect.flip))._tag).toBe(
          'TenantSettingsConflictError',
        );
        yield* submit(
          existingUserId,
          initial.questions.map(({ id }, index) => ({
            questionId: id,
            value: `${existingUserId}-${index}`,
          })),
        );
        const refreshed = yield* load(otherAdmin);
        yield* publish(
          refreshed,
          [second, first],
          'Section policy',
          otherAdmin,
        );
        expect((yield* read(existingUserId)).complete).toBe(true);
        yield* publish(yield* load(), [
          second,
          question,
          { ...first, prompt: 'New group?' },
        ]);
        const changed = yield* read(existingUserId);
        expect(changed.complete).toBe(false);
        expect(changed.questions.map((q) => q.answer)).toEqual([
          `${existingUserId}-1`,
          null,
          null,
        ]);
        expect(changed.questions[0].id).toBe(second.id);
        for (const added of changed.questions.slice(1)) {
          expect(initial.questions.map((q) => q.id)).not.toContain(added.id);
        }
        expect((yield* publish(changed, [third]).pipe(Effect.flip))._tag).toBe(
          'TenantOnboardingValidationError',
        );
        expect(
          (yield* submit(
            existingUserId,
            changed.questions.map((q) => ({
              questionId: q.id,
              value: q.answer ?? '',
            })),
          ).pipe(Effect.flip))._tag,
        ).toBe('TenantOnboardingValidationError');
        const savedAnswers = () =>
          Effect.promise(() =>
            database
              .select()
              .from(tenantOnboardingQuestionAnswers)
              .where(
                inArray(tenantOnboardingQuestionAnswers.questionId, [
                  first.id,
                  second.id,
                  third.id,
                  foreignId,
                ]),
              ),
          );
        expect(yield* savedAnswers()).toHaveLength(7);
        yield* submit(
          existingUserId,
          changed.questions.map(({ answer, id }) => ({
            questionId: id,
            value: answer ?? 'New',
          })),
        );
        expect((yield* read(existingUserId)).complete).toBe(true);
        expect(
          (yield* read(newMemberUserId)).questions.map((q) => q.answer),
        ).toEqual([`${newMemberUserId}-1`, null, null]);
        const rows = yield* savedAnswers();
        expect(rows.filter((row) => row.questionId === second.id)).toHaveLength(
          2,
        );
        expect(
          rows.filter((row) => row.userId === newMemberUserId),
        ).toHaveLength(3);
        expect(rows.find((row) => row.questionId === foreignId)?.answer).toBe(
          'Other section',
        );
        const policyOnly = yield* publish(
          changed,
          changed.questions,
          'Revised policy',
        );
        expect(policyOnly).toMatchObject({
          affectedUsers: 2,
          policyChanged: true,
          questionsChanged: false,
        });
        const stalePolicy = yield* publish(
          changed,
          changed.questions,
          'Old policy',
          otherAdmin,
        ).pipe(Effect.flip);
        expect(stalePolicy._tag).toBe('TenantSettingsConflictError');
        const revised = yield* read(existingUserId);
        expect(revised.policy?.privacyPolicyText).toBe('Revised policy');
        expect(revised.complete).toBe(false);
        expect(revised.questions.map((q) => q.answer)).toEqual([
          `${existingUserId}-1`,
          'New',
          'New',
        ]);
      }).pipe(Effect.provide(handlerLayer)),
  );

  it.effect(
    'does not restore defaults for a roleless member and grants them to a new membership',
    () =>
      Effect.gen(function* () {
        const existingContext = createRequestContext({
          auth0Id: `auth0|${existingUserId}`,
          email: `${existingUserId}@example.com`,
        });
        yield* completeOnboarding(existingContext);

        const existingAssignments = yield* Effect.promise(() =>
          database
            .select({ roleId: rolesToTenantUsers.roleId })
            .from(rolesToTenantUsers)
            .where(eq(rolesToTenantUsers.userTenantId, existingMembershipId)),
        );
        expect(existingAssignments).toEqual([]);

        const newMemberContext = createRequestContext({
          auth0Id: `auth0|${newMemberUserId}`,
          email: `${newMemberUserId}@example.com`,
        });
        yield* completeOnboarding(newMemberContext);

        const newMemberships = yield* Effect.promise(() =>
          database
            .select({ id: usersToTenants.id })
            .from(usersToTenants)
            .where(
              and(
                eq(usersToTenants.userId, newMemberUserId),
                eq(usersToTenants.tenantId, tenantId),
              ),
            ),
        );
        expect(newMemberships).toHaveLength(1);
        const newMembershipId = newMemberships[0]?.id;
        if (!newMembershipId) {
          return yield* Effect.die(
            new Error('Expected onboarding to create a membership'),
          );
        }
        const newMembershipAssignments = yield* Effect.promise(() =>
          database
            .select({ roleId: rolesToTenantUsers.roleId })
            .from(rolesToTenantUsers)
            .where(eq(rolesToTenantUsers.userTenantId, newMembershipId)),
        );
        expect(newMembershipAssignments).toEqual([{ roleId: defaultRoleId }]);
      }).pipe(Effect.provide(handlerLayer)),
  );
});
