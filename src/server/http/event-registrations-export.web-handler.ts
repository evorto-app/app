import { Effect } from 'effect';

import type { Context as RequestContext } from '../../types/custom/context';

import { Database, type DatabaseClient } from '../../db';
import { canReadRegistrationAnswers } from '../effect/rpc/handlers/events/event-registration-answers.handlers';
import { canOrganizeEvent } from '../effect/rpc/handlers/events/events-query.handlers';
import {
  buildEventRegistrationsSpreadsheetRows,
  type EventRegistrationsSpreadsheetRegistration,
  registrationsContentDisposition,
} from '../exports/event-registrations-spreadsheet';
import {
  encodeRegistrationWorkbook,
  registrationWorkbookContentType,
} from '../exports/registration-workbook';

const textResponse = (body: string, status: number): Response =>
  new Response(body, {
    headers: {
      'Cache-Control': 'private, no-store',
      'Content-Type': 'text/plain; charset=utf-8',
    },
    status,
  });

const databaseEffect = <A, E>(
  operation: (database: DatabaseClient) => Effect.Effect<A, E, never>,
) => Database.use((database) => operation(database));

/**
 * Per-event registration workbook download for organizers. The plain roster
 * mirrors the organize overview (`events.getOrganizeOverview`), and the rows
 * are the registrations that overview lists. The workbook with registration
 * answers follows the narrower answers rule (`canReadRegistrationAnswers`).
 */
export const handleEventRegistrationsExportWebRequest = (
  eventId: string,
  requestContext: RequestContext,
  includeRegistrationAnswers = false,
) =>
  Effect.gen(function* () {
    yield* Effect.logDebug('Exporting event registrations as XLSX').pipe(
      Effect.annotateLogs({ eventId }),
    );

    if (!requestContext.authentication.isAuthenticated) {
      return textResponse('Sign in to download this export.', 401);
    }
    const user = requestContext.user;
    if (!user) {
      return textResponse('Organizer access required.', 403);
    }

    const tenantId = requestContext.tenant.id;
    const access = {
      eventId,
      permissions: user.permissions,
      tenantId,
      userId: user.id,
    };
    const allowed = includeRegistrationAnswers
      ? yield* canReadRegistrationAnswers(access)
      : yield* canOrganizeEvent(access);
    if (!allowed) {
      return textResponse('Organizer access required.', 403);
    }

    const event = yield* databaseEffect((database) =>
      database.query.eventInstances.findFirst({
        columns: { id: true, title: true },
        where: { id: eventId, tenantId },
      }),
    );
    if (!event) {
      return textResponse('Event not found.', 404);
    }

    const options = yield* databaseEffect((database) =>
      database.query.eventRegistrationOptions.findMany({
        columns: { id: true, organizingRegistration: true, title: true },
        where: { eventId: event.id },
      }),
    );
    const questions = includeRegistrationAnswers
      ? yield* databaseEffect((database) =>
          database.query.eventRegistrationQuestions.findMany({
            columns: {
              id: true,
              registrationOptionId: true,
              sortOrder: true,
              title: true,
            },
            where: { eventId: event.id },
          }),
        )
      : [];
    const registrationRecords = yield* databaseEffect((database) =>
      database.query.eventRegistrations.findMany({
        columns: {
          checkedInGuestCount: true,
          checkInTime: true,
          guestCount: true,
          registrationOptionId: true,
          status: true,
        },
        where: {
          eventId: event.id,
          status: { NOT: 'CANCELLED' },
          tenantId,
        },
        with: {
          questionAnswers: includeRegistrationAnswers
            ? { columns: { answer: true, questionId: true } }
            : undefined,
          registrationOption: { columns: { registrationMode: true } },
          user: {
            columns: {
              communicationEmail: true,
              firstName: true,
              lastName: true,
            },
          },
        },
      }),
    );

    const registrations = registrationRecords.flatMap(
      (record): EventRegistrationsSpreadsheetRegistration[] => {
        const { registrationOption, user: registrant } = record;
        if (!registrationOption || !registrant) {
          return [];
        }
        const status =
          record.status === 'CONFIRMED' ||
          (record.status === 'PENDING' &&
            registrationOption.registrationMode === 'application')
            ? record.status
            : undefined;
        if (!status) {
          return [];
        }
        return [
          {
            answers: record.questionAnswers ?? [],
            checkedInGuestCount: record.checkedInGuestCount,
            checkInTime: record.checkInTime,
            email: registrant.communicationEmail,
            firstName: registrant.firstName,
            guestCount: record.guestCount,
            lastName: registrant.lastName,
            registrationOptionId: record.registrationOptionId,
            status,
          },
        ];
      },
    );

    const workbook = encodeRegistrationWorkbook(
      buildEventRegistrationsSpreadsheetRows({
        options,
        questions,
        registrations,
        timeZone: requestContext.tenant.timezone,
      }),
    );

    return new Response(workbook, {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Disposition': registrationsContentDisposition(
          event.title,
          includeRegistrationAnswers,
        ),
        'Content-Type': registrationWorkbookContentType,
      },
      status: 200,
    });
  });
