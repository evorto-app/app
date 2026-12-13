import type { EventsEventListRecord } from '@shared/rpc-contracts/app-rpcs/events.rpcs';

import { describe, expect, it } from 'vitest';

import { nextOpeningChange } from '../opening-countdown';
import { eventListCardDetails } from './event-list-card-details';

const signUp: NonNullable<EventsEventListRecord['participantSignUp']> = {
  availability: 'open',
  capacityValidUntil: '2030-01-10T12:00:00.001Z',
  closesAt: '2030-01-20T12:00:00.000Z',
  exactSpots: null,
  fillLevel: 'many',
  highestPrice: 0,
  lowestPrice: 0,
  opensAt: '2030-01-01T12:00:00.000Z',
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

  it('announces when sign-up opens', () => {
    expect(
      eventListCardDetails(
        record({
          ...signUp,
          availability: 'opens',
          opensAt: '2030-01-12T08:00:00.000Z',
        }),
      ).availability,
    ).toEqual({
      kind: 'opens',
      opensAt: '2030-01-12T08:00:00.000Z',
      text: 'Opens',
    });
  });

  it('reports closed sign-up', () => {
    expect(
      eventListCardDetails(record({ ...signUp, availability: 'closed' }))
        .availability,
    ).toEqual({ kind: 'closed', text: 'Sign-up closed' });
  });

  it('applies the outer schedule after the initial snapshot renders', () => {
    const snapshot = record({
      ...signUp,
      availability: 'opens',
      capacityValidUntil: null,
      fillLevel: null,
    });
    const labelAt = (time: string) =>
      eventListCardDetails(snapshot, Date.parse(time)).availability?.kind;

    expect(eventListCardDetails(snapshot).availability?.kind).toBe('opens');
    expect(labelAt('2030-01-01T11:59:59.999Z')).toBe('opens');
    expect(labelAt('2030-01-01T12:00:00.000Z')).toBe('open');
    expect(labelAt('2030-01-20T12:00:00.000Z')).toBe('open');
    expect(labelAt('2030-01-20T12:00:00.001Z')).toBe('closed');
  });

  it('drops stale capacity at an internal boundary without closing the card', () => {
    const snapshot = record({
      ...signUp,
      availability: 'full',
      fillLevel: null,
    });
    expect(
      eventListCardDetails(snapshot, Date.parse('2030-01-10T12:00:00.000Z'))
        .availability?.kind,
    ).toBe('full');
    expect(
      eventListCardDetails(snapshot, Date.parse('2030-01-10T12:00:00.001Z'))
        .availability,
    ).toEqual({ fillLevel: null, kind: 'open', text: 'Check availability' });
  });

  it('reports a full event', () => {
    expect(
      eventListCardDetails(
        record({ ...signUp, availability: 'full', fillLevel: null }),
      ).availability,
    ).toEqual({ kind: 'full', text: 'Event is full' });
  });

  it('describes how full an open event is without exact counts', () => {
    const text = (fillLevel: 'few' | 'many' | 'some') =>
      eventListCardDetails(record({ ...signUp, fillLevel })).availability;
    expect(text('many')).toEqual({
      fillLevel: 'many',
      kind: 'open',
      text: 'Many free spots',
    });
    expect(text('some')).toEqual({
      fillLevel: 'some',
      kind: 'open',
      text: 'Some spots left',
    });
    expect(text('few')).toEqual({
      fillLevel: 'few',
      kind: 'open',
      text: 'Few spots left',
    });
  });

  it('shows exact spots with singular and plural wording for organizers', () => {
    expect(
      eventListCardDetails(
        record({
          ...signUp,
          exactSpots: { capacity: 20, spotsLeft: 8 },
          fillLevel: 'some',
        }),
      ).availability,
    ).toEqual({ fillLevel: 'some', kind: 'open', text: '8 of 20 spots left' });
    expect(
      eventListCardDetails(
        record({
          ...signUp,
          exactSpots: { capacity: 20, spotsLeft: 1 },
          fillLevel: 'few',
        }),
      ).availability,
    ).toEqual({ fillLevel: 'few', kind: 'open', text: '1 spot left' });
  });

  it('distinguishes a full application choice from a gap and stale capacity', () => {
    expect(
      eventListCardDetails(record({ ...signUp, fillLevel: null })).availability,
    ).toEqual({
      fillLevel: null,
      kind: 'open',
      text: 'Full · Applications open',
    });
    const gap = record({
      ...signUp,
      capacityValidUntil: null,
      fillLevel: null,
      gapEndsAt: '2030-01-02T12:00:00.000Z',
    });
    const reopening = Date.parse('2030-01-02T12:00:00.000Z');
    expect(eventListCardDetails(gap, reopening - 1).availability?.text).toBe(
      'Between sign-up periods',
    );
    expect(eventListCardDetails(gap, reopening).availability?.text).toBe(
      'Check availability',
    );
  });

  it('schedules each label change at the rounding or unit boundary', () => {
    const now = Date.parse(signUp.opensAt);
    const delay = (remaining: number) =>
      nextOpeningChange(now + remaining, now) - now;
    expect(delay(61_000)).toBe(1000);
    expect(delay(60_000)).toBe(60_000);
    expect(delay(3_600_000)).toBe(1);
    expect(delay(7_200_000)).toBe(1_800_001);
    expect(delay(86_400_000)).toBe(1);
    expect(delay(172_800_000)).toBe(43_200_001);
  });

  it('counts down to opening without claiming unverified places', () => {
    const upcoming = record({
      ...signUp,
      availability: 'opens',
      capacityValidUntil: null,
      fillLevel: null,
    });
    const before = (ms: number) =>
      eventListCardDetails(upcoming, Date.parse(signUp.opensAt) - ms)
        .availability?.text;
    expect(before(172_800_000)).toBe('Opens in 2 days');
    expect(before(7_200_000)).toBe('Opens in 2 hours');
    expect(before(60_001)).toBe('Opens in 2 minutes');
    expect(before(60_000)).toBe('Opens in 1 minute');
    expect(before(0)).toBe('Check availability');
  });

  it('shows the organizer count while applications remain open at capacity', () => {
    expect(
      eventListCardDetails(
        record({
          ...signUp,
          exactSpots: { capacity: 20, spotsLeft: 0 },
          fillLevel: null,
        }),
      ).availability,
    ).toEqual({
      fillLevel: null,
      kind: 'open',
      text: '0 of 20 spots left · Applications open',
    });
  });

  it('shows the starting price when sign-up is closed', () => {
    expect(
      eventListCardDetails(
        record({
          ...signUp,
          availability: 'closed',
          highestPrice: 2000,
          lowestPrice: 500,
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
