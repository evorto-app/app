import type {
  EventsGetRegistrationAnswers,
  EventsGetRegistrationAnswersQuestion,
  EventsGetRegistrationAnswersRegistration,
} from '@shared/rpc-contracts/app-rpcs/events.rpcs';

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatExpansionModule } from '@angular/material/expansion';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { AppRpc } from '../../core/effect-rpc-angular-client';

export interface AnswerGroup {
  readonly answer: string;
  readonly count: number;
  readonly names: readonly string[];
}
export interface AttendeeAnswerRow {
  readonly answer: null | string;
  readonly questionId: string;
  readonly title: string;
}
export interface AttendeeAnswers {
  readonly name: string;
  readonly pending: boolean;
  readonly registrationId: string;
  readonly rows: readonly AttendeeAnswerRow[];
}

export interface QuestionAnswerSummary {
  readonly answeredCount: number;
  readonly groups: readonly AnswerGroup[];
  readonly question: AnswersQuestion;
  readonly registeredCount: number;
}

export type RegistrationAnswersData =
  typeof EventsGetRegistrationAnswers.successSchema.Type;

export type RegistrationAnswersView = 'attendee' | 'question';

type AnswersQuestion = typeof EventsGetRegistrationAnswersQuestion.Type;

type AnswersRegistration = typeof EventsGetRegistrationAnswersRegistration.Type;

const attendeeName = (
  registration: Pick<AnswersRegistration, 'firstName' | 'lastName'>,
) => `${registration.firstName} ${registration.lastName}`.trim();

/** Combine canonically equivalent spellings without changing the displayed answer. */
export const answerGroupingKey = (answer: string): string =>
  answer.trim().toLowerCase().normalize('NFC');

const answerFor = (
  registration: AnswersRegistration,
  questionId: string,
): null | string => {
  const stored = registration.answers.find(
    (entry) => entry.questionId === questionId,
  );
  return stored && stored.answer.trim().length > 0 ? stored.answer : null;
};

/**
 * One summary per question: how many of the attendees asked answered, and the
 * distinct answers with the people who gave them, most frequent first.
 */
export const summarizeAnswersByQuestion = (
  data: RegistrationAnswersData,
): readonly QuestionAnswerSummary[] =>
  data.questions.map((question) => {
    const asked = data.registrations.filter(
      (registration) =>
        registration.registrationOptionId === question.registrationOptionId,
    );
    const groups = new Map<
      string,
      { answer: string; count: number; names: string[] }
    >();
    let answeredCount = 0;
    for (const registration of asked) {
      const answer = answerFor(registration, question.id);
      if (answer === null) continue;
      answeredCount += 1;
      const key = answerGroupingKey(answer);
      const group = groups.get(key);
      if (group) {
        group.count += 1;
        group.names.push(attendeeName(registration));
      } else {
        groups.set(key, {
          answer: answer.trim(),
          count: 1,
          names: [attendeeName(registration)],
        });
      }
    }
    return {
      answeredCount,
      groups: [...groups.values()].toSorted(
        (left, right) => right.count - left.count,
      ),
      question,
      registeredCount: asked.length,
    };
  });

/** Each attendee with the questions of their own sign-up option. */
export const listAnswersByAttendee = (
  data: RegistrationAnswersData,
): readonly AttendeeAnswers[] =>
  data.registrations.map((registration) => ({
    name: attendeeName(registration),
    // Approval can leave a paid registration pending until checkout finishes.
    pending: registration.status === 'PENDING',
    registrationId: registration.registrationId,
    rows: data.questions
      .filter(
        (question) =>
          question.registrationOptionId === registration.registrationOptionId,
      )
      .map((question) => ({
        answer: answerFor(registration, question.id),
        questionId: question.id,
        title: question.title,
      })),
  }));

/** The option title only helps when questions come from more than one option. */
export const showsOptionTitles = (data: RegistrationAnswersData): boolean =>
  new Set(data.questions.map((question) => question.registrationOptionId))
    .size > 1;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatButtonToggleModule, MatExpansionModule],
  selector: 'app-event-registration-answers',
  templateUrl: './event-registration-answers.component.html',
})
export class EventRegistrationAnswersComponent {
  eventId = input.required<string>();

  private readonly rpc = AppRpc.injectClient();
  protected readonly answersQuery = injectQuery(() =>
    this.rpc.events.getRegistrationAnswers.queryOptions({
      eventId: this.eventId(),
    }),
  );
  protected readonly attendees = computed(() =>
    this.answersQuery.isSuccess()
      ? listAnswersByAttendee(this.answersQuery.data())
      : [],
  );
  protected readonly optionTitlesVisible = computed(
    () =>
      this.answersQuery.isSuccess() &&
      showsOptionTitles(this.answersQuery.data()),
  );
  protected readonly summaries = computed(() =>
    this.answersQuery.isSuccess()
      ? summarizeAnswersByQuestion(this.answersQuery.data())
      : [],
  );
  protected readonly view = signal<RegistrationAnswersView>('question');

  protected selectView(value: unknown) {
    if (value === 'attendee' || value === 'question') {
      this.view.set(value);
    }
  }
}
