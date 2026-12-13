import type {
  EventsEventListFillLevel,
  EventsEventListRecord,
} from '@shared/rpc-contracts/app-rpcs/events.rpcs';

import { openingCountdown } from '../opening-countdown';

export type EventListCardAvailability =
  | {
      readonly fillLevel: EventsEventListFillLevel;
      readonly kind: 'open';
      readonly text: string;
    }
  | { readonly kind: 'closed'; readonly text: string }
  | {
      readonly kind: 'opens';
      readonly opensAt: string;
      readonly text: string;
    };

export interface EventListCardDetails {
  readonly availability: EventListCardAvailability | null;
  readonly organizers: null | string;
  readonly price: EventListCardPrice | null;
}

export type EventListCardPrice =
  | { readonly amountCents: 0; readonly kind: 'free'; readonly prefix: '' }
  | {
      readonly amountCents: number;
      readonly kind: 'from' | 'single';
      readonly prefix: string;
    };

const fillLevelText: Record<EventsEventListFillLevel, string> = {
  few: 'Few spots left',
  full: 'Full',
  many: 'Many free spots',
  some: 'Some spots left',
};

type SignUp = NonNullable<EventsEventListRecord['participantSignUp']>;

export const currentOrNextWindow = (signUp: SignUp, now: number) =>
  signUp.windows.find((window) => Date.parse(window.closesAt) >= now);

const availability = (
  signUp: SignUp,
  now: null | number,
): EventListCardAvailability => {
  const time = now ?? Date.parse(signUp.snapshotAt);
  const window = currentOrNextWindow(signUp, time);
  if (!window) return { kind: 'closed', text: 'Sign-up closed' };
  const remaining = Date.parse(window.opensAt) - time;
  if (remaining > 0) {
    return {
      kind: 'opens',
      opensAt: window.opensAt,
      text: now === null ? 'Opens' : 'Opens ' + openingCountdown(remaining),
    };
  }
  const { exactSpots, fillLevel } = window;
  return {
    fillLevel,
    kind: 'open',
    text: exactSpots
      ? `${exactSpots.spotsLeft} of ${exactSpots.capacity} spots left`
      : fillLevelText[fillLevel],
  };
};

const price = (
  signUp: NonNullable<EventsEventListRecord['participantSignUp']>,
): EventListCardPrice => {
  if (signUp.highestPrice === 0) {
    return { amountCents: 0, kind: 'free', prefix: '' };
  }
  return signUp.lowestPrice === signUp.highestPrice
    ? { amountCents: signUp.lowestPrice, kind: 'single', prefix: '' }
    : { amountCents: signUp.lowestPrice, kind: 'from', prefix: 'From ' };
};

export const eventListCardDetails = (
  record: Pick<EventsEventListRecord, 'organizerSlots' | 'participantSignUp'>,
  now: null | number = null,
): EventListCardDetails => ({
  availability: record.participantSignUp
    ? availability(record.participantSignUp, now)
    : null,
  organizers: record.organizerSlots
    ? `${record.organizerSlots.filled} of ${record.organizerSlots.capacity} ${
        record.organizerSlots.capacity === 1 ? 'organizer' : 'organizers'
      }`
    : null,
  price: record.participantSignUp ? price(record.participantSignUp) : null,
});
