import type { EventsEventListRecord } from '@shared/rpc-contracts/app-rpcs/events.rpcs';

import { describe, expect, it } from 'vitest';

import { nextOpeningChange } from '../opening-countdown';
import { eventListCardDetails } from './event-list-card-details';

const window = {
  closesAt: '2030-01-10T12:00:00.000Z',
  exactSpots: null,
  fillLevel: 'many' as const,
  opensAt: '2030-01-01T12:00:00.000Z',
};
const signUp: NonNullable<EventsEventListRecord['participantSignUp']> = {
  highestPrice: 0,
  lowestPrice: 0,
  snapshotAt: window.opensAt,
  windows: [window],
};
const record = (
  participantSignUp: EventsEventListRecord['participantSignUp'],
  organizerSlots: EventsEventListRecord['organizerSlots'] = null,
) => ({ organizerSlots, participantSignUp });

describe('eventListCardDetails', () => {
  it('shows nothing for events without a participant sign-up', () => {
    expect(eventListCardDetails(record(null))).toEqual({
      availability: null,
      organizers: null,
      price: null,
    });
  });

  it('uses the snapshot for SSR and the device clock for each inclusive window', () => {
    const second = {
      ...window,
      closesAt: '2030-01-10T15:00:00.000Z',
      fillLevel: 'full' as const,
      opensAt: '2030-01-10T14:00:00.000Z',
    };
    const snapshot = record({
      ...signUp,
      snapshotAt: '2030-01-10T13:00:00.000Z',
      windows: [window, second],
    });
    const at = (time: number) =>
      eventListCardDetails(snapshot, time).availability?.text;
    expect(eventListCardDetails(snapshot).availability).toMatchObject({
      kind: 'opens',
      opensAt: second.opensAt,
    });
    expect(at(Date.parse(window.opensAt))).toBe('Many free spots');
    expect(at(Date.parse(window.closesAt))).toBe('Many free spots');
    expect(at(Date.parse(window.closesAt) + 1)).toBe('Opens in 2 hours');
    expect(at(Date.parse(second.opensAt) - 1)).toBe('Opens in 1 minute');
    expect(at(Date.parse(second.opensAt))).toBe('Full');
    expect(at(Date.parse(second.closesAt))).toBe('Full');
    expect(at(Date.parse(second.closesAt) + 1)).toBe('Sign-up closed');
  });

  it.each([0, 1, 8])(
    'shows %i remaining places and the total to organizers',
    (spotsLeft) => {
      const snapshot = record({
        ...signUp,
        windows: [
          {
            ...window,
            exactSpots: { capacity: 20, spotsLeft },
            fillLevel: spotsLeft === 0 ? 'full' : 'few',
          },
        ],
      });
      expect(eventListCardDetails(snapshot).availability?.text).toBe(
        `${spotsLeft} of 20 spots left`,
      );
    },
  );

  it('schedules each label change at the rounding or unit boundary', () => {
    const now = Date.parse(window.opensAt);
    const delay = (remaining: number) =>
      nextOpeningChange(now + remaining, now) - now;
    expect(delay(61_000)).toBe(1000);
    expect(delay(60_000)).toBe(60_000);
    expect(delay(3_600_000)).toBe(1);
    expect(delay(7_200_000)).toBe(1_800_001);
    expect(delay(86_400_000)).toBe(1);
    expect(delay(172_800_000)).toBe(43_200_001);
  });

  it('counts down to the capacity recorded for the opening window', () => {
    const upcoming = record(signUp);
    const before = (ms: number) =>
      eventListCardDetails(upcoming, Date.parse(window.opensAt) - ms)
        .availability?.text;
    expect(before(172_800_000)).toBe('Opens in 2 days');
    expect(before(7_200_000)).toBe('Opens in 2 hours');
    expect(before(60_001)).toBe('Opens in 2 minutes');
    expect(before(60_000)).toBe('Opens in 1 minute');
    expect(before(0)).toBe('Many free spots');
  });

  it('shows the starting price when sign-up is closed', () => {
    expect(
      eventListCardDetails(
        record({
          ...signUp,
          highestPrice: 2000,
          lowestPrice: 500,
          snapshotAt: '2031-01-01T00:00:00.000Z',
        }),
      ).price,
    ).toEqual({ amountCents: 500, kind: 'from', prefix: 'From ' });
  });

  it('labels free, single-price and from-price events', () => {
    expect(eventListCardDetails(record(signUp)).price).toEqual({
      amountCents: 0,
      kind: 'free',
      prefix: '',
    });
    expect(
      eventListCardDetails(
        record({ ...signUp, highestPrice: 1250, lowestPrice: 1250 }),
      ).price,
    ).toEqual({ amountCents: 1250, kind: 'single', prefix: '' });
    expect(
      eventListCardDetails(
        record({ ...signUp, highestPrice: 2000, lowestPrice: 500 }),
      ).price,
    ).toEqual({ amountCents: 500, kind: 'from', prefix: 'From ' });
  });

  it('shows organizer slots only when present', () => {
    expect(
      eventListCardDetails(record(null, { capacity: 4, filled: 1 })).organizers,
    ).toBe('1 of 4 organizers');
    expect(
      eventListCardDetails(record(null, { capacity: 1, filled: 1 })).organizers,
    ).toBe('1 of 1 organizer');
    expect(eventListCardDetails(record(signUp)).organizers).toBeNull();
  });
});
