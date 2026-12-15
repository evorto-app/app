import { RpcForbiddenError } from '@shared/errors/rpc-errors';
import { includesPermission } from '@shared/permissions/permissions';
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { Effect } from 'effect';

import type { AppRpcHandlers } from '../shared/handler-types';

import {
  eventRegistrationOptions,
  eventRegistrations,
  users,
} from '../../../../../db/schema';
import { RpcAccess } from '../shared/rpc-access.service';
import { databaseEffect } from './events.shared';

const contactsForbidden = () =>
  new RpcForbiddenError({
    message: 'You do not have access to these contact details.',
  });

/** Null unless the owner opted in, so an unshared number never leaves SQL. */
const sharedPhoneNumber = sql<
  null | string
>`case when ${users.phoneNumberSharedAt} is not null then ${users.phoneNumber} end`;

const loadCallerRegistrations = ({
  eventId,
  tenantId,
  userId,
}: {
  eventId: string;
  tenantId: string;
  userId: string;
}) =>
  databaseEffect((database) =>
    database
      .select({
        organizing: eventRegistrationOptions.organizingRegistration,
      })
      .from(eventRegistrations)
      .innerJoin(
        eventRegistrationOptions,
        eq(
          eventRegistrations.registrationOptionId,
          eventRegistrationOptions.id,
        ),
      )
      .where(
        and(
          eq(eventRegistrations.tenantId, tenantId),
          eq(eventRegistrations.eventId, eventId),
          eq(eventRegistrations.userId, userId),
          eq(eventRegistrations.status, 'CONFIRMED'),
        ),
      ),
  );

export const eventContactsHandlers = {
  'eventContacts.attendeePhoneNumbers': ({ eventId }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensureAuthenticated();
      const { tenant } = yield* RpcAccess.current();
      const user = yield* RpcAccess.requireUser();

      if (!includesPermission('events:organizeAll', user.permissions)) {
        const registrations = yield* loadCallerRegistrations({
          eventId,
          tenantId: tenant.id,
          userId: user.id,
        });
        if (registrations.every(({ organizing }) => !organizing)) {
          return yield* contactsForbidden();
        }
      }

      const attendees = yield* databaseEffect((database) =>
        database
          .select({
            phoneNumber: sharedPhoneNumber,
            registrationId: eventRegistrations.id,
          })
          .from(eventRegistrations)
          .innerJoin(users, eq(eventRegistrations.userId, users.id))
          .where(
            and(
              eq(eventRegistrations.tenantId, tenant.id),
              eq(eventRegistrations.eventId, eventId),
              eq(eventRegistrations.status, 'CONFIRMED'),
              isNotNull(users.phoneNumber),
              isNotNull(users.phoneNumberSharedAt),
            ),
          )
          .orderBy(
            asc(users.firstName),
            asc(users.lastName),
            asc(eventRegistrations.id),
          ),
      );

      return attendees.flatMap(({ phoneNumber, registrationId }) =>
        phoneNumber === null ? [] : [{ phoneNumber, registrationId }],
      );
    }),
  'eventContacts.organizers': ({ eventId }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensureAuthenticated();
      const { tenant } = yield* RpcAccess.current();
      const user = yield* RpcAccess.requireUser();

      const registrations = yield* loadCallerRegistrations({
        eventId,
        tenantId: tenant.id,
        userId: user.id,
      });
      if (registrations.length === 0) {
        return yield* contactsForbidden();
      }

      return yield* databaseEffect((database) =>
        database
          .select({
            firstName: users.firstName,
            lastName: users.lastName,
            phoneNumber: sharedPhoneNumber,
            registrationId: eventRegistrations.id,
          })
          .from(eventRegistrations)
          .innerJoin(
            eventRegistrationOptions,
            eq(
              eventRegistrations.registrationOptionId,
              eventRegistrationOptions.id,
            ),
          )
          .innerJoin(users, eq(eventRegistrations.userId, users.id))
          .where(
            and(
              eq(eventRegistrations.tenantId, tenant.id),
              eq(eventRegistrations.eventId, eventId),
              eq(eventRegistrations.status, 'CONFIRMED'),
              eq(eventRegistrationOptions.organizingRegistration, true),
            ),
          )
          .orderBy(
            asc(users.firstName),
            asc(users.lastName),
            asc(eventRegistrations.id),
          ),
      );
    }),
} satisfies Partial<AppRpcHandlers>;
