import { asRpcMutation, asRpcQuery } from '@heddendorp/effect-angular-query';
import { IbanInput } from '@shared/iban';
import { EmailAddressInput } from '@shared/notification-email';
import { PhoneNumberInput } from '@shared/phone-number';
import {
  literalUnion,
  nonNegativeNumber,
  PageLimit,
  PageOffset,
  positiveNumber,
} from '@shared/schema-utilities';
import { Schema } from 'effect';
import * as Rpc from 'effect/rpc/Rpc';
import * as RpcGroup from 'effect/rpc/RpcGroup';

import { Tenant } from '../../../types/custom/tenant';
import { User } from '../../../types/custom/user';
import {
  UserRpcError,
  UsersAssignRolesError,
  UsersFindManyError,
  UsersGetOnboardingAnswersError,
  UsersUpdateProfileError,
} from './users.errors';

export const UsersAuthData = Schema.Struct({
  email: Schema.optional(Schema.NullOr(Schema.String)),
  email_verified: Schema.optional(Schema.NullOr(Schema.Boolean)),
  family_name: Schema.optional(Schema.NullOr(Schema.String)),
  given_name: Schema.optional(Schema.NullOr(Schema.String)),
  sub: Schema.optional(Schema.NullOr(Schema.String)),
});

export type UsersAuthData = Schema.Schema.Type<typeof UsersAuthData>;

export const UsersAuthDataFind = asRpcQuery(
  Rpc.make('users.authData', {
    payload: Schema.Void,
    success: UsersAuthData,
  }),
);

export const UsersCanUseScanner = asRpcQuery(
  Rpc.make('users.canUseScanner', {
    payload: Schema.Void,
    success: Schema.Boolean,
  }),
);

export const UsersFindManyInput = Schema.Struct({
  limit: Schema.optional(PageLimit),
  offset: Schema.optional(PageOffset),
  search: Schema.optional(Schema.NonEmptyString),
});

export type UsersFindManyInput = Schema.Schema.Type<typeof UsersFindManyInput>;

export const UsersFindManyRecord = Schema.Struct({
  email: Schema.String,
  firstName: Schema.String,
  id: Schema.NonEmptyString,
  lastName: Schema.String,
  roleIds: Schema.Array(Schema.NonEmptyString),
  roles: Schema.Array(Schema.String),
});

export type UsersFindManyRecord = Schema.Schema.Type<
  typeof UsersFindManyRecord
>;

export const UsersFindManyResult = Schema.Struct({
  users: Schema.Array(UsersFindManyRecord),
  usersCount: Schema.Number,
});

export type UsersFindManyResult = Schema.Schema.Type<
  typeof UsersFindManyResult
>;

export const UsersFindMany = asRpcQuery(
  Rpc.make('users.findMany', {
    error: UsersFindManyError,
    payload: UsersFindManyInput,
    success: UsersFindManyResult,
  }),
);

export const UsersOnboardingAnswer = Schema.Struct({
  answer: Schema.NullOr(Schema.String),
  answeredAt: Schema.NullOr(Schema.String),
  id: Schema.NonEmptyString,
  prompt: Schema.String,
  retired: Schema.Boolean,
});

export type UsersOnboardingAnswer = Schema.Schema.Type<
  typeof UsersOnboardingAnswer
>;

export const UsersGetOnboardingAnswersResult = Schema.Struct({
  questions: Schema.Array(UsersOnboardingAnswer),
});

export type UsersGetOnboardingAnswersResult = Schema.Schema.Type<
  typeof UsersGetOnboardingAnswersResult
>;

export const UsersGetOnboardingAnswers = asRpcQuery(
  Rpc.make('users.getOnboardingAnswers', {
    error: UsersGetOnboardingAnswersError,
    payload: Schema.Struct({ userId: Schema.NonEmptyString }),
    success: UsersGetOnboardingAnswersResult,
  }),
);

export const UsersAssignRoles = asRpcMutation(
  Rpc.make('users.assignRoles', {
    error: UsersAssignRolesError,
    payload: Schema.Struct({
      roleIds: Schema.Array(Schema.NonEmptyString),
      userId: Schema.NonEmptyString,
    }),
    success: Schema.Void,
  }),
);

export const UsersMaybeSelf = asRpcQuery(
  Rpc.make('users.maybeSelf', {
    payload: Schema.Void,
    success: Schema.NullOr(User),
  }),
);

export const UsersSelf = asRpcQuery(
  Rpc.make('users.self', {
    error: UserRpcError,
    payload: Schema.Void,
    success: User,
  }),
);

export const UsersSetHomeTenant = asRpcMutation(
  Rpc.make('users.setHomeTenant', {
    error: UserRpcError,
    payload: Schema.Void,
    success: Schema.Struct({
      homeTenantId: Schema.NonEmptyString,
      homeTenantName: Schema.NonEmptyString,
    }),
  }),
);

export const UsersUpdateProfileInput = Schema.Struct({
  communicationEmail: EmailAddressInput,
  /** Compare the exact stored values from when the editor opened on phone writes. */
  expectedPhone: Schema.optional(
    Schema.Struct({
      number: Schema.NullOr(Schema.String),
      shared: Schema.Boolean,
    }),
  ),
  firstName: Schema.NonEmptyString,
  iban: Schema.optional(Schema.NullOr(IbanInput)),
  lastName: Schema.NonEmptyString,
  paypalEmail: Schema.optional(Schema.NullOr(EmailAddressInput)),
  /** Leave out to keep the saved number and its sharing choice unchanged. */
  phoneNumber: Schema.optional(Schema.NullOr(PhoneNumberInput)),
  /** Only an explicit `true` shares the number sent with it. */
  sharePhoneNumber: Schema.optional(Schema.Boolean),
});

export type UsersUpdateProfileInput = Schema.Schema.Type<
  typeof UsersUpdateProfileInput
>;

export const UsersUpdateProfile = asRpcMutation(
  Rpc.make('users.updateProfile', {
    error: UsersUpdateProfileError,
    payload: UsersUpdateProfileInput,
    success: Schema.Void,
  }),
);

export const UsersEventSummaryRecord = Schema.Struct({
  addonPurchases: Schema.Array(
    Schema.Struct({
      currency: Tenant.fields.currency,
      purchasedQuantity: nonNegativeNumber.check(Schema.isInt()),
      quantity: nonNegativeNumber.check(Schema.isInt()),
      title: Schema.NonEmptyString,
      unitPrice: nonNegativeNumber.check(Schema.isInt()),
    }),
  ),
  cancellationReason: Schema.NullOr(
    literalUnion('eligibilityChangedAfterPayment'),
  ),
  checkInTime: Schema.NullOr(Schema.String),
  checkoutUrl: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  end: Schema.String,
  eventId: Schema.NonEmptyString,
  guestCount: Schema.Number,
  organizingRegistration: Schema.Boolean,
  paymentState: literalUnion('cancelled', 'notRequired', 'pending', 'recorded'),
  refunds: Schema.Array(
    Schema.Struct({
      amount: positiveNumber,
      currency: Tenant.fields.currency,
      source: literalUnion('addon', 'registration'),
      state: literalUnion(
        'actionRequired',
        'needsAttention',
        'pending',
        'retrying',
        'succeeded',
      ),
      updatedAt: Schema.NonEmptyString,
    }),
  ),
  registrationId: Schema.NonEmptyString,
  registrationOptionTitle: Schema.NonEmptyString,
  start: Schema.String,
  status: literalUnion('CANCELLED', 'CONFIRMED', 'PENDING', 'WAITLIST'),
  title: Schema.NonEmptyString,
});

export type UsersEventSummaryRecord = Schema.Schema.Type<
  typeof UsersEventSummaryRecord
>;

export const UsersEventsFindMany = asRpcQuery(
  Rpc.make('users.events', {
    error: UserRpcError,
    payload: Schema.Void,
    success: Schema.Array(UsersEventSummaryRecord),
  }),
);

export class UsersRpcs extends RpcGroup.make(
  UsersAssignRoles,
  UsersAuthDataFind,
  UsersCanUseScanner,
  UsersFindMany,
  UsersGetOnboardingAnswers,
  UsersEventsFindMany,
  UsersMaybeSelf,
  UsersSetHomeTenant,
  UsersSelf,
  UsersUpdateProfile,
) {}
