import {
  tenantSettingsConflict,
  TenantSettingsConflictError,
} from '@shared/tenant-settings-snapshot';
import { Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import { TenantOnboardingIdentityChangedError } from './onboarding.errors';
import {
  TenantOnboardingAdminQuestionInput,
  TenantOnboardingAdminSettings,
  TenantOnboardingAnswerInput,
  TenantOnboardingComplete,
  TenantOnboardingProfileRecord,
  TenantOnboardingPublishSettings,
  TenantOnboardingQuestionRecord,
  TenantOnboardingQuestionType,
  TenantOnboardingRequirements,
  TenantOnboardingRequirementsRecord,
  tenantOnboardingSettingsSnapshot,
  TenantOnboardingSettingsSnapshot,
  TenantPrivacyPolicyVersionRecord,
} from './onboarding.rpcs';

const validRequirementsRecord = {
  complete: false,
  hasMembership: true,
  policy: {
    id: 'policy-2',
    privacyPolicyText: 'Current policy',
    privacyPolicyUrl: null,
    version: 2,
  },
  profile: {
    communicationEmail: 'member@example.org',
    firstName: 'Member',
    lastName: 'Example',
  },
  questions: [
    {
      answer: 'Student',
      id: 'question-1',
      options: ['Student', 'Volunteer'],
      prompt: 'How are you joining?',
      type: 'selection',
    },
  ],
  subject: 'auth0|member',
  tenantId: 'tenant-1',
  tenantName: 'Example Section',
  userId: 'member-1',
} satisfies Parameters<typeof TenantOnboardingRequirementsRecord.make>[0];

describe('tenant onboarding RPC schemas', () => {
  it('encodes schema-backed requirements for RPC transport', () => {
    const rpcSuccess = TenantOnboardingRequirementsRecord.make({
      ...validRequirementsRecord,
      policy: TenantPrivacyPolicyVersionRecord.make(
        validRequirementsRecord.policy,
      ),
      profile: TenantOnboardingProfileRecord.make(
        validRequirementsRecord.profile,
      ),
      questions: validRequirementsRecord.questions.map((question) =>
        TenantOnboardingQuestionRecord.make(question),
      ),
    });

    expect(
      Schema.encodeUnknownSync(TenantOnboardingRequirements.successSchema)(
        rpcSuccess,
      ),
    ).toEqual(validRequirementsRecord);
  });

  it('encodes schema-backed admin settings for RPC transport', () => {
    const rpcSuccess = {
      policy: TenantPrivacyPolicyVersionRecord.make(
        validRequirementsRecord.policy,
      ),
      questions: validRequirementsRecord.questions.map((question) =>
        TenantOnboardingQuestionRecord.make(question),
      ),
      tenantId: validRequirementsRecord.tenantId,
      userId: validRequirementsRecord.userId,
    };

    expect(
      Schema.encodeUnknownSync(TenantOnboardingAdminSettings.successSchema)(
        rpcSuccess,
      ),
    ).toEqual({
      policy: validRequirementsRecord.policy,
      questions: validRequirementsRecord.questions,
      tenantId: validRequirementsRecord.tenantId,
      userId: validRequirementsRecord.userId,
    });
  });

  it('keeps question types limited to short text and selection', () => {
    expect(
      Schema.decodeUnknownSync(TenantOnboardingQuestionType)('shortText'),
    ).toBe('shortText');
    expect(
      Schema.decodeUnknownSync(TenantOnboardingQuestionType)('selection'),
    ).toBe('selection');
    expect(() =>
      Schema.decodeUnknownSync(TenantOnboardingQuestionType)('checkbox'),
    ).toThrow();
  });

  it('requires stable question identifiers at the completion boundary', () => {
    expect(() =>
      Schema.decodeUnknownSync(TenantOnboardingAnswerInput)({
        questionId: '',
        value: 'Student',
      }),
    ).toThrow();
    expect(
      Schema.decodeUnknownSync(TenantOnboardingAnswerInput)({
        questionId: 'question-1',
        value: 'Student',
      }),
    ).toEqual({ questionId: 'question-1', value: 'Student' });
  });

  it('decodes current policy, profile, questions, and existing answers together', () => {
    expect(
      Schema.decodeUnknownSync(TenantOnboardingRequirementsRecord)(
        validRequirementsRecord,
      ),
    ).toMatchObject({
      hasMembership: true,
      policy: { version: 2 },
      questions: [{ answer: 'Student', type: 'selection' }],
    });
  });

  it('transports the identity change without account details on both mutations', () => {
    for (const schema of [
      TenantOnboardingComplete.errorSchema,
      TenantOnboardingPublishSettings.errorSchema,
    ]) {
      const encoded = Schema.encodeUnknownSync(schema)(
        new TenantOnboardingIdentityChangedError(),
      );
      expect(encoded).toEqual({ _tag: 'TenantOnboardingIdentityChangedError' });
      expect(Schema.decodeUnknownSync(schema)(encoded)).toBeInstanceOf(
        TenantOnboardingIdentityChangedError,
      );
    }
  });

  it('rejects legacy writes without the account and section from the original read', () => {
    const complete = Schema.decodeUnknownSync(
      TenantOnboardingComplete.payloadSchema,
    );
    const member = {
      acceptedPrivacyPolicy: true,
      answers: [],
      communicationEmail: 'member@example.org',
      firstName: 'Member',
      lastName: 'Example',
      policyVersionId: 'policy',
    };
    expect(() => complete(member)).toThrow();
    expect(() => complete({ ...member, expectedSubject: 'account' })).toThrow();
    expect(() => complete({ ...member, expectedTenantId: 'tenant' })).toThrow();
    const publish = Schema.decodeUnknownSync(
      TenantOnboardingPublishSettings.payloadSchema,
    );
    const admin = {
      expectedSettings: { policyVersionId: null, questionIds: [] },
      privacyPolicyText: 'Policy',
      privacyPolicyUrl: '',
      questions: [],
    };
    expect(() => publish(admin)).toThrow();
    expect(() => publish({ ...admin, expectedUserId: 'admin' })).toThrow();
    expect(() => publish({ ...admin, expectedTenantId: 'tenant' })).toThrow();
  });

  it('requires the loaded snapshot on publication and transports a recoverable settings conflict', () => {
    const publish = Schema.decodeUnknownSync(
      TenantOnboardingPublishSettings.payloadSchema,
    );
    const input = {
      expectedTenantId: 'tenant-1',
      expectedUserId: 'member-1',
      privacyPolicyText: 'Updated',
      privacyPolicyUrl: '',
      questions: [],
    };
    expect(() => publish(input)).toThrow();
    const expectedSettings = {
      policyVersionId: 'p1',
      questionIds: ['removed'],
    };
    expect(publish({ ...input, expectedSettings }).expectedSettings).toEqual(
      expectedSettings,
    );
    const errors = TenantOnboardingPublishSettings.errorSchema;
    const encoded = Schema.encodeUnknownSync(errors)(tenantSettingsConflict());
    expect(Schema.decodeUnknownSync(errors)(encoded)).toBeInstanceOf(
      TenantSettingsConflictError,
    );
  });

  it('checks the original ordered IDs and policy version, including the empty setup', () => {
    const same = Schema.toEquivalence(TenantOnboardingSettingsSnapshot);
    const loaded = tenantOnboardingSettingsSnapshot({
      policy: { id: 'p1' },
      questions: [{ id: 'a' }, { id: 'b' }],
    });
    expect(
      same(loaded, { policyVersionId: 'p1', questionIds: ['a', 'b'] }),
    ).toBe(true);
    for (const questionIds of [
      ['a'],
      ['a', 'b', 'c'],
      ['b', 'a'],
      ['a', 'c'],
    ]) {
      expect(same(loaded, { ...loaded, questionIds })).toBe(false);
    }
    expect(same(loaded, { ...loaded, policyVersionId: 'p2' })).toBe(false);
    expect(
      tenantOnboardingSettingsSnapshot({ policy: null, questions: [] }),
    ).toEqual({
      policyVersionId: null,
      questionIds: [],
    });
  });

  it('requires an explicit new row or an existing ID so stale clients cannot replace all questions', () => {
    const decode = Schema.decodeUnknownSync(TenantOnboardingAdminQuestionInput);
    const question = { options: [], prompt: 'City?', type: 'shortText' };
    expect(decode({ ...question, id: null }).id).toBeNull();
    expect(() => decode(question)).toThrow();
    expect(() => decode({ ...question, id: '' })).toThrow();
  });

  it('retains options on admin question inputs for server validation', () => {
    expect(
      Schema.decodeUnknownSync(TenantOnboardingAdminQuestionInput)({
        id: 'active',
        options: ['Student', 'Volunteer'],
        prompt: 'How are you joining?',
        type: 'selection',
      }),
    ).toEqual({
      id: 'active',
      options: ['Student', 'Volunteer'],
      prompt: 'How are you joining?',
      type: 'selection',
    });
  });
});
