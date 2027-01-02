import * as PgClient from '@effect/sql-pg/PgClient';
import { describe, expect, it, layer } from '@effect/vitest';
import { makePgTestClient } from '@server/testing/pg-test-client';
import * as PgDrizzle from 'drizzle-orm/effect-postgres';
import { Effect, Layer, Schema } from 'effect';

import { Database } from '../../../../db';
import { relations } from '../../../../db/relations';
import {
  RpcRequestContext,
  type RpcRequestContextShape,
} from '../../../../shared/rpc-contracts/app-rpcs/rpc-request-context.middleware';
import { Tenant } from '../../../../types/custom/tenant';
import { User } from '../../../../types/custom/user';
import {
  normalizeOnboardingProfile,
  onboardingHandlers,
  validateOnboardingAnswers,
  verifiedOnboardingIdentity,
} from './onboarding.handlers';
import { RpcAccess } from './shared/rpc-access.service';

const unexpectedDatabaseAccess = Effect.die(
  new Error('Unexpected database access before authorization'),
);
const noDatabaseAccessLayer = Layer.effect(
  Database,
  PgDrizzle.makeWithDefaults({ relations }),
).pipe(
  Layer.provide(
    PgClient.layerFrom(
      makePgTestClient({
        acquirer: unexpectedDatabaseAccess,
        transactionAcquirer: unexpectedDatabaseAccess,
      }),
    ),
  ),
);

const missingSubjectContextLayer = Layer.mergeAll(
  noDatabaseAccessLayer,
  Layer.succeed(RpcRequestContext, {
    authData: {},
    authenticated: true,
    permissions: [],
    tenant: Schema.decodeUnknownSync(Tenant)({
      cancellationDeadlineHoursBeforeStart: 120,
      currency: 'EUR',
      defaultLocation: null,
      discountProviders: {
        esnCard: {
          config: {},
          status: 'disabled',
        },
      },
      domain: 'tenant.example.com',
      id: 'tenant-1',
      maxActiveRegistrationsPerUser: 0,
      name: 'Tenant',
      receiptSettings: {
        allowOther: false,
        receiptCountries: ['NL'],
      },
      refundFeesOnCancellation: true,
      stripeAccountId: null,
      theme: 'evorto',
      timezone: 'Europe/Berlin',
      transferDeadlineHoursBeforeStart: 0,
    }),
    user: null,
    userAssigned: false,
  } satisfies RpcRequestContextShape),
  RpcAccess.Default,
);

describe('tenant onboarding completion validation', () => {
  it('accepts only an authenticated identity with an explicitly verified email', () => {
    expect(
      verifiedOnboardingIdentity({
        email: ' member@example.org ',
        email_verified: true,
        sub: ' auth0|member ',
      }),
    ).toEqual({
      auth0Id: 'auth0|member',
      email: 'member@example.org',
    });
    expect(
      verifiedOnboardingIdentity({
        email: 'member@example.org',
        email_verified: false,
        sub: 'auth0|member',
      }),
    ).toBeUndefined();
    expect(
      verifiedOnboardingIdentity({
        email: 'member@example.org',
        sub: 'auth0|member',
      }),
    ).toBeUndefined();
  });

  it.effect('normalizes a valid global profile', () =>
    Effect.gen(function* () {
      expect(
        yield* normalizeOnboardingProfile({
          communicationEmail: 'notify@example.org',
          firstName: ' Member ',
          lastName: ' Example ',
        }),
      ).toEqual({
        communicationEmail: 'notify@example.org',
        firstName: 'Member',
        lastName: 'Example',
      });
    }),
  );

  it.effect(
    'rejects a non-canonical communication email at the service boundary',
    () =>
      Effect.gen(function* () {
        const error = yield* normalizeOnboardingProfile({
          communicationEmail: ' Notify@Example.ORG ',
          firstName: 'Member',
          lastName: 'Example',
        }).pipe(Effect.flip);

        expect(error._tag).toBe('TenantOnboardingValidationError');
        expect(error.field).toBe('communicationEmail');
        expect(error.message).toBe('Enter a valid email address for updates.');
      }),
  );

  it.effect('rejects missing, duplicate, and unexpected answers', () =>
    Effect.gen(function* () {
      const questions = [
        {
          id: 'question-1',
          options: ['Student', 'Volunteer'],
          prompt: 'How are you joining?',
          type: 'selection' as const,
        },
      ];
      const missing = yield* validateOnboardingAnswers([], questions).pipe(
        Effect.flip,
      );
      expect(missing._tag).toBe('TenantOnboardingRequirementsChangedError');
      const blank = yield* validateOnboardingAnswers(
        [{ questionId: 'question-1', value: '  ' }],
        questions,
      ).pipe(Effect.flip);
      expect(blank._tag).toBe('TenantOnboardingValidationError');

      const duplicate = yield* validateOnboardingAnswers(
        [
          { questionId: 'question-1', value: 'Student' },
          { questionId: 'question-1', value: 'Volunteer' },
        ],
        questions,
      ).pipe(Effect.flip);
      expect(duplicate._tag).toBe('TenantOnboardingValidationError');

      const unexpected = yield* validateOnboardingAnswers(
        [{ questionId: 'retired-question', value: 'Student' }],
        questions,
      ).pipe(Effect.flip);
      expect(unexpected._tag).toBe('TenantOnboardingRequirementsChangedError');
    }),
  );

  it.effect(
    'refreshes after an addition but accepts answers by ID after a reorder',
    () =>
      Effect.gen(function* () {
        const first = {
          id: 'a',
          options: [],
          prompt: 'City?',
          type: 'shortText' as const,
        };
        const second = { ...first, id: 'b' };
        const answers = [{ questionId: 'a', value: 'Paris' }];
        const stale = yield* validateOnboardingAnswers(answers, [
          first,
          second,
        ]).pipe(Effect.flip);
        expect(stale._tag).toBe('TenantOnboardingRequirementsChangedError');
        expect(
          yield* validateOnboardingAnswers(
            [...answers, { questionId: 'b', value: 'Berlin' }],
            [second, first],
          ),
        ).toEqual([
          { answer: 'Berlin', questionId: 'b' },
          { answer: 'Paris', questionId: 'a' },
        ]);
      }),
  );

  it.effect('requires a current selection option and bounds short text', () =>
    Effect.gen(function* () {
      const invalidSelection = yield* validateOnboardingAnswers(
        [{ questionId: 'question-1', value: 'Other' }],
        [
          {
            id: 'question-1',
            options: ['Student', 'Volunteer'],
            prompt: 'How are you joining?',
            type: 'selection',
          },
        ],
      ).pipe(Effect.flip);
      expect(invalidSelection._tag).toBe('TenantOnboardingValidationError');

      const longText = yield* validateOnboardingAnswers(
        [{ questionId: 'question-2', value: 'a'.repeat(251) }],
        [
          {
            id: 'question-2',
            options: [],
            prompt: 'What should we know?',
            type: 'shortText',
          },
        ],
      ).pipe(Effect.flip);
      expect(longText._tag).toBe('TenantOnboardingValidationError');
    }),
  );
});

describe('tenant onboarding authorization', () => {
  layer(missingSubjectContextLayer)((it) => {
    it.effect(
      'rejects changed member subjects and tenants before acquiring a database connection, including before membership',
      () =>
        Effect.gen(function* () {
          const base = yield* RpcRequestContext;
          for (const [sub, tenantId] of [
            ['account-b', 'tenant-1'],
            ['account-a', 'tenant-2'],
          ]) {
            const context = {
              ...base,
              authData: {
                email: 'member@example.org',
                email_verified: true,
                sub,
              },
              tenant: { ...base.tenant, id: tenantId },
            };
            const failure = yield* onboardingHandlers['onboarding.complete']({
              acceptedPrivacyPolicy: true,
              answers: [],
              communicationEmail: 'draft@example.org',
              expectedSubject: 'account-a',
              expectedTenantId: 'tenant-1',
              firstName: 'Draft',
              lastName: 'Member',
              policyVersionId: 'policy',
            }).pipe(
              Effect.provideService(RpcRequestContext, context),
              Effect.flip,
            );
            expect(failure._tag).toBe('TenantOnboardingIdentityChangedError');
          }
        }),
    );

    it.effect(
      'detects a switched identity before validating email and still rejects the same unverified account',
      () =>
        Effect.gen(function* () {
          const base = yield* RpcRequestContext;
          for (const [sub, tenantId, expected] of [
            ['account-b', 'tenant-1', 'TenantOnboardingIdentityChangedError'],
            ['account-a', 'tenant-2', 'TenantOnboardingIdentityChangedError'],
            ['account-a', 'tenant-1', 'TenantOnboardingValidationError'],
          ]) {
            const failure = yield* onboardingHandlers['onboarding.complete']({
              acceptedPrivacyPolicy: true,
              answers: [],
              communicationEmail: 'draft@example.org',
              expectedSubject: 'account-a',
              expectedTenantId: 'tenant-1',
              firstName: 'Draft',
              lastName: 'Member',
              policyVersionId: 'policy',
            }).pipe(
              Effect.provideService(RpcRequestContext, {
                ...base,
                authData: {
                  email: 'unverified@example.org',
                  email_verified: false,
                  sub,
                },
                tenant: { ...base.tenant, id: tenantId },
              }),
              Effect.flip,
            );
            expect(failure._tag).toBe(expected);
            if (failure._tag === 'TenantOnboardingValidationError')
              expect(failure.field).toBe('authentication');
          }
        }),
    );

    it.effect(
      'checks admin permission and draft owner before opening a publication transaction',
      () =>
        Effect.gen(function* () {
          const base = yield* RpcRequestContext;
          const user = Schema.decodeUnknownSync(User)({
            auth0Id: 'account-b',
            communicationEmail: 'member@example.org',
            email: 'member@example.org',
            firstName: 'Other',
            id: 'admin-b',
            lastName: 'Admin',
            permissions: ['admin:changeSettings'],
            roleIds: [],
          });
          for (const [expectedUserId, expectedTenantId, permitted] of [
            ['admin-a', 'tenant-1', true],
            ['admin-b', 'tenant-2', true],
            ['admin-a', 'tenant-1', false],
          ] as const) {
            const failure = yield* onboardingHandlers[
              'onboarding.publishSettings'
            ]({
              expectedSettings: { policyVersionId: 'policy', questionIds: [] },
              expectedTenantId,
              expectedUserId,
              privacyPolicyText: 'Draft',
              privacyPolicyUrl: '',
              questions: [],
            }).pipe(
              Effect.provideService(RpcRequestContext, {
                ...base,
                authData: { sub: user.auth0Id },
                permissions: permitted ? user.permissions : [],
                user,
                userAssigned: true,
              }),
              Effect.flip,
            );
            expect(failure._tag).toBe(
              permitted
                ? 'TenantOnboardingIdentityChangedError'
                : 'RpcForbiddenError',
            );
          }
        }),
    );

    it.effect(
      'returns the same explicit unauthorized outcome for status and requirements when sub is missing',
      () =>
        Effect.gen(function* () {
          const requirementsError = yield* onboardingHandlers[
            'onboarding.requirements'
          ]().pipe(Effect.flip);
          const statusError = yield* onboardingHandlers[
            'onboarding.status'
          ]().pipe(Effect.flip);

          const expectedError = {
            _tag: 'RpcUnauthorizedError',
            message:
              'Your sign-in details are incomplete. Sign out and sign in again.',
          };
          expect(requirementsError).toMatchObject(expectedError);
          expect(statusError).toMatchObject(expectedError);
        }),
    );
  });
});
