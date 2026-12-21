import { Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import {
  EventContactsAttendeePhoneNumber,
  EventContactsOrganizer,
} from './event-contacts.rpcs';

describe('event contact responses', () => {
  it('exposes only names and a nullable number to attendees', () => {
    expect(Object.keys(EventContactsOrganizer.fields).toSorted()).toEqual([
      'firstName',
      'lastName',
      'phoneNumber',
    ]);
    for (const phoneNumber of [null, '+447700900123']) {
      const contact = { firstName: 'Ada', lastName: 'Crew', phoneNumber };
      expect(Schema.encodeSync(EventContactsOrganizer)(contact)).toStrictEqual(
        contact,
      );
    }
  });

  it('keeps registration IDs for matching shared numbers to roster rows', () => {
    const row = {
      phoneNumber: '+447700900123',
      registrationId: 'registration-1',
    };
    expect(
      Schema.encodeSync(EventContactsAttendeePhoneNumber)(row),
    ).toStrictEqual(row);
  });
});
