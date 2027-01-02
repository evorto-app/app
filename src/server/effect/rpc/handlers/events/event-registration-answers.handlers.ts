import type { Permission } from '@shared/permissions/permissions';

import { RpcForbiddenError } from '@shared/errors/rpc-errors';
import { Effect } from 'effect';

import type { AppRpcHandlers } from '../shared/handler-types';

import { RpcAccess } from '../shared/rpc-access.service';
import {
  eventOrganizeCapabilities,
  hasConfirmedOrganizerRegistration,
} from './events-query.handlers';
import { databaseEffect } from './events.shared';

/**
 * Registration answers are for a confirmed organizer of this event or someone
 * with Organize all events (EVO-70). Creating the event gives no access.
 * Managing receipts alone is not enough either, although it opens the
 * organize overview and the plain roster. The answers RPC and the workbook
 * with answers share this check; change them together.
 */
export const canReadRegistrationAnswers = Effect.fn(
  'Events.canReadRegistrationAnswers',
)(function* (input: {
  eventId: string;
  permissions: readonly Permission[];
  tenantId: string;
  userId: string;
}) {
  const withoutRegistration = eventOrganizeCapabilities({
    confirmedOrganizerRegistration: false,
    permissions: input.permissions,
  });
  if (withoutRegistration.canReadRegistrationAnswers) {
    return true;
  }
  return eventOrganizeCapabilities({
    confirmedOrganizerRegistration:
      yield* hasConfirmedOrganizerRegistration(input),
    permissions: input.permissions,
  }).canReadRegistrationAnswers;
});

export const eventRegistrationAnswerHandlers = {
  'events.getRegistrationAnswers': ({ eventId }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensureAuthenticated();
      const { tenant } = yield* RpcAccess.current();
      const user = yield* RpcAccess.requireUser();

      const allowed = yield* canReadRegistrationAnswers({
        eventId,
        permissions: user.permissions,
        tenantId: tenant.id,
        userId: user.id,
      });
      if (!allowed) {
        return yield* Effect.fail(
          new RpcForbiddenError({
            message: 'Organizer access required',
            permission: 'events:organizeAll',
          }),
        );
      }

      // Questions carry no tenant column, so the event must be proven to
      // belong to this tenant before any question or answer is read.
      const event = yield* databaseEffect((database) =>
        database.query.eventInstances.findFirst({
          columns: { id: true },
          where: { id: eventId, tenantId: tenant.id },
        }),
      );
      if (!event) {
        return { questions: [], registrations: [] };
      }

      const options = yield* databaseEffect((database) =>
        database.query.eventRegistrationOptions.findMany({
          columns: {
            id: true,
            organizingRegistration: true,
            registrationMode: true,
            title: true,
          },
          where: { eventId: event.id },
        }),
      );
      const questionRecords = yield* databaseEffect((database) =>
        database.query.eventRegistrationQuestions.findMany({
          columns: {
            id: true,
            registrationOptionId: true,
            required: true,
            sortOrder: true,
            title: true,
          },
          where: { eventId: event.id },
        }),
      );
      if (questionRecords.length === 0) {
        return { questions: [], registrations: [] };
      }

      const registrationRecords = yield* databaseEffect((database) =>
        database.query.eventRegistrations.findMany({
          columns: { id: true, registrationOptionId: true, status: true },
          where: {
            eventId: event.id,
            status: { in: ['CONFIRMED', 'PENDING'] },
            tenantId: tenant.id,
          },
          with: {
            questionAnswers: { columns: { answer: true, questionId: true } },
            user: { columns: { firstName: true, lastName: true } },
          },
        }),
      );

      const optionsById = new Map(options.map((option) => [option.id, option]));
      const questions = questionRecords
        .flatMap((question) => {
          const option = optionsById.get(question.registrationOptionId);
          return option ? { option, question } : [];
        })
        .toSorted(
          (left, right) =>
            Number(right.option.organizingRegistration) -
              Number(left.option.organizingRegistration) ||
            left.option.title.localeCompare(right.option.title) ||
            left.option.id.localeCompare(right.option.id) ||
            left.question.sortOrder - right.question.sortOrder ||
            left.question.id.localeCompare(right.question.id),
        )
        .map(({ option, question }) => ({
          id: question.id,
          registrationOptionId: option.id,
          registrationOptionTitle: option.title,
          required: question.required,
          title: question.title,
        }));

      const registrations = registrationRecords
        .flatMap((record) => {
          const option = optionsById.get(record.registrationOptionId);
          if (!option || !record.user) {
            return [];
          }
          const status =
            record.status === 'CONFIRMED'
              ? ('CONFIRMED' as const)
              : record.status === 'PENDING' &&
                  option.registrationMode === 'application'
                ? ('PENDING' as const)
                : undefined;
          if (!status) {
            return [];
          }
          return {
            answers: record.questionAnswers.map((answer) => ({
              answer: answer.answer,
              questionId: answer.questionId,
            })),
            firstName: record.user.firstName,
            lastName: record.user.lastName,
            registrationId: record.id,
            registrationOptionId: record.registrationOptionId,
            status,
          };
        })
        .toSorted(
          (left, right) =>
            left.firstName.localeCompare(right.firstName) ||
            left.lastName.localeCompare(right.lastName) ||
            left.registrationId.localeCompare(right.registrationId),
        );

      return { questions, registrations };
    }),
} satisfies Partial<AppRpcHandlers>;
