import { asRpcMutation, asRpcQuery } from '@heddendorp/effect-angular-query';
import {
  CanonicalEmailAddress,
  EmailAddressInput,
} from '@shared/notification-email';
import { literalUnion } from '@shared/schema-utilities';
import { TenantSettingsConflictError } from '@shared/tenant-settings-snapshot';
import { Schema } from 'effect';
import * as Rpc from 'effect/rpc/Rpc';
import * as RpcGroup from 'effect/rpc/RpcGroup';

import { RpcUnauthorizedError } from '../../errors/rpc-errors';
import {
  TenantOnboardingAdminError,
  TenantOnboardingCompleteError,
  TenantOnboardingIdentityChangedError,
} from './onboarding.errors';

export const TenantOnboardingQuestionType = literalUnion(
  'selection',
  'shortText',
);
export type TenantOnboardingQuestionType = Schema.Schema.Type<
  typeof TenantOnboardingQuestionType
>;

export class TenantOnboardingProfileRecord extends Schema.Class<TenantOnboardingProfileRecord>(
  'TenantOnboardingProfileRecord',
)({
  communicationEmail: CanonicalEmailAddress,
  firstName: Schema.NonEmptyString,
  lastName: Schema.NonEmptyString,
}) {}

export class TenantOnboardingQuestionRecord extends Schema.Class<TenantOnboardingQuestionRecord>(
  'TenantOnboardingQuestionRecord',
)({
  answer: Schema.NullOr(Schema.String),
  id: Schema.NonEmptyString,
  options: Schema.Array(Schema.NonEmptyString),
  prompt: Schema.NonEmptyString,
  type: TenantOnboardingQuestionType,
}) {}

export class TenantPrivacyPolicyVersionRecord extends Schema.Class<TenantPrivacyPolicyVersionRecord>(
  'TenantPrivacyPolicyVersionRecord',
)({
  id: Schema.NonEmptyString,
  privacyPolicyText: Schema.NullOr(Schema.String),
  privacyPolicyUrl: Schema.NullOr(Schema.String),
  version: Schema.Number,
}) {}

export class TenantOnboardingRequirementsRecord extends Schema.Class<TenantOnboardingRequirementsRecord>(
  'TenantOnboardingRequirementsRecord',
)({
  complete: Schema.Boolean,
  hasMembership: Schema.Boolean,
  policy: Schema.NullOr(TenantPrivacyPolicyVersionRecord),
  profile: Schema.NullOr(TenantOnboardingProfileRecord),
  questions: Schema.Array(TenantOnboardingQuestionRecord),
  subject: Schema.NonEmptyString,
  tenantId: Schema.NonEmptyString,
  tenantName: Schema.NonEmptyString,
  userId: Schema.optional(Schema.NonEmptyString),
}) {}

export const TenantOnboardingStatus = asRpcQuery(
  Rpc.make('onboarding.status', {
    error: RpcUnauthorizedError,
    payload: Schema.Void,
    success: Schema.Struct({
      complete: Schema.Boolean,
    }),
  }),
);

export const TenantOnboardingRequirements = asRpcQuery(
  Rpc.make('onboarding.requirements', {
    error: RpcUnauthorizedError,
    payload: Schema.Void,
    success: TenantOnboardingRequirementsRecord,
  }),
);

export const TenantOnboardingAnswerInput = Schema.Struct({
  questionId: Schema.NonEmptyString,
  value: Schema.String,
});

export const TenantOnboardingComplete = asRpcMutation(
  Rpc.make('onboarding.complete', {
    error: TenantOnboardingCompleteError,
    payload: Schema.Struct({
      acceptedPrivacyPolicy: Schema.Boolean,
      answers: Schema.Array(TenantOnboardingAnswerInput),
      communicationEmail: EmailAddressInput,
      expectedSubject: Schema.NonEmptyString,
      expectedTenantId: Schema.NonEmptyString,
      firstName: Schema.NonEmptyString,
      lastName: Schema.NonEmptyString,
      policyVersionId: Schema.NonEmptyString,
    }),
    success: Schema.Void,
  }),
);

export const TenantOnboardingAdminQuestionInput = Schema.Struct({
  id: Schema.NullOr(Schema.NonEmptyString),
  options: Schema.Array(Schema.String),
  prompt: Schema.String,
  type: TenantOnboardingQuestionType,
});

export const TenantOnboardingAdminSettings = asRpcQuery(
  Rpc.make('onboarding.adminSettings', {
    error: TenantOnboardingAdminError,
    payload: Schema.Void,
    success: Schema.Struct({
      policy: Schema.NullOr(TenantPrivacyPolicyVersionRecord),
      questions: Schema.Array(TenantOnboardingQuestionRecord),
      tenantId: Schema.NonEmptyString,
      userId: Schema.NullOr(Schema.NonEmptyString),
    }),
  }),
);

export const TenantOnboardingSettingsSnapshot = Schema.Struct({
  policyVersionId: Schema.NullOr(Schema.NonEmptyString),
  questionIds: Schema.Array(Schema.NonEmptyString),
});

export const tenantOnboardingSettingsSnapshot = (settings: {
  policy: null | { id: string };
  questions: readonly { id: string }[];
}): typeof TenantOnboardingSettingsSnapshot.Type => ({
  policyVersionId: settings.policy?.id ?? null,
  questionIds: settings.questions.map((question) => question.id),
});

export const TenantOnboardingPublishSettings = asRpcMutation(
  Rpc.make('onboarding.publishSettings', {
    error: Schema.Union([
      TenantOnboardingAdminError,
      TenantOnboardingIdentityChangedError,
      TenantSettingsConflictError,
    ]),
    payload: Schema.Struct({
      expectedSettings: TenantOnboardingSettingsSnapshot,
      expectedTenantId: Schema.NonEmptyString,
      expectedUserId: Schema.NonEmptyString,
      privacyPolicyText: Schema.String,
      privacyPolicyUrl: Schema.String,
      questions: Schema.Array(TenantOnboardingAdminQuestionInput),
    }),
    success: Schema.Struct({
      affectedUsers: Schema.Number,
      policyChanged: Schema.Boolean,
      policyVersion: Schema.Number,
      questionsChanged: Schema.Boolean,
    }),
  }),
);

export class OnboardingRpcs extends RpcGroup.make(
  TenantOnboardingAdminSettings,
  TenantOnboardingComplete,
  TenantOnboardingPublishSettings,
  TenantOnboardingRequirements,
  TenantOnboardingStatus,
) {}
