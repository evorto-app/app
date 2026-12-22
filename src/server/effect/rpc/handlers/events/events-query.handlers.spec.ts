import { type Permission } from '@shared/permissions/permissions';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  eventListOptionVisible,
  eventListOrder,
  type EventListSignUpOption,
  eventListSignUpSummary,
  eventListUserSignUpState,
  eventMoneyAccess,
  eventOrganizeCapabilities,
  eventRegistrationOptionsBypassEligibility,
  groupEventsByTenantDay,
  organizeOverviewAccessAllowed,
  organizerRegistrationApprovalState,
} from './events-query.handlers';

describe('eventListOrder', () => {
  it('uses event ID as the deterministic tie-breaker for offset paging', () => {
    const dialect = new PgDialect();

    expect(
      eventListOrder().map((order) => dialect.sqlToQuery(order).sql),
    ).toEqual(['"event_instances"."start" asc', '"event_instances"."id" asc']);
  });
});

describe('eventListUserSignUpState', () => {
  it('maps every valid active registration state', () => {
    expect(
      eventListUserSignUpState({
        hasPendingRegistrationTransaction: false,
        organizingRegistration: false,
        registrationId: 'confirmed-registration',
        registrationMode: 'fcfs',
        registrationStatus: 'CONFIRMED',
      }),
    ).toBe('confirmed');
    expect(
      eventListUserSignUpState({
        hasPendingRegistrationTransaction: false,
        organizingRegistration: false,
        registrationId: 'waitlist-registration',
        registrationMode: 'fcfs',
        registrationStatus: 'WAITLIST',
      }),
    ).toBe('waitlisted');
    expect(
      eventListUserSignUpState({
        hasPendingRegistrationTransaction: true,
        organizingRegistration: false,
        registrationId: 'payment-registration',
        registrationMode: 'fcfs',
        registrationStatus: 'PENDING',
      }),
    ).toBe('paymentRequired');
    expect(
      eventListUserSignUpState({
        hasPendingRegistrationTransaction: false,
        organizingRegistration: false,
        registrationId: 'application-registration',
        registrationMode: 'application',
        registrationStatus: 'PENDING',
      }),
    ).toBe('approvalPending');
  });

  it('distinguishes a confirmed event organizer from an attendee', () => {
    expect(
      eventListUserSignUpState({
        hasPendingRegistrationTransaction: false,
        organizingRegistration: true,
        registrationId: 'organizer-registration',
        registrationMode: 'fcfs',
        registrationStatus: 'CONFIRMED',
      }),
    ).toBe('organizerConfirmed');
  });

  it('fails loudly for a pending first-come-first-served registration without payment', () => {
    expect(() =>
      eventListUserSignUpState({
        hasPendingRegistrationTransaction: false,
        organizingRegistration: false,
        registrationId: 'registration-1',
        registrationMode: 'fcfs',
        registrationStatus: 'PENDING',
      }),
    ).toThrow(
      'Active registration registration-1 is pending in first-come-first-served mode without a pending registration payment',
    );
  });
});

describe('organizeOverviewAccessAllowed', () => {
  it('allows broad organizers and confirmed event organizers', () => {
    expect(
      organizeOverviewAccessAllowed({
        confirmedOrganizerRegistration: false,
        permissions: ['events:organizeAll'],
      }),
    ).toBe(true);
    expect(
      organizeOverviewAccessAllowed({
        confirmedOrganizerRegistration: true,
        permissions: [],
      }),
    ).toBe(true);
  });

  it('denies users without a broad permission or confirmed organizer registration', () => {
    expect(
      organizeOverviewAccessAllowed({
        confirmedOrganizerRegistration: false,
        permissions: [],
      }),
    ).toBe(false);
  });

  it('keeps receipt access separate from registration-management capabilities', () => {
    expect(
      eventOrganizeCapabilities({
        confirmedOrganizerRegistration: false,
        permissions: ['finance:manageReceipts'],
      }),
    ).toEqual({
      canApproveRegistrations: false,
      canCancelRegistrations: false,
      canCheckInManually: false,
      canViewOverview: true,
    });
  });

  it('requires the explicit cancellation permission even for confirmed organizers', () => {
    expect(
      eventOrganizeCapabilities({
        confirmedOrganizerRegistration: true,
        permissions: [],
      }),
    ).toEqual({
      canApproveRegistrations: true,
      canCancelRegistrations: false,
      canCheckInManually: false,
      canViewOverview: true,
    });
    expect(
      eventOrganizeCapabilities({
        confirmedOrganizerRegistration: true,
        permissions: ['events:cancelRegistrations'],
      }).canCancelRegistrations,
    ).toBe(true);
  });

  it('requires both event organizer access and the manual check-in permission', () => {
    const canCheckInManually = (
      confirmedOrganizerRegistration: boolean,
      permissions: readonly Permission[],
    ) =>
      eventOrganizeCapabilities({ confirmedOrganizerRegistration, permissions })
        .canCheckInManually;

    expect(canCheckInManually(true, ['events:checkInManually'])).toBe(true);
    expect(canCheckInManually(true, [])).toBe(false);
    expect(
      canCheckInManually(false, [
        'events:organizeAll',
        'events:checkInManually',
      ]),
    ).toBe(true);
    expect(canCheckInManually(false, ['events:organizeAll'])).toBe(false);
    expect(canCheckInManually(false, ['events:checkInManually'])).toBe(false);
  });
});

describe('eventMoneyAccess', () => {
  const access = (
    confirmedOrganizerRegistration: boolean,
    permissions: readonly Permission[],
  ) => eventMoneyAccess({ confirmedOrganizerRegistration, permissions });

  it('gives a confirmed organizer the budget but not the finance summary', () => {
    expect(access(true, [])).toEqual({
      canViewBudget: true,
      canViewFinanceSummary: false,
    });
  });

  it('gives everyone who may organize all events the budget only', () => {
    expect(access(false, ['events:organizeAll'])).toEqual({
      canViewBudget: true,
      canViewFinanceSummary: false,
    });
  });

  it('keeps receipt managers and transaction viewers out on their own', () => {
    const none = { canViewBudget: false, canViewFinanceSummary: false };
    expect(access(false, ['finance:manageReceipts'])).toEqual(none);
    expect(access(false, ['finance:viewTransactions'])).toEqual(none);
  });

  it('shows both when overview access meets the right to view transactions', () => {
    const both = { canViewBudget: true, canViewFinanceSummary: true };
    expect(
      access(false, ['finance:manageReceipts', 'finance:viewTransactions']),
    ).toEqual(both);
    expect(
      access(false, ['events:organizeAll', 'finance:viewTransactions']),
    ).toEqual(both);
    expect(access(true, ['finance:viewTransactions'])).toEqual(both);
  });

  it('honours wildcard permissions', () => {
    expect(access(false, ['finance:*', 'events:organizeAll'])).toEqual({
      canViewBudget: true,
      canViewFinanceSummary: true,
    });
  });
});

describe('groupEventsByTenantDay', () => {
  it('groups instants by the tenant day instead of the server or viewer timezone', () => {
    const groups = groupEventsByTenantDay(
      [
        { id: 'event-1', start: '2026-01-01T23:30:00.000Z' },
        { id: 'event-2', start: '2026-01-02T22:30:00.000Z' },
      ],
      'Europe/Berlin',
    );

    expect(groups).toEqual([
      {
        day: '2026-01-01T23:00:00.000Z',
        events: [
          { id: 'event-1', start: '2026-01-01T23:30:00.000Z' },
          { id: 'event-2', start: '2026-01-02T22:30:00.000Z' },
        ],
      },
    ]);
  });

  it('returns the tenant midnight instant with daylight-saving offset applied', () => {
    const [group] = groupEventsByTenantDay(
      [{ id: 'event-1', start: '2026-07-10T12:00:00.000Z' }],
      'Europe/Berlin',
    );

    expect(group?.day).toBe('2026-07-09T22:00:00.000Z');
  });

  it('fails loudly when an internal event instant is invalid', () => {
    expect(() =>
      groupEventsByTenantDay([{ start: 'not-an-instant' }], 'Europe/Berlin'),
    ).toThrow('Invalid event start instant: not-an-instant');
  });
});

describe('organizerRegistrationApprovalState', () => {
  it('offers approval for a fresh pending application', () => {
    expect(
      organizerRegistrationApprovalState({
        registrationMode: 'application',
        registrationStatus: 'PENDING',
        transactions: [],
      }),
    ).toEqual({
      manualApprovalAvailable: true,
      paymentPending: false,
      paymentSetupRequired: false,
    });
  });

  it('requires review without offering approval for a pending payment with no Checkout session', () => {
    expect(
      organizerRegistrationApprovalState({
        registrationMode: 'application',
        registrationStatus: 'PENDING',
        transactions: [
          {
            status: 'pending',
            stripeCheckoutSessionId: null,
            type: 'registration',
          },
        ],
      }),
    ).toEqual({
      manualApprovalAvailable: false,
      paymentPending: true,
      paymentSetupRequired: true,
    });
  });

  it('hides approval after the pending transaction has a Checkout session', () => {
    expect(
      organizerRegistrationApprovalState({
        registrationMode: 'application',
        registrationStatus: 'PENDING',
        transactions: [
          {
            status: 'pending',
            stripeCheckoutSessionId: 'cs_test_123',
            type: 'registration',
          },
        ],
      }),
    ).toEqual({
      manualApprovalAvailable: false,
      paymentPending: true,
      paymentSetupRequired: false,
    });
  });

  it('ignores pending transactions unrelated to registration payment', () => {
    expect(
      organizerRegistrationApprovalState({
        registrationMode: 'application',
        registrationStatus: 'PENDING',
        transactions: [
          {
            status: 'pending',
            stripeCheckoutSessionId: null,
            type: 'refund',
          },
        ],
      }),
    ).toEqual({
      manualApprovalAvailable: true,
      paymentPending: false,
      paymentSetupRequired: false,
    });
  });
});

const option = (
  overrides: Partial<EventListSignUpOption> = {},
): EventListSignUpOption => ({
  closeRegistrationTime: new Date('2026-07-14T10:00:00.000Z'),
  confirmedSpots: 0,
  id: 'option',
  openRegistrationTime: new Date('2026-07-01T10:00:00.000Z'),
  organizingRegistration: false,
  price: 0,
  registrationMode: 'fcfs',
  reservedSpots: 0,
  roleIds: [],
  spots: 10,
  ...overrides,
});

const listNow = new Date('2026-07-06T00:00:00.000Z');

describe('eventListSignUpSummary', () => {
  it('returns null summaries without options', () => {
    expect(eventListSignUpSummary(listNow, [])).toEqual({
      organizerSlots: null,
      participantSignUp: null,
    });
  });

  it('summarizes organizer-only events without a participant summary', () => {
    expect(
      eventListSignUpSummary(listNow, [
        option({ confirmedSpots: 1, organizingRegistration: true, spots: 3 }),
      ]),
    ).toEqual({
      organizerSlots: { capacity: 3, filled: 1 },
      participantSignUp: null,
    });
  });

  it('counts a reserved organizer place as occupied without a confirmation', () => {
    const summary = eventListSignUpSummary(listNow, [
      option({ organizingRegistration: true, reservedSpots: 1, spots: 1 }),
    ]);
    expect(summary.organizerSlots).toEqual({ capacity: 1, filled: 1 });
  });

  it('keeps participant and organizer options apart', () => {
    const summary = eventListSignUpSummary(listNow, [
      option({ confirmedSpots: 4, reservedSpots: 1, spots: 10 }),
      option({
        confirmedSpots: 2,
        organizingRegistration: true,
        reservedSpots: 1,
        spots: 5,
      }),
    ]);
    expect(summary.participantSignUp?.windows[0]).toMatchObject({
      exactSpots: { capacity: 10, spotsLeft: 5 },
      fillLevel: 'some',
    });
    expect(summary.organizerSlots).toEqual({ capacity: 5, filled: 3 });
  });

  it('never reports negative spots or overfilled organizer slots', () => {
    const summary = eventListSignUpSummary(listNow, [
      option({ confirmedSpots: 9, reservedSpots: 3, spots: 10 }),
      option({
        confirmedSpots: 9,
        organizingRegistration: true,
        reservedSpots: 3,
        spots: 10,
      }),
    ]);
    expect(summary.participantSignUp?.windows[0]).toMatchObject({
      exactSpots: { capacity: 10, spotsLeft: 0 },
      fillLevel: 'full',
    });
    expect(summary.organizerSlots).toEqual({ capacity: 10, filled: 10 });
  });

  it('combines only concurrently active choices, including the closing millisecond', () => {
    const at = (offset: number) => new Date(listNow.getTime() + offset);
    const options = [
      option({
        closeRegistrationTime: at(20),
        confirmedSpots: 6,
        openRegistrationTime: at(10),
        price: 1500,
        spots: 6,
      }),
      option({
        closeRegistrationTime: at(10),
        openRegistrationTime: at(0),
        price: 500,
        reservedSpots: 1,
        spots: 4,
      }),
      option({
        closeRegistrationTime: at(40),
        openRegistrationTime: at(30),
        price: 700,
        spots: 1,
      }),
    ];
    const member = eventListSignUpSummary(listNow, options).participantSignUp;
    expect(member).toEqual({
      highestPrice: 1500,
      lowestPrice: 500,
      snapshotAt: listNow.toISOString(),
      windows: [
        {
          closesAt: at(9).toISOString(),
          exactSpots: null,
          fillLevel: 'many',
          opensAt: at(0).toISOString(),
        },
        {
          closesAt: at(10).toISOString(),
          exactSpots: null,
          fillLevel: 'some',
          opensAt: at(10).toISOString(),
        },
        {
          closesAt: at(20).toISOString(),
          exactSpots: null,
          fillLevel: 'full',
          opensAt: at(11).toISOString(),
        },
        {
          closesAt: at(40).toISOString(),
          exactSpots: null,
          fillLevel: 'many',
          opensAt: at(30).toISOString(),
        },
      ],
    });
    const organizer = eventListSignUpSummary(listNow, [
      ...options,
      option({ organizingRegistration: true }),
    ]).participantSignUp;
    expect(organizer?.windows.map((window) => window.exactSpots)).toEqual([
      { capacity: 4, spotsLeft: 3 },
      { capacity: 10, spotsLeft: 3 },
      { capacity: 6, spotsLeft: 0 },
      { capacity: 1, spotsLeft: 1 },
    ]);
  });

  it('handles a simultaneous opening and expiry without adding a gap or double counting', () => {
    const summary = eventListSignUpSummary(listNow, [
      option({ closeRegistrationTime: listNow, confirmedSpots: 10 }),
      option({ openRegistrationTime: new Date(listNow.getTime() + 1) }),
    ]);
    expect(
      summary.participantSignUp?.windows.map((window) => window.fillLevel),
    ).toEqual(['full', 'many']);
  });

  it.each([
    [
      'upcoming',
      option({
        openRegistrationTime: new Date('2026-07-07T00:00:00Z'),
        price: 500,
      }),
    ],
    [
      'closed',
      option({
        closeRegistrationTime: new Date('2026-07-05T00:00:00Z'),
        price: 500,
      }),
    ],
    ['full', option({ confirmedSpots: 10, price: 500 })],
  ])(
    'includes an eligible %s choice in the price without changing availability',
    (_state, cheaper) => {
      const summary = eventListSignUpSummary(listNow, [
        cheaper,
        option({ price: 2000 }),
      ]);
      expect(summary.participantSignUp).toMatchObject({
        highestPrice: 2000,
        lowestPrice: 500,
      });
    },
  );

  it('reports full application capacity to members without disclosing counts', () => {
    const summary = eventListSignUpSummary(listNow, [
      option({ confirmedSpots: 10, registrationMode: 'application' }),
    ]);
    expect(summary.participantSignUp?.windows[0]).toMatchObject({
      exactSpots: null,
      fillLevel: 'full',
    });
  });

  describe('fillLevel', () => {
    const fillLevelFor = (confirmedSpots: number) =>
      eventListSignUpSummary(listNow, [option({ confirmedSpots, spots: 10 })])
        .participantSignUp?.windows[0]?.fillLevel;

    it('is many below half full', () => {
      expect(fillLevelFor(0)).toBe('many');
      expect(fillLevelFor(4)).toBe('many');
    });

    it('is some from exactly half up to below 80 percent', () => {
      expect(fillLevelFor(5)).toBe('some');
      expect(fillLevelFor(7)).toBe('some');
    });

    it('is few from exactly 80 percent while a spot is left', () => {
      expect(fillLevelFor(8)).toBe('few');
      expect(fillLevelFor(9)).toBe('few');
    });

    it('reports full when there are no places', () => {
      expect(fillLevelFor(10)).toBe('full');
    });

    it('counts reserved spots as taken', () => {
      expect(
        eventListSignUpSummary(listNow, [
          option({ confirmedSpots: 3, reservedSpots: 2, spots: 10 }),
        ]).participantSignUp?.windows[0]?.fillLevel,
      ).toBe('some');
    });
  });

  describe('exactSpots', () => {
    it('is hidden from viewers without organizer options', () => {
      expect(
        eventListSignUpSummary(listNow, [option({ confirmedSpots: 2 })])
          .participantSignUp?.windows[0]?.exactSpots,
      ).toBeNull();
    });

    it('is sent when the viewer sees an organizer option', () => {
      expect(
        eventListSignUpSummary(listNow, [
          option({ confirmedSpots: 2, reservedSpots: 1, spots: 10 }),
          option({ organizingRegistration: true, spots: 2 }),
        ]).participantSignUp?.windows[0]?.exactSpots,
      ).toEqual({ capacity: 10, spotsLeft: 7 });
    });

    it('is sent for a full event to organizers and keeps availability full', () => {
      expect(
        eventListSignUpSummary(listNow, [
          option({ confirmedSpots: 10, spots: 10 }),
          option({ organizingRegistration: true, spots: 2 }),
        ]).participantSignUp?.windows[0],
      ).toMatchObject({
        exactSpots: { capacity: 10, spotsLeft: 0 },
        fillLevel: 'full',
      });
    });
  });

  it('reports free events as 0 to 0', () => {
    expect(
      eventListSignUpSummary(listNow, [option()]).participantSignUp,
    ).toMatchObject({
      highestPrice: 0,
      lowestPrice: 0,
    });
  });
});

describe('eventListOptionVisible', () => {
  const visible = (
    roleIds: string[],
    viewer: { allowUnrestricted: boolean; bypass?: boolean; roles?: string[] },
  ) =>
    eventListOptionVisible({
      allowUnrestricted: viewer.allowUnrestricted,
      bypass: viewer.bypass ?? false,
      roleIds,
      viewerRoleIds: new Set(viewer.roles),
    });

  it('hides role-restricted options without the role and shows them with it', () => {
    expect(
      visible(['role-a'], { allowUnrestricted: true, roles: ['role-b'] }),
    ).toBe(false);
    expect(
      visible(['role-a'], { allowUnrestricted: true, roles: ['role-a'] }),
    ).toBe(true);
  });

  it('hides unrestricted options from anonymous viewers without a default role', () => {
    expect(visible([], { allowUnrestricted: false })).toBe(false);
    expect(visible([], { allowUnrestricted: true })).toBe(true);
  });

  it('shows every option to an editor of a draft event', () => {
    const bypass = eventRegistrationOptionsBypassEligibility({
      canEdit: true,
      canInspectAllTenantEvents: false,
      canReview: false,
      canSeeDrafts: false,
      status: 'DRAFT',
    });
    expect(bypass).toBe(true);
    expect(visible(['role-a'], { allowUnrestricted: true, bypass })).toBe(true);
  });
});
