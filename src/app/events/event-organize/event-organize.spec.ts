import '@angular/compiler';
import { Clipboard } from '@angular/cdk/clipboard';
import { OverlayContainer } from '@angular/cdk/overlay';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DEFAULT_CURRENCY_CODE,
  ErrorHandler,
  getDebugNode,
} from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  MAT_DIALOG_DEFAULT_OPTIONS,
  MatDialog,
  MatDialogRef,
} from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { createTestRpcQueryOptions } from '@app/testing/rpc-query-test-options';
import {
  createRpcQueryFilter,
  createRpcQueryKey,
} from '@heddendorp/effect-angular-query';
import {
  RpcBadRequestError,
  RpcForbiddenError,
  RpcInternalServerError,
  RpcUnauthorizedError,
} from '@shared/errors/rpc-errors';
import { ClientTenantConfig } from '@shared/rpc-contracts/app-rpcs/config.rpcs';
import {
  EventRegistrationConflictError,
  EventRegistrationInternalError,
  EventRegistrationNotFoundError,
} from '@shared/rpc-contracts/app-rpcs/events.errors';
import {
  FinanceResourceNotFoundError,
  ReceiptMediaBadRequestError,
  ReceiptMediaInternalError,
  ReceiptMediaServiceUnavailableError,
} from '@shared/rpc-contracts/app-rpcs/finance.errors';
import {
  onlineManager,
  provideTanStackQuery,
  QueryClient,
  QueryObserver,
} from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigService } from '../../core/config.service';
import { APP_RPC_CLIENT, AppRpc } from '../../core/effect-rpc-angular-client';
import { NotificationService } from '../../core/notification.service';
import { TENANT_DATE_PIPE_TIMEZONE } from '../../core/tenant-date.pipe';
import { ReceiptFormFieldsComponent } from '../../finance/shared/receipt-form/receipt-form-fields.component';
import {
  buildEventOrganizeEmailLists,
  computeEventOrganizeStats,
  EventOrganize,
  groupEventOrganizeRegistrationOptions,
  invalidateEventOrganizeStateQueries,
  manualCheckInSuccessMessage,
  organizerManualCheckInAction,
  organizerRegistrationActionDisabled,
  organizerRegistrationApprovalDisabled,
  organizerRegistrationApprovalLabel,
  organizerRegistrationCancellationActionLabel,
  receiptSubmissionActionDisabled,
} from './event-organize';
import {
  ReceiptSubmitDialogComponent,
  ReceiptSubmitDialogResult,
  ReceiptSubmitFormValue,
} from './receipt-submit-dialog.component';

const noAttendeePhoneNumbers = {
  attendeePhoneNumbers: {
    queryKey: () => ['attendee-phone-numbers'],
    queryOptions: () => ({
      queryFn: () => Promise.resolve([]),
      queryKey: ['attendee-phone-numbers'],
    }),
  },
};

describe('event organizer error notifications', () => {
  const approveRegistration = vi.fn();
  const cancelRegistration = vi.fn();
  const createUpload = vi.fn();
  const dialogOpen = vi.fn();
  const finalizeUpload = vi.fn();
  const showError = vi.fn();
  const showSuccess = vi.fn();
  const submitReceipt = vi.fn();
  let queryClient: QueryClient;

  const inactiveQuery = (name: string) => ({
    queryKey: () => [name],
    queryOptions: () => ({ enabled: false, queryKey: [name] }),
  });
  beforeEach(async () => {
    approveRegistration.mockReset();
    cancelRegistration.mockReset();
    createUpload.mockReset().mockResolvedValue({
      fields: {},
      uploadId: 'upload-1',
      url: 'https://synthetic-upload.invalid',
    });
    dialogOpen.mockReset().mockReturnValue({ afterClosed: () => of(true) });
    finalizeUpload.mockReset().mockResolvedValue({ uploadId: 'upload-1' });
    showError.mockReset();
    showSuccess.mockReset();
    submitReceipt.mockReset();
    queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { gcTime: 0, retry: false },
      },
    });
    vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue();
    TestBed.overrideComponent(EventOrganize, {
      set: {
        template: `
          <button type="button" (click)="cancelRegistration({
            checkedIn: false, firstName: 'Alex', lastName: 'Able',
            paymentPending: false, registrationId: 'registration-1', status: 'CONFIRMED',
            userId: 'attendee-1'
          })">Cancel registration</button>
          <button type="button" (click)="approveRegistration({
            manualApprovalAvailable: true, paymentSetupRequired: false,
            registrationId: 'registration-1'
          })">Approve application</button>
          <button type="button" (click)="checkInRegistration({
            firstName: 'Alex', lastName: 'Able', registrationId: 'registration-1', userId: 'attendee-1'
          }, 'attendee')">Check in registration</button>
          <button type="button" (click)="checkInRegistration({
            firstName: 'Alex', lastName: 'Able', registrationId: 'registration-1', userId: 'attendee-1'
          }, 'guests')">Check in guests registration</button>
          @if (manualCheckInAction({ checkedIn: false, remainingGuestCount: 0, status: 'CONFIRMED', userId: 'attendee-1' }, { canCheckInManually: true }) === 'checkIn') {
            <span>Check-in available for attendee-1</span>
          }
          @if (manualCheckInAction({ checkedIn: true, remainingGuestCount: 2, status: 'CONFIRMED', userId: 'attendee-2' }, { canCheckInManually: true }) === 'checkInGuests') {
            <span>Guest check-in available for attendee-2</span>
          }
          @if (manualCheckInAction({ checkedIn: false, remainingGuestCount: 0, status: 'CONFIRMED', userId: 'self-1' }, { canCheckInManually: true }) !== null) {
            <span>Check-in available for self-1</span>
          }
        `,
      },
    });
    await TestBed.configureTestingModule({
      imports: [EventOrganize],
      providers: [
        { provide: TENANT_DATE_PIPE_TIMEZONE, useValue: 'Europe/Berlin' },
        provideTanStackQuery(queryClient),
        {
          provide: ConfigService,
          useValue: {
            tenant: {
              receiptSettings: {
                allowOther: false,
                receiptCountries: ['DE', 'NL'],
              },
            },
            updateTitle: vi.fn(),
          },
        },
        {
          provide: MatDialog,
          useValue: { open: dialogOpen },
        },
        { provide: NotificationService, useValue: { showError, showSuccess } },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            eventContacts: noAttendeePhoneNumbers,
            events: {
              approveRegistration: {
                mutationOptions: () => ({ mutationFn: approveRegistration }),
              },
              cancelEventRegistration: {
                mutationOptions: () => ({ mutationFn: cancelRegistration }),
              },
              canOrganize: inactiveQuery('organizer-access'),
              findOne: {
                queryKey: () => ['event-details'],
                queryOptions: () => ({
                  enabled: false,
                  initialData: { title: 'Synthetic event' },
                  queryKey: ['event-details'],
                }),
              },
              getOrganizeOverview: inactiveQuery('organizer-overview'),
              getRegistrationAnswers: inactiveQuery('registration-answers'),
              getRegistrationStatus: inactiveQuery('registration-status'),
            },
            finance: {
              receiptMedia: {
                createUpload: {
                  mutationOptions: () => ({ mutationFn: createUpload }),
                },
                finalizeUpload: {
                  mutationOptions: () => ({ mutationFn: finalizeUpload }),
                },
              },
              receipts: {
                byEvent: {
                  queryKey: () => ['event-receipts'],
                  queryOptions: () => ({
                    enabled: false,
                    initialData: [],
                    queryKey: ['event-receipts'],
                  }),
                },
                submit: {
                  mutationOptions: () => ({ mutationFn: submitReceipt }),
                },
              },
            },
            users: {
              canUseScanner: inactiveQuery('scanner-access'),
              events: inactiveQuery('user-events'),
              maybeSelf: inactiveQuery('self'),
            },
          },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    queryClient.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mockManualCheckInClose = (
    result?: { alreadyCheckedIn: boolean; checkedInGuestCount: number },
    unconfirmed = false,
  ) => {
    dialogOpen.mockReturnValue({
      beforeClosed: () => of(result),
      componentInstance: { checkInUnconfirmed: () => unconfirmed },
    });
  };

  it('opens the manual check-in dialog and confirms a completed check-in', async () => {
    mockManualCheckInClose({ alreadyCheckedIn: false, checkedInGuestCount: 0 });
    clickAction('Check in registration');

    await vi.waitFor(() => {
      expect(showSuccess).toHaveBeenCalledExactlyOnceWith(
        'Alex Able is checked in',
      );
    });
    expect(dialogOpen).toHaveBeenCalledOnce();
    expect(dialogOpen.mock.calls[0]?.[1]).toMatchObject({
      data: {
        attendeeName: 'Alex Able',
        mode: 'attendee',
        registrationId: 'registration-1',
        userId: 'attendee-1',
      },
    });
    expect(queryClient.invalidateQueries).toHaveBeenCalledExactlyOnceWith(
      { exact: true, queryKey: ['organizer-overview'] },
      { throwOnError: true },
    );
    expect(showError).not.toHaveBeenCalled();
  });

  it.each([
    { count: 1, message: '1 guest of Alex Able is checked in' },
    { count: 3, message: '3 guests of Alex Able are checked in' },
  ])(
    'opens the guest check-in and reports $count guests',
    async ({ count, message }) => {
      mockManualCheckInClose({
        alreadyCheckedIn: true,
        checkedInGuestCount: count,
      });
      clickAction('Check in guests registration');

      await vi.waitFor(() => {
        expect(showSuccess).toHaveBeenCalledExactlyOnceWith(message);
      });
      expect(dialogOpen.mock.calls[0]?.[1]).toMatchObject({
        data: {
          attendeeName: 'Alex Able',
          mode: 'guests',
          registrationId: 'registration-1',
          userId: 'attendee-1',
        },
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledExactlyOnceWith(
        { exact: true, queryKey: ['organizer-overview'] },
        { throwOnError: true },
      );
      expect(showError).not.toHaveBeenCalled();
    },
  );

  it('reports a refresh failure after a completed manual check-in', async () => {
    mockManualCheckInClose({ alreadyCheckedIn: false, checkedInGuestCount: 0 });
    vi.mocked(queryClient.invalidateQueries).mockRejectedValue(
      new Error('Private refresh detail'),
    );
    clickAction('Check in registration');

    await vi.waitFor(() => {
      expect(showError).toHaveBeenCalledExactlyOnceWith(
        'The page could not be updated. Load the page again to check the current sign-up details.',
      );
    });
    expect(showSuccess).toHaveBeenCalledExactlyOnceWith(
      'Alex Able is checked in',
    );
  });

  it('reports an already checked-in ticket', async () => {
    mockManualCheckInClose({ alreadyCheckedIn: true, checkedInGuestCount: 0 });
    clickAction('Check in registration');

    await vi.waitFor(() => {
      expect(showSuccess).toHaveBeenCalledExactlyOnceWith(
        'Alex Able was already checked in',
      );
    });
  });

  it('shows nothing when the manual check-in dialog is cancelled', async () => {
    mockManualCheckInClose(undefined);
    clickAction('Check in registration');

    await vi.waitFor(() => {
      expect(dialogOpen).toHaveBeenCalledOnce();
    });
    expect(showSuccess).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
    expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
  });

  it('reads back only the event overview after an unconfirmed dismissal', async () => {
    mockManualCheckInClose(undefined, true);
    clickAction('Check in registration');

    await vi.waitFor(() => {
      expect(queryClient.invalidateQueries).toHaveBeenCalledExactlyOnceWith(
        { exact: true, queryKey: ['organizer-overview'] },
        { throwOnError: true },
      );
    });
    expect(showSuccess).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
  });

  it('offers manual check-in from the option capability and the current user', async () => {
    const rpc = TestBed.inject(APP_RPC_CLIENT);
    const users = rpc.users;
    const resolving = (name: string, data: unknown) => ({
      queryKey: () => [name],
      queryOptions: () => ({
        queryFn: () => Promise.resolve(data),
        queryKey: [name],
      }),
    });
    Object.assign(users, {
      maybeSelf: resolving('self', { id: 'self-1' }),
    });
    const fixture = TestBed.createComponent(EventOrganize);
    fixture.componentRef.setInput('eventId', 'event-1');
    await vi.waitFor(() => {
      fixture.detectChanges();
      const text = fixture.nativeElement.textContent ?? '';
      expect(text).toContain('Check-in available for attendee-1');
      expect(text).toContain('Guest check-in available for attendee-2');
    });
    expect(fixture.nativeElement.textContent).not.toContain(
      'Check-in available for self-1',
    );
  });

  const clickAction = (label: string) => {
    const fixture = TestBed.createComponent(EventOrganize);
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const button = [...root.querySelectorAll('button')].find(
      (candidate) => candidate.textContent?.trim() === label,
    );
    expect(button).toBeDefined();
    button?.click();
  };

  for (const action of [
    {
      conflict: 'Checked-in registrations cannot be cancelled',
      fallback:
        'The cancellation outcome could not be confirmed. Load the page again to check the current sign-up status before trying again.',
      label: 'Cancel registration',
      mutation: cancelRegistration,
    },
    {
      conflict: 'Registration option has no available spots',
      fallback:
        'The approval result could not be confirmed. Check the current sign-up status before trying again.',
      label: 'Approve application',
      mutation: approveRegistration,
    },
  ]) {
    it.each([
      {
        error: new EventRegistrationConflictError({ message: action.conflict }),
        expectedMessage: action.conflict,
        name: 'registration conflict',
      },
      {
        error: new EventRegistrationNotFoundError({
          message: 'Registration not found',
        }),
        expectedMessage: 'Registration not found',
        name: 'missing registration',
      },
      {
        error: new EventRegistrationInternalError({
          message: 'Private database detail',
        }),
        expectedMessage: action.fallback,
        name: 'internal failure',
      },
      {
        error: new RpcForbiddenError({ message: 'Private permission detail' }),
        expectedMessage: action.fallback,
        name: 'forbidden request',
      },
      {
        error: new RpcUnauthorizedError({ message: 'Private session detail' }),
        expectedMessage: action.fallback,
        name: 'unauthenticated request',
      },
      {
        error: new Error('Private transport detail'),
        expectedMessage: action.fallback,
        name: 'untyped failure',
      },
      {
        error: {
          _tag: 'EventRegistrationConflictError',
          message: { detail: 'Private malformed error detail' },
        },
        expectedMessage: action.fallback,
        name: 'malformed domain failure',
      },
    ])(
      `${action.label} shows safe feedback for $name`,
      async ({ error, expectedMessage }) => {
        action.mutation.mockRejectedValue(error);
        clickAction(action.label);

        await vi.waitFor(() => {
          expect(showError).toHaveBeenCalledExactlyOnceWith(expectedMessage);
        });
        expect(action.mutation).toHaveBeenCalledOnce();
        expect(showSuccess).not.toHaveBeenCalled();
      },
    );
  }
});

describe('organizerManualCheckInAction', () => {
  const eligible = {
    canCheckInManually: true,
    checkedIn: false,
    remainingGuestCount: 0,
    selfUserId: 'organizer-1',
    status: 'CONFIRMED',
    userId: 'attendee-1',
  } as const;

  it.each([
    {
      expected: 'checkIn',
      name: 'confirmed attendee who has not arrived',
      overrides: {},
    },
    {
      expected: 'checkIn',
      name: 'confirmed attendee with guests who has not arrived',
      overrides: { remainingGuestCount: 2 },
    },
    {
      expected: null,
      name: 'no manual check-in capability',
      overrides: { canCheckInManually: false },
    },
    {
      expected: null,
      name: 'pending sign-up',
      overrides: { status: 'PENDING' },
    },
    {
      expected: null,
      name: 'waitlist sign-up',
      overrides: { status: 'WAITLIST' },
    },
    {
      expected: null,
      name: 'own ticket',
      overrides: { userId: 'organizer-1' },
    },
    {
      expected: null,
      name: 'unknown current user',
      overrides: { selfUserId: null },
    },
    {
      expected: 'viewCheckInHistory',
      name: 'checked in without remaining guests',
      overrides: { checkedIn: true, remainingGuestCount: 0 },
    },
    {
      expected: 'checkInGuests',
      name: 'checked in with remaining guests',
      overrides: { checkedIn: true, remainingGuestCount: 1 },
    },
    {
      expected: null,
      name: 'checked in with remaining guests but no capability',
      overrides: {
        canCheckInManually: false,
        checkedIn: true,
        remainingGuestCount: 1,
      },
    },
    {
      expected: null,
      name: 'checked in with remaining guests on own ticket',
      overrides: {
        checkedIn: true,
        remainingGuestCount: 1,
        userId: 'organizer-1',
      },
    },
  ] as const)('is $expected for $name', ({ expected, overrides }) => {
    expect(organizerManualCheckInAction({ ...eligible, ...overrides })).toBe(
      expected,
    );
  });
});

describe('manualCheckInSuccessMessage', () => {
  it.each([
    {
      expected: 'Alex Able is checked in',
      result: { alreadyCheckedIn: false, checkedInGuestCount: 0 },
    },
    {
      expected: 'Alex Able was already checked in',
      result: { alreadyCheckedIn: true, checkedInGuestCount: 0 },
    },
    {
      expected: 'Alex Able and 1 guest are checked in',
      result: { alreadyCheckedIn: false, checkedInGuestCount: 1 },
    },
    {
      expected: 'Alex Able and 2 guests are checked in',
      result: { alreadyCheckedIn: false, checkedInGuestCount: 2 },
    },
    {
      expected: '1 guest of Alex Able is checked in',
      result: { alreadyCheckedIn: true, checkedInGuestCount: 1 },
    },
    {
      expected: '2 guests of Alex Able are checked in',
      result: { alreadyCheckedIn: true, checkedInGuestCount: 2 },
    },
  ] as const)('says "$expected"', ({ expected, result }) => {
    expect(
      manualCheckInSuccessMessage({
        attendeeName: 'Alex Able',
        result,
      }),
    ).toBe(expected);
  });
});

describe('computeEventOrganizeStats', () => {
  it('uses the server-provided unfiltered aggregates for organizer statistics', () => {
    expect(
      computeEventOrganizeStats({
        capacity: 18,
        checkedIn: 5,
        registered: 9,
      }),
    ).toEqual({
      capacity: 18,
      capacityPercentage: 0.5,
      checkedIn: 5,
      registered: 9,
    });
  });

  it('keeps empty organizer stats stable before the overview query resolves', () => {
    expect(computeEventOrganizeStats()).toEqual({
      capacity: 0,
      capacityPercentage: 0,
      checkedIn: 0,
      registered: 0,
    });
  });
});

describe('organizerRegistrationCancellationActionLabel', () => {
  it.each([
    ['PENDING', false, 'Withdraw application'],
    ['PENDING', true, 'Cancel sign-up'],
    ['CONFIRMED', false, 'Cancel ticket'],
  ] as const)(
    'labels %s registrations explicitly',
    (status, paymentPending, label) => {
      expect(
        organizerRegistrationCancellationActionLabel({
          paymentPending,
          status,
        }),
      ).toBe(label);
    },
  );
});

describe('invalidateEventOrganizeStateQueries', () => {
  it('invalidates every exact self-facing cache after an organizer action', async () => {
    const queryClient = new QueryClient();
    const queryKeys = {
      eventDetails: ['events', 'findOne', 'event-1'],
      organizerAccess: ['events', 'canOrganize', 'event-1'],
      organizerOverview: ['events', 'getOrganizeOverview', 'event-1'],
      registrationAnswers: ['events', 'getRegistrationAnswers', 'event-1'],
      registrationStatus: ['events', 'getRegistrationStatus', 'event-1'],
      scannerAccess: ['users', 'canUseScanner'],
      userEvents: ['users', 'events'],
    } as const;
    const exactQueryKeys = Object.values(queryKeys);
    const nestedOverviewKey = [...queryKeys.organizerOverview, 'nested'];

    for (const queryKey of [...exactQueryKeys, nestedOverviewKey]) {
      queryClient.setQueryData(queryKey, 'stale');
    }

    await invalidateEventOrganizeStateQueries(queryClient, queryKeys);

    for (const queryKey of exactQueryKeys) {
      expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
    }
    expect(queryClient.getQueryState(nestedOverviewKey)?.isInvalidated).toBe(
      false,
    );
  });
});

describe('groupEventOrganizeRegistrationOptions', () => {
  it('separates the organizer/helper team from participant registrations without changing option order', () => {
    const organizerOption = {
      id: 'organizer-option',
      organizingRegistration: true,
    };
    const participantOptionA = {
      id: 'participant-option-a',
      organizingRegistration: false,
    };
    const participantOptionB = {
      id: 'participant-option-b',
      organizingRegistration: false,
    };

    const groups = groupEventOrganizeRegistrationOptions([
      participantOptionA,
      organizerOption,
      participantOptionB,
    ]);

    expect(groups).toEqual([
      {
        emptyMessage: 'No organizer/helper sign-ups yet.',
        id: 'organizer-helper-team',
        options: [organizerOption],
        title: 'Organizer/helper team',
      },
      {
        emptyMessage: 'No attendee sign-ups yet.',
        id: 'participant-registrations',
        options: [participantOptionA, participantOptionB],
        title: 'Attendee sign-ups',
      },
    ]);
  });
});

describe('organizerRegistrationActionDisabled', () => {
  it('blocks organizer participant mutations for checked-in rows or in-flight writes', () => {
    expect(
      organizerRegistrationActionDisabled({
        checkedIn: true,
        mutationPending: false,
      }),
    ).toBe(true);
    expect(
      organizerRegistrationActionDisabled({
        checkedIn: false,
        mutationPending: true,
      }),
    ).toBe(true);
    expect(
      organizerRegistrationActionDisabled({
        checkedIn: false,
        mutationPending: false,
      }),
    ).toBe(false);
  });
});

describe('organizerRegistrationApprovalDisabled', () => {
  it('blocks approval unless the row is an available manual application and no write is pending', () => {
    expect(
      organizerRegistrationApprovalDisabled({
        manualApprovalAvailable: false,
        mutationPending: false,
        paymentSetupRequired: false,
      }),
    ).toBe(true);
    expect(
      organizerRegistrationApprovalDisabled({
        manualApprovalAvailable: true,
        mutationPending: true,
        paymentSetupRequired: false,
      }),
    ).toBe(true);
    expect(
      organizerRegistrationApprovalDisabled({
        manualApprovalAvailable: true,
        mutationPending: false,
        paymentSetupRequired: false,
      }),
    ).toBe(false);
  });
  it('blocks another approval request even when a stale view still grants approval access', () => {
    expect(
      organizerRegistrationApprovalDisabled({
        manualApprovalAvailable: true,
        mutationPending: false,
        paymentSetupRequired: true,
      }),
    ).toBe(true);
  });
});

describe('organizerRegistrationApprovalLabel', () => {
  it('labels fresh approval and its pending state', () => {
    expect(organizerRegistrationApprovalLabel({ approvalPending: false })).toBe(
      'Approve application',
    );
    expect(organizerRegistrationApprovalLabel({ approvalPending: true })).toBe(
      'Approving…',
    );
  });
});

describe('receiptSubmissionActionDisabled', () => {
  it('blocks receipt submission while unavailable, uploading, or submitting', () => {
    expect(
      receiptSubmissionActionDisabled({
        submissionUnavailable: true,
        submitPending: false,
        uploadPending: false,
      }),
    ).toBe(true);
    expect(
      receiptSubmissionActionDisabled({
        submissionUnavailable: false,
        submitPending: false,
        uploadPending: true,
      }),
    ).toBe(true);
    expect(
      receiptSubmissionActionDisabled({
        submissionUnavailable: false,
        submitPending: true,
        uploadPending: false,
      }),
    ).toBe(true);
    expect(
      receiptSubmissionActionDisabled({
        submissionUnavailable: false,
        submitPending: false,
        uploadPending: false,
      }),
    ).toBe(false);
  });
});

type OrganizerCancellationOptions = ReturnType<
  OrganizerClient['events']['cancelEventRegistration']['mutationOptions']
>;

type OrganizerCancellationState = Pick<
  Parameters<NonNullable<OrganizerCancellationOptions['mutationFn']>>[0],
  'expectedPaymentPending' | 'expectedStatus'
>;

type OrganizerClient = ReturnType<typeof AppRpc.injectClient>;
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-organizer-cancellation-test',
  template: '',
})
class OrganizerCancellationTestComponent extends EventOrganize {
  cancelForTest(state?: OrganizerCancellationState) {
    const expectedPaymentPending = state?.expectedPaymentPending ?? false;
    const expectedStatus = state?.expectedStatus ?? 'CONFIRMED';
    return this.cancelRegistration({
      checkedIn: false,
      firstName: 'Alex',
      lastName: 'Attendee',
      paymentPending: expectedPaymentPending,
      registrationId: 'registration-1',
      status: expectedStatus,
      userId: 'attendee-1',
    });
  }
}

const cancelOrganizerRegistration =
  vi.fn<NonNullable<OrganizerCancellationOptions['mutationFn']>>();
const showCancellationError = vi.fn<(message: string) => void>();
const showCancellationSuccess = vi.fn<(message: string) => void>();
const cancellationOptions = (): OrganizerCancellationOptions => ({
  mutationFn: cancelOrganizerRegistration,
  mutationKey: ['organizer-cancel'],
});

const cancellationFallback =
  'The cancellation outcome could not be confirmed. Load the page again to check the current sign-up status before trying again.';

describe('organizer cancellation outcome feedback', () => {
  let queryClient: QueryClient;

  beforeEach(async () => {
    cancelOrganizerRegistration.mockReset();
    showCancellationError.mockReset();
    showCancellationSuccess.mockReset();
    queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { gcTime: Infinity, retry: false },
      },
    });
    vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue();
    await TestBed.configureTestingModule({
      imports: [OrganizerCancellationTestComponent],
      providers: [
        { provide: TENANT_DATE_PIPE_TIMEZONE, useValue: 'Europe/Berlin' },
        provideTanStackQuery(queryClient),
        { provide: ConfigService, useValue: { updateTitle: vi.fn() } },
        {
          provide: MatDialog,
          useValue: { open: () => ({ afterClosed: () => of(true) }) },
        },
        {
          provide: NotificationService,
          useValue: {
            showError: showCancellationError,
            showSuccess: showCancellationSuccess,
          },
        },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            eventContacts: noAttendeePhoneNumbers,
            events: {
              approveRegistration: {
                mutationOptions: () => ({ mutationKey: ['approve'] }),
              },
              cancelEventRegistration: { mutationOptions: cancellationOptions },
              canOrganize: { queryKey: () => ['organizer-access'] },
              findOne: {
                queryKey: () => ['event'],
                queryOptions: () => ({ enabled: false, queryKey: ['event'] }),
              },
              getOrganizeOverview: {
                queryKey: () => ['organizer-overview'],
                queryOptions: () => ({
                  enabled: false,
                  queryKey: ['organizer-overview'],
                }),
              },
              getRegistrationAnswers: {
                queryKey: () => ['registration-answers'],
                queryOptions: () => ({
                  enabled: false,
                  initialData: { questions: [], registrations: [] },
                  queryKey: ['registration-answers'],
                }),
              },
              getRegistrationStatus: {
                queryKey: () => ['registration-status'],
              },
              transferEventRegistration: {
                mutationOptions: () => ({ mutationKey: ['transfer'] }),
              },
            },
            finance: {
              receiptMedia: {
                createUpload: {
                  mutationOptions: () => ({ mutationKey: ['receipt-upload'] }),
                },
                finalizeUpload: {
                  mutationOptions: () => ({
                    mutationKey: ['receipt-finalize'],
                  }),
                },
              },
              receipts: {
                byEvent: {
                  queryOptions: () => ({
                    enabled: false,
                    queryKey: ['receipts'],
                  }),
                },
                submit: {
                  mutationOptions: () => ({ mutationKey: ['receipt-submit'] }),
                },
              },
            },
            users: {
              canUseScanner: { queryKey: () => ['scanner-access'] },
              events: { queryKey: () => ['user-events'] },
              maybeSelf: {
                queryKey: () => ['self'],
                queryOptions: () => ({ enabled: false, queryKey: ['self'] }),
              },
            },
          },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    queryClient.clear();
    TestBed.resetTestingModule();
  });

  it.each([
    {
      expectedPaymentPending: false,
      expectedStatus: 'WAITLIST',
      message: 'Waitlist place removed',
    },
    {
      expectedPaymentPending: false,
      expectedStatus: 'PENDING',
      message: 'Application withdrawn',
    },
    {
      expectedPaymentPending: true,
      expectedStatus: 'PENDING',
      message: 'Sign-up cancelled',
    },
    {
      expectedPaymentPending: false,
      expectedStatus: 'CONFIRMED',
      message: 'Ticket cancelled',
    },
  ] satisfies (OrganizerCancellationState & { message: string })[])(
    'reports the confirmed outcome for $expectedStatus with payment pending $expectedPaymentPending',
    async ({ expectedPaymentPending, expectedStatus, message }) => {
      cancelOrganizerRegistration.mockResolvedValue(undefined);
      const fixture = TestBed.createComponent(
        OrganizerCancellationTestComponent,
      );
      fixture.componentRef.setInput('eventId', 'event-1');
      fixture.detectChanges();
      await fixture.componentInstance.cancelForTest({
        expectedPaymentPending,
        expectedStatus,
      });
      await vi.waitFor(() =>
        expect(showCancellationSuccess).toHaveBeenCalledExactlyOnceWith(
          message,
        ),
      );
      expect(cancelOrganizerRegistration).toHaveBeenCalledExactlyOnceWith(
        {
          eventId: 'event-1',
          expectedPaymentPending,
          expectedStatus,
          expectedUserId: 'attendee-1',
          registrationId: 'registration-1',
        },
        expect.anything(),
      );
      expect(showCancellationError).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      expectedPaymentPending: false,
      expectedStatus: 'WAITLIST',
      message: 'Waitlist place removed',
    },
    {
      expectedPaymentPending: false,
      expectedStatus: 'PENDING',
      message: 'Application withdrawn',
    },
    {
      expectedPaymentPending: true,
      expectedStatus: 'PENDING',
      message: 'Sign-up cancelled',
    },
    {
      expectedPaymentPending: false,
      expectedStatus: 'CONFIRMED',
      message: 'Ticket cancelled',
    },
  ] satisfies (OrganizerCancellationState & { message: string })[])(
    'preserves the confirmed $expectedStatus outcome when refreshing the organizer view fails',
    async ({ expectedPaymentPending, expectedStatus, message }) => {
      cancelOrganizerRegistration.mockResolvedValue(undefined);
      vi.mocked(queryClient.invalidateQueries).mockRejectedValue(
        new Error('Private organizer readback diagnostic'),
      );
      const fixture = TestBed.createComponent(
        OrganizerCancellationTestComponent,
      );
      fixture.componentRef.setInput('eventId', 'event-1');
      fixture.detectChanges();
      await fixture.componentInstance.cancelForTest({
        expectedPaymentPending,
        expectedStatus,
      });
      await vi.waitFor(() => {
        expect(showCancellationError).toHaveBeenCalledExactlyOnceWith(
          `${message}. The page could not be updated. Load the page again to check the current sign-up details.`,
        );
      });
      expect(cancelOrganizerRegistration).toHaveBeenCalledOnce();
      expect(showCancellationSuccess).not.toHaveBeenCalled();
      expect(
        queryClient
          .getMutationCache()
          .getAll()
          .find(
            (mutation) =>
              mutation.options.mutationKey?.[0] === 'organizer-cancel',
          )?.state.status,
      ).toBe('success');
    },
  );

  it.each([
    {
      commits: true,
      error: new Error('Connection closed before the response arrived'),
      expected: cancellationFallback,
      name: 'a response lost after cancellation commits',
    },
    {
      commits: false,
      error: new EventRegistrationConflictError({
        message: 'The sign-up changed. Reload before cancelling.',
      }),
      expected: 'The sign-up changed. Reload before cancelling.',
      name: 'an expected conflict',
    },
    {
      commits: false,
      error: new EventRegistrationNotFoundError({
        message: 'The sign-up could not be found.',
      }),
      expected: 'The sign-up could not be found.',
      name: 'an expected missing sign-up',
    },
  ])(
    'reports $name without replaying the cancellation',
    async ({ commits, error, expected }) => {
      let serverCancelled = false;
      cancelOrganizerRegistration.mockImplementation(async () => {
        serverCancelled = commits;
        throw error;
      });
      const fixture = TestBed.createComponent(
        OrganizerCancellationTestComponent,
      );
      fixture.componentRef.setInput('eventId', 'event-1');
      fixture.detectChanges();
      await fixture.componentInstance.cancelForTest();
      await vi.waitFor(() =>
        expect(showCancellationError).toHaveBeenCalledWith(expected),
      );
      expect(serverCancelled).toBe(commits);
      expect(cancelOrganizerRegistration).toHaveBeenCalledOnce();
      expect(showCancellationSuccess).not.toHaveBeenCalled();
    },
  );
});

describe('EventOrganize receipt submission outcomes', () => {
  type Client = ReturnType<typeof AppRpc.injectClient>;
  type EventOptions = ReturnType<Client['events']['findOne']['queryOptions']>;
  type OverviewOptions = ReturnType<
    Client['events']['getOrganizeOverview']['queryOptions']
  >;
  type ByEventOptions = ReturnType<
    Client['finance']['receipts']['byEvent']['queryOptions']
  >;
  type MyOptions = ReturnType<
    Client['finance']['receipts']['my']['queryOptions']
  >;
  type ApprovalOptions = ReturnType<
    Client['finance']['receipts']['pendingApprovalGrouped']['queryOptions']
  >;
  type SubmitOptions = ReturnType<
    Client['finance']['receipts']['submit']['mutationOptions']
  >;
  type UploadOptions = ReturnType<
    Client['finance']['receiptMedia']['createUpload']['mutationOptions']
  >;
  type FinalizeOptions = ReturnType<
    Client['finance']['receiptMedia']['finalizeUpload']['mutationOptions']
  >;
  type ByEventQuery = Extract<
    NonNullable<ByEventOptions['queryFn']>,
    (...args: never[]) => unknown
  >;
  type MyQuery = Extract<
    NonNullable<MyOptions['queryFn']>,
    (...args: never[]) => unknown
  >;
  type ApprovalQuery = Extract<
    NonNullable<ApprovalOptions['queryFn']>,
    (...args: never[]) => unknown
  >;
  type EventRecord = Awaited<ReturnType<Client['events']['findOne']['call']>>;
  type SubmitInput = Parameters<NonNullable<SubmitOptions['mutationFn']>>[0];
  const eventRecord: EventRecord = {
    addOns: [],
    announcementRoleCount: 1,
    announcementRoleIds: ['role-attendee'],
    creatorId: 'creator-1',
    description: '<p>Receipt workshop</p>',
    end: '2030-01-02T12:00:00.000Z',
    hasRegistrationOptions: false,
    icon: { iconColor: 2, iconName: 'calendar:fas' },
    id: 'event-1',
    linkPreview: null,
    location: null,
    registrationOptions: [],
    registrationOptionsHiddenByEligibility: false,
    reviewer: null,
    start: '2030-01-02T10:00:00.000Z',
    status: 'APPROVED',
    statusComment: null,
    title: 'Receipt workshop',
    userIsCreator: true,
  };
  const receiptFile = new File(['receipt'], 'receipt.pdf', {
    type: 'application/pdf',
  });
  const enteredName = ' Custom receipt ';
  const entered: ReceiptSubmitFormValue = {
    alcoholAmount: 1.23,
    depositAmount: 2.34,
    hasAlcohol: true,
    hasDeposit: true,
    purchaseCountry: 'DE',
    receiptDate: '2026-05-20',
    taxAmount: 3.45,
    totalAmount: 12.34,
  };
  const payload = {
    attachment: { fileName: 'Custom receipt', uploadId: 'upload-1' },
    eventId: 'event-1',
    fields: {
      alcoholAmount: 123,
      depositAmount: 234,
      hasAlcohol: true,
      hasDeposit: true,
      purchaseCountry: 'DE',
      receiptDate: entered.receiptDate,
      taxAmount: 345,
      totalAmount: 1234,
    },
  } satisfies SubmitInput;
  const unknownMessage =
    'The receipt submission outcome could not be confirmed. Your file and entries are still here. Close this dialog, then select Show latest receipts before adding another receipt.';
  const savedMessage =
    'The receipt was submitted, but the receipt lists could not be updated. Close this dialog and load the event page again to see it.';
  const uploadMessage =
    'The receipt file upload outcome could not be confirmed. Receipt submission has not started. Your file and entries are still here.';
  const byEventKey = (eventId: string) =>
    createRpcQueryKey(['finance', 'receipts', 'byEvent'], {
      input: { eventId },
      keyPrefix: 'rpc',
      type: 'query',
    });
  const myKey = createRpcQueryKey<undefined>(['finance', 'receipts', 'my'], {
    keyPrefix: 'rpc',
    type: 'query',
  });
  const approvalKey = createRpcQueryKey<undefined>(
    ['finance', 'receipts', 'pendingApprovalGrouped'],
    { keyPrefix: 'rpc', type: 'query' },
  );
  const submitKey = createRpcQueryKey<undefined>(
    ['finance', 'receipts', 'submit'],
    { keyPrefix: 'rpc', type: 'mutation' },
  );
  const uploadKey = createRpcQueryKey<undefined>(
    ['finance', 'receiptMedia', 'createUpload'],
    { keyPrefix: 'rpc', type: 'mutation' },
  );
  const finalizeKey = createRpcQueryKey<undefined>(
    ['finance', 'receiptMedia', 'finalizeUpload'],
    { keyPrefix: 'rpc', type: 'mutation' },
  );
  const submitMeta = { rpc: { path: ['finance', 'receipts', 'submit'] } };
  const uploadMeta = {
    rpc: { path: ['finance', 'receiptMedia', 'createUpload'] },
  };
  const finalizeMeta = {
    rpc: { path: ['finance', 'receiptMedia', 'finalizeUpload'] },
  };
  const queryFilter: Client['queryFilter'] = (segments, options = {}) =>
    createRpcQueryFilter(segments, { keyPrefix: 'rpc', ...options });
  const button = (element: HTMLElement, title: string) => {
    const result = [
      ...element.querySelectorAll<HTMLButtonElement>('button'),
    ].find((candidate) => candidate.textContent?.trim() === title);
    if (!result) throw new Error(`Expected the ${title} button.`);
    return result;
  };
  let cleanupClient: QueryClient | undefined;
  let cleanupDialog: MatDialog | undefined;
  let cleanupFixture: ComponentFixture<EventOrganize> | undefined;
  let originalOnline: boolean | undefined;
  let operations: Promise<PromiseSettledResult<void>>[] = [];
  let dialogOperations: Promise<PromiseSettledResult<void>>[] = [];
  let dialogSettlements: PromiseSettledResult<void>[] = [];
  let releaseGates: (() => void)[] = [];
  let unsubscribeObservers: (() => void)[] = [];
  const observeSubmit = (operation: Promise<void>) => {
    operations.push(
      operation.then<PromiseSettledResult<void>, PromiseSettledResult<void>>(
        () => ({ status: 'fulfilled', value: undefined }),
        (error) => ({ reason: error, status: 'rejected' }),
      ),
    );
    return operation;
  };
  const hold = <T>(fallback: T) => {
    let release: (result: T) => void = () => {
      throw new Error('Expected the held receipt operation to be initialized.');
    };
    // Angular test compilation targets ES2022, so Promise.withResolvers is unavailable.
    // eslint-disable-next-line unicorn/prefer-promise-with-resolvers
    const promise = new Promise<T>((resolve) => {
      release = resolve;
    });
    releaseGates.push(() => release(fallback));
    return { promise, release };
  };
  const createReceiptContext = async () => {
    const submitReceipt = vi
      .fn<NonNullable<SubmitOptions['mutationFn']>>()
      .mockResolvedValue({ id: 'receipt-1' });
    const createUpload = vi
      .fn<NonNullable<UploadOptions['mutationFn']>>()
      .mockResolvedValue({
        expiresAt: '2030-01-02T12:00:00.000Z',
        fields: { key: 'original/receipt.pdf', policy: 'test-policy' },
        uploadId: 'upload-1',
        url: 'https://upload.example.invalid/receipt',
      });
    const finalizeUpload = vi
      .fn<NonNullable<FinalizeOptions['mutationFn']>>()
      .mockResolvedValue({
        fileName: receiptFile.name,
        mimeType: receiptFile.type,
        sizeBytes: receiptFile.size,
        uploadId: 'upload-1',
      });
    const uploadFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', uploadFetch);
    const findByEvent = vi.fn<ByEventQuery>().mockResolvedValue([]);
    const findMy = vi.fn<MyQuery>().mockResolvedValue([]);
    const findApproval = vi.fn<ApprovalQuery>().mockResolvedValue([]);
    const successNotice = vi.fn<(message: string) => void>();
    const errorNotice = vi.fn<(message: string) => void>();
    const unexpectedError = vi.fn<ErrorHandler['handleError']>();
    originalOnline = onlineManager.isOnline();
    onlineManager.setOnline(true);
    const queryClient = new QueryClient({
      defaultOptions: {
        mutations: { gcTime: 0, retry: false },
        queries: { gcTime: 0, retry: false, staleTime: Infinity },
      },
    });
    cleanupClient = queryClient;
    const byEventOptions = (input: { eventId: string }): ByEventOptions =>
      createTestRpcQueryOptions({
        input,
        keyPrefix: 'rpc',
        pathSegments: ['finance', 'receipts', 'byEvent'],
        queryFn: findByEvent,
      });
    const myOptions = (): MyOptions =>
      createTestRpcQueryOptions({
        keyPrefix: 'rpc',
        pathSegments: ['finance', 'receipts', 'my'],
        queryFn: findMy,
      });
    const approvalOptions = (): ApprovalOptions =>
      createTestRpcQueryOptions({
        keyPrefix: 'rpc',
        pathSegments: ['finance', 'receipts', 'pendingApprovalGrouped'],
        queryFn: findApproval,
      });
    const tenant = new ClientTenantConfig({
      cancellationDeadlineHoursBeforeStart: 24,
      currency: 'EUR',
      defaultLocation: undefined,
      discountProviders: { esnCard: { config: {}, status: 'disabled' } },
      domain: 'tenant.example.test',
      emailSenderEmail: undefined,
      emailSenderName: undefined,
      faviconUrl: undefined,
      id: 'tenant-1',
      legalNoticeText: undefined,
      legalNoticeUrl: undefined,
      logoUrl: undefined,
      maxActiveRegistrationsPerUser: 3,
      name: 'Tenant',
      paymentsConfigured: true,
      privacyPolicyText: undefined,
      privacyPolicyUrl: undefined,
      receiptSettings: { allowOther: false, receiptCountries: ['DE', 'NL'] },
      refundFeesOnCancellation: false,
      seoDescription: undefined,
      seoTitle: undefined,
      termsText: undefined,
      termsUrl: undefined,
      theme: 'evorto',
      timezone: 'Europe/Berlin',
      transferDeadlineHoursBeforeStart: 24,
    });
    await TestBed.configureTestingModule({
      imports: [EventOrganize],
      providers: [
        provideRouter([]),
        provideTanStackQuery(queryClient),
        { provide: DEFAULT_CURRENCY_CODE, useValue: 'EUR' },
        { provide: TENANT_DATE_PIPE_TIMEZONE, useValue: 'Europe/Berlin' },
        {
          provide: ErrorHandler,
          useValue: { handleError: unexpectedError } satisfies Pick<
            ErrorHandler,
            'handleError'
          >,
        },
        {
          provide: MAT_DIALOG_DEFAULT_OPTIONS,
          useValue: {
            autoFocus: false,
            disableClose: false,
            enterAnimationDuration: 0,
            exitAnimationDuration: 0,
            restoreFocus: false,
          },
        },
        {
          provide: ConfigService,
          useValue: { tenant, updateTitle: vi.fn() } satisfies Pick<
            ConfigService,
            'tenant' | 'updateTitle'
          >,
        },
        {
          provide: NotificationService,
          useValue: {
            showError: errorNotice,
            showSuccess: successNotice,
          } satisfies Pick<NotificationService, 'showError' | 'showSuccess'>,
        },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            eventContacts: noAttendeePhoneNumbers,
            events: {
              approveRegistration: {
                mutationOptions: (): ReturnType<
                  Client['events']['approveRegistration']['mutationOptions']
                > => ({
                  mutationFn: async () => {
                    throw new Error(
                      'Receipt submission must not approve a registration.',
                    );
                  },
                  mutationKey: ['unused-receipt-approval'],
                }),
              },
              cancelEventRegistration: {
                mutationOptions: (): ReturnType<
                  Client['events']['cancelEventRegistration']['mutationOptions']
                > => ({
                  mutationFn: async () => {
                    throw new Error(
                      'Receipt submission must not cancel a registration.',
                    );
                  },
                  mutationKey: ['unused-receipt-cancellation'],
                }),
              },
              findOne: {
                queryOptions: (input: { id: string }): EventOptions =>
                  createTestRpcQueryOptions({
                    input,
                    keyPrefix: 'rpc',
                    pathSegments: ['events', 'findOne'],
                    queryFn: async () => ({ ...eventRecord, id: input.id }),
                  }),
              },
              getOrganizeOverview: {
                queryOptions: (input: { eventId: string }): OverviewOptions =>
                  createTestRpcQueryOptions({
                    input,
                    keyPrefix: 'rpc',
                    pathSegments: ['events', 'getOrganizeOverview'],
                    queryFn: async () => ({
                      canReadRegistrationAnswers: true,
                      registrationOptions: [],
                      stats: { capacity: 0, checkedIn: 0, registered: 0 },
                    }),
                  }),
              },
              getRegistrationAnswers: {
                queryKey: () => ['registration-answers'],
                queryOptions: () => ({
                  enabled: false,
                  initialData: { questions: [], registrations: [] },
                  queryKey: ['registration-answers'],
                }),
              },
            },
            finance: {
              receiptMedia: {
                createUpload: {
                  mutationOptions: (): UploadOptions => ({
                    meta: uploadMeta,
                    mutationFn: createUpload,
                    mutationKey: uploadKey,
                  }),
                },
                finalizeUpload: {
                  mutationOptions: (): FinalizeOptions => ({
                    meta: finalizeMeta,
                    mutationFn: finalizeUpload,
                    mutationKey: finalizeKey,
                  }),
                },
              },
              receipts: {
                byEvent: {
                  queryKey: (input: { eventId: string }) =>
                    byEventKey(input.eventId),
                  queryOptions: byEventOptions,
                },
                submit: {
                  mutationOptions: (): SubmitOptions => ({
                    meta: submitMeta,
                    mutationFn: submitReceipt,
                    mutationKey: submitKey,
                  }),
                },
              },
            },
            queryFilter,
            users: {
              canUseScanner: { queryKey: () => ['scanner-access'] },
              events: { queryKey: () => ['user-events'] },
              maybeSelf: {
                queryKey: () => ['self'],
                queryOptions: () => ({ enabled: false, queryKey: ['self'] }),
              },
            },
          },
        },
      ],
    }).compileComponents();
    const dialog = TestBed.inject(MatDialog);
    cleanupDialog = dialog;
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    const fixture = TestBed.createComponent(EventOrganize);
    cleanupFixture = fixture;
    const nativeOpen = fixture.componentInstance['openReceiptDialog'].bind(
      fixture.componentInstance,
    );
    const openOperation = vi.fn<typeof nativeOpen>().mockImplementation(() => {
      const operation = nativeOpen();
      const settled = dialogSettlements;
      const record = (result: PromiseSettledResult<void>) => {
        settled.push(result);
        return result;
      };
      dialogOperations.push(
        operation.then<PromiseSettledResult<void>, PromiseSettledResult<void>>(
          () => record({ status: 'fulfilled', value: undefined }),
          (error) => record({ reason: error, status: 'rejected' }),
        ),
      );
      return operation;
    });
    fixture.componentInstance['openReceiptDialog'] = openOperation;
    const nativeElement: unknown = fixture.nativeElement;
    if (!(nativeElement instanceof HTMLElement))
      throw new Error('Expected the actual organizer component root.');
    const root = nativeElement;
    const myObserver = new QueryObserver(queryClient, myOptions());
    unsubscribeObservers.push(
      myObserver.subscribe(() => {
        /* Keep the real personal receipt query active. */
      }),
    );
    const approvalObserver = new QueryObserver(queryClient, approvalOptions());
    unsubscribeObservers.push(
      approvalObserver.subscribe(() => {
        /* Keep the real approval receipt query active. */
      }),
    );
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(button(root, 'Add receipt').disabled).toBe(false);
      expect(queryClient.getQueryState(myKey)?.status).toBe('success');
      expect(queryClient.getQueryState(approvalKey)?.status).toBe('success');
    });
    const openEditor = async () => {
      button(root, 'Add receipt').click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(dialog.openDialogs).toHaveLength(1);
      });
      const element = overlay.querySelector<HTMLElement>(
        'app-receipt-submit-dialog',
      );
      if (!element)
        throw new Error('Expected the actual receipt submit dialog.');
      const debug = getDebugNode(element);
      if (!debug) throw new Error('Expected the receipt dialog debug node.');
      const component = debug.injector.get(ReceiptSubmitDialogComponent);
      const dialogRef =
        debug.injector.get<
          MatDialogRef<ReceiptSubmitDialogComponent, ReceiptSubmitDialogResult>
        >(MatDialogRef);
      const changeDetector = debug.injector.get(ChangeDetectorRef);
      const detect = () => {
        fixture.detectChanges();
        changeDetector.detectChanges();
      };
      const formElement = element.querySelector('form');
      if (!formElement) throw new Error('Expected the receipt submit form.');
      const fieldsElement = element.querySelector('app-receipt-form-fields');
      if (!fieldsElement)
        throw new Error('Expected the actual receipt fields.');
      const fieldsDebug = getDebugNode(fieldsElement);
      if (!fieldsDebug)
        throw new Error('Expected the receipt fields debug node.');
      const receiptForm = fieldsDebug.injector
        .get(ReceiptFormFieldsComponent)
        .form();
      receiptForm.setValue(entered);
      const field = (label: string) => {
        const group = [...element.querySelectorAll('mat-form-field')].find(
          (candidate) =>
            candidate.querySelector('mat-label')?.textContent?.trim() === label,
        );
        const result = group?.querySelector<HTMLInputElement>('input');
        if (!result) throw new Error(`Expected the ${label} field.`);
        return result;
      };
      const fileInput =
        element.querySelector<HTMLInputElement>('input[type="file"]');
      if (!fileInput) throw new Error('Expected the native file input.');
      const files: FileList = Object.assign([receiptFile], {
        item: (index: number) => (index === 0 ? receiptFile : null),
      });
      Object.defineProperty(fileInput, 'files', {
        configurable: true,
        value: files,
      });
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      const nameInput = field('Receipt name');
      nameInput.value = enteredName;
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      const nativeSubmit = component['onSubmit'].bind(component);
      const submit = vi
        .fn<typeof nativeSubmit>()
        .mockImplementation((event) => observeSubmit(nativeSubmit(event)));
      component['onSubmit'] = submit;
      const submitForm = () => {
        const count = submit.mock.calls.length;
        formElement.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
        expect(submit).toHaveBeenCalledTimes(count + 1);
        const result = submit.mock.results.at(-1);
        if (result?.type !== 'return')
          throw new Error('Expected the native receipt submit operation.');
        return result.value;
      };
      const expectValues = () => {
        expect(receiptForm.getRawValue()).toEqual(entered);
        expect(component['file']()).toBe(receiptFile);
        expect(component['attachmentName']()).toBe(enteredName);
        expect(nameInput.value).toBe(enteredName);
        expect(field('Receipt date').value).toBe(entered.receiptDate);
        expect(field('Total amount (EUR)').value).toBe('12.34');
        expect(field('Tax amount (EUR)').value).toBe('3.45');
        expect(field('Deposit amount (EUR)').value).toBe('2.34');
        expect(field('Alcohol amount (EUR)').value).toBe('1.23');
        expect(element.querySelector('mat-select')?.textContent).toContain(
          'Germany (DE)',
        );
        const checkboxes = [
          ...element.querySelectorAll<HTMLInputElement>(
            'input[type="checkbox"]',
          ),
        ];
        expect(checkboxes).toHaveLength(2);
        for (const checkbox of checkboxes) expect(checkbox.checked).toBe(true);
        expect(fileInput.files?.item(0)).toBe(receiptFile);
      };
      const expectMessage = async (message: string) => {
        await vi.waitFor(() => {
          detect();
          expect(
            element.querySelector('[role="alert"]')?.textContent?.trim(),
          ).toBe(message);
        });
        expectValues();
      };
      const expectCloseOnly = async (message: string) => {
        await expectMessage(message);
        expect(receiptForm.disabled).toBe(true);
        expect(element.querySelector('button[type="submit"]')).toBeNull();
        expect(button(element, 'Close').disabled).toBe(false);
        await submitForm();
        await openOperation();
        detect();
        expect(dialog.openDialogs).toHaveLength(1);
        expect(createUpload).toHaveBeenCalledOnce();
        expect(submitReceipt).toHaveBeenCalledOnce();
        expect(successNotice).not.toHaveBeenCalled();
      };
      detect();
      expectValues();
      expect(button(element, 'Submit receipt').disabled).toBe(false);
      return {
        component,
        detect,
        dialogRef,
        element,
        expectCloseOnly,
        expectMessage,
        expectValues,
        fileInput,
        nameInput,
        receiptForm,
        submitForm,
      };
    };
    const expectSingleWrite = () => {
      expect(createUpload).toHaveBeenCalledExactlyOnceWith(
        {
          eventId: 'event-1',
          fileName: receiptFile.name,
          mimeType: receiptFile.type,
          sizeBytes: receiptFile.size,
        },
        { client: queryClient, meta: uploadMeta, mutationKey: uploadKey },
      );
      expect(finalizeUpload).toHaveBeenCalledExactlyOnceWith(
        { uploadId: 'upload-1' },
        { client: queryClient, meta: finalizeMeta, mutationKey: finalizeKey },
      );
      expect(submitReceipt).toHaveBeenCalledExactlyOnceWith(payload, {
        client: queryClient,
        meta: submitMeta,
        mutationKey: submitKey,
      });
      expect(uploadFetch).toHaveBeenCalledOnce();
      const request = uploadFetch.mock.calls[0];
      if (!request) throw new Error('Expected the original receipt upload.');
      expect(request[0]).toBe('https://upload.example.invalid/receipt');
      expect(request[1]).toEqual({
        body: expect.any(FormData),
        credentials: 'omit',
        method: 'POST',
        mode: 'cors',
      });
      const body = request[1]?.body;
      if (!(body instanceof FormData))
        throw new Error('Expected the actual upload form data.');
      expect([...body.keys()]).toEqual(['key', 'policy', 'file']);
      expect(body.get('key')).toBe('original/receipt.pdf');
      expect(body.get('policy')).toBe('test-policy');
      const uploaded = body.get('file');
      if (!(uploaded instanceof File))
        throw new Error('Expected the original receipt file part.');
      expect({
        name: uploaded.name,
        size: uploaded.size,
        type: uploaded.type,
      }).toEqual({
        name: receiptFile.name,
        size: receiptFile.size,
        type: receiptFile.type,
      });
    };
    return {
      approvalObserver,
      byEventOptions,
      createUpload,
      dialog,
      errorNotice,
      expectSingleWrite,
      finalizeUpload,
      findApproval,
      findByEvent,
      findMy,
      fixture,
      myObserver,
      openEditor,
      openOperation,
      queryClient,
      root,
      submitReceipt,
      successNotice,
      unexpectedError,
      uploadFetch,
    };
  };
  const captureReceiptCleanup = (): {
    client: QueryClient | undefined;
    dialog: MatDialog | undefined;
    fixture: ComponentFixture<EventOrganize> | undefined;
    online: boolean | undefined;
  } => ({
    client: cleanupClient,
    dialog: cleanupDialog,
    fixture: cleanupFixture,
    online: originalOnline,
  });

  const runReceiptCase = async (
    run: (
      context: Awaited<ReturnType<typeof createReceiptContext>>,
    ) => Promise<void>,
  ) => {
    cleanupClient = undefined;
    cleanupDialog = undefined;
    cleanupFixture = undefined;
    originalOnline = undefined;
    operations = [];
    dialogOperations = [];
    dialogSettlements = [];
    releaseGates = [];
    unsubscribeObservers = [];
    const failures: unknown[] = [];
    const recordFailure = (error: unknown) => {
      if (!failures.includes(error)) failures.push(error);
    };
    try {
      const context = await createReceiptContext();
      await run(context);
      expect(context.unexpectedError).not.toHaveBeenCalled();
    } catch (error) {
      recordFailure(error);
    }
    // Release every owned read/upload before draining any native submit operation.
    for (const release of releaseGates) {
      try {
        release();
      } catch (error) {
        recordFailure(error);
      }
    }
    for (const result of await Promise.all(operations)) {
      if (result.status === 'rejected') recordFailure(result.reason);
    }
    const {
      client: ownedClient,
      dialog: ownedDialog,
      fixture: ownedFixture,
      online: ownedOnline,
    } = captureReceiptCleanup();
    for (const cleanup of [
      () => ownedDialog?.closeAll(),
      async () => {
        if (ownedDialog)
          await vi.waitFor(() =>
            expect(ownedDialog.openDialogs).toHaveLength(0),
          );
      },
      // A failed close must not prevent independent disposal by waiting indefinitely on afterClosed.
      async () => {
        await vi.waitFor(() =>
          expect(dialogSettlements).toHaveLength(dialogOperations.length),
        );
      },
      async () => {
        await ownedClient?.cancelQueries();
      },
      ...unsubscribeObservers,
      () => ownedFixture?.destroy(),
      () => ownedClient?.clear(),
      () => TestBed.resetTestingModule(),
      async () => {
        await vi.waitFor(() =>
          expect(dialogSettlements).toHaveLength(dialogOperations.length),
        );
      },
      () => {
        if (ownedOnline !== undefined) onlineManager.setOnline(ownedOnline);
      },
      () => vi.restoreAllMocks(),
      () => vi.unstubAllGlobals(),
    ]) {
      try {
        await cleanup();
      } catch (error) {
        recordFailure(error);
      }
    }
    for (const result of dialogSettlements) {
      if (result.status === 'rejected') recordFailure(result.reason);
    }
    if (failures.length > 0)
      throw new AggregateError(
        failures,
        'Organizer receipt assertion, operation, or cleanup failed',
        { cause: failures[0] },
      );
  };

  it('uploads one original file, submits the exact receipt once, checks canonical lists and closes before success feedback', async () => {
    await runReceiptCase(async (context) => {
      const editor = await context.openEditor();
      context.successNotice.mockImplementation(() => {
        expect(context.dialog.openDialogs).toHaveLength(0);
      });
      await editor.submitForm();
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        expect(context.successNotice).toHaveBeenCalledExactlyOnceWith(
          'Receipt submitted',
        );
        expect(button(context.root, 'Add receipt').disabled).toBe(false);
      });
      context.expectSingleWrite();
      expect(context.findByEvent).toHaveBeenCalledTimes(2);
      expect(context.findMy).toHaveBeenCalledTimes(2);
      expect(context.findApproval).toHaveBeenCalledTimes(2);
      expect(context.errorNotice).not.toHaveBeenCalled();
      expect(context.unexpectedError).not.toHaveBeenCalled();
    });
  });

  it.each([
    {
      error: new Error('Connection closed after receipt commit'),
      name: 'a lost response after a simulated receipt commit',
    },
    {
      error: new RpcInternalServerError({
        message: 'Private receipt storage defect',
      }),
      name: 'an internal error after a simulated receipt commit',
    },
  ])('retains entries and prevents replay after $name', async ({ error }) => {
    await runReceiptCase(async (context) => {
      let simulatedCommitted = false;
      context.submitReceipt.mockImplementation(async () => {
        simulatedCommitted = true;
        throw error;
      });
      const editor = await context.openEditor();
      await editor.submitForm();
      await editor.expectCloseOnly(unknownMessage);
      expect(simulatedCommitted).toBe(true);
      context.expectSingleWrite();
      expect(context.findByEvent).toHaveBeenCalledOnce();
      expect(context.findMy).toHaveBeenCalledOnce();
      expect(context.findApproval).toHaveBeenCalledOnce();
      expect(context.unexpectedError).not.toHaveBeenCalled();
      button(editor.element, 'Close').click();
      await vi.waitFor(() =>
        expect(context.dialog.openDialogs).toHaveLength(0),
      );
      expect(context.successNotice).not.toHaveBeenCalled();
    });
  });

  it.each([
    {
      error: new RpcForbiddenError({ message: 'Private permission detail' }),
      message:
        'You do not have permission to add this receipt. Your file and entries are still here.',
      name: 'permission denial',
    },
    {
      error: new RpcUnauthorizedError({
        message: 'Private authentication detail',
      }),
      message:
        'Sign in again and check your membership in this organization before submitting. Your file and entries are still here.',
      name: 'expired membership',
    },
    {
      error: new RpcBadRequestError({
        message: 'Choose the receipt purchase country.',
      }),
      message: 'Choose the receipt purchase country.',
      name: 'expected field correction',
    },
  ])(
    'keeps the exact file and editable fields after $name without an automatic replay',
    async ({ error, message }) => {
      await runReceiptCase(async (context) => {
        context.submitReceipt.mockRejectedValue(error);
        const editor = await context.openEditor();
        await editor.submitForm();
        await editor.expectMessage(message);
        expect(editor.receiptForm.enabled).toBe(true);
        expect(button(editor.element, 'Submit receipt').disabled).toBe(false);
        expect(button(editor.element, 'Cancel').disabled).toBe(false);
        context.expectSingleWrite();
        expect(context.successNotice).not.toHaveBeenCalled();
      });
    },
  );

  it.each([
    {
      error: new RpcBadRequestError({
        message: 'Tax amount exceeds the total amount',
      }),
      expectedMessage: 'Tax amount exceeds the total amount',
      name: 'receipt field validation',
      stage: 'submit',
    },
    {
      error: new FinanceResourceNotFoundError({
        message: 'Event not found for receipt submission',
      }),
      expectedMessage: 'Event not found for receipt submission',
      name: 'missing receipt event',
      stage: 'submit',
    },
    {
      error: new RpcInternalServerError({ message: 'Private database detail' }),
      expectedMessage: unknownMessage,
      name: 'receipt internal failure',
      stage: 'submit',
    },
    {
      error: new RpcForbiddenError({
        message: 'Private receipt permission detail',
      }),
      expectedMessage:
        'You do not have permission to add this receipt. Your file and entries are still here.',
      name: 'receipt permission failure',
      stage: 'submit',
    },
    {
      error: new ReceiptMediaBadRequestError({
        message: 'Receipt file must be between 1 byte and 20 MB',
      }),
      expectedMessage: 'Receipt file must be between 1 byte and 20 MB',
      name: 'upload size validation',
      stage: 'create',
    },
    {
      error: new FinanceResourceNotFoundError({
        message: 'Event not found for receipt upload',
      }),
      expectedMessage: 'Event not found for receipt upload',
      name: 'missing upload event',
      stage: 'create',
    },
    {
      error: new ReceiptMediaServiceUnavailableError({
        message: 'Receipt storage is unavailable',
      }),
      expectedMessage: 'Receipt storage is unavailable',
      name: 'sanitized storage availability',
      stage: 'create',
    },
    {
      error: new ReceiptMediaInternalError({
        message: 'Private upload persistence detail',
      }),
      expectedMessage: uploadMessage,
      name: 'upload internal failure',
      stage: 'create',
    },
    {
      error: new RpcBadRequestError({ message: 'Receipt upload has expired' }),
      expectedMessage: 'Receipt upload has expired',
      name: 'expired upload',
      stage: 'finalize',
    },
    {
      error: new ReceiptMediaBadRequestError({
        message: 'Uploaded receipt content does not match its declared type',
      }),
      expectedMessage:
        'Uploaded receipt content does not match its declared type',
      name: 'uploaded content validation',
      stage: 'finalize',
    },
  ])(
    'preserves safe in-dialog guidance and write ownership for $name',
    async ({ error, expectedMessage, stage }) => {
      await runReceiptCase(async (context) => {
        const mutation =
          stage === 'submit'
            ? context.submitReceipt
            : stage === 'create'
              ? context.createUpload
              : context.finalizeUpload;
        mutation.mockRejectedValue(error);
        const editor = await context.openEditor();
        await editor.submitForm();
        if (expectedMessage === unknownMessage) {
          await editor.expectCloseOnly(expectedMessage);
        } else {
          await editor.expectMessage(expectedMessage);
          expect(editor.receiptForm.enabled).toBe(true);
          expect(button(editor.element, 'Submit receipt').disabled).toBe(false);
          expect(button(editor.element, 'Cancel').disabled).toBe(false);
        }
        expect(context.createUpload).toHaveBeenCalledOnce();
        expect(context.finalizeUpload).toHaveBeenCalledTimes(
          stage === 'create' ? 0 : 1,
        );
        expect(context.submitReceipt).toHaveBeenCalledTimes(
          stage === 'submit' ? 1 : 0,
        );
        expect(mutation).toHaveBeenCalledOnce();
        expect(context.errorNotice).not.toHaveBeenCalled();
        expect(context.successNotice).not.toHaveBeenCalled();
        if (stage === 'submit') context.expectSingleWrite();
      });
    },
  );

  it.each(['create upload', 'upload transport', 'finalize upload'] as const)(
    'retains the file and every field when %s fails before receipt submission',
    async (stage) => {
      await runReceiptCase(async (context) => {
        const error = new Error('Upload acknowledgement lost');
        switch (stage) {
          case 'create upload': {
            context.createUpload.mockRejectedValue(error);
            break;
          }
          case 'finalize upload': {
            {
              context.finalizeUpload.mockRejectedValue(error);
              // No default
            }
            break;
          }
          case 'upload transport': {
            context.uploadFetch.mockResolvedValue(
              new Response(null, { status: 503 }),
            );
            break;
          }
        }
        const editor = await context.openEditor();
        await editor.submitForm();
        await editor.expectMessage(uploadMessage);
        expect(editor.receiptForm.enabled).toBe(true);
        expect(button(editor.element, 'Submit receipt').disabled).toBe(false);
        expect(context.createUpload).toHaveBeenCalledOnce();
        expect(context.uploadFetch).toHaveBeenCalledTimes(
          stage === 'create upload' ? 0 : 1,
        );
        expect(context.finalizeUpload).toHaveBeenCalledTimes(
          stage === 'finalize upload' ? 1 : 0,
        );
        expect(context.submitReceipt).not.toHaveBeenCalled();
        expect(context.successNotice).not.toHaveBeenCalled();
        expect(context.findByEvent).toHaveBeenCalledOnce();
      });
    },
  );

  it.each(['event', 'personal', 'approval'] as const)(
    'keeps a confirmed receipt Close-only when the real %s receipt query fails',
    async (source) => {
      await runReceiptCase(async (context) => {
        const failure = new Error('Receipt list read failed');
        switch (source) {
          case 'approval': {
            {
              context.findApproval.mockRejectedValueOnce(failure);
              // No default
            }
            break;
          }
          case 'event': {
            context.findByEvent.mockRejectedValueOnce(failure);
            break;
          }
          case 'personal': {
            context.findMy.mockRejectedValueOnce(failure);
            break;
          }
        }
        const editor = await context.openEditor();
        await editor.submitForm();
        await editor.expectCloseOnly(savedMessage);
        const key =
          source === 'event'
            ? byEventKey('event-1')
            : source === 'personal'
              ? myKey
              : approvalKey;
        expect(context.queryClient.getQueryState(key)?.error).toBe(failure);
        context.expectSingleWrite();
        expect(context.findByEvent).toHaveBeenCalledTimes(2);
        expect(context.findMy).toHaveBeenCalledTimes(2);
        expect(context.findApproval).toHaveBeenCalledTimes(2);
      });
    },
  );

  it('keeps all dialog and parent actions locked until a started sibling read settles after another read rejects', async () => {
    await runReceiptCase(async (context) => {
      const secondaryKey = [...myKey, 'second-active-view'];
      const secondaryRead = vi
        .fn<() => Promise<Awaited<ReturnType<MyQuery>>>>()
        .mockResolvedValue([]);
      const secondaryObserver = new QueryObserver(context.queryClient, {
        queryFn: secondaryRead,
        queryKey: secondaryKey,
      });
      unsubscribeObservers.push(
        secondaryObserver.subscribe(() => {
          /* Exercise another active read under the same canonical filter. */
        }),
      );
      await vi.waitFor(() =>
        expect(secondaryObserver.getCurrentResult().isSuccess).toBe(true),
      );
      const heldRead = hold<Awaited<ReturnType<MyQuery>>>([]);
      secondaryRead.mockReturnValueOnce(heldRead.promise);
      context.findMy.mockRejectedValueOnce(
        new Error('First personal receipt view failed'),
      );
      const editor = await context.openEditor();
      const keydowns: KeyboardEvent[] = [];
      const subscription = editor.dialogRef
        .keydownEvents()
        .subscribe((event) => {
          keydowns.push(event);
        });
      unsubscribeObservers.push(() => subscription.unsubscribe());
      const submission = editor.submitForm();
      await vi.waitFor(() => {
        editor.detect();
        expect(context.submitReceipt).toHaveBeenCalledOnce();
        expect(secondaryRead).toHaveBeenCalledTimes(2);
        expect(context.queryClient.getQueryState(myKey)?.status).toBe('error');
      });
      expect(
        context.queryClient.getMutationCache().find({ mutationKey: submitKey })
          ?.state.status,
      ).toBe('success');
      expect(button(context.root, 'Receipt dialog open').disabled).toBe(true);
      expect(editor.receiptForm.disabled).toBe(true);
      expect(editor.fileInput.disabled).toBe(true);
      expect(editor.nameInput.disabled).toBe(true);
      expect(button(editor.element, 'Adding receipt…').disabled).toBe(true);
      expect(button(editor.element, 'Cancel').disabled).toBe(true);
      expect(editor.dialogRef.disableClose).toBe(true);
      expect(editor.element.querySelector('[role="alert"]')).toBeNull();
      expect(context.successNotice).not.toHaveBeenCalled();
      button(editor.element, 'Cancel').click();
      editor.element.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          code: 'Escape',
          key: 'Escape',
          keyCode: 27,
        }),
      );
      await vi.waitFor(() => expect(keydowns).toHaveLength(1));
      await editor.submitForm();
      await context.openOperation();
      editor.detect();
      expect(context.dialog.openDialogs).toHaveLength(1);
      expect(context.createUpload).toHaveBeenCalledOnce();
      expect(context.submitReceipt).toHaveBeenCalledOnce();
      expect(secondaryObserver.getCurrentResult().fetchStatus).toBe('fetching');
      editor.expectValues();
      heldRead.release([]);
      await submission;
      await editor.expectCloseOnly(savedMessage);
      expect(secondaryObserver.getCurrentResult().fetchStatus).toBe('idle');
      context.expectSingleWrite();
    });
  });

  it('keeps the captured event identity across an upload while the organizer input changes', async () => {
    await runReceiptCase(async (context) => {
      const oldEventObserver = new QueryObserver(
        context.queryClient,
        context.byEventOptions({ eventId: 'event-1' }),
      );
      unsubscribeObservers.push(
        oldEventObserver.subscribe(() => {
          /* Keep the captured event receipt query active after route input reuse. */
        }),
      );
      const invalidate = vi.spyOn(context.queryClient, 'invalidateQueries');
      const heldUpload = hold(new Response(null, { status: 204 }));
      context.uploadFetch.mockReturnValueOnce(heldUpload.promise);
      const editor = await context.openEditor();
      const submission = editor.submitForm();
      await vi.waitFor(() =>
        expect(context.uploadFetch).toHaveBeenCalledOnce(),
      );
      context.fixture.componentRef.setInput('eventId', 'event-2');
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        expect(
          context.queryClient.getQueryState(byEventKey('event-2'))?.status,
        ).toBe('success');
      });
      expect(context.submitReceipt).not.toHaveBeenCalled();
      heldUpload.release(new Response(null, { status: 204 }));
      await submission;
      await vi.waitFor(() =>
        expect(context.successNotice).toHaveBeenCalledExactlyOnceWith(
          'Receipt submitted',
        ),
      );
      context.expectSingleWrite();
      expect(invalidate).toHaveBeenCalledWith(
        { queryKey: byEventKey('event-1') },
        { throwOnError: true },
      );
      expect(invalidate).not.toHaveBeenCalledWith(
        { queryKey: byEventKey('event-2') },
        { throwOnError: true },
      );
      expect(
        context.queryClient.getQueryState(byEventKey('event-2'))?.isInvalidated,
      ).toBe(false);
      expect(oldEventObserver.getCurrentResult().fetchStatus).toBe('idle');
    });
  });

  it('keeps a confirmed receipt visible with Close-only guidance when active follow-up queries are initially paused', async () => {
    await runReceiptCase(async (context) => {
      const priorReceipts = context.queryClient.getQueryData(
        byEventKey('event-1'),
      );
      context.submitReceipt.mockImplementation(async () => {
        onlineManager.setOnline(false);
        return { id: 'receipt-1' };
      });
      const editor = await context.openEditor();
      await editor.submitForm();
      await editor.expectCloseOnly(savedMessage);
      expect(onlineManager.isOnline()).toBe(false);
      for (const key of [byEventKey('event-1'), myKey, approvalKey]) {
        expect(context.queryClient.getQueryState(key)?.fetchStatus).toBe(
          'paused',
        );
        expect(context.queryClient.getQueryState(key)?.isInvalidated).toBe(
          true,
        );
      }
      expect(context.queryClient.getQueryData(byEventKey('event-1'))).toBe(
        priorReceipts,
      );
      expect(context.findByEvent).toHaveBeenCalledOnce();
      expect(context.findMy).toHaveBeenCalledOnce();
      expect(context.findApproval).toHaveBeenCalledOnce();
      context.expectSingleWrite();
      expect(context.successNotice).not.toHaveBeenCalled();
    });
  });
  const reconciliationMessage =
    'The latest receipt lists could not be loaded. Adding another receipt remains unavailable. Select Show latest receipts again, or load the original event page again to check its receipts.';
  const reconciledMessage =
    'The latest receipt lists have loaded. Check whether the previous submission is listed before adding another receipt for the same expense.';
  const observeReconciliation = (
    context: Awaited<ReturnType<typeof createReceiptContext>>,
  ) => {
    const nativeReconcile = context.fixture.componentInstance[
      'reconcileReceiptSubmission'
    ].bind(context.fixture.componentInstance);
    const reconcile = vi
      .fn<typeof nativeReconcile>()
      .mockImplementation(() => observeSubmit(nativeReconcile()));
    context.fixture.componentInstance['reconcileReceiptSubmission'] = reconcile;
    const start = () => {
      const previousCount = reconcile.mock.calls.length;
      button(context.root, 'Show latest receipts').click();
      expect(reconcile).toHaveBeenCalledTimes(previousCount + 1);
      const operation = reconcile.mock.results.at(-1);
      if (operation?.type !== 'return')
        throw new Error(
          'Expected the native receipt reconciliation operation.',
        );
      return operation.value;
    };
    return { reconcile, start };
  };

  it('keeps Add receipt blocked after an uncertain dialog closes until every explicit reconciliation read succeeds', async () => {
    await runReceiptCase(async (context) => {
      let simulatedCommitted = false;
      context.submitReceipt.mockImplementation(async () => {
        simulatedCommitted = true;
        throw new Error('Receipt committed but response lost');
      });
      const editor = await context.openEditor();
      await editor.submitForm();
      await editor.expectCloseOnly(unknownMessage);
      button(editor.element, 'Close').click();
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        expect(context.dialog.openDialogs).toHaveLength(0);
        expect(button(context.root, 'Add receipt').disabled).toBe(true);
        expect(button(context.root, 'Show latest receipts').disabled).toBe(
          false,
        );
      });
      await context.openOperation();
      expect(context.dialog.openDialogs).toHaveLength(0);
      expect(simulatedCommitted).toBe(true);
      context.expectSingleWrite();

      const reconciliation = observeReconciliation(context);
      const failure = new Error('Original event receipt read failed');
      context.findByEvent.mockRejectedValueOnce(failure);
      await reconciliation.start();
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        expect(
          context.root.querySelector('[role="alert"]')?.textContent,
        ).toContain(reconciliationMessage);
        expect(button(context.root, 'Show latest receipts').disabled).toBe(
          false,
        );
        expect(button(context.root, 'Add receipt').disabled).toBe(true);
      });
      expect(
        context.queryClient.getQueryState(byEventKey('event-1'))?.error,
      ).toBe(failure);
      await context.openOperation();
      expect(context.dialog.openDialogs).toHaveLength(0);
      context.expectSingleWrite();

      const heldRead = hold<Awaited<ReturnType<MyQuery>>>([]);
      context.findMy.mockReturnValueOnce(heldRead.promise);
      const completion = reconciliation.start();
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        expect(context.findByEvent).toHaveBeenCalledTimes(3);
        expect(context.findMy).toHaveBeenCalledTimes(3);
        expect(context.findApproval).toHaveBeenCalledTimes(3);
        expect(context.queryClient.getQueryState(myKey)?.fetchStatus).toBe(
          'fetching',
        );
        expect(button(context.root, 'Checking receipt lists…').disabled).toBe(
          true,
        );
        expect(button(context.root, 'Add receipt').disabled).toBe(true);
      });
      await reconciliation.reconcile();
      await context.openOperation();
      expect(context.dialog.openDialogs).toHaveLength(0);
      expect(context.findByEvent).toHaveBeenCalledTimes(3);
      expect(context.findMy).toHaveBeenCalledTimes(3);
      expect(context.findApproval).toHaveBeenCalledTimes(3);
      context.expectSingleWrite();
      heldRead.release([]);
      await completion;
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        expect(button(context.root, 'Add receipt').disabled).toBe(false);
        expect(
          context.root.querySelector('[role="status"]')?.textContent,
        ).toContain(reconciledMessage);
      });
      for (const key of [byEventKey('event-1'), myKey, approvalKey]) {
        expect(context.queryClient.getQueryState(key)?.fetchStatus).toBe(
          'idle',
        );
        expect(context.queryClient.getQueryState(key)?.status).toBe('success');
        expect(context.queryClient.getQueryState(key)?.isInvalidated).toBe(
          false,
        );
      }
      const nextEditor = await context.openEditor();
      expect(nextEditor.component).not.toBe(editor.component);
      context.expectSingleWrite();
      expect(context.successNotice).not.toHaveBeenCalled();
    });
  });

  it('keeps a closed uncertain submission blocked when reconciliation reads are paused until an explicit successful read', async () => {
    await runReceiptCase(async (context) => {
      context.submitReceipt.mockRejectedValue(
        new RpcInternalServerError({ message: 'Receipt response unavailable' }),
      );
      const editor = await context.openEditor();
      await editor.submitForm();
      await editor.expectCloseOnly(unknownMessage);
      button(editor.element, 'Close').click();
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        expect(context.dialog.openDialogs).toHaveLength(0);
        expect(button(context.root, 'Show latest receipts').disabled).toBe(
          false,
        );
      });
      const reconciliation = observeReconciliation(context);
      const originalReceipts = context.queryClient.getQueryData(
        byEventKey('event-1'),
      );
      onlineManager.setOnline(false);
      await reconciliation.start();
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        expect(
          context.root.querySelector('[role="alert"]')?.textContent,
        ).toContain(reconciliationMessage);
        expect(button(context.root, 'Add receipt').disabled).toBe(true);
        expect(button(context.root, 'Show latest receipts').disabled).toBe(
          false,
        );
      });
      for (const key of [byEventKey('event-1'), myKey, approvalKey]) {
        expect(context.queryClient.getQueryState(key)?.fetchStatus).toBe(
          'paused',
        );
        expect(context.queryClient.getQueryState(key)?.isInvalidated).toBe(
          true,
        );
      }
      expect(context.queryClient.getQueryData(byEventKey('event-1'))).toBe(
        originalReceipts,
      );
      expect(context.findByEvent).toHaveBeenCalledOnce();
      expect(context.findMy).toHaveBeenCalledOnce();
      expect(context.findApproval).toHaveBeenCalledOnce();
      await context.openOperation();
      expect(context.dialog.openDialogs).toHaveLength(0);
      context.expectSingleWrite();

      onlineManager.setOnline(true);
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        for (const key of [byEventKey('event-1'), myKey, approvalKey]) {
          expect(context.queryClient.getQueryState(key)?.fetchStatus).toBe(
            'idle',
          );
          expect(context.queryClient.getQueryState(key)?.status).toBe(
            'success',
          );
        }
        expect(button(context.root, 'Add receipt').disabled).toBe(true);
      });
      await reconciliation.start();
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        expect(button(context.root, 'Add receipt').disabled).toBe(false);
        expect(
          context.root.querySelector('[role="status"]')?.textContent,
        ).toContain(reconciledMessage);
      });
      const nextEditor = await context.openEditor();
      expect(nextEditor.component).not.toBe(editor.component);
      context.expectSingleWrite();
      expect(context.successNotice).not.toHaveBeenCalled();
    });
  });

  it('retains the uncertain original event through input reuse and reads its inactive cache before allowing another editor', async () => {
    await runReceiptCase(async (context) => {
      const capturedQuery = context.queryClient
        .getQueryCache()
        .find({ exact: true, queryKey: byEventKey('event-1') });
      if (!capturedQuery)
        throw new Error('Expected the loaded original event receipt query.');
      // This suite otherwise uses gcTime:0. Preserve a realistic inactive cache without adding an observer.
      capturedQuery.setOptions({ ...capturedQuery.options, gcTime: Infinity });
      context.submitReceipt.mockRejectedValue(
        new Error('Original event receipt response lost'),
      );
      const editor = await context.openEditor();
      await editor.submitForm();
      await editor.expectCloseOnly(unknownMessage);
      button(editor.element, 'Close').click();
      await vi.waitFor(() =>
        expect(context.dialog.openDialogs).toHaveLength(0),
      );
      context.fixture.componentRef.setInput('eventId', 'event-2');
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        expect(
          context.queryClient.getQueryState(byEventKey('event-2'))?.status,
        ).toBe('success');
        expect(capturedQuery.getObserversCount()).toBe(0);
        expect(button(context.root, 'Add receipt').disabled).toBe(true);
        expect(button(context.root, 'Show latest receipts').disabled).toBe(
          false,
        );
      });
      await context.openOperation();
      expect(context.dialog.openDialogs).toHaveLength(0);
      expect(context.findByEvent).toHaveBeenCalledTimes(2);
      const currentEventReceipts = context.queryClient.getQueryData(
        byEventKey('event-2'),
      );
      const invalidate = vi.spyOn(context.queryClient, 'invalidateQueries');
      const reconciliation = observeReconciliation(context);
      await reconciliation.start();
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        expect(button(context.root, 'Add receipt').disabled).toBe(false);
        expect(
          context.root.querySelector('[role="status"]')?.textContent,
        ).toContain(
          'The latest receipt lists for the original event have loaded. Return to that event and check whether the previous submission is listed before adding another receipt for the same expense.',
        );
      });
      expect(invalidate).toHaveBeenCalledWith(
        { exact: true, queryKey: byEventKey('event-1'), refetchType: 'all' },
        { throwOnError: true },
      );
      expect(invalidate).not.toHaveBeenCalledWith(
        { exact: true, queryKey: byEventKey('event-2'), refetchType: 'all' },
        { throwOnError: true },
      );
      expect(context.findByEvent).toHaveBeenCalledTimes(3);
      expect(context.findByEvent.mock.calls.at(-1)?.[0].queryKey).toEqual(
        byEventKey('event-1'),
      );
      expect(capturedQuery.getObserversCount()).toBe(0);
      expect(capturedQuery.state.fetchStatus).toBe('idle');
      expect(capturedQuery.state.status).toBe('success');
      expect(capturedQuery.state.isInvalidated).toBe(false);
      expect(context.queryClient.getQueryData(byEventKey('event-2'))).toBe(
        currentEventReceipts,
      );
      expect(
        context.queryClient.getQueryState(byEventKey('event-2'))?.isInvalidated,
      ).toBe(false);
      const nextEditor = await context.openEditor();
      expect(nextEditor.component).not.toBe(editor.component);
      expect(context.fixture.componentInstance.eventId()).toBe('event-2');
      context.expectSingleWrite();
      expect(context.successNotice).not.toHaveBeenCalled();
    });
  });

  it('does not reconcile a programmatically closed dialog until its held submission has settled', async () => {
    await runReceiptCase(async (context) => {
      const heldSubmission = hold<undefined>(undefined);
      let simulatedCommitted = false;
      context.submitReceipt.mockImplementation(async () => {
        simulatedCommitted = true;
        await heldSubmission.promise;
        throw new Error('Receipt acknowledgement lost after commit');
      });
      const editor = await context.openEditor();
      const submission = editor.submitForm();
      await vi.waitFor(() => {
        editor.detect();
        expect(context.submitReceipt).toHaveBeenCalledOnce();
        expect(
          context.queryClient
            .getMutationCache()
            .find({ mutationKey: submitKey })?.state.status,
        ).toBe('pending');
      });
      const reconciliation = observeReconciliation(context);
      editor.dialogRef.close();
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        expect(context.dialog.openDialogs).toHaveLength(0);
        expect(button(context.root, 'Submitting receipt…').disabled).toBe(true);
        expect(
          button(context.root, 'Waiting for receipt submission…').disabled,
        ).toBe(true);
        expect(
          context.root.querySelector('[role="alert"]')?.textContent,
        ).toContain(
          'The receipt submission is still in progress. Wait for its outcome before checking the latest receipts.',
        );
      });
      button(context.root, 'Waiting for receipt submission…').click();
      expect(reconciliation.reconcile).not.toHaveBeenCalled();
      await reconciliation.reconcile();
      await context.openOperation();
      expect(context.dialog.openDialogs).toHaveLength(0);
      expect(context.findByEvent).toHaveBeenCalledOnce();
      expect(context.findMy).toHaveBeenCalledOnce();
      expect(context.findApproval).toHaveBeenCalledOnce();
      expect(simulatedCommitted).toBe(true);
      context.expectSingleWrite();

      heldSubmission.release(undefined);
      await submission;
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        expect(
          context.queryClient
            .getMutationCache()
            .find({ mutationKey: submitKey })?.state.status,
        ).toBe('error');
        expect(button(context.root, 'Add receipt').disabled).toBe(true);
        expect(button(context.root, 'Show latest receipts').disabled).toBe(
          false,
        );
      });
      expect(context.findByEvent).toHaveBeenCalledOnce();
      expect(context.findMy).toHaveBeenCalledOnce();
      expect(context.findApproval).toHaveBeenCalledOnce();
      await reconciliation.start();
      await vi.waitFor(() => {
        context.fixture.detectChanges();
        expect(button(context.root, 'Add receipt').disabled).toBe(false);
        expect(
          context.root.querySelector('[role="status"]')?.textContent,
        ).toContain(reconciledMessage);
      });
      expect(context.findByEvent).toHaveBeenCalledTimes(2);
      expect(context.findMy).toHaveBeenCalledTimes(2);
      expect(context.findApproval).toHaveBeenCalledTimes(2);
      const nextEditor = await context.openEditor();
      expect(nextEditor.component).not.toBe(editor.component);
      context.expectSingleWrite();
      expect(context.successNotice).not.toHaveBeenCalled();
    });
  });
});

describe('buildEventOrganizeEmailLists', () => {
  const user = (
    email: string,
    overrides: { checkedIn?: boolean; status?: 'CONFIRMED' | 'PENDING' } = {},
  ) => ({
    checkedIn: overrides.checkedIn ?? false,
    email,
    status: overrides.status ?? ('CONFIRMED' as const),
  });

  it('returns empty lists without registration options', () => {
    expect(buildEventOrganizeEmailLists([])).toEqual({
      attendees: [],
      checkedIn: [],
      notCheckedIn: [],
      organizers: [],
    });
  });

  it('groups confirmed addresses by organizing registration and check-in state', () => {
    expect(
      buildEventOrganizeEmailLists([
        {
          organizingRegistration: true,
          users: [user('helper@example.test', { checkedIn: true })],
        },
        {
          organizingRegistration: false,
          users: [
            user('in@example.test', { checkedIn: true }),
            user('out@example.test'),
          ],
        },
      ]),
    ).toEqual({
      attendees: ['in@example.test', 'out@example.test'],
      checkedIn: ['in@example.test'],
      notCheckedIn: ['out@example.test'],
      organizers: ['helper@example.test'],
    });
  });

  it('excludes registrations that are not confirmed', () => {
    const lists = buildEventOrganizeEmailLists([
      {
        organizingRegistration: false,
        users: [
          user('pending@example.test', { status: 'PENDING' }),
          user('confirmed@example.test'),
        ],
      },
      {
        organizingRegistration: true,
        users: [user('pending-helper@example.test', { status: 'PENDING' })],
      },
    ]);

    expect(lists.attendees).toEqual(['confirmed@example.test']);
    expect(lists.notCheckedIn).toEqual(['confirmed@example.test']);
    expect(lists.organizers).toEqual([]);
  });

  it('trims, drops empty addresses and deduplicates case-insensitively across options', () => {
    const lists = buildEventOrganizeEmailLists([
      {
        organizingRegistration: false,
        users: [
          user('  Anna@Example.test '),
          user(' '.repeat(3)),
          user('ben@example.test'),
        ],
      },
      {
        organizingRegistration: false,
        users: [user('anna@example.TEST'), user('cleo@example.test')],
      },
    ]);

    expect(lists.attendees).toEqual([
      'Anna@Example.test',
      'ben@example.test',
      'cleo@example.test',
    ]);
  });
});

describe('EventOrganize email list copying', () => {
  const copy = vi.fn<(text: string) => boolean>();
  const showError = vi.fn<(message: string) => void>();
  const showSuccess = vi.fn<(message: string) => void>();
  type Client = ReturnType<typeof AppRpc.injectClient>;
  type Overview = Awaited<
    ReturnType<Client['events']['getOrganizeOverview']['call']>
  >;
  let queryClient: QueryClient;

  const participant = (
    email: string,
    overrides: { checkedIn?: boolean } = {},
  ): Overview['registrationOptions'][number]['users'][number] => ({
    addonPurchases: [],
    appliedDiscountedPrice: null,
    appliedDiscountType: null,
    basePriceAtRegistration: null,
    checkedIn: overrides.checkedIn ?? false,
    checkInTime: null,
    discountAmount: null,
    email,
    firstName: 'Alex',
    lastName: 'Attendee',
    manualApprovalAvailable: false,
    paymentPending: false,
    paymentSetupRequired: false,
    registrationId: `registration-${email}`,
    remainingGuestCount: 0,
    status: 'CONFIRMED',
    userId: `user-${email}`,
  });
  const option = (
    id: string,
    organizingRegistration: boolean,
    users: Overview['registrationOptions'][number]['users'],
  ): Overview['registrationOptions'][number] => ({
    canApproveRegistrations: false,
    canCancelRegistrations: false,
    canCheckInManually: false,
    organizingRegistration,
    registrationOptionId: id,
    registrationOptionTitle: id,
    users,
  });

  const render = async (
    registrationOptions: Overview['registrationOptions'],
  ) => {
    const overview: Overview = {
      canReadRegistrationAnswers: true,
      registrationOptions,
      stats: { capacity: 10, checkedIn: 0, registered: 0 },
    };
    await TestBed.configureTestingModule({
      imports: [EventOrganize],
      providers: [
        provideRouter([]),
        provideTanStackQuery(queryClient),
        { provide: DEFAULT_CURRENCY_CODE, useValue: 'EUR' },
        { provide: TENANT_DATE_PIPE_TIMEZONE, useValue: 'Europe/Berlin' },
        { provide: Clipboard, useValue: { copy } },
        { provide: ConfigService, useValue: { updateTitle: vi.fn() } },
        { provide: NotificationService, useValue: { showError, showSuccess } },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            eventContacts: noAttendeePhoneNumbers,
            events: {
              approveRegistration: {
                mutationOptions: () => ({ mutationKey: ['approve'] }),
              },
              cancelEventRegistration: {
                mutationOptions: () => ({ mutationKey: ['cancel'] }),
              },
              findOne: {
                queryKey: () => ['event'],
                queryOptions: () => ({
                  enabled: false,
                  initialData: {
                    start: '2030-01-02T10:00:00.000Z',
                    title: 'Synthetic event',
                  },
                  queryKey: ['event'],
                }),
              },
              getOrganizeOverview: {
                queryKey: () => ['organizer-overview'],
                queryOptions: () => ({
                  enabled: false,
                  initialData: overview,
                  queryKey: ['organizer-overview'],
                }),
              },
              getRegistrationAnswers: {
                queryKey: () => ['registration-answers'],
                queryOptions: () => ({
                  enabled: false,
                  initialData: { questions: [], registrations: [] },
                  queryKey: ['registration-answers'],
                }),
              },
            },
            finance: {
              receiptMedia: {
                createUpload: {
                  mutationOptions: () => ({ mutationKey: ['u'] }),
                },
                finalizeUpload: {
                  mutationOptions: () => ({ mutationKey: ['f'] }),
                },
              },
              receipts: {
                byEvent: {
                  queryKey: () => ['receipts'],
                  queryOptions: () => ({
                    enabled: false,
                    initialData: [],
                    queryKey: ['receipts'],
                  }),
                },
                submit: { mutationOptions: () => ({ mutationKey: ['s'] }) },
              },
            },
            users: {
              maybeSelf: {
                queryOptions: () => ({ enabled: false, queryKey: ['self'] }),
              },
            },
          },
        },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(EventOrganize);
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    return (label: string) => {
      const result = [...root.querySelectorAll('button')].find(
        (candidate) => candidate.getAttribute('aria-label') === label,
      );
      if (!result) throw new Error(`Expected the ${label} button.`);
      return result;
    };
  };

  beforeEach(() => {
    copy.mockReset().mockReturnValue(true);
    showError.mockReset();
    showSuccess.mockReset();
    queryClient = new QueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
    });
  });

  afterEach(() => {
    queryClient.clear();
    TestBed.resetTestingModule();
  });

  it('copies the attendee addresses as one comma-separated list and confirms the count', async () => {
    const button = await render([
      option('attendees', false, [
        participant('anna@example.test'),
        participant('ben@example.test', { checkedIn: true }),
      ]),
    ]);

    button('Copy email addresses of attendees').click();

    expect(copy).toHaveBeenCalledExactlyOnceWith(
      'anna@example.test, ben@example.test',
    );
    expect(showSuccess).toHaveBeenCalledExactlyOnceWith(
      '2 email addresses copied',
    );
    expect(showError).not.toHaveBeenCalled();
  });

  it('uses the singular in the confirmation for a single address', async () => {
    const button = await render([
      option('helpers', true, [participant('helper@example.test')]),
    ]);

    button('Copy email addresses of organizers').click();

    expect(copy).toHaveBeenCalledExactlyOnceWith('helper@example.test');
    expect(showSuccess).toHaveBeenCalledExactlyOnceWith(
      '1 email address copied',
    );
  });

  it('copies only the matching check-in group', async () => {
    const button = await render([
      option('attendees', false, [
        participant('anna@example.test'),
        participant('ben@example.test', { checkedIn: true }),
      ]),
    ]);

    button('Copy email addresses of attendees checked in').click();
    button('Copy email addresses of attendees not checked in').click();

    expect(copy.mock.calls).toEqual([
      ['ben@example.test'],
      ['anna@example.test'],
    ]);
  });

  it.each(['anna,other@example.test', 'anna;other@example.test'])(
    'leaves the clipboard alone when a contact email contains a recipient delimiter (%s)',
    async (invalidAddress) => {
      const button = await render([
        option('attendees', false, [
          participant('ben@example.test'),
          participant(invalidAddress),
        ]),
      ]);

      button('Copy email addresses of attendees').click();

      expect(copy).not.toHaveBeenCalled();
      expect(showError).toHaveBeenCalledExactlyOnceWith(
        'The list contains a contact email address that can’t be copied. Ask the person to check their contact email.',
      );
      expect(showSuccess).not.toHaveBeenCalled();
    },
  );

  it('reports a failed copy without claiming success', async () => {
    copy.mockReturnValue(false);
    const button = await render([
      option('attendees', false, [participant('anna@example.test')]),
    ]);

    button('Copy email addresses of attendees').click();

    expect(showError).toHaveBeenCalledExactlyOnceWith(
      'The email addresses could not be copied. Try again.',
    );
    expect(showSuccess).not.toHaveBeenCalled();
  });

  it('disables the button of a group without addresses', async () => {
    const button = await render([
      option('attendees', false, [participant('anna@example.test')]),
    ]);

    expect(button('Copy email addresses of organizers').disabled).toBe(true);
    expect(
      button('Copy email addresses of attendees checked in').disabled,
    ).toBe(true);
    expect(button('Copy email addresses of attendees').disabled).toBe(false);
    button('Copy email addresses of organizers').click();
    expect(copy).not.toHaveBeenCalled();
  });

  it('shows a short visible label on each button', async () => {
    const button = await render([
      option('attendees', false, [participant('anna@example.test')]),
    ]);

    expect(
      [
        'Copy email addresses of organizers',
        'Copy email addresses of attendees',
        'Copy email addresses of attendees checked in',
        'Copy email addresses of attendees not checked in',
      ].map((name) => button(name).textContent?.trim()),
    ).toEqual(['Organizers', 'Attendees', 'Checked in', 'Not checked in']);
  });
});

describe('EventOrganize registration workbook downloads', () => {
  type Client = ReturnType<typeof AppRpc.injectClient>;
  type EventOptions = ReturnType<Client['events']['findOne']['queryOptions']>;
  type OverviewOptions = ReturnType<
    Client['events']['getOrganizeOverview']['queryOptions']
  >;
  type ByEventOptions = ReturnType<
    Client['finance']['receipts']['byEvent']['queryOptions']
  >;
  type EventRecord = Awaited<ReturnType<Client['events']['findOne']['call']>>;
  type OverviewState = 'error' | 'pending' | 'receipt-only' | 'success';
  const eventRecord: EventRecord = {
    addOns: [],
    announcementRoleCount: 1,
    announcementRoleIds: ['role-attendee'],
    creatorId: 'creator-1',
    description: '<p>Export workshop</p>',
    end: '2030-01-02T12:00:00.000Z',
    hasRegistrationOptions: false,
    icon: { iconColor: 2, iconName: 'calendar:fas' },
    id: 'event-1',
    linkPreview: null,
    location: null,
    registrationOptions: [],
    registrationOptionsHiddenByEligibility: false,
    reviewer: null,
    start: '2030-01-02T10:00:00.000Z',
    status: 'APPROVED',
    statusComment: null,
    title: 'Export workshop',
    userIsCreator: true,
  };
  let queryClient: QueryClient | undefined;
  let fixture: ComponentFixture<EventOrganize> | undefined;

  const render = async (state: OverviewState) => {
    const client = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { gcTime: 0, retry: false },
      },
    });
    queryClient = client;
    const tenant = new ClientTenantConfig({
      cancellationDeadlineHoursBeforeStart: 24,
      currency: 'EUR',
      defaultLocation: undefined,
      discountProviders: { esnCard: { config: {}, status: 'disabled' } },
      domain: 'tenant.example.test',
      emailSenderEmail: undefined,
      emailSenderName: undefined,
      faviconUrl: undefined,
      id: 'tenant-1',
      legalNoticeText: undefined,
      legalNoticeUrl: undefined,
      logoUrl: undefined,
      maxActiveRegistrationsPerUser: 3,
      name: 'Tenant',
      paymentsConfigured: true,
      privacyPolicyText: undefined,
      privacyPolicyUrl: undefined,
      receiptSettings: { allowOther: false, receiptCountries: ['DE', 'NL'] },
      refundFeesOnCancellation: false,
      seoDescription: undefined,
      seoTitle: undefined,
      termsText: undefined,
      termsUrl: undefined,
      theme: 'evorto',
      timezone: 'Europe/Berlin',
      transferDeadlineHoursBeforeStart: 24,
    });
    const unused = (name: string) => ({
      mutationFn: async () => {
        throw new Error(`${name} must not run while downloading the CSV.`);
      },
      mutationKey: [`unused-${name}`],
    });
    await TestBed.configureTestingModule({
      imports: [EventOrganize],
      providers: [
        provideRouter([]),
        provideTanStackQuery(client),
        { provide: DEFAULT_CURRENCY_CODE, useValue: 'EUR' },
        { provide: TENANT_DATE_PIPE_TIMEZONE, useValue: 'Europe/Berlin' },
        {
          provide: ConfigService,
          useValue: { tenant, updateTitle: vi.fn() } satisfies Pick<
            ConfigService,
            'tenant' | 'updateTitle'
          >,
        },
        {
          provide: NotificationService,
          useValue: {
            showError: vi.fn(),
            showSuccess: vi.fn(),
          } satisfies Pick<NotificationService, 'showError' | 'showSuccess'>,
        },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            eventContacts: noAttendeePhoneNumbers,
            events: {
              approveRegistration: {
                mutationOptions: () => unused('approval'),
              },
              cancelEventRegistration: {
                mutationOptions: () => unused('cancellation'),
              },
              findOne: {
                queryOptions: (input: { id: string }): EventOptions =>
                  createTestRpcQueryOptions({
                    input,
                    keyPrefix: 'rpc',
                    pathSegments: ['events', 'findOne'],
                    queryFn: async () => ({ ...eventRecord, id: input.id }),
                  }),
              },
              getOrganizeOverview: {
                queryOptions: (input: { eventId: string }): OverviewOptions =>
                  createTestRpcQueryOptions({
                    input,
                    keyPrefix: 'rpc',
                    pathSegments: ['events', 'getOrganizeOverview'],
                    queryFn: async () => {
                      if (state === 'pending') {
                        return new Promise<never>(() => {
                          /* Keep the overview pending. */
                        });
                      }
                      if (state === 'error') {
                        throw new RpcForbiddenError({
                          message: 'Private permission detail',
                        });
                      }
                      return {
                        canReadRegistrationAnswers: state !== 'receipt-only',
                        registrationOptions: [],
                        stats: { capacity: 0, checkedIn: 0, registered: 0 },
                      };
                    },
                  }),
              },
              getRegistrationAnswers: {
                queryKey: () => ['registration-answers'],
                queryOptions: () => ({
                  enabled: false,
                  initialData: { questions: [], registrations: [] },
                  queryKey: ['registration-answers'],
                }),
              },
            },
            finance: {
              receiptMedia: {
                createUpload: { mutationOptions: () => unused('upload') },
                finalizeUpload: { mutationOptions: () => unused('finalize') },
              },
              receipts: {
                byEvent: {
                  queryKey: (input: { eventId: string }) =>
                    createRpcQueryKey(['finance', 'receipts', 'byEvent'], {
                      input,
                      keyPrefix: 'rpc',
                      type: 'query',
                    }),
                  queryOptions: (input: { eventId: string }): ByEventOptions =>
                    createTestRpcQueryOptions({
                      input,
                      keyPrefix: 'rpc',
                      pathSegments: ['finance', 'receipts', 'byEvent'],
                      queryFn: async () => [],
                    }),
                },
                submit: { mutationOptions: () => unused('submit') },
              },
            },
            users: {
              maybeSelf: {
                queryOptions: () => ({ enabled: false, queryKey: ['self'] }),
              },
            },
          },
        },
      ],
    }).compileComponents();
    const created = TestBed.createComponent(EventOrganize);
    fixture = created;
    created.componentRef.setInput('eventId', 'event-1');
    created.detectChanges();
    await vi.waitFor(() => {
      created.detectChanges();
      const text = created.nativeElement.textContent ?? '';
      expect(
        state === 'pending'
          ? text.includes('Loading attendees')
          : state === 'error'
            ? text.includes('Attendees could not be loaded')
            : text.includes('Places filled'),
      ).toBe(true);
    });
    const root: unknown = created.nativeElement;
    if (!(root instanceof HTMLElement))
      throw new Error('Expected the organizer component root.');
    return root;
  };

  const actionsTrigger = (root: HTMLElement) =>
    root.querySelector<HTMLButtonElement>(
      'button[aria-label="Open event actions"]',
    );

  const downloadMenuItem = (label = 'Download roster') =>
    [
      ...document.querySelectorAll<HTMLAnchorElement>('a[role="menuitem"]'),
    ].find((link) => link.textContent?.trim() === label);

  afterEach(() => {
    fixture?.destroy();
    fixture = undefined;
    queryClient?.clear();
    queryClient = undefined;
    TestBed.resetTestingModule();
  });

  it('offers both registration workbooks once the overview loads', async () => {
    const root = await render('success');
    const trigger = actionsTrigger(root);

    expect(trigger).not.toBeNull();
    expect(downloadMenuItem()).toBeUndefined();

    trigger?.click();
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(downloadMenuItem()).toBeDefined();
    });
    const item = downloadMenuItem();

    expect(item?.getAttribute('href')).toBe(
      '/exports/events/event-1/registrations.xlsx',
    );
    expect(item?.hasAttribute('download')).toBe(true);
    expect(item?.textContent?.trim()).toBe('Download roster');
    const withAnswers = downloadMenuItem(
      'Download roster with registration answers',
    );
    expect(withAnswers?.getAttribute('href')).toBe(
      '/exports/events/event-1/registrations.xlsx?includeRegistrationAnswers=true',
    );
    expect(withAnswers?.hasAttribute('download')).toBe(true);
    expect(root.querySelector('app-event-registration-answers')).not.toBeNull();
  });

  it('offers only the plain roster to a viewer who may not read answers', async () => {
    const root = await render('receipt-only');

    actionsTrigger(root)?.click();
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(downloadMenuItem()).toBeDefined();
    });
    expect(
      downloadMenuItem('Download roster with registration answers'),
    ).toBeUndefined();
    expect(root.querySelector('app-event-registration-answers')).toBeNull();
  });

  it('hides the event actions menu while the overview is pending', async () => {
    const root = await render('pending');

    expect(actionsTrigger(root)).toBeNull();
  });

  it('hides the event actions menu when the overview failed to load', async () => {
    const root = await render('error');

    expect(actionsTrigger(root)).toBeNull();
  });
});
