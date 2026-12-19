import { RpcForbiddenError } from '@shared/errors/rpc-errors';
import { includesPermission } from '@shared/permissions/permissions';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { Effect } from 'effect';

import type { DatabaseClient } from '../../../../../db';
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

const confirmedRegistrations = (tenantId: string, eventId: string) =>
  and(
    eq(eventRegistrations.tenantId, tenantId),
    eq(eventRegistrations.eventId, eventId),
    eq(eventRegistrations.status, 'CONFIRMED'),
  );

// One reader row anchors the left joins even when there are no contacts.
// No reader row means forbidden. Both decisions use the same statement snapshot.
const confirmedReader = (
  database: DatabaseClient,
  tenantId: string,
  eventId: string,
  userId: string,
  role: 'attendee' | 'organizer',
) =>
  database
    .select({ eligible: sql`1`.as('eligible') })
    .from(eventRegistrations)
    .innerJoin(
      eventRegistrationOptions,
      eq(eventRegistrations.registrationOptionId, eventRegistrationOptions.id),
    )
    .where(
      and(
        confirmedRegistrations(tenantId, eventId),
        eq(eventRegistrations.userId, userId),
        role === 'organizer'
          ? eq(eventRegistrationOptions.organizingRegistration, true)
          : undefined,
      ),
    )
    .limit(1)
    .as('reader');

export const eventContactsHandlers = {
  'eventContacts.attendeePhoneNumbers': ({ eventId }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensureAuthenticated();
      const { tenant } = yield* RpcAccess.current();
      const user = yield* RpcAccess.requireUser();

      const attendees = yield* databaseEffect((database) =>
        database
          .select({
            phoneNumber: sharedPhoneNumber,
            registrationId: eventRegistrations.id,
          })
          .from(
            includesPermission('events:organizeAll', user.permissions)
              ? sql`(select 1) as reader`
              : confirmedReader(
                  database,
                  tenant.id,
                  eventId,
                  user.id,
                  'organizer',
                ),
          )
          .leftJoin(
            eventRegistrations,
            confirmedRegistrations(tenant.id, eventId),
          )
          .leftJoin(
            users,
            and(
              eq(eventRegistrations.userId, users.id),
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

      if (attendees.length === 0) return yield* contactsForbidden();
      return attendees.flatMap(({ phoneNumber, registrationId }) =>
        phoneNumber === null || registrationId === null
          ? []
          : { phoneNumber, registrationId },
      );
    }),
  'eventContacts.organizers': ({ eventId }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensureAuthenticated();
      const { tenant } = yield* RpcAccess.current();
      const user = yield* RpcAccess.requireUser();

      const organizers = yield* databaseEffect((database) =>
        database
          .select({
            firstName: users.firstName,
            lastName: users.lastName,
            phoneNumber: sharedPhoneNumber,
          })
          .from(
            confirmedReader(database, tenant.id, eventId, user.id, 'attendee'),
          )
          .leftJoin(
            eventRegistrations,
            and(
              confirmedRegistrations(tenant.id, eventId),
              inArray(
                eventRegistrations.registrationOptionId,
                database
                  .select({ id: eventRegistrationOptions.id })
                  .from(eventRegistrationOptions)
                  .where(
                    eq(eventRegistrationOptions.organizingRegistration, true),
                  ),
              ),
            ),
          )
          .leftJoin(users, eq(eventRegistrations.userId, users.id))
          .orderBy(
            asc(users.firstName),
            asc(users.lastName),
            asc(eventRegistrations.id),
          ),
      );

      if (organizers.length === 0) return yield* contactsForbidden();
      return organizers.flatMap(({ firstName, lastName, phoneNumber }) =>
        firstName === null || lastName === null
          ? []
          : { firstName, lastName, phoneNumber },
      );
    }),
} satisfies Partial<AppRpcHandlers>;
