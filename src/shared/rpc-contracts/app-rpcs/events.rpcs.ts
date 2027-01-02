import { asRpcMutation, asRpcQuery } from '@heddendorp/effect-angular-query';
import { EventCheckInTimingIssue } from '@shared/event-check-in';
import {
  MAX_EVENT_ADDON_TYPES,
  MAX_REGISTRATION_ADDON_QUANTITY,
  MAX_REGISTRATION_GUESTS,
} from '@shared/registration-quantity-limits';
import {
  MAX_REGISTRATION_ANSWER_LENGTH,
  MAX_REGISTRATION_QUESTION_DESCRIPTION_LENGTH,
  MAX_REGISTRATION_QUESTION_TITLE_LENGTH,
  MAX_REGISTRATION_QUESTIONS,
} from '@shared/registration-question-limits';
import { RegistrationTransferRefundLifecycle } from '@shared/registration-transfer';
import {
  CanonicalUtcTimestamp,
  literalUnion,
  nonNegativeNumber,
  PageLimit,
  PageOffset,
  positiveNumber,
} from '@shared/schema-utilities';
import { Effect, Schema } from 'effect';
import * as Rpc from 'effect/rpc/Rpc';
import * as RpcGroup from 'effect/rpc/RpcGroup';

import { EventLocation } from '../../../types/location';
import { iconSchema } from '../../types/icon';
import {
  EventsCancelPendingRegistrationError,
  EventsCheckInRegistrationError,
  EventsCheckInRegistrationMutationError,
  EventsCreateRpcError,
  EventsEventListRpcError,
  EventsFindOneForEditRpcError,
  EventsFindOneRpcError,
  EventsManageOrganizersError,
  EventsOrganizeRpcError,
  EventsRegisterForEventError,
  EventsRegistrationAddonFulfillmentError,
  EventsRegistrationScannedError,
  EventsReviewEventRpcError,
  EventsReviewRpcError,
  EventsSubmitForReviewRpcError,
  EventsUpdateAnnouncementDiscoveryRpcError,
  EventsUpdateRpcError,
} from './events.errors';

const NullablePolicyHoursInput = Schema.NullOr(nonNegativeNumber).pipe(
  Schema.withDecodingDefaultTypeKey(Effect.succeed(null)),
);
const NullableRefundFeesInput = Schema.NullOr(Schema.Boolean).pipe(
  Schema.withDecodingDefaultTypeKey(Effect.succeed(null)),
);
const NonNegativeInteger = nonNegativeNumber.check(Schema.isInt());
const PositiveInteger = positiveNumber.check(Schema.isInt());
const RegistrationAddonQuantity = NonNegativeInteger.check(
  Schema.isLessThanOrEqualTo(MAX_REGISTRATION_ADDON_QUANTITY),
);
const PositiveRegistrationAddonQuantity = PositiveInteger.check(
  Schema.isLessThanOrEqualTo(MAX_REGISTRATION_ADDON_QUANTITY),
);
const RegistrationGuestCount = NonNegativeInteger.check(
  Schema.isLessThanOrEqualTo(MAX_REGISTRATION_GUESTS),
);
const RegistrationQuestionAnswer = Schema.String.check(
  Schema.isMaxLength(MAX_REGISTRATION_ANSWER_LENGTH),
);
const RegistrationQuestionDescription = Schema.NullOr(
  Schema.String.check(
    Schema.isMaxLength(MAX_REGISTRATION_QUESTION_DESCRIPTION_LENGTH),
  ),
);
const RegistrationQuestionTitle = Schema.NonEmptyString.check(
  Schema.isMaxLength(MAX_REGISTRATION_QUESTION_TITLE_LENGTH),
);
const RegistrationAddonOperationKey = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(100),
);
/** PostgreSQL text cannot hold NUL, so control characters are rejected. */
const CheckInOperationKey = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(100),
  // eslint-disable-next-line no-control-regex -- rejects control characters on purpose
  Schema.isPattern(/^[^\u{0}-\u{1F}\u{7F}]+$/u),
);
const RegistrationAddonCancellationReason = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(500),
);

export const EventReviewStatus = literalUnion(
  'APPROVED',
  'DRAFT',
  'PENDING_REVIEW',
);

export type EventReviewStatus = Schema.Schema.Type<typeof EventReviewStatus>;

export const EventsRegistrationStatus = literalUnion(
  'CANCELLED',
  'CONFIRMED',
  'PENDING',
  'WAITLIST',
);

export type EventsRegistrationStatus = Schema.Schema.Type<
  typeof EventsRegistrationStatus
>;

export const EventsCancellableRegistrationStatus = literalUnion(
  'CONFIRMED',
  'PENDING',
  'WAITLIST',
);

export type EventsCancellableRegistrationStatus = Schema.Schema.Type<
  typeof EventsCancellableRegistrationStatus
>;

export const EventsRegistrationMode = literalUnion('application', 'fcfs');

export const EventsCanOrganize = asRpcQuery(
  Rpc.make('events.canOrganize', {
    error: EventsOrganizeRpcError,
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
    }),
    success: Schema.Boolean,
  }),
);

export const EventsCancelRegistration = asRpcMutation(
  Rpc.make('events.cancelRegistration', {
    error: EventsCancelPendingRegistrationError,
    payload: Schema.Struct({
      expectedPaymentPending: Schema.Boolean,
      expectedStatus: EventsCancellableRegistrationStatus,
      registrationId: Schema.NonEmptyString,
    }),
    success: Schema.Void,
  }),
);

export const EventsCancelEventRegistration = asRpcMutation(
  Rpc.make('events.cancelEventRegistration', {
    error: EventsCheckInRegistrationError,
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
      expectedPaymentPending: Schema.Boolean,
      expectedStatus: EventsCancellableRegistrationStatus,
      expectedUserId: Schema.NonEmptyString,
      registrationId: Schema.NonEmptyString,
    }),
    success: Schema.Void,
  }),
);

export const EventsApproveRegistrationResult = Schema.Struct({
  status: Schema.Literals(['confirmed', 'paymentPending']),
});

export const EventsApproveRegistration = asRpcMutation(
  Rpc.make('events.approveRegistration', {
    error: EventsCheckInRegistrationError,
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
      registrationId: Schema.NonEmptyString,
    }),
    success: EventsApproveRegistrationResult,
  }),
);

/**
 * How a helper reached the ticket: by scanning its QR code, or from the
 * event's attendee list. A manual check-in also requires
 * `events:checkInManually`.
 */
export const EventCheckInMethod = Schema.Literals(['manual', 'scan']);

export type EventCheckInMethod = Schema.Schema.Type<typeof EventCheckInMethod>;

/**
 * Scanner tabs opened before the method existed omit it; they scan.
 */
const EventCheckInMethodInput = EventCheckInMethod.pipe(
  Schema.withDecodingDefaultTypeKey(Effect.succeed('scan' as const)),
);

/** The ticket state a scanner sees: eligibility, counts and attendee details. */
export const EventsRegistrationScanResult = Schema.Struct({
  allowCheckin: Schema.Boolean,
  alreadyCheckedInIssue: Schema.Boolean,
  appliedDiscountType: Schema.NullOr(Schema.Literal('esnCard')),
  attendeeCheckedIn: Schema.Boolean,
  checkedInGuestCount: Schema.Number,
  checkInHistory: Schema.optionalKey(
    Schema.Struct({
      attendeeCheckedInAt: Schema.NullOr(Schema.NonEmptyString),
      guestArrivals: Schema.Array(
        Schema.Struct({
          checkedInAt: Schema.NonEmptyString,
          guestCount: NonNegativeInteger,
        }),
      ),
    }),
  ),
  checkInTimingIssue: Schema.NullOr(EventCheckInTimingIssue),
  event: Schema.Struct({
    start: Schema.NonEmptyString,
    title: Schema.NonEmptyString,
  }),
  guestCount: Schema.Number,
  registrationOption: Schema.Struct({
    title: Schema.NonEmptyString,
  }),
  registrationStatus: EventsRegistrationStatus,
  registrationStatusIssue: Schema.Boolean,
  remainingGuestCount: Schema.Number,
  sameUserIssue: Schema.Boolean,
  user: Schema.Struct({
    firstName: Schema.NonEmptyString,
    id: Schema.NonEmptyString,
    lastName: Schema.NonEmptyString,
  }),
});

export type EventsRegistrationScanResult = Schema.Schema.Type<
  typeof EventsRegistrationScanResult
>;

const CheckInRegistrationFields = {
  /**
   * Whether the helper saw the attendee as already checked in. A new
   * check-in that admits guests is applied only while the ticket still
   * shows this state.
   */
  expectedAttendeeCheckedIn: Schema.Boolean,
  /**
   * The checked-in guest count the helper saw. A new check-in is applied
   * only while the ticket still shows this count; otherwise another device
   * changed the ticket and the helper reviews it again.
   */
  expectedCheckedInGuestCount: nonNegativeNumber,
  guestCheckInCount: nonNegativeNumber,
  /**
   * Unique per confirmed check-in intent. A retry sends the same key and
   * gets the stored outcome instead of counting anyone twice.
   */
  operationKey: CheckInOperationKey,
  registrationId: Schema.NonEmptyString,
};

export const EventsCheckInRegistration = asRpcMutation(
  Rpc.make('events.checkInRegistration', {
    error: EventsCheckInRegistrationMutationError,
    payload: Schema.Union([
      Schema.Struct({
        ...CheckInRegistrationFields,
        checkInMethod: Schema.Literal('manual'),
        /** The attendee the organizer selected from the list. */
        expectedUserId: Schema.NonEmptyString,
      }),
      Schema.Struct({
        ...CheckInRegistrationFields,
        checkInMethod: Schema.Literal('scan').pipe(
          Schema.withDecodingDefaultTypeKey(Effect.succeed('scan' as const)),
        ),
        expectedUserId: Schema.optionalKey(Schema.NonEmptyString),
      }),
    ]),
    success: Schema.Struct({
      alreadyCheckedIn: Schema.Boolean,
      checkInTime: Schema.NonEmptyString,
      /**
       * The ticket state after the check-in committed, or null when that read
       * failed after the commit. The check-in itself is recorded either way.
       */
      registration: Schema.NullOr(EventsRegistrationScanResult),
    }),
  }),
);

export const EventGraphAddonRegistrationOptionInput = Schema.Struct({
  includedQuantity: RegistrationAddonQuantity,
  optionalPurchaseQuantity: RegistrationAddonQuantity,
  registrationOptionKey: Schema.NonEmptyString,
});

export const EventGraphAddonInput = Schema.Struct({
  allowMultiple: Schema.Boolean,
  allowPurchaseBeforeEvent: Schema.Boolean,
  allowPurchaseDuringEvent: Schema.Boolean,
  allowPurchaseDuringRegistration: Schema.Boolean,
  description: Schema.NullOr(Schema.String),
  id: Schema.optional(Schema.NonEmptyString),
  isPaid: Schema.Boolean,
  key: Schema.NonEmptyString,
  maxQuantityPerUser: PositiveRegistrationAddonQuantity,
  price: NonNegativeInteger,
  registrationOptions: Schema.mutable(
    Schema.Array(EventGraphAddonRegistrationOptionInput),
  ),
  stripeTaxRateId: Schema.NullOr(Schema.NonEmptyString),
  title: Schema.NonEmptyString,
  totalAvailableQuantity: NonNegativeInteger,
});

export type EventGraphAddonInput = Schema.Schema.Type<
  typeof EventGraphAddonInput
>;

export const EventGraphQuestionInput = Schema.Struct({
  description: RegistrationQuestionDescription,
  id: Schema.optional(Schema.NonEmptyString),
  key: Schema.NonEmptyString,
  registrationOptionKey: Schema.NonEmptyString,
  required: Schema.Boolean,
  sortOrder: NonNegativeInteger,
  title: RegistrationQuestionTitle,
});

export type EventGraphQuestionInput = Schema.Schema.Type<
  typeof EventGraphQuestionInput
>;

export const EventsCreateRegistrationOptionInput = Schema.Struct({
  cancellationDeadlineHoursBeforeStart: NullablePolicyHoursInput,
  closeRegistrationTime: Schema.NonEmptyString,
  description: Schema.NullOr(Schema.NonEmptyString),
  esnCardDiscountedPrice: Schema.NullOr(NonNegativeInteger),
  isPaid: Schema.Boolean,
  openRegistrationTime: Schema.NonEmptyString,
  organizingRegistration: Schema.Boolean,
  price: nonNegativeNumber,
  refundFeesOnCancellation: NullableRefundFeesInput,
  registeredDescription: Schema.NullOr(Schema.NonEmptyString),
  registrationMode: EventsRegistrationMode,
  roleIds: Schema.Array(Schema.NonEmptyString),
  sourceTemplateRegistrationOptionId: Schema.optional(Schema.NonEmptyString),
  spots: nonNegativeNumber,
  stripeTaxRateId: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
  title: Schema.NonEmptyString,
  transferDeadlineHoursBeforeStart: NullablePolicyHoursInput,
});

export const EventsCreate = asRpcMutation(
  Rpc.make('events.create', {
    error: EventsCreateRpcError,
    payload: Schema.Struct({
      addOns: Schema.optional(
        Schema.Array(EventGraphAddonInput).check(
          Schema.isMaxLength(MAX_EVENT_ADDON_TYPES),
        ),
      ),
      description: Schema.NonEmptyString,
      end: Schema.NonEmptyString,
      icon: iconSchema,
      location: Schema.optional(Schema.NullOr(EventLocation)),
      questions: Schema.optional(
        Schema.Array(EventGraphQuestionInput).check(
          Schema.isMaxLength(MAX_REGISTRATION_QUESTIONS),
        ),
      ),
      registrationOptions: Schema.Array(EventsCreateRegistrationOptionInput),
      start: Schema.NonEmptyString,
      templateId: Schema.NonEmptyString,
      title: Schema.NonEmptyString,
    }),
    success: Schema.Struct({
      id: Schema.NonEmptyString,
    }),
  }),
);

export const EventsEventListInput = Schema.Struct({
  endedBefore: Schema.optional(CanonicalUtcTimestamp),
  limit: PageLimit.pipe(Schema.withDecodingDefaultTypeKey(Effect.succeed(100))),
  offset: PageOffset.pipe(Schema.withDecodingDefaultTypeKey(Effect.succeed(0))),
  startAfter: CanonicalUtcTimestamp.pipe(
    Schema.withDecodingDefaultTypeKey(
      Effect.sync(() => new Date().toISOString()),
    ),
  ),
  status: Schema.Array(EventReviewStatus).pipe(
    Schema.withDecodingDefaultTypeKey(Effect.succeed([])),
  ),
});

export type EventsEventListInput = Schema.Schema.Type<
  typeof EventsEventListInput
>;

export const EventsEventListUserSignUpState = literalUnion(
  'approvalPending',
  'confirmed',
  'organizerConfirmed',
  'paymentRequired',
  'waitlisted',
);

export type EventsEventListUserSignUpState = Schema.Schema.Type<
  typeof EventsEventListUserSignUpState
>;

export const EventsEventListFillLevel = literalUnion(
  'few',
  'full',
  'many',
  'some',
);

export type EventsEventListFillLevel = Schema.Schema.Type<
  typeof EventsEventListFillLevel
>;

/** Exact participant spots; only sent to viewers who may organize the event. */
export const EventsEventListExactSpots = Schema.Struct({
  capacity: nonNegativeNumber,
  spotsLeft: nonNegativeNumber,
});

export type EventsEventListExactSpots = Schema.Schema.Type<
  typeof EventsEventListExactSpots
>;

export const EventsEventListParticipantSignUp = Schema.Struct({
  highestPrice: nonNegativeNumber,
  lowestPrice: nonNegativeNumber,
  snapshotAt: CanonicalUtcTimestamp,
  windows: Schema.Array(
    Schema.Struct({
      closesAt: CanonicalUtcTimestamp,
      exactSpots: Schema.NullOr(EventsEventListExactSpots),
      fillLevel: EventsEventListFillLevel,
      opensAt: CanonicalUtcTimestamp,
    }),
  ),
});

export type EventsEventListParticipantSignUp = Schema.Schema.Type<
  typeof EventsEventListParticipantSignUp
>;

/** Organizer slots over the organizer options the viewer may sign up for. */
export const EventsEventListOrganizerSlots = Schema.Struct({
  capacity: nonNegativeNumber,
  filled: nonNegativeNumber,
});

export type EventsEventListOrganizerSlots = Schema.Schema.Type<
  typeof EventsEventListOrganizerSlots
>;

export const EventsEventListRecord = Schema.Struct({
  announcementRoleCount: nonNegativeNumber,
  hasRegistrationOptions: Schema.Boolean,
  icon: iconSchema,
  id: Schema.NonEmptyString,
  organizerSlots: Schema.NullOr(EventsEventListOrganizerSlots),
  participantSignUp: Schema.NullOr(EventsEventListParticipantSignUp),
  start: Schema.NonEmptyString,
  status: EventReviewStatus,
  title: Schema.NonEmptyString,
  userSignUpState: Schema.NullOr(EventsEventListUserSignUpState),
});

export type EventsEventListRecord = Schema.Schema.Type<
  typeof EventsEventListRecord
>;

export const EventsEventListDayRecord = Schema.Struct({
  day: Schema.NonEmptyString,
  events: Schema.Array(EventsEventListRecord),
});

export type EventsEventListDayRecord = Schema.Schema.Type<
  typeof EventsEventListDayRecord
>;

export const EventsEventList = asRpcQuery(
  Rpc.make('events.eventList', {
    error: EventsEventListRpcError,
    payload: EventsEventListInput,
    success: Schema.Array(EventsEventListDayRecord),
  }),
);

export const EventsFindOneForEditRegistrationOption = Schema.Struct({
  cancellationDeadlineHoursBeforeStart: Schema.NullOr(nonNegativeNumber),
  closeRegistrationTime: Schema.NonEmptyString,
  description: Schema.NullOr(Schema.String),
  esnCardDiscountedPrice: Schema.optional(Schema.NullOr(Schema.Number)),
  id: Schema.NonEmptyString,
  isPaid: Schema.Boolean,
  openRegistrationTime: Schema.NonEmptyString,
  organizingRegistration: Schema.Boolean,
  price: Schema.Number,
  refundFeesOnCancellation: Schema.NullOr(Schema.Boolean),
  registeredDescription: Schema.NullOr(Schema.String),
  registrationMode: EventsRegistrationMode,
  roleIds: Schema.Array(Schema.NonEmptyString),
  spots: Schema.Number,
  stripeTaxRateId: Schema.NullOr(Schema.String),
  title: Schema.NonEmptyString,
  transferDeadlineHoursBeforeStart: Schema.NullOr(nonNegativeNumber),
});

export const EventsFindOneRegistrationOption = Schema.Struct({
  appliedDiscountType: Schema.NullOr(Schema.Literal('esnCard')),
  closeRegistrationTime: Schema.NonEmptyString,
  confirmedSpots: Schema.Number,
  description: Schema.NullOr(Schema.String),
  discountApplied: Schema.Boolean,
  effectivePrice: Schema.Number,
  esnCardDiscountedPrice: Schema.NullOr(Schema.Number),
  eventId: Schema.NonEmptyString,
  id: Schema.NonEmptyString,
  isPaid: Schema.Boolean,
  openRegistrationTime: Schema.NonEmptyString,
  organizingRegistration: Schema.Boolean,
  price: Schema.Number,
  questions: Schema.Array(
    Schema.Struct({
      description: Schema.NullOr(Schema.String),
      id: Schema.NonEmptyString,
      required: Schema.Boolean,
      sortOrder: Schema.Number,
      title: Schema.NonEmptyString,
    }),
  ),
  registrationMode: EventsRegistrationMode,
  reservedSpots: Schema.Number,
  spots: Schema.Number,
  taxRateDisplayName: Schema.NullOr(Schema.String),
  taxRatePercentage: Schema.NullOr(Schema.String),
  title: Schema.NonEmptyString,
});

export const EventsFindOneAddonRegistrationOption = Schema.Struct({
  includedQuantity: nonNegativeNumber,
  optionalPurchaseQuantity: nonNegativeNumber,
  registrationOptionId: Schema.NonEmptyString,
});

export const EventsFindOneAddon = Schema.Struct({
  allowMultiple: Schema.Boolean,
  allowPurchaseBeforeEvent: Schema.Boolean,
  allowPurchaseDuringEvent: Schema.Boolean,
  allowPurchaseDuringRegistration: Schema.Boolean,
  description: Schema.NullOr(Schema.String),
  id: Schema.NonEmptyString,
  isPaid: Schema.Boolean,
  maxQuantityPerUser: Schema.Number,
  price: Schema.Number,
  registrationOptions: Schema.Array(EventsFindOneAddonRegistrationOption),
  stripeTaxRateId: Schema.NullOr(Schema.String),
  taxRateDisplayName: Schema.NullOr(Schema.String),
  taxRatePercentage: Schema.NullOr(Schema.String),
  title: Schema.NonEmptyString,
  totalAvailableQuantity: Schema.Number,
});

/**
 * Absolute URLs for the event's public link preview. Present only for
 * signed-out callers who can also find the event in the event list.
 */
export const EventsFindOneLinkPreview = Schema.Struct({
  imageUrl: Schema.NullOr(Schema.NonEmptyString),
  url: Schema.NonEmptyString,
});

export const EventsFindOne = asRpcQuery(
  Rpc.make('events.findOne', {
    error: EventsFindOneRpcError,
    payload: Schema.Struct({
      id: Schema.NonEmptyString,
    }),
    success: Schema.Struct({
      addOns: Schema.Array(EventsFindOneAddon),
      announcementRoleCount: nonNegativeNumber,
      announcementRoleIds: Schema.NullOr(Schema.Array(Schema.NonEmptyString)),
      creatorId: Schema.NonEmptyString,
      description: Schema.NonEmptyString,
      end: Schema.NonEmptyString,
      hasRegistrationOptions: Schema.Boolean,
      icon: iconSchema,
      id: Schema.NonEmptyString,
      linkPreview: Schema.NullOr(EventsFindOneLinkPreview),
      location: Schema.NullOr(EventLocation),
      registrationOptions: Schema.Array(EventsFindOneRegistrationOption),
      registrationOptionsHiddenByEligibility: Schema.Boolean,
      reviewer: Schema.NullOr(
        Schema.Struct({
          firstName: Schema.String,
          lastName: Schema.String,
        }),
      ),
      start: Schema.NonEmptyString,
      status: EventReviewStatus,
      statusComment: Schema.NullOr(Schema.String),
      title: Schema.NonEmptyString,
      userIsCreator: Schema.Boolean,
    }),
  }),
);

export const EventsGetOrganizeOverviewUser = Schema.Struct({
  addonPurchases: Schema.Array(
    Schema.Struct({
      quantity: Schema.Number,
      title: Schema.NonEmptyString,
      unitPrice: Schema.Number,
    }),
  ),
  appliedDiscountedPrice: Schema.NullOr(Schema.Number),
  appliedDiscountType: Schema.NullOr(Schema.Literal('esnCard')),
  basePriceAtRegistration: Schema.NullOr(Schema.Number),
  /** Removal access for this row before identity, time and check-in checks. */
  canRemoveOrganizer: Schema.Boolean,
  checkedIn: Schema.Boolean,
  checkInTime: Schema.NullOr(Schema.String),
  discountAmount: Schema.NullOr(Schema.Number),
  email: Schema.NonEmptyString,
  firstName: Schema.NonEmptyString,
  lastName: Schema.NonEmptyString,
  manualApprovalAvailable: Schema.Boolean,
  paymentPending: Schema.Boolean,
  paymentSetupRequired: Schema.Boolean,
  registrationId: Schema.NonEmptyString,
  /** Guest places on this ticket that are not checked in yet. */
  remainingGuestCount: NonNegativeInteger,
  status: EventsRegistrationStatus,
  userId: Schema.NonEmptyString,
});

export const EventsGetOrganizeOverviewOption = Schema.Struct({
  canApproveRegistrations: Schema.Boolean,
  canCancelRegistrations: Schema.Boolean,
  /** The viewer may check in this event's attendees from the list. */
  canCheckInManually: Schema.Boolean,
  /** The viewer may take confirmed people off this free organizer choice. */
  canRemoveOrganizers: Schema.Boolean,
  organizingRegistration: Schema.Boolean,
  registrationOptionId: Schema.NonEmptyString,
  registrationOptionTitle: Schema.NonEmptyString,
  users: Schema.Array(EventsGetOrganizeOverviewUser),
});

export const EventsOrganizerAssignmentOption = Schema.Struct({
  availableSpots: NonNegativeInteger,
  registrationOptionId: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
});

export type EventsOrganizerAssignmentOption = Schema.Schema.Type<
  typeof EventsOrganizerAssignmentOption
>;

/** Why organizers cannot be added to this event right now. */
export const EventsOrganizerAssignmentIssue = Schema.Literals([
  'eventEnded',
  'eventNotPublished',
  'noAssignableOrganizerOption',
]);

export type EventsOrganizerAssignmentIssue = Schema.Schema.Type<
  typeof EventsOrganizerAssignmentIssue
>;

export const EventsGetOrganizeOverviewStats = Schema.Struct({
  capacity: NonNegativeInteger,
  checkedIn: NonNegativeInteger,
  registered: NonNegativeInteger,
});

export const EventsGetOrganizeOverview = asRpcQuery(
  Rpc.make('events.getOrganizeOverview', {
    error: EventsOrganizeRpcError,
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
    }),
    success: Schema.Struct({
      /** Null unless the viewer may add organizers to any event. */
      organizerAssignment: Schema.NullOr(
        Schema.Struct({
          issue: Schema.NullOr(EventsOrganizerAssignmentIssue),
          options: Schema.Array(EventsOrganizerAssignmentOption),
        }),
      ),
      registrationOptions: Schema.Array(EventsGetOrganizeOverviewOption),
      stats: EventsGetOrganizeOverviewStats,
    }),
  }),
);

export const ORGANIZER_CANDIDATE_SEARCH_MIN_LENGTH = 2;
export const ORGANIZER_CANDIDATE_SEARCH_MAX_LENGTH = 100;

export const EventsOrganizerCandidate = Schema.Struct({
  /** One active sign-up per person and event, in any choice. */
  alreadySignedUp: Schema.Boolean,
  email: Schema.NonEmptyString,
  firstName: Schema.NonEmptyString,
  id: Schema.NonEmptyString,
  lastName: Schema.NonEmptyString,
});

export type EventsOrganizerCandidate = Schema.Schema.Type<
  typeof EventsOrganizerCandidate
>;

/** Members of this organization, whatever their sign-up roles (EVO-68). */
export const EventsFindOrganizerCandidates = asRpcQuery(
  Rpc.make('events.findOrganizerCandidates', {
    error: EventsManageOrganizersError,
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
      registrationOptionId: Schema.NonEmptyString,
      search: Schema.String.check(
        Schema.isTrimmed(),
        Schema.isMinLength(ORGANIZER_CANDIDATE_SEARCH_MIN_LENGTH),
        Schema.isMaxLength(ORGANIZER_CANDIDATE_SEARCH_MAX_LENGTH),
      ),
    }),
    success: Schema.Array(EventsOrganizerCandidate),
  }),
);

export const EventsAddOrganizer = asRpcMutation(
  Rpc.make('events.addOrganizer', {
    error: EventsManageOrganizersError,
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
      registrationOptionId: Schema.NonEmptyString,
      userId: Schema.NonEmptyString,
    }),
    success: Schema.Void,
  }),
);

export const EventsRemoveOrganizer = asRpcMutation(
  Rpc.make('events.removeOrganizer', {
    error: EventsManageOrganizersError,
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
      expectedUserId: Schema.NonEmptyString,
      registrationId: Schema.NonEmptyString,
    }),
    success: Schema.Void,
  }),
);

export const EventsRegistrationAddonRecord = Schema.Struct({
  addOnId: Schema.NonEmptyString,
  allowMultiple: Schema.Boolean,
  allowPurchaseBeforeEvent: Schema.Boolean,
  allowPurchaseDuringEvent: Schema.Boolean,
  cancelledQuantity: NonNegativeInteger,
  currency: Schema.NonEmptyString,
  currentPurchaseWindow: Schema.Literals([
    'beforeEvent',
    'duringEvent',
    'afterEvent',
  ]),
  description: Schema.NullOr(Schema.String),
  includedQuantity: NonNegativeInteger,
  isPaid: Schema.Boolean,
  maxPurchasableQuantity: NonNegativeInteger,
  maxQuantityPerUser: PositiveInteger,
  nextPurchaseTaxRateDisplayName: Schema.NullOr(Schema.String),
  nextPurchaseTaxRateInclusive: Schema.NullOr(Schema.Boolean),
  nextPurchaseTaxRatePercentage: Schema.NullOr(Schema.String),
  nextPurchaseUnitGrossAmount: Schema.NullOr(NonNegativeInteger),
  nextPurchaseUnitPrice: NonNegativeInteger,
  nextPurchaseUnitTaxAmount: Schema.NullOr(NonNegativeInteger),
  optionalPurchaseQuantity: NonNegativeInteger,
  pendingCheckoutExpired: Schema.Boolean,
  pendingCheckoutExpiresAt: Schema.NullOr(Schema.NonEmptyString),
  pendingCheckoutUrl: Schema.NullOr(Schema.NonEmptyString),
  pendingOperationKey: Schema.NullOr(RegistrationAddonOperationKey),
  pendingQuantity: NonNegativeInteger,
  purchaseAvailable: Schema.Boolean,
  purchaseBlockedReason: Schema.Literals([
    'none',
    'registrationStatus',
    'eventUnavailable',
    'activeTransfer',
    'paymentPending',
    'beforeEventDisabled',
    'duringEventDisabled',
    'eventEnded',
    'multipleNotAllowed',
    'optionLimitReached',
    'userLimitReached',
    'outOfStock',
    'paymentUnavailable',
    'taxUnavailable',
  ]),
  purchaseStatus: Schema.Literals(['available', 'blocked', 'paymentPending']),
  redeemedQuantity: NonNegativeInteger,
  remainingQuantity: NonNegativeInteger,
  settledPurchasedQuantity: NonNegativeInteger,
  title: Schema.NonEmptyString,
  totalAvailableQuantity: NonNegativeInteger,
  totalQuantity: NonNegativeInteger,
});

export type EventsRegistrationAddonRecord = Schema.Schema.Type<
  typeof EventsRegistrationAddonRecord
>;

export const EventsRegistrationTransferBlockedReason = Schema.Literals([
  'none',
  'registrationStatus',
  'eventUnavailable',
  'activeTransfer',
  'addonPaymentPending',
  'deadlinePassed',
]);

export const EventsRegistrationCancellationBlockedReason = Schema.Literals([
  'none',
  'checkedIn',
  'eventStarted',
  'deadlinePassed',
]);

export const EventsOutgoingRegistrationTransferRecord = Schema.Struct({
  currency: Schema.NonEmptyString,
  refundAmount: NonNegativeInteger,
  refundStatus: Schema.Literals([
    'completed',
    'needsAttention',
    'notRequired',
    'processing',
  ]),
  registrationOptionTitle: Schema.NonEmptyString,
  transferId: Schema.NonEmptyString,
  transferredAt: Schema.NonEmptyString,
});

export type EventsOutgoingRegistrationTransferRecord = Schema.Schema.Type<
  typeof EventsOutgoingRegistrationTransferRecord
>;

export const EventsRegistrationStatusRecord = Schema.Struct({
  activeTransfer: Schema.NullOr(
    Schema.Struct({
      expiresAt: Schema.NonEmptyString,
      refundLifecycle: Schema.NullOr(RegistrationTransferRefundLifecycle),
      registrationSide: Schema.Literals(['recipient', 'source']),
      status: Schema.Literals([
        'checkout_pending',
        'open',
        'refund_pending',
        'refund_failed',
      ]),
      transferId: Schema.NonEmptyString,
    }),
  ),
  addonPurchases: Schema.Array(
    Schema.Struct({
      quantity: Schema.Number,
      title: Schema.NonEmptyString,
      unitPrice: Schema.Number,
    }),
  ),
  appliedDiscountedPrice: Schema.optional(Schema.NullOr(Schema.Number)),
  appliedDiscountType: Schema.optional(
    Schema.NullOr(Schema.Literal('esnCard')),
  ),
  basePriceAtRegistration: Schema.optional(Schema.NullOr(Schema.Number)),
  cancellationAvailable: Schema.Boolean,
  cancellationBlockedReason: EventsRegistrationCancellationBlockedReason,
  checkoutUrl: Schema.optional(Schema.NullOr(Schema.String)),
  discountAmount: Schema.optional(Schema.NullOr(Schema.Number)),
  guestCount: Schema.Number,
  id: Schema.NonEmptyString,
  location: Schema.optional(Schema.NullOr(EventLocation)),
  organizingRegistration: Schema.Boolean,
  paymentPending: Schema.Boolean,
  registeredDescription: Schema.optional(Schema.NullOr(Schema.String)),
  registrationAddOns: Schema.Array(EventsRegistrationAddonRecord),
  registrationOptionId: Schema.NonEmptyString,
  registrationOptionTitle: Schema.NonEmptyString,
  status: EventsRegistrationStatus,
  transferAvailable: Schema.Boolean,
  transferBlockedReason: EventsRegistrationTransferBlockedReason,
});

export type EventsRegistrationStatusRecord = Schema.Schema.Type<
  typeof EventsRegistrationStatusRecord
>;

export const EventsGetRegistrationStatus = asRpcQuery(
  Rpc.make('events.getRegistrationStatus', {
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
    }),
    success: Schema.Struct({
      isRegistered: Schema.Boolean,
      outgoingTransfers: Schema.Array(EventsOutgoingRegistrationTransferRecord),
      registrations: Schema.Array(EventsRegistrationStatusRecord),
    }),
  }),
);

export const EventsPurchaseRegistrationAddonResult = Schema.Union([
  Schema.Struct({
    orderId: Schema.NonEmptyString,
    status: Schema.Literal('completed'),
  }),
  Schema.Struct({
    checkoutUrl: Schema.NonEmptyString,
    expiresAt: Schema.NonEmptyString,
    orderId: Schema.NonEmptyString,
    status: Schema.Literal('checkoutRequired'),
  }),
]);

export type EventsPurchaseRegistrationAddonResult = Schema.Schema.Type<
  typeof EventsPurchaseRegistrationAddonResult
>;

export const EventsPurchaseRegistrationAddonPayload = Schema.Struct({
  addOnId: Schema.NonEmptyString,
  operationKey: RegistrationAddonOperationKey,
  quantity: PositiveRegistrationAddonQuantity,
  registrationId: Schema.NonEmptyString,
});

export const EventsPurchaseRegistrationAddon = asRpcMutation(
  Rpc.make('events.purchaseRegistrationAddon', {
    error: EventsRegisterForEventError,
    payload: EventsPurchaseRegistrationAddonPayload,
    success: EventsPurchaseRegistrationAddonResult,
  }),
);

export const EventsPendingReviewRecord = Schema.Struct({
  id: Schema.NonEmptyString,
  start: Schema.String,
  title: Schema.NonEmptyString,
});

export type EventsPendingReviewRecord = Schema.Schema.Type<
  typeof EventsPendingReviewRecord
>;

export const EventsGetPendingReviews = asRpcQuery(
  Rpc.make('events.getPendingReviews', {
    error: EventsReviewRpcError,
    payload: Schema.Void,
    success: Schema.Array(EventsPendingReviewRecord),
  }),
);

export const EventsReviewEvent = asRpcMutation(
  Rpc.make('events.reviewEvent', {
    error: EventsReviewEventRpcError,
    payload: Schema.Struct({
      approved: Schema.Boolean,
      comment: Schema.optional(Schema.NonEmptyString),
      eventId: Schema.NonEmptyString,
    }),
    success: Schema.Void,
  }),
);

export const EventsRegistrationQuestionAnswerInput = Schema.Struct({
  answer: RegistrationQuestionAnswer,
  questionId: Schema.NonEmptyString,
});

export const EventsRegistrationAddonInput = Schema.Struct({
  addOnId: Schema.NonEmptyString,
  quantity: RegistrationAddonQuantity,
});

export const EventsRegisterForEventPayload = Schema.Struct({
  addOns: Schema.optional(
    Schema.Array(EventsRegistrationAddonInput).check(
      Schema.isMaxLength(MAX_EVENT_ADDON_TYPES),
    ),
  ),
  answers: Schema.optional(
    Schema.Array(EventsRegistrationQuestionAnswerInput).check(
      Schema.isMaxLength(MAX_REGISTRATION_QUESTIONS),
    ),
  ),
  eventId: Schema.NonEmptyString,
  guestCount: RegistrationGuestCount,
  registrationOptionId: Schema.NonEmptyString,
});

export const EventsRegisterForEvent = asRpcMutation(
  Rpc.make('events.registerForEvent', {
    error: EventsRegisterForEventError,
    payload: EventsRegisterForEventPayload,
    success: Schema.Void,
  }),
);

export const EventsJoinWaitlistPayload = Schema.Struct({
  answers: Schema.optional(
    Schema.Array(EventsRegistrationQuestionAnswerInput).check(
      Schema.isMaxLength(MAX_REGISTRATION_QUESTIONS),
    ),
  ),
  eventId: Schema.NonEmptyString,
  registrationOptionId: Schema.NonEmptyString,
});

export const EventsJoinWaitlist = asRpcMutation(
  Rpc.make('events.joinWaitlist', {
    error: EventsRegisterForEventError,
    payload: EventsJoinWaitlistPayload,
    success: Schema.Void,
  }),
);

export const EventsRegistrationScanned = asRpcQuery(
  Rpc.make('events.registrationScanned', {
    error: EventsRegistrationScannedError,
    payload: Schema.Struct({
      checkInMethod: EventCheckInMethodInput,
      registrationId: Schema.NonEmptyString,
    }),
    success: EventsRegistrationScanResult,
  }),
);

export const EventsRegistrationAddonRefundStatus = literalUnion(
  'actionRequired',
  'notApplicable',
  'notRequested',
  'pending',
  'partiallyRefunded',
  'refunded',
  'failed',
  'cancelledWithoutRefund',
  'notRequired',
);

export type EventsRegistrationAddonRefundStatus = Schema.Schema.Type<
  typeof EventsRegistrationAddonRefundStatus
>;

export const EventsRegistrationAddonRefundAvailability = literalUnion(
  'none',
  'noMonetaryRefundRequired',
  'monetaryRefundAvailable',
);

export type EventsRegistrationAddonRefundAvailability = Schema.Schema.Type<
  typeof EventsRegistrationAddonRefundAvailability
>;

export const EventsRegistrationAddonCancellationBlockedReason = literalUnion(
  'none',
  'permission',
  'registrationStatus',
  'noQuantity',
);

export type EventsRegistrationAddonCancellationBlockedReason =
  Schema.Schema.Type<typeof EventsRegistrationAddonCancellationBlockedReason>;

export const EventsRegistrationAddonFulfillmentRecord = Schema.Struct({
  addOnId: Schema.NonEmptyString,
  cancellablePurchasedQuantity: NonNegativeInteger,
  cancellableQuantity: NonNegativeInteger,
  cancellationAvailable: Schema.Boolean,
  cancellationBlockedReason: EventsRegistrationAddonCancellationBlockedReason,
  cancelledQuantity: NonNegativeInteger,
  includedQuantity: NonNegativeInteger,
  latestFulfillmentEventId: Schema.NullOr(Schema.NonEmptyString),
  latestRedemptionEventId: Schema.NullOr(Schema.NonEmptyString),
  purchasedQuantity: NonNegativeInteger,
  redeemedQuantity: NonNegativeInteger,
  redemptionAvailable: Schema.Boolean,
  refundAvailability: EventsRegistrationAddonRefundAvailability,
  refundStatus: EventsRegistrationAddonRefundStatus,
  registrationAddonId: Schema.NonEmptyString,
  remainingQuantity: NonNegativeInteger,
  title: Schema.NonEmptyString,
  totalQuantity: NonNegativeInteger,
  undoAvailable: Schema.Boolean,
});

export type EventsRegistrationAddonFulfillmentRecord = Schema.Schema.Type<
  typeof EventsRegistrationAddonFulfillmentRecord
>;

/** One scanner lookup: the ticket, its check-in eligibility and its add-ons. */
export const EventsScanTicket = asRpcQuery(
  Rpc.make('events.scanTicket', {
    error: EventsRegistrationScannedError,
    payload: Schema.Struct({
      registrationId: Schema.NonEmptyString,
    }),
    success: Schema.Struct({
      /**
       * The ticket's add-ons, or why they cannot be shown or changed right now
       * (for example an open ticket transfer). The ticket loads either way.
       */
      addOns: Schema.Union([
        Schema.TaggedStruct('Available', {
          items: Schema.Array(EventsRegistrationAddonFulfillmentRecord),
        }),
        Schema.TaggedStruct('Unavailable', { message: Schema.NonEmptyString }),
      ]),
      registration: EventsRegistrationScanResult,
    }),
  }),
);

export const EventsRedeemRegistrationAddon = asRpcMutation(
  Rpc.make('events.redeemRegistrationAddon', {
    error: EventsRegistrationAddonFulfillmentError,
    payload: Schema.Struct({
      operationKey: RegistrationAddonOperationKey,
      registrationAddonId: Schema.NonEmptyString,
      registrationId: Schema.NonEmptyString,
    }),
    success: Schema.Struct({
      fulfillmentEventId: Schema.NonEmptyString,
    }),
  }),
);

export const EventsUndoRegistrationAddonRedemption = asRpcMutation(
  Rpc.make('events.undoRegistrationAddonRedemption', {
    error: EventsRegistrationAddonFulfillmentError,
    payload: Schema.Struct({
      operationKey: RegistrationAddonOperationKey,
      redemptionEventId: Schema.NonEmptyString,
      registrationAddonId: Schema.NonEmptyString,
      registrationId: Schema.NonEmptyString,
    }),
    success: Schema.Struct({
      fulfillmentEventId: Schema.NonEmptyString,
    }),
  }),
);

export const EventsCancelRegistrationAddon = asRpcMutation(
  Rpc.make('events.cancelRegistrationAddon', {
    error: EventsRegistrationAddonFulfillmentError,
    payload: Schema.Struct({
      operationKey: RegistrationAddonOperationKey,
      quantity: PositiveInteger,
      reason: RegistrationAddonCancellationReason,
      refundRequested: Schema.Boolean,
      registrationAddonId: Schema.NonEmptyString,
      registrationId: Schema.NonEmptyString,
    }),
    success: Schema.Struct({
      fulfillmentEventId: Schema.NonEmptyString,
      refundStatus: EventsRegistrationAddonRefundStatus,
    }),
  }),
);

export const EventsSubmitForReview = asRpcMutation(
  Rpc.make('events.submitForReview', {
    error: EventsSubmitForReviewRpcError,
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
    }),
    success: Schema.Void,
  }),
);

export const EventsUpdateAnnouncementDiscovery = asRpcMutation(
  Rpc.make('events.updateAnnouncementDiscovery', {
    error: EventsUpdateAnnouncementDiscoveryRpcError,
    payload: Schema.Struct({
      announcementRoleIds: Schema.Array(Schema.NonEmptyString),
      eventId: Schema.NonEmptyString,
    }),
    success: Schema.Void,
  }),
);

export const EventGraphRegistrationOptionInput = Schema.Struct({
  cancellationDeadlineHoursBeforeStart: NullablePolicyHoursInput,
  closeRegistrationTime: Schema.NonEmptyString,
  description: Schema.NullOr(Schema.String),
  esnCardDiscountedPrice: Schema.NullOr(nonNegativeNumber),
  id: Schema.optional(Schema.NonEmptyString),
  isPaid: Schema.Boolean,
  key: Schema.NonEmptyString,
  openRegistrationTime: Schema.NonEmptyString,
  organizingRegistration: Schema.Boolean,
  price: nonNegativeNumber,
  refundFeesOnCancellation: NullableRefundFeesInput,
  registeredDescription: Schema.NullOr(Schema.String),
  registrationMode: EventsRegistrationMode,
  roleIds: Schema.mutable(Schema.Array(Schema.NonEmptyString)),
  spots: nonNegativeNumber,
  stripeTaxRateId: Schema.NullOr(Schema.NonEmptyString),
  title: Schema.NonEmptyString,
  transferDeadlineHoursBeforeStart: NullablePolicyHoursInput,
});

export type EventGraphRegistrationOptionInput = Schema.Schema.Type<
  typeof EventGraphRegistrationOptionInput
>;

export const EventGraphAddonRecord = Schema.Struct({
  allowMultiple: Schema.Boolean,
  allowPurchaseBeforeEvent: Schema.Boolean,
  allowPurchaseDuringEvent: Schema.Boolean,
  allowPurchaseDuringRegistration: Schema.Boolean,
  description: Schema.NullOr(Schema.String),
  id: Schema.NonEmptyString,
  isPaid: Schema.Boolean,
  maxQuantityPerUser: Schema.Number,
  price: Schema.Number,
  registrationOptions: Schema.Array(EventsFindOneAddonRegistrationOption),
  stripeTaxRateId: Schema.NullOr(Schema.String),
  title: Schema.NonEmptyString,
  totalAvailableQuantity: Schema.Number,
});

export const EventGraphQuestionRecord = Schema.Struct({
  description: RegistrationQuestionDescription,
  id: Schema.NonEmptyString,
  registrationOptionId: Schema.NonEmptyString,
  required: Schema.Boolean,
  sortOrder: Schema.Number,
  title: RegistrationQuestionTitle,
});

export const EventGraphEditRecord = Schema.Struct({
  addOns: Schema.Array(EventGraphAddonRecord),
  description: Schema.NonEmptyString,
  end: Schema.NonEmptyString,
  icon: iconSchema,
  id: Schema.NonEmptyString,
  location: Schema.NullOr(EventLocation),
  questions: Schema.Array(EventGraphQuestionRecord),
  registrationOptions: Schema.Array(EventsFindOneForEditRegistrationOption),
  simpleModeEnabled: Schema.Boolean,
  start: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
});

export type EventGraphEditRecord = Schema.Schema.Type<
  typeof EventGraphEditRecord
>;

export const EventsFindGraphForEdit = asRpcQuery(
  Rpc.make('events.findGraphForEdit', {
    error: EventsFindOneForEditRpcError,
    payload: Schema.Struct({
      id: Schema.NonEmptyString,
    }),
    success: EventGraphEditRecord,
  }),
);

export const EventsUpdateGraph = asRpcMutation(
  Rpc.make('events.updateGraph', {
    error: EventsUpdateRpcError,
    payload: Schema.Struct({
      addOns: Schema.mutable(Schema.Array(EventGraphAddonInput)).check(
        Schema.isMaxLength(MAX_EVENT_ADDON_TYPES),
      ),
      description: Schema.NonEmptyString,
      end: Schema.NonEmptyString,
      eventId: Schema.NonEmptyString,
      icon: iconSchema,
      location: Schema.NullOr(EventLocation),
      questions: Schema.mutable(Schema.Array(EventGraphQuestionInput)).check(
        Schema.isMaxLength(MAX_REGISTRATION_QUESTIONS),
      ),
      registrationOptions: Schema.mutable(
        Schema.Array(EventGraphRegistrationOptionInput),
      ),
      simpleModeEnabled: Schema.Boolean,
      start: Schema.NonEmptyString,
      title: Schema.NonEmptyString,
    }),
    success: Schema.Struct({
      id: Schema.NonEmptyString,
    }),
  }),
);

export class EventsRpcs extends RpcGroup.make(
  EventsAddOrganizer,
  EventsApproveRegistration,
  EventsCancelRegistration,
  EventsCancelEventRegistration,
  EventsCanOrganize,
  EventsCheckInRegistration,
  EventsCreate,
  EventsEventList,
  EventsFindOne,
  EventsFindGraphForEdit,
  EventsFindOrganizerCandidates,
  EventsGetOrganizeOverview,
  EventsGetPendingReviews,
  EventsGetRegistrationStatus,
  EventsJoinWaitlist,
  EventsPurchaseRegistrationAddon,
  EventsRegisterForEvent,
  EventsRedeemRegistrationAddon,
  EventsRegistrationScanned,
  EventsRemoveOrganizer,
  EventsReviewEvent,
  EventsScanTicket,
  EventsSubmitForReview,
  EventsUpdateGraph,
  EventsUpdateAnnouncementDiscovery,
  EventsUndoRegistrationAddonRedemption,
  EventsCancelRegistrationAddon,
) {}
