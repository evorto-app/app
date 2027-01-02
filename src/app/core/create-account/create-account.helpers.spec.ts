import {
  TenantOnboardingRequirementsChangedError,
  TenantOnboardingValidationError,
} from '@shared/rpc-contracts/app-rpcs/onboarding.errors';
import { describe, expect, it } from 'vitest';

import {
  createAccountErrorMessage,
  createAccountModelFromAuthData,
  createAccountModelFromRequirements,
  createAccountPayloadFromModel,
  createAccountSubmitDisabled,
  isAuthEmailVerifiedForAccountCreation,
  isTenantOnboardingRequirementsChangedError,
  mergeCreateAccountModelWithChangedRequirements,
} from './create-account.helpers';

const emptyModel = () => ({
  acceptedPrivacyPolicy: false,
  answers: [] as { questionId: string; value: string }[],
  communicationEmail: '',
  firstName: '',
  lastName: '',
  policyVersionId: '',
});

describe('createAccountModelFromAuthData', () => {
  it('prefills account fields from trimmed Auth0 data', () => {
    expect(
      createAccountModelFromAuthData(emptyModel(), {
        email: ' alice@example.com ',
        family_name: ' Doe ',
        given_name: ' Alice ',
        sub: 'auth0|alice',
      }),
    ).toEqual({
      acceptedPrivacyPolicy: false,
      answers: [],
      communicationEmail: 'alice@example.com',
      firstName: 'Alice',
      lastName: 'Doe',
      policyVersionId: '',
    });
  });

  it('preserves existing form values when Auth0 data is missing or blank', () => {
    expect(
      createAccountModelFromAuthData(
        {
          ...emptyModel(),
          communicationEmail: 'notify@example.com',
          firstName: 'Manual',
          lastName: 'Name',
        },
        {
          email: '',
          family_name: null,
          given_name: ' ',
        },
      ),
    ).toEqual({
      acceptedPrivacyPolicy: false,
      answers: [],
      communicationEmail: 'notify@example.com',
      firstName: 'Manual',
      lastName: 'Name',
      policyVersionId: '',
    });
  });
});

describe('createAccountModelFromRequirements', () => {
  it('submits every displayed ID, including unanswered rows, after the first question is added', () => {
    const requirements = {
      complete: false,
      hasMembership: true,
      policy: null,
      profile: null,
      questions: [],
      subject: 'account-a',
      tenantId: 'section',
      tenantName: 'Section',
    };
    const empty = createAccountModelFromRequirements(
      emptyModel(),
      requirements,
    );
    expect(createAccountPayloadFromModel(empty).answers).toEqual([]);
    const refreshed = mergeCreateAccountModelWithChangedRequirements(empty, {
      ...requirements,
      questions: [
        {
          answer: null,
          id: 'a',
          options: [],
          prompt: 'City?',
          type: 'shortText',
        },
        {
          answer: null,
          id: 'b',
          options: ['A', 'B'],
          prompt: 'Team?',
          type: 'selection',
        },
      ],
    });
    expect(createAccountPayloadFromModel(refreshed).answers).toEqual([
      { questionId: 'a', value: '' },
      { questionId: 'b', value: '' },
    ]);
  });

  it('prefills an existing profile and the current question answers', () => {
    expect(
      createAccountModelFromRequirements(emptyModel(), {
        complete: false,
        hasMembership: true,
        policy: {
          id: 'policy-2',
          privacyPolicyText: 'Current policy',
          privacyPolicyUrl: null,
          version: 2,
        },
        profile: {
          communicationEmail: 'notify@example.org',
          firstName: 'Alex',
          lastName: 'Morgan',
        },
        questions: [
          {
            answer: 'Exchange student',
            id: 'question-1',
            options: [],
            prompt: 'Why are you joining?',
            type: 'shortText',
          },
        ],
        subject: 'account-a',
        tenantId: 'tenant-1',
        tenantName: 'Example Section',
      }),
    ).toEqual({
      acceptedPrivacyPolicy: false,
      answers: [{ questionId: 'question-1', value: 'Exchange student' }],
      communicationEmail: 'notify@example.org',
      firstName: 'Alex',
      lastName: 'Morgan',
      policyVersionId: 'policy-2',
    });
  });

  it('merges changed questions by id without discarding entered profile details or answers', () => {
    expect(
      mergeCreateAccountModelWithChangedRequirements(
        {
          acceptedPrivacyPolicy: true,
          answers: [
            { questionId: 'question-kept', value: 'My current answer' },
            { questionId: 'question-retired', value: 'No longer needed' },
          ],
          communicationEmail: 'entered@example.org',
          firstName: 'Entered',
          lastName: 'Name',
          policyVersionId: 'policy-2',
        },
        {
          complete: false,
          hasMembership: true,
          policy: {
            id: 'policy-2',
            privacyPolicyText: 'Current policy',
            privacyPolicyUrl: null,
            version: 2,
          },
          profile: {
            communicationEmail: 'stale@example.org',
            firstName: 'Stale',
            lastName: 'Profile',
          },
          questions: [
            {
              answer: 'Stored answer',
              id: 'question-kept',
              options: [],
              prompt: 'Existing question',
              type: 'shortText',
            },
            {
              answer: 'Previously saved answer',
              id: 'question-added',
              options: [],
              prompt: 'Added question',
              type: 'shortText',
            },
          ],
          subject: 'account-a',
          tenantId: 'tenant-1',
          tenantName: 'Example Section',
        },
      ),
    ).toEqual({
      acceptedPrivacyPolicy: true,
      answers: [
        { questionId: 'question-kept', value: 'My current answer' },
        { questionId: 'question-added', value: 'Previously saved answer' },
      ],
      communicationEmail: 'entered@example.org',
      firstName: 'Entered',
      lastName: 'Name',
      policyVersionId: 'policy-2',
    });
  });

  it('requires explicit acceptance when the policy changes during onboarding', () => {
    const current = {
      ...emptyModel(),
      acceptedPrivacyPolicy: true,
      policyVersionId: 'policy-1',
    };

    expect(
      mergeCreateAccountModelWithChangedRequirements(current, {
        complete: false,
        hasMembership: false,
        policy: {
          id: 'policy-2',
          privacyPolicyText: 'Updated policy',
          privacyPolicyUrl: null,
          version: 2,
        },
        profile: null,
        questions: [],
        subject: 'account-a',
        tenantId: 'tenant-1',
        tenantName: 'Example Section',
      }).acceptedPrivacyPolicy,
    ).toBe(false);
  });
});

describe('isTenantOnboardingRequirementsChangedError', () => {
  it('recognizes only the decoded typed requirements-changed error', () => {
    expect(
      isTenantOnboardingRequirementsChangedError(
        new TenantOnboardingRequirementsChangedError({
          message: 'Review the current questions.',
        }),
      ),
    ).toBe(true);
    expect(
      isTenantOnboardingRequirementsChangedError(
        new Error('Temporary network failure'),
      ),
    ).toBe(false);
    expect(
      isTenantOnboardingRequirementsChangedError({
        _tag: 'TenantOnboardingRequirementsChangedError',
        message: 'Unvalidated structural lookalike',
      }),
    ).toBe(false);
  });
});

describe('createAccountPayloadFromModel', () => {
  it('trims account creation fields before submitting them', () => {
    expect(
      createAccountPayloadFromModel({
        acceptedPrivacyPolicy: true,
        answers: [{ questionId: 'question-1', value: ' Student ' }],
        communicationEmail: ' notify@example.com ',
        firstName: ' Alice ',
        lastName: ' Doe ',
        policyVersionId: 'policy-2',
      }),
    ).toEqual({
      acceptedPrivacyPolicy: true,
      answers: [{ questionId: 'question-1', value: 'Student' }],
      communicationEmail: 'notify@example.com',
      firstName: 'Alice',
      lastName: 'Doe',
      policyVersionId: 'policy-2',
    });
  });

  it('canonicalizes account creation fields before submitting them', () => {
    expect(
      createAccountPayloadFromModel({
        acceptedPrivacyPolicy: true,
        answers: [{ questionId: 'question-1', value: ' Student ' }],
        communicationEmail: ' Notify@Example.COM ',
        firstName: ' Alice ',
        lastName: ' Doe ',
        policyVersionId: 'policy-2',
      }),
    ).toEqual({
      acceptedPrivacyPolicy: true,
      answers: [{ questionId: 'question-1', value: 'Student' }],
      communicationEmail: 'notify@example.com',
      firstName: 'Alice',
      lastName: 'Doe',
      policyVersionId: 'policy-2',
    });
  });
});

describe('isAuthEmailVerifiedForAccountCreation', () => {
  it('shows the account form only for explicitly verified Auth0 emails', () => {
    expect(
      isAuthEmailVerifiedForAccountCreation({ email_verified: true }),
    ).toBe(true);
    expect(
      isAuthEmailVerifiedForAccountCreation({ email_verified: false }),
    ).toBe(false);
    expect(
      isAuthEmailVerifiedForAccountCreation({ email_verified: null }),
    ).toBe(false);
    expect(isAuthEmailVerifiedForAccountCreation({})).toBe(false);
  });
});

describe('createAccountErrorMessage', () => {
  it.each([
    new TenantOnboardingRequirementsChangedError({
      message: 'Requirements changed; review and submit again',
    }),
    new TenantOnboardingValidationError({
      field: 'communicationEmail',
      message: 'Enter a valid notification email address.',
    }),
  ])('shows the recoverable onboarding outcome $_tag', (error) => {
    expect(createAccountErrorMessage(error)).toBe(
      error._tag === 'TenantOnboardingRequirementsChangedError'
        ? 'This organization changed its questions or privacy policy. Review the latest details and try again.'
        : error.message,
    );
  });

  it.each([
    { _tag: 'RpcUnauthorizedError', message: 'Private authentication detail' },
    {
      _tag: 'RpcInternalServerError',
      message: 'Private infrastructure detail',
    },
    {
      _tag: 'EventRegistrationConflictError',
      message: 'An unrelated product outcome',
    },
    Object.assign(new Error('Private infrastructure detail'), {
      _tag: 'TenantOnboardingValidationError',
    }),
  ])('keeps unsafe or unrelated details hidden', (error) => {
    expect(createAccountErrorMessage(error)).toBe(
      "We couldn't finish setting up your account. Try again.",
    );
  });

  it('accepts a serialized onboarding outcome', () => {
    expect(
      createAccountErrorMessage({
        _tag: 'TenantOnboardingRequirementsChangedError',
        message: 'Requirements changed; review and submit again',
      }),
    ).toBe('Requirements changed; review and submit again');
  });

  it('falls back to account creation copy for unknown failures', () => {
    expect(createAccountErrorMessage(null)).toBe(
      "We couldn't finish setting up your account. Try again.",
    );
  });
});

describe('createAccountSubmitDisabled', () => {
  it('keeps account creation disabled while invalid, submitting, or awaiting the mutation', () => {
    expect(
      createAccountSubmitDisabled({
        formInvalid: true,
        formSubmitting: false,
        mutationPending: false,
      }),
    ).toBe(true);
    expect(
      createAccountSubmitDisabled({
        formInvalid: false,
        formSubmitting: true,
        mutationPending: false,
      }),
    ).toBe(true);
    expect(
      createAccountSubmitDisabled({
        formInvalid: false,
        formSubmitting: false,
        mutationPending: true,
      }),
    ).toBe(true);
    expect(
      createAccountSubmitDisabled({
        formInvalid: false,
        formSubmitting: false,
        mutationPending: false,
      }),
    ).toBe(false);
  });
});
