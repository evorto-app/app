import {
  ForbiddenOrUnauthorizedRpcError,
  RpcBadRequestError,
  RpcForbiddenError,
  RpcInternalServerError,
  RpcUnauthorizedError,
} from '@shared/errors/rpc-errors';
import { EventCheckInTimingIssue } from '@shared/event-check-in';
import { Schema } from 'effect';

export type EventRegistrationError =
  | EventRegistrationConflictError
  | EventRegistrationInternalError
  | EventRegistrationNotFoundError;

export class EventCheckInUnavailableError extends Schema.TaggedError<EventCheckInUnavailableError>()(
  'EventCheckInUnavailableError',
  {
    message: Schema.String,
    reason: EventCheckInTimingIssue,
  },
) {}

export class EventConflictError extends Schema.TaggedError<EventConflictError>()(
  'EventConflictError',
  {
    message: Schema.String,
  },
) {}

export class EventNotFoundError extends Schema.TaggedError<EventNotFoundError>()(
  'EventNotFoundError',
  {
    id: Schema.optional(Schema.String),
    message: Schema.String,
  },
) {}

export class EventRegistrationConflictError extends Schema.TaggedError<EventRegistrationConflictError>()(
  'EventRegistrationConflictError',
  {
    message: Schema.String,
  },
) {}

export class EventRegistrationInternalError extends Schema.TaggedError<EventRegistrationInternalError>()(
  'EventRegistrationInternalError',
  {
    message: Schema.String,
  },
) {}

export class EventRegistrationNotFoundError extends Schema.TaggedError<EventRegistrationNotFoundError>()(
  'EventRegistrationNotFoundError',
  {
    message: Schema.String,
  },
) {}

export const EventsRpcError = RpcUnauthorizedError;
export type EventsRpcError = RpcUnauthorizedError;

export const EventsOrganizeRpcError = ForbiddenOrUnauthorizedRpcError;
export type EventsOrganizeRpcError = ForbiddenOrUnauthorizedRpcError;

export const EventsReviewRpcError = ForbiddenOrUnauthorizedRpcError;
export type EventsReviewRpcError = ForbiddenOrUnauthorizedRpcError;

export const EventsCancelPendingRegistrationError = Schema.Union([
  EventRegistrationConflictError,
  EventRegistrationInternalError,
  EventRegistrationNotFoundError,
  RpcForbiddenError,
  RpcUnauthorizedError,
]);
export type EventsCancelPendingRegistrationError = Schema.Schema.Type<
  typeof EventsCancelPendingRegistrationError
>;

export const EventsCreateRpcError = Schema.Union([
  RpcBadRequestError,
  RpcForbiddenError,
  RpcInternalServerError,
  RpcUnauthorizedError,
]);
export type EventsCreateRpcError = Schema.Schema.Type<
  typeof EventsCreateRpcError
>;

export const EventsEventListRpcError = RpcForbiddenError;
export type EventsEventListRpcError = Schema.Schema.Type<
  typeof EventsEventListRpcError
>;

export const EventsFindOneForEditRpcError = Schema.Union([
  EventConflictError,
  EventNotFoundError,
  RpcForbiddenError,
  RpcUnauthorizedError,
]);
export type EventsFindOneForEditRpcError = Schema.Schema.Type<
  typeof EventsFindOneForEditRpcError
>;

export const EventsFindOneRpcError = Schema.Union([
  EventConflictError,
  EventNotFoundError,
]);
export type EventsFindOneRpcError = Schema.Schema.Type<
  typeof EventsFindOneRpcError
>;

export const EventsReviewEventRpcError = Schema.Union([
  EventConflictError,
  EventNotFoundError,
  RpcBadRequestError,
  RpcForbiddenError,
  RpcUnauthorizedError,
]);
export type EventsReviewEventRpcError = Schema.Schema.Type<
  typeof EventsReviewEventRpcError
>;

export const EventsRegisterForEventError = Schema.Union([
  EventRegistrationConflictError,
  EventRegistrationInternalError,
  EventRegistrationNotFoundError,
  RpcUnauthorizedError,
]);
export type EventsRegisterForEventError = Schema.Schema.Type<
  typeof EventsRegisterForEventError
>;

export const EventsCheckInRegistrationError = Schema.Union([
  EventRegistrationConflictError,
  EventRegistrationInternalError,
  EventRegistrationNotFoundError,
  RpcForbiddenError,
  RpcUnauthorizedError,
]);
export type EventsCheckInRegistrationError = Schema.Schema.Type<
  typeof EventsCheckInRegistrationError
>;

export const EventsManageOrganizersError = Schema.Union([
  EventRegistrationConflictError,
  EventRegistrationInternalError,
  EventRegistrationNotFoundError,
  RpcForbiddenError,
  RpcUnauthorizedError,
]);
export type EventsManageOrganizersError = Schema.Schema.Type<
  typeof EventsManageOrganizersError
>;

export const EventsCheckInRegistrationMutationError = Schema.Union([
  EventCheckInUnavailableError,
  EventRegistrationConflictError,
  EventRegistrationInternalError,
  EventRegistrationNotFoundError,
  RpcForbiddenError,
  RpcUnauthorizedError,
]);
export type EventsCheckInRegistrationMutationError = Schema.Schema.Type<
  typeof EventsCheckInRegistrationMutationError
>;

export const EventsRegistrationAddonFulfillmentError = Schema.Union([
  EventRegistrationConflictError,
  EventRegistrationInternalError,
  EventRegistrationNotFoundError,
  RpcForbiddenError,
  RpcUnauthorizedError,
]);
export type EventsRegistrationAddonFulfillmentError = Schema.Schema.Type<
  typeof EventsRegistrationAddonFulfillmentError
>;

export const EventsRegistrationScannedError = Schema.Union([
  EventRegistrationConflictError,
  EventRegistrationInternalError,
  EventRegistrationNotFoundError,
  RpcForbiddenError,
  RpcUnauthorizedError,
]);
export type EventsRegistrationScannedError = Schema.Schema.Type<
  typeof EventsRegistrationScannedError
>;

export const EventsSubmitForReviewRpcError = Schema.Union([
  EventConflictError,
  EventNotFoundError,
  RpcForbiddenError,
  RpcUnauthorizedError,
]);
export type EventsSubmitForReviewRpcError = Schema.Schema.Type<
  typeof EventsSubmitForReviewRpcError
>;

export const EventsUpdateAnnouncementDiscoveryRpcError = Schema.Union([
  EventNotFoundError,
  RpcBadRequestError,
  ForbiddenOrUnauthorizedRpcError,
]);
export type EventsUpdateAnnouncementDiscoveryRpcError = Schema.Schema.Type<
  typeof EventsUpdateAnnouncementDiscoveryRpcError
>;

export const EventsUpdateRpcError = Schema.Union([
  RpcBadRequestError,
  EventConflictError,
  RpcForbiddenError,
  RpcInternalServerError,
  EventNotFoundError,
  RpcUnauthorizedError,
]);
export type EventsUpdateRpcError = Schema.Schema.Type<
  typeof EventsUpdateRpcError
>;
