import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';

import {
  normalizeTenantOnboardingQuestions,
  normalizeTenantPrivacyPolicy,
  planOnboardingQuestions,
  tenantOnboardingCompleteFromRecords,
} from './tenant-onboarding.service';

describe('tenant onboarding validation', () => {
  it.effect('normalizes policy text and canonicalizes an HTTPS URL', () =>
    Effect.gen(function* () {
      const policy = yield* normalizeTenantPrivacyPolicy({
        privacyPolicyText: '  Current tenant policy  ',
        privacyPolicyUrl: ' https://section.example.org/privacy ',
      });

      expect(policy).toEqual({
        privacyPolicyText: 'Current tenant policy',
        privacyPolicyUrl: 'https://section.example.org/privacy',
      });
    }),
  );

  it.effect('requires actual policy content before publication', () =>
    Effect.gen(function* () {
      const error = yield* normalizeTenantPrivacyPolicy({
        privacyPolicyText: ' ',
        privacyPolicyUrl: '',
      }).pipe(Effect.flip);

      expect(error._tag).toBe('TenantOnboardingConfigurationError');
      expect(error.message).toContain('privacy policy text');
    }),
  );

  it.effect('rejects non-http policy links', () =>
    Effect.gen(function* () {
      const error = yield* normalizeTenantPrivacyPolicy({
        privacyPolicyText: '',
        privacyPolicyUrl: 'file:///tmp/privacy.html',
      }).pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: 'TenantOnboardingValidationError',
        field: 'privacyPolicyUrl',
      });
    }),
  );

  it.effect('trims prompts and de-duplicates selection options', () =>
    Effect.gen(function* () {
      const questions = yield* normalizeTenantOnboardingQuestions([
        {
          id: null,
          options: [' Student ', 'Volunteer', 'Student'],
          prompt: '  How are you joining? ',
          type: 'selection',
        },
        {
          id: null,
          options: [],
          prompt: 'Anything we should know?',
          type: 'shortText',
        },
      ]);

      expect(questions).toEqual([
        {
          id: null,
          options: ['Student', 'Volunteer'],
          prompt: 'How are you joining?',
          type: 'selection',
        },
        {
          id: null,
          options: [],
          prompt: 'Anything we should know?',
          type: 'shortText',
        },
      ]);
    }),
  );

  it.effect('requires at least two selection options', () =>
    Effect.gen(function* () {
      const error = yield* normalizeTenantOnboardingQuestions([
        {
          id: null,
          options: ['Only option'],
          prompt: 'Choose one',
          type: 'selection',
        },
      ]).pipe(Effect.flip);

      expect(error._tag).toBe('TenantOnboardingValidationError');
      expect(error.field).toBe('questions.0.options');
    }),
  );

  const first = {
    id: 'first',
    options: ['A', 'B'],
    prompt: 'Group?',
    sortOrder: 0,
    type: 'selection' as const,
  };
  const second = { ...first, id: 'second', sortOrder: 1 };

  it.effect(
    'uses active IDs even for identical prompts and never revives a removed row by text',
    () =>
      Effect.gen(function* () {
        const plan = yield* planOnboardingQuestions(
          [first, second],
          [second, { ...first, id: null }],
        );
        expect(plan).toEqual({
          changed: true,
          insert: [
            {
              options: ['A', 'B'],
              prompt: 'Group?',
              sortOrder: 1,
              type: 'selection',
            },
          ],
          move: [{ id: 'second', sortOrder: 0 }],
          retire: ['first'],
        });
        expect(
          (yield* planOnboardingQuestions([first, second], [])).retire,
        ).toEqual(['first', 'second']);
      }),
  );

  it.effect(
    'preserves normalized values and leaves sparse positions alone on policy-only saves',
    () =>
      Effect.gen(function* () {
        const normalized = yield* normalizeTenantOnboardingQuestions([
          { ...first, options: [' A ', 'B', 'B'], prompt: ' Group? ' },
        ]);
        expect(
          (yield* planOnboardingQuestions(
            [{ ...first, sortOrder: 8 }],
            normalized,
          )).changed,
        ).toBe(false);
      }),
  );

  it.effect(
    'replaces only the edited version for prompt, type and ordered option changes',
    () =>
      Effect.gen(function* () {
        for (const edited of [
          { ...first, prompt: 'New group?' },
          { ...first, options: [], type: 'shortText' as const },
          { ...first, options: ['B', 'A'] },
          { ...first, options: ['A', 'C'] },
        ]) {
          const plan = yield* planOnboardingQuestions(
            [first, second],
            [edited, second],
          );
          expect(plan.retire).toEqual(['first']);
          expect(plan.move).toEqual([]);
          expect(plan.insert).toHaveLength(1);
          expect(plan.insert[0]).not.toHaveProperty('id');
        }
      }),
  );

  it.effect(
    'rejects duplicate and inactive IDs even when the first occurrence is edited',
    () =>
      Effect.gen(function* () {
        for (const next of [
          [{ ...first, prompt: 'Edited' }, first],
          [second],
        ]) {
          const error = yield* planOnboardingQuestions([first], next).pipe(
            Effect.flip,
          );
          expect(error._tag).toBe('TenantOnboardingValidationError');
        }
      }),
  );

  it('requires the current policy and an answer for every active question', () => {
    expect(
      tenantOnboardingCompleteFromRecords({
        answeredQuestionIds: new Set(['question-1', 'question-2']),
        currentPolicyExists: true,
        policyAccepted: true,
        questionIds: ['question-1', 'question-2'],
      }),
    ).toBe(true);
    expect(
      tenantOnboardingCompleteFromRecords({
        answeredQuestionIds: new Set(['question-1']),
        currentPolicyExists: true,
        policyAccepted: true,
        questionIds: ['question-1', 'question-2'],
      }),
    ).toBe(false);
    expect(
      tenantOnboardingCompleteFromRecords({
        answeredQuestionIds: new Set(),
        currentPolicyExists: false,
        policyAccepted: false,
        questionIds: [],
      }),
    ).toBe(false);
  });
});
