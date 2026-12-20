import { Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import { User } from '../../../types/custom/user';
import { RpcBadRequestError } from '../../errors/rpc-errors';
import {
  UsersEventSummaryRecord,
  UsersFindManyInput,
  UsersGetOnboardingAnswers,
  UsersGetOnboardingAnswersResult,
  UsersUpdateProfile,
  UsersUpdateProfileInput,
} from './users.rpcs';

describe('users RPC input schemas', () => {
  it('accepts only bounded integer tenant-user pages', () => {
    expect(
      Schema.decodeUnknownSync(UsersFindManyInput)({
        limit: 100,
        offset: 0,
      }),
    ).toEqual({ limit: 100, offset: 0 });

    for (const input of [
      { limit: 0, offset: 0 },
      { limit: 101, offset: 0 },
      { limit: 10.5, offset: 0 },
      { limit: 10, offset: -1 },
      { limit: 10, offset: 0.5 },
    ]) {
      expect(() =>
        Schema.decodeUnknownSync(UsersFindManyInput)(input),
      ).toThrow();
    }
  });

  it('canonicalizes valid profile contact and payout input', () => {
    expect(
      Schema.decodeUnknownSync(UsersUpdateProfileInput)({
        communicationEmail: ' Finance@Example.COM ',
        firstName: 'Alice',
        iban: ' nl91 abna 0417 1643 00 ',
        lastName: 'Doe',
        paypalEmail: ' Payout@Example.COM ',
      }),
    ).toEqual({
      communicationEmail: 'finance@example.com',
      firstName: 'Alice',
      iban: 'NL91ABNA0417164300',
      lastName: 'Doe',
      paypalEmail: 'payout@example.com',
    });
  });

  it('rejects invalid profile notification email addresses', () => {
    expect(() =>
      Schema.decodeUnknownSync(UsersUpdateProfileInput)({
        communicationEmail: 'finance',
        firstName: 'Alice',
        lastName: 'Doe',
      }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(UsersUpdateProfileInput)({
        communicationEmail: 'finance@example.com',
        firstName: 'Alice',
        iban: 'DE88370400440532013000',
        lastName: 'Doe',
      }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(UsersUpdateProfileInput)({
        communicationEmail: 'finance@example.com',
        firstName: 'Alice',
        lastName: 'Doe',
        paypalEmail: 'payout',
      }),
    ).toThrow();
  });

  it('rejects non-canonical profile details read from persistence', () => {
    const storedUser = {
      auth0Id: 'auth0|user-1',
      communicationEmail: 'finance@example.com',
      email: 'login@example.com',
      firstName: 'Alice',
      homeTenantId: null,
      homeTenantName: null,
      iban: 'NL91ABNA0417164300',
      id: 'user-1',
      lastName: 'Doe',
      paypalEmail: 'payout@example.com',
      permissions: [],
      phoneNumber: '+447700900123',
      phoneNumberShared: true,
      roleIds: [],
    };

    expect(() => Schema.decodeUnknownSync(User)(storedUser)).not.toThrow();
    expect(() =>
      Schema.decodeUnknownSync(User)({
        ...storedUser,
        communicationEmail: ' Finance@Example.COM ',
      }),
    ).toThrow();
    const { communicationEmail: _communicationEmail, ...missingEmail } =
      storedUser;
    expect(() => Schema.decodeUnknownSync(User)(missingEmail)).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(User)({
        ...storedUser,
        iban: 'DE88370400440532013000',
      }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(User)({
        ...storedUser,
        paypalEmail: 'Payout@Example.COM',
      }),
    ).toThrow();
  });

  it('does not check a stored phone number again, so no error can log it', () => {
    const storedUser = {
      auth0Id: 'auth0|user-1',
      communicationEmail: 'finance@example.com',
      email: 'login@example.com',
      firstName: 'Alice',
      homeTenantId: null,
      homeTenantName: null,
      iban: null,
      id: 'user-1',
      lastName: 'Doe',
      paypalEmail: null,
      permissions: [],
      phoneNumber: '+44 7700 900123',
      phoneNumberShared: true,
      roleIds: [],
    };

    expect(Schema.decodeUnknownSync(User)(storedUser).phoneNumber).toBe(
      '+44 7700 900123',
    );
  });

  it('carries purchased add-ons on profile event summaries', () => {
    expect(() =>
      Schema.decodeUnknownSync(UsersEventSummaryRecord)({
        addonPurchases: [
          {
            currency: 'EUR',
            purchasedQuantity: 2,
            quantity: 2,
            title: 'Workshop kit',
            unitPrice: 500,
          },
        ],
        cancellationReason: null,
        checkInTime: null,
        checkoutUrl: null,
        description: null,
        end: '2026-03-01T11:00:00.000Z',
        eventId: 'event-1',
        guestCount: 0,
        organizingRegistration: false,
        paymentState: 'recorded',
        refunds: [],
        registrationId: 'registration-1',
        registrationOptionTitle: 'Participant',
        start: '2026-03-01T10:00:00.000Z',
        status: 'CONFIRMED',
        title: 'Event',
      }),
    ).not.toThrow();
  });

  it('carries participant-safe refund progress for cancelled registrations', () => {
    expect(() =>
      Schema.decodeUnknownSync(UsersEventSummaryRecord)({
        addonPurchases: [],
        cancellationReason: 'eligibilityChangedAfterPayment',
        checkInTime: null,
        checkoutUrl: null,
        description: null,
        end: '2026-03-01T11:00:00.000Z',
        eventId: 'event-1',
        guestCount: 0,
        organizingRegistration: false,
        paymentState: 'recorded',
        refunds: [
          {
            amount: 2500,
            currency: 'EUR',
            source: 'registration',
            state: 'retrying',
            updatedAt: '2026-03-01T10:05:00.000Z',
          },
          {
            amount: 500,
            currency: 'EUR',
            source: 'addon',
            state: 'actionRequired',
            updatedAt: '2026-03-01T10:06:00.000Z',
          },
        ],
        registrationId: 'registration-1',
        registrationOptionTitle: 'Participant',
        start: '2026-03-01T10:00:00.000Z',
        status: 'CANCELLED',
        title: 'Event',
      }),
    ).not.toThrow();
  });
});

describe('profile payout input prerequisite', () => {
  it('canonicalizes payout and notification email fields', () => {
    const payload = Schema.decodeUnknownSync(UsersUpdateProfileInput)({
      communicationEmail: 'Events@Example.COM',
      firstName: 'Alice',
      iban: ' nl91 abna 0417 1643 00 ',
      lastName: 'Doe',
      paypalEmail: ' PayPal@Example.COM ',
    });
    const expected = {
      communicationEmail: 'events@example.com',
      firstName: 'Alice',
      iban: 'NL91ABNA0417164300',
      lastName: 'Doe',
      paypalEmail: 'paypal@example.com',
    };

    expect(payload).toEqual(expected);
    expect(
      Schema.encodeSync(UsersUpdateProfileInput)(
        UsersUpdateProfileInput.make(payload),
      ),
    ).toEqual(expected);
  });

  it('preserves omitted and null payout fields', () => {
    const required = {
      communicationEmail: 'events@example.com',
      firstName: 'Alice',
      lastName: 'Doe',
    };
    expect(Schema.decodeUnknownSync(UsersUpdateProfileInput)(required)).toEqual(
      required,
    );
    const cleared = { ...required, iban: null, paypalEmail: null };
    expect(Schema.decodeUnknownSync(UsersUpdateProfileInput)(cleared)).toEqual(
      cleared,
    );
  });

  it('rejects invalid payout values before a profile request is decoded', () => {
    for (const payout of [
      { iban: 'DE88370400440532013000' },
      { iban: '' },
      { paypalEmail: 'payout' },
      { paypalEmail: '' },
    ]) {
      expect(() =>
        Schema.decodeUnknownSync(UsersUpdateProfileInput)({
          communicationEmail: 'events@example.com',
          firstName: 'Alice',
          lastName: 'Doe',
          ...payout,
        }),
      ).toThrow();
    }
  });

  it('canonicalizes the phone number and keeps the sharing choice', () => {
    const required = {
      communicationEmail: 'events@example.com',
      firstName: 'Alice',
      lastName: 'Doe',
    };
    expect(
      Schema.decodeUnknownSync(UsersUpdateProfileInput)({
        ...required,
        expectedPhone: { number: '+44 7700 900122', shared: false },
        phoneNumber: ' +44 7700 900 123 ',
        sharePhoneNumber: true,
      }),
    ).toEqual({
      ...required,
      expectedPhone: { number: '+44 7700 900122', shared: false },
      phoneNumber: '+447700900123',
      sharePhoneNumber: true,
    });
    expect(
      Schema.decodeUnknownSync(UsersUpdateProfileInput)({
        ...required,
        phoneNumber: null,
      }),
    ).toEqual({ ...required, phoneNumber: null });
    expect(Schema.decodeUnknownSync(UsersUpdateProfileInput)(required)).toEqual(
      required,
    );
  });

  it('rejects phone numbers without a country code', () => {
    for (const phoneNumber of ['07700 900123', '', 'call me']) {
      expect(() =>
        Schema.decodeUnknownSync(UsersUpdateProfileInput)({
          communicationEmail: 'events@example.com',
          firstName: 'Alice',
          lastName: 'Doe',
          phoneNumber,
        }),
      ).toThrow();
    }
  });

  it('declares the two payout writer denials on the profile mutation', () => {
    for (const reason of ['invalidIban', 'invalidPaypalEmail']) {
      const error = new RpcBadRequestError({
        message: 'Review payout details.',
        reason,
      });
      expect(
        Schema.decodeUnknownSync(UsersUpdateProfile.errorSchema)(error),
      ).toEqual(error);
    }
  });
});

describe('users.getOnboardingAnswers contract', () => {
  it('requires a member id and decodes answered and unanswered questions', () => {
    expect(() =>
      Schema.decodeUnknownSync(UsersGetOnboardingAnswers.payloadSchema)({
        userId: '',
      }),
    ).toThrow();
    expect(
      Schema.decodeUnknownSync(UsersGetOnboardingAnswersResult)({
        questions: [
          {
            answer: 'TUM',
            answeredAt: '2026-12-01T10:00:00.000Z',
            id: 'question-1',
            prompt: 'Home university',
            retired: false,
          },
          {
            answer: null,
            answeredAt: null,
            id: 'question-2',
            prompt: 'Buddy',
            retired: true,
          },
        ],
      }).questions,
    ).toHaveLength(2);
  });
});
