import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { Effect } from 'effect';

import type { DatabaseClient } from '../../db';
import type {
  TenantOnboardingAdminQuestionInput,
  TenantOnboardingQuestionType,
} from '../../shared/rpc-contracts/app-rpcs/onboarding.rpcs';

import {
  tenantOnboardingQuestionAnswers,
  tenantOnboardingQuestions,
  tenantPrivacyPolicyAcceptances,
  tenantPrivacyPolicyVersions,
  tenants,
  users,
  usersToTenants,
} from '../../db/schema';
import {
  TenantOnboardingConfigurationError,
  TenantOnboardingValidationError,
} from '../../shared/rpc-contracts/app-rpcs/onboarding.errors';

export interface NormalizedTenantPrivacyPolicy {
  privacyPolicyText: null | string;
  privacyPolicyUrl: null | string;
}
type ActiveQuestion = Pick<
  typeof tenantOnboardingQuestions.$inferSelect,
  'id' | 'options' | 'prompt' | 'sortOrder' | 'type'
>;

interface NormalizedTenantOnboardingQuestion {
  id: null | string;
  options: string[];
  prompt: string;
  type: TenantOnboardingQuestionType;
}

type TenantOnboardingReadDatabase = Pick<DatabaseClient, 'select'>;

type TenantOnboardingWriteDatabase = Pick<
  DatabaseClient,
  'insert' | 'select' | 'update'
>;

export const tenantOnboardingCompleteFromRecords = (input: {
  answeredQuestionIds: ReadonlySet<string>;
  currentPolicyExists: boolean;
  policyAccepted: boolean;
  questionIds: readonly string[];
}): boolean =>
  input.currentPolicyExists &&
  input.policyAccepted &&
  input.questionIds.every((questionId) =>
    input.answeredQuestionIds.has(questionId),
  );

const currentPolicy = (
  database: TenantOnboardingReadDatabase,
  tenantId: string,
) =>
  database
    .select({
      id: tenantPrivacyPolicyVersions.id,
      privacyPolicyText: tenantPrivacyPolicyVersions.privacyPolicyText,
      privacyPolicyUrl: tenantPrivacyPolicyVersions.privacyPolicyUrl,
      version: tenantPrivacyPolicyVersions.version,
    })
    .from(tenantPrivacyPolicyVersions)
    .where(eq(tenantPrivacyPolicyVersions.tenantId, tenantId))
    .orderBy(desc(tenantPrivacyPolicyVersions.version))
    .limit(1);

const currentQuestions = (
  database: TenantOnboardingReadDatabase,
  tenantId: string,
) =>
  database
    .select({
      id: tenantOnboardingQuestions.id,
      options: tenantOnboardingQuestions.options,
      prompt: tenantOnboardingQuestions.prompt,
      sortOrder: tenantOnboardingQuestions.sortOrder,
      type: tenantOnboardingQuestions.type,
    })
    .from(tenantOnboardingQuestions)
    .where(
      and(
        eq(tenantOnboardingQuestions.tenantId, tenantId),
        isNull(tenantOnboardingQuestions.retiredAt),
      ),
    )
    .orderBy(
      tenantOnboardingQuestions.sortOrder,
      tenantOnboardingQuestions.createdAt,
    );

const latestAnswersByQuestion = Effect.fn('latestAnswersByQuestion')(function* (
  database: TenantOnboardingReadDatabase,
  tenantId: string,
  userId: string,
  questionIds: readonly string[],
) {
  if (questionIds.length === 0) {
    return new Map<string, string>();
  }

  const answers = yield* database
    .select({
      answer: tenantOnboardingQuestionAnswers.answer,
      questionId: tenantOnboardingQuestionAnswers.questionId,
    })
    .from(tenantOnboardingQuestionAnswers)
    .where(
      and(
        eq(tenantOnboardingQuestionAnswers.tenantId, tenantId),
        eq(tenantOnboardingQuestionAnswers.userId, userId),
        inArray(tenantOnboardingQuestionAnswers.questionId, questionIds),
      ),
    )
    .orderBy(desc(tenantOnboardingQuestionAnswers.answeredAt));

  const latest = new Map<string, string>();
  for (const answer of answers) {
    if (!latest.has(answer.questionId)) {
      latest.set(answer.questionId, answer.answer);
    }
  }
  return latest;
});

const hasAcceptedPolicy = Effect.fn('hasAcceptedPolicy')(function* (
  database: TenantOnboardingReadDatabase,
  tenantId: string,
  userId: string,
  policyVersionId: string,
) {
  const rows = yield* database
    .select({ id: tenantPrivacyPolicyAcceptances.id })
    .from(tenantPrivacyPolicyAcceptances)
    .where(
      and(
        eq(tenantPrivacyPolicyAcceptances.tenantId, tenantId),
        eq(tenantPrivacyPolicyAcceptances.userId, userId),
        eq(tenantPrivacyPolicyAcceptances.policyVersionId, policyVersionId),
      ),
    )
    .limit(1);
  return rows.length > 0;
});

export const hasCurrentTenantOnboarding = Effect.fn(
  'hasCurrentTenantOnboarding',
)(function* (
  database: TenantOnboardingReadDatabase,
  input: { tenantId: string; userId: string },
) {
  const policies = yield* currentPolicy(database, input.tenantId);
  const policy = policies[0];
  if (!policy) {
    return false;
  }

  const questions = yield* currentQuestions(database, input.tenantId);
  const [policyAccepted, answers] = yield* Effect.all(
    [
      hasAcceptedPolicy(database, input.tenantId, input.userId, policy.id),
      latestAnswersByQuestion(
        database,
        input.tenantId,
        input.userId,
        questions.map((question) => question.id),
      ),
    ],
    { concurrency: 'unbounded' },
  );

  return tenantOnboardingCompleteFromRecords({
    answeredQuestionIds: new Set(answers.keys()),
    currentPolicyExists: true,
    policyAccepted,
    questionIds: questions.map((question) => question.id),
  });
});

export const resolveTenantOnboardingRequirements = Effect.fn(
  'resolveTenantOnboardingRequirements',
)(function* (
  database: TenantOnboardingReadDatabase,
  input: {
    auth0Id: string;
    tenantId: string;
    tenantName: string;
  },
) {
  const [policies, questions, userRows] = yield* Effect.all(
    [
      currentPolicy(database, input.tenantId),
      currentQuestions(database, input.tenantId),
      database
        .select({
          communicationEmail: users.communicationEmail,
          firstName: users.firstName,
          id: users.id,
          lastName: users.lastName,
        })
        .from(users)
        .where(eq(users.auth0Id, input.auth0Id))
        .limit(1),
    ],
    { concurrency: 'unbounded' },
  );
  const policy = policies[0] ?? null;
  const user = userRows[0] ?? null;

  if (!user) {
    return {
      complete: false,
      hasMembership: false,
      policy,
      profile: null,
      questions: questions.map((question) => ({ ...question, answer: null })),
      tenantId: input.tenantId,
      tenantName: input.tenantName,
    };
  }

  const [memberships, answers, policyAccepted] = yield* Effect.all(
    [
      database
        .select({ id: usersToTenants.id })
        .from(usersToTenants)
        .where(
          and(
            eq(usersToTenants.tenantId, input.tenantId),
            eq(usersToTenants.userId, user.id),
          ),
        )
        .limit(1),
      latestAnswersByQuestion(
        database,
        input.tenantId,
        user.id,
        questions.map((question) => question.id),
      ),
      policy
        ? hasAcceptedPolicy(database, input.tenantId, user.id, policy.id)
        : Effect.succeed(false),
    ],
    { concurrency: 'unbounded' },
  );
  const hasMembership = memberships.length > 0;

  return {
    complete:
      hasMembership &&
      tenantOnboardingCompleteFromRecords({
        answeredQuestionIds: new Set(answers.keys()),
        currentPolicyExists: policy !== null,
        policyAccepted,
        questionIds: questions.map((question) => question.id),
      }),
    hasMembership,
    policy,
    profile: {
      communicationEmail: user.communicationEmail,
      firstName: user.firstName,
      lastName: user.lastName,
    },
    questions: questions.map((question) => ({
      ...question,
      answer: answers.get(question.id) ?? null,
    })),
    tenantId: input.tenantId,
    tenantName: input.tenantName,
    userId: hasMembership ? user.id : undefined,
  };
});

export const resolveCurrentTenantOnboardingSettings = Effect.fn(
  'resolveCurrentTenantOnboardingSettings',
)(function* (database: TenantOnboardingReadDatabase, tenantId: string) {
  const [policies, questions] = yield* Effect.all(
    [currentPolicy(database, tenantId), currentQuestions(database, tenantId)],
    { concurrency: 'unbounded' },
  );
  return {
    policy: policies[0] ?? null,
    questions: questions.map((question) => ({ ...question, answer: null })),
  };
});

const normalizeHttpUrl = (
  value: string,
): Effect.Effect<null | string, TenantOnboardingValidationError> => {
  const trimmed = value.trim();
  if (!trimmed) {
    return Effect.succeed(null);
  }

  return Effect.try({
    catch: () =>
      new TenantOnboardingValidationError({
        field: 'privacyPolicyUrl',
        message: 'Enter a complete privacy policy web address.',
      }),
    try: () => {
      const url = new URL(trimmed);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error('Unsupported protocol');
      }
      return url.toString();
    },
  });
};

export const normalizeTenantPrivacyPolicy = Effect.fn(
  'normalizeTenantPrivacyPolicy',
)(function* (input: { privacyPolicyText: string; privacyPolicyUrl: string }) {
  const privacyPolicyText = input.privacyPolicyText.trim() || null;
  const privacyPolicyUrl = yield* normalizeHttpUrl(input.privacyPolicyUrl);
  if (!privacyPolicyText && !privacyPolicyUrl) {
    return yield* Effect.fail(
      new TenantOnboardingConfigurationError({
        message:
          'Add privacy policy text or a privacy policy web address before publishing these questions.',
      }),
    );
  }
  return { privacyPolicyText, privacyPolicyUrl };
});

export const normalizeTenantOnboardingQuestions = Effect.fn(
  'normalizeTenantOnboardingQuestions',
)(function* (
  questions: readonly (typeof TenantOnboardingAdminQuestionInput.Type)[],
) {
  const normalized: NormalizedTenantOnboardingQuestion[] = [];
  for (const [index, question] of questions.entries()) {
    const prompt = question.prompt.trim();
    if (!prompt || prompt.length > 200) {
      return yield* Effect.fail(
        new TenantOnboardingValidationError({
          field: `questions.${index}.prompt`,
          message: 'Each question must contain between 1 and 200 characters.',
        }),
      );
    }

    const options = [
      ...new Set(
        question.options
          .map((option) => option.trim())
          .filter((option) => option.length > 0),
      ),
    ];
    if (options.some((option) => option.length > 80)) {
      return yield* Effect.fail(
        new TenantOnboardingValidationError({
          field: `questions.${index}.options`,
          message: 'Each answer choice must be 80 characters or fewer.',
        }),
      );
    }
    if (question.type === 'shortText' && options.length > 0) {
      return yield* Effect.fail(
        new TenantOnboardingValidationError({
          field: `questions.${index}.options`,
          message: 'A written-answer question cannot also have answer choices.',
        }),
      );
    }
    if (
      question.type === 'selection' &&
      (options.length < 2 || options.length > 20)
    ) {
      return yield* Effect.fail(
        new TenantOnboardingValidationError({
          field: `questions.${index}.options`,
          message: 'A choice question needs between 2 and 20 answers.',
        }),
      );
    }

    normalized.push({ id: question.id, options, prompt, type: question.type });
  }
  return normalized;
});

export const planOnboardingQuestions = Effect.fn('planOnboardingQuestions')(
  function* (
    stored: readonly ActiveQuestion[],
    next: readonly NormalizedTenantOnboardingQuestion[],
  ) {
    // Only an active ID in this section can carry answers, and only once.
    const remaining = new Map(
      stored.map((question) => [question.id, question]),
    );
    const retire: string[] = [];
    const insert: Omit<ActiveQuestion, 'id'>[] = [];
    const move: { id: string; sortOrder: number }[] = [];
    for (const [sortOrder, { id, options, prompt, type }] of next.entries()) {
      if (id !== null) {
        const current = remaining.get(id);
        if (!current) {
          return yield* new TenantOnboardingValidationError({
            field: `questions.${sortOrder}.id`,
            message:
              'These questions no longer match the saved setup. Reload the page before publishing.',
          });
        }
        remaining.delete(id);
        if (
          current.prompt === prompt &&
          current.type === type &&
          current.options.length === options.length &&
          current.options.every((option, index) => option === options[index])
        ) {
          if (current.sortOrder !== sortOrder) move.push({ id, sortOrder });
          continue;
        }
        retire.push(id);
      }
      insert.push({ options, prompt, sortOrder, type });
    }
    retire.push(...remaining.keys());
    // A policy-only save must leave even non-contiguous legacy positions alone.
    const changed =
      retire.length > 0 ||
      insert.length > 0 ||
      stored.some((question, index) => question.id !== next[index]?.id);
    return { changed, insert, move, retire };
  },
);

export const publishPrivacyPolicyVersionIfChanged = Effect.fn(
  'publishPrivacyPolicyVersionIfChanged',
)(function* (
  database: TenantOnboardingWriteDatabase,
  input: {
    actorUserId: null | string;
    policy: NormalizedTenantPrivacyPolicy;
    tenantId: string;
  },
) {
  const policies = yield* currentPolicy(database, input.tenantId);
  const previous = policies[0];
  if (
    previous?.privacyPolicyText === input.policy.privacyPolicyText &&
    previous.privacyPolicyUrl === input.policy.privacyPolicyUrl
  ) {
    return { changed: false, policy: previous };
  }

  const inserted = yield* database
    .insert(tenantPrivacyPolicyVersions)
    .values({
      createdByUserId: input.actorUserId,
      privacyPolicyText: input.policy.privacyPolicyText,
      privacyPolicyUrl: input.policy.privacyPolicyUrl,
      tenantId: input.tenantId,
      version: (previous?.version ?? 0) + 1,
    })
    .returning({
      id: tenantPrivacyPolicyVersions.id,
      privacyPolicyText: tenantPrivacyPolicyVersions.privacyPolicyText,
      privacyPolicyUrl: tenantPrivacyPolicyVersions.privacyPolicyUrl,
      version: tenantPrivacyPolicyVersions.version,
    });
  const policy = inserted[0];
  if (!policy) {
    return yield* Effect.die(
      new Error('Privacy policy version insert returned no row'),
    );
  }
  return { changed: true, policy };
});

export const countAffectedTenantUsers = Effect.fn('countAffectedTenantUsers')(
  function* (database: TenantOnboardingReadDatabase, tenantId: string) {
    const memberships = yield* database
      .select({ userId: usersToTenants.userId })
      .from(usersToTenants)
      .where(eq(usersToTenants.tenantId, tenantId));
    return new Set(memberships.map((membership) => membership.userId)).size;
  },
);

export const lockTenantForOnboardingSettings = Effect.fn(
  'lockTenantForOnboardingSettings',
)(function* (database: TenantOnboardingReadDatabase, tenantId: string) {
  const rows = yield* database
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .for('update');
  return rows.length > 0;
});
