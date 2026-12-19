import { asRpcQuery } from '@heddendorp/effect-angular-query';
import { Schema } from 'effect';
import * as Rpc from 'effect/rpc/Rpc';
import * as RpcGroup from 'effect/rpc/RpcGroup';

import { ForbiddenOrUnauthorizedRpcError } from '../../errors/rpc-errors';

// Numbers are checked when they are saved. Checking them again here would put
// a stored number that fails the check into the log.

export const EventContactsOrganizer = Schema.Struct({
  firstName: Schema.NonEmptyString,
  lastName: Schema.NonEmptyString,
  /** Null unless the organizer chose to share their number. */
  phoneNumber: Schema.NullOr(Schema.String),
  registrationId: Schema.NonEmptyString,
});

export type EventContactsOrganizer = Schema.Schema.Type<
  typeof EventContactsOrganizer
>;

/** An event's confirmed organizers, for people with a confirmed sign-up. */
export const EventContactsOrganizers = asRpcQuery(
  Rpc.make('eventContacts.organizers', {
    error: ForbiddenOrUnauthorizedRpcError,
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
    }),
    success: Schema.Array(EventContactsOrganizer),
  }),
);

export const EventContactsAttendeePhoneNumber = Schema.Struct({
  phoneNumber: Schema.String,
  registrationId: Schema.NonEmptyString,
});

export type EventContactsAttendeePhoneNumber = Schema.Schema.Type<
  typeof EventContactsAttendeePhoneNumber
>;

/**
 * Shared phone numbers of everyone with a confirmed sign-up, for the event's
 * organizers. People who do not share a number are left out.
 */
export const EventContactsAttendeePhoneNumbers = asRpcQuery(
  Rpc.make('eventContacts.attendeePhoneNumbers', {
    error: ForbiddenOrUnauthorizedRpcError,
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
    }),
    success: Schema.Array(EventContactsAttendeePhoneNumber),
  }),
);

export class EventContactsRpcs extends RpcGroup.make(
  EventContactsAttendeePhoneNumbers,
  EventContactsOrganizers,
) {}
