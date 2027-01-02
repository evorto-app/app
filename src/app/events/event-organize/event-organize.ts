import type {
  EventsCancellableRegistrationStatus,
  EventsOrganizerAssignmentIssue,
  EventsRegistrationStatus,
} from '@shared/rpc-contracts/app-rpcs/events.rpcs';

import { Clipboard } from '@angular/cdk/clipboard';
import { PercentPipe } from '@angular/common';
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DOCUMENT,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatMenuModule } from '@angular/material/menu';
import { RouterLink } from '@angular/router';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import {
  faArrowLeft,
  faCopy,
  faEllipsisVertical,
  faFileExcel,
  faUserPlus,
} from '@fortawesome/duotone-regular-svg-icons';
import {
  RpcForbiddenError,
  RpcUnauthorizedError,
} from '@shared/errors/rpc-errors';
import {
  buildSelectableReceiptCountries,
  firstReceiptCountry,
  resolveReceiptCountrySettings,
} from '@shared/finance/receipt-countries';
import {
  registrationCancellationActionLabel,
  registrationCancellationCompletedLabel,
  registrationCancellationKind,
} from '@shared/registration-cancellation';
import { includeRegistrationAnswersParam } from '@shared/request-routing';
import {
  injectMutation,
  injectQuery,
  QueryClient,
  type QueryFilters,
} from '@tanstack/angular-query-experimental';
import { consola } from 'consola/browser';
import { firstValueFrom, map } from 'rxjs';

import { ConfigService } from '../../core/config.service';
import { AppRpc } from '../../core/effect-rpc-angular-client';
import { getErrorMessage } from '../../core/error-message';
import { NotificationService } from '../../core/notification.service';
import {
  injectTimezoneSuffix,
  TenantDatePipe,
} from '../../core/tenant-date.pipe';
import { ReceiptAmountPipe } from '../../finance/shared/receipt-amount.pipe';
import { receiptStatusLabel } from '../../finance/shared/receipt-status-label';
import { ContactLinksComponent } from '../contact-links/contact-links.component';
import {
  type RegistrationCancellationConfirmationData,
  RegistrationCancellationConfirmationDialogComponent,
} from '../registration-cancellation-confirmation-dialog.component';
import {
  AddOrganizerDialogComponent,
  type AddOrganizerDialogData,
  type AddOrganizerDialogResult,
  organizerEventEndedMessage,
} from './add-organizer-dialog.component';
import {
  ManualCheckInDialogComponent,
  type ManualCheckInDialogData,
  type ManualCheckInDialogResult,
} from './manual-check-in-dialog.component';
import {
  ReceiptSubmitDialogComponent,
  type ReceiptSubmitDialogData,
  ReceiptSubmitDialogResult,
  type ReceiptSubmitSaveOutcome,
} from './receipt-submit-dialog.component';

interface EventOrganizeStatsInput {
  capacity: number;
  checkedIn: number;
  registered: number;
}

export const computeEventOrganizeStats = (
  serverStats?: EventOrganizeStatsInput | null,
) => {
  const capacity = serverStats?.capacity ?? 0;
  const checkedIn = serverStats?.checkedIn ?? 0;
  const registered = serverStats?.registered ?? 0;

  return {
    capacity,
    capacityPercentage: capacity > 0 ? registered / capacity : 0,
    checkedIn,
    registered,
  };
};

interface EventOrganizeStateQueryKeys {
  eventDetails: readonly unknown[];
  organizerAccess: readonly unknown[];
  organizerOverview: readonly unknown[];
  registrationStatus: readonly unknown[];
  scannerAccess: readonly unknown[];
  userEvents: readonly unknown[];
}

interface ExactQueryInvalidator {
  invalidateQueries(
    filters: { exact: true; queryKey: readonly unknown[] },
    options: { throwOnError: true },
  ): Promise<unknown>;
}

export const invalidateEventOrganizeStateQueries = async (
  queryClient: ExactQueryInvalidator,
  queryKeys: EventOrganizeStateQueryKeys,
): Promise<void> => {
  await Promise.all(
    [
      queryKeys.organizerOverview,
      queryKeys.eventDetails,
      queryKeys.registrationStatus,
      queryKeys.organizerAccess,
      queryKeys.scannerAccess,
      queryKeys.userEvents,
    ].map((queryKey) =>
      queryClient.invalidateQueries(
        { exact: true, queryKey },
        { throwOnError: true },
      ),
    ),
  );
};

export const organizerGroupId = 'organizer-helper-team';

export const groupEventOrganizeRegistrationOptions = <
  RegistrationOption extends { organizingRegistration: boolean },
>(
  registrationOptions: readonly RegistrationOption[],
) =>
  [
    {
      emptyMessage: 'No organizer/helper sign-ups yet.',
      id: organizerGroupId,
      options: registrationOptions.filter(
        (option) => option.organizingRegistration,
      ),
      title: 'Organizer/helper team',
    },
    {
      emptyMessage: 'No attendee sign-ups yet.',
      id: 'participant-registrations',
      options: registrationOptions.filter(
        (option) => !option.organizingRegistration,
      ),
      title: 'Attendee sign-ups',
    },
  ] as const;

export type EventOrganizeEmailListGroup = keyof EventOrganizeEmailLists;

export type EventOrganizeEmailLists = ReturnType<
  typeof buildEventOrganizeEmailLists
>;

interface EventOrganizeEmailListOption {
  organizingRegistration: boolean;
  users: readonly {
    checkedIn: boolean;
    email: string;
    status: EventsRegistrationStatus;
  }[];
}

export const buildEventOrganizeEmailLists = (
  registrationOptions: readonly EventOrganizeEmailListOption[],
) => {
  const lists = {
    attendees: new Map<string, string>(),
    checkedIn: new Map<string, string>(),
    notCheckedIn: new Map<string, string>(),
    organizers: new Map<string, string>(),
  };
  const add = (list: Map<string, string>, email: string) => {
    const address = email.trim();
    const key = address.toLowerCase();
    if (address !== '' && !list.has(key)) list.set(key, address);
  };
  for (const option of registrationOptions) {
    for (const user of option.users) {
      if (user.status !== 'CONFIRMED') continue;
      if (option.organizingRegistration) {
        add(lists.organizers, user.email);
        continue;
      }
      add(lists.attendees, user.email);
      add(user.checkedIn ? lists.checkedIn : lists.notCheckedIn, user.email);
    }
  }

  return {
    attendees: [...lists.attendees.values()],
    checkedIn: [...lists.checkedIn.values()],
    notCheckedIn: [...lists.notCheckedIn.values()],
    organizers: [...lists.organizers.values()],
  };
};

const eventOrganizeEmailListActions = [
  {
    accessibleName: 'Copy email addresses of organizers',
    group: 'organizers',
    label: 'Organizers',
  },
  {
    accessibleName: 'Copy email addresses of attendees',
    group: 'attendees',
    label: 'Attendees',
  },
  {
    accessibleName: 'Copy email addresses of attendees checked in',
    group: 'checkedIn',
    label: 'Checked in',
  },
  {
    accessibleName: 'Copy email addresses of attendees not checked in',
    group: 'notCheckedIn',
    label: 'Not checked in',
  },
] as const satisfies readonly {
  accessibleName: string;
  group: EventOrganizeEmailListGroup;
  label: string;
}[];

export interface EventOrganizeParticipant {
  addonPurchases: readonly {
    quantity: number;
    title: string;
    unitPrice: number;
  }[];
  checkedIn: boolean;
  email: string;
  firstName: string;
  lastName: string;
  manualApprovalAvailable: boolean;
  paymentPending: boolean;
  paymentSetupRequired: boolean;
  registrationId: string;
  remainingGuestCount: number;
  status: EventsRegistrationStatus;
  userId: string;
}

export const organizerRegistrationActionDisabled = ({
  checkedIn,
  mutationPending,
}: {
  checkedIn: boolean;
  mutationPending: boolean;
}): boolean => checkedIn || mutationPending;

export const manualCheckInSuccessMessage = ({
  attendeeName,
  result,
}: {
  attendeeName: string;
  result: ManualCheckInDialogResult;
}): string => {
  if (result.checkedInGuestCount === 0) {
    return result.alreadyCheckedIn
      ? `${attendeeName} was already checked in`
      : `${attendeeName} is checked in`;
  }
  if (!result.alreadyCheckedIn) {
    return result.checkedInGuestCount === 1
      ? `${attendeeName} and 1 guest are checked in`
      : `${attendeeName} and ${result.checkedInGuestCount} guests are checked in`;
  }
  return result.checkedInGuestCount === 1
    ? `1 guest of ${attendeeName} is checked in`
    : `${result.checkedInGuestCount} guests of ${attendeeName} are checked in`;
};

export type OrganizerManualCheckInAction =
  'checkIn' | 'checkInGuests' | 'viewCheckInHistory';

export const organizerManualCheckInAction = ({
  canCheckInManually,
  checkedIn,
  remainingGuestCount,
  selfUserId,
  status,
  userId,
}: {
  canCheckInManually: boolean;
  checkedIn: boolean;
  remainingGuestCount: number;
  selfUserId: null | string;
  status: EventsRegistrationStatus;
  userId: string;
}): null | OrganizerManualCheckInAction => {
  if (
    !canCheckInManually ||
    status !== 'CONFIRMED' ||
    selfUserId === null ||
    selfUserId === userId
  ) {
    return null;
  }
  if (!checkedIn) {
    return 'checkIn';
  }
  return remainingGuestCount > 0 ? 'checkInGuests' : 'viewCheckInHistory';
};

export const organizerRegistrationApprovalDisabled = ({
  manualApprovalAvailable,
  mutationPending,
  paymentSetupRequired,
}: {
  manualApprovalAvailable: boolean;
  mutationPending: boolean;
  paymentSetupRequired: boolean;
}): boolean =>
  mutationPending || !manualApprovalAvailable || paymentSetupRequired;

export const organizerRegistrationApprovalLabel = ({
  approvalPending,
}: {
  approvalPending: boolean;
}): string => (approvalPending ? 'Approving…' : 'Approve application');

export const organizerRegistrationCancellationActionLabel = ({
  paymentPending,
  status,
}: {
  readonly paymentPending: boolean;
  readonly status: EventsCancellableRegistrationStatus;
}): string =>
  registrationCancellationActionLabel(
    registrationCancellationKind({ paymentPending, status }),
  );

const organizerAssignmentIssueMessages = {
  eventEnded: organizerEventEndedMessage,
  eventNotPublished: 'Publish the event before adding organizers.',
  noAssignableOrganizerOption:
    'To add an organizer, you need a free organizer choice without sign-up questions.',
} as const satisfies Record<EventsOrganizerAssignmentIssue, string>;

export const organizerAssignmentIssueMessage = (
  issue: EventsOrganizerAssignmentIssue,
): string => organizerAssignmentIssueMessages[issue];

export const receiptSubmissionActionDisabled = ({
  submissionUnavailable,
  submitPending,
  uploadPending,
}: {
  submissionUnavailable: boolean;
  submitPending: boolean;
  uploadPending: boolean;
}): boolean => submissionUnavailable || submitPending || uploadPending;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ContactLinksComponent,
    TenantDatePipe,
    FontAwesomeModule,
    MatButtonModule,
    MatMenuModule,
    PercentPipe,
    ReceiptAmountPipe,
    RouterLink,
  ],
  selector: 'app-event-organize',
  templateUrl: './event-organize.html',
})
export class EventOrganize {
  protected readonly timezoneSuffix = injectTimezoneSuffix();
  eventId = input.required<string>();

  private readonly rpc = AppRpc.injectClient();
  protected readonly approveRegistrationMutation = injectMutation(() =>
    this.rpc.events.approveRegistration.mutationOptions(),
  );
  protected readonly cancelRegistrationMutation = injectMutation(() =>
    this.rpc.events.cancelEventRegistration.mutationOptions(),
  );
  protected readonly removeOrganizerMutation = injectMutation(() => ({
    ...this.rpc.events.removeOrganizer.mutationOptions(),
    // A removal confirmed offline must never be queued for reconnect.
    networkMode: 'always' as const,
  }));
  /** Any write that changes one person's sign-up from this list. */
  protected readonly registrationWritePending = computed(
    () =>
      this.approveRegistrationMutation.isPending() ||
      this.cancelRegistrationMutation.isPending() ||
      this.removeOrganizerMutation.isPending(),
  );
  protected readonly eventQuery = injectQuery(() =>
    this.rpc.events.findOne.queryOptions({ id: this.eventId() }),
  );
  protected readonly emailListActions = eventOrganizeEmailListActions;
  protected readonly emailLists = computed(() =>
    buildEventOrganizeEmailLists(
      this.organizerOverviewQuery.isSuccess()
        ? this.organizerOverviewQuery.data().registrationOptions
        : [],
    ),
  );
  protected readonly event = computed(() => this.eventQuery.data());
  private readonly eventStart = computed(() =>
    Date.parse(this.event()?.start ?? ''),
  );
  private readonly eventEnd = computed(() =>
    Date.parse(this.event()?.end ?? ''),
  );
  protected readonly beforeEventStart = signal(false);
  private readonly eventEnded = signal(false);

  // Recheck the clock on interaction even if a background tab delayed the timer.
  private readonly hasEnded = () =>
    this.eventEnded() || Date.now() >= this.eventEnd();

  protected readonly faArrowLeft = faArrowLeft;
  protected readonly maybeSelfQuery = injectQuery(() =>
    this.rpc.users.maybeSelf.queryOptions(),
  );
  protected readonly faCopy = faCopy;
  protected readonly faEllipsisVertical = faEllipsisVertical;
  protected readonly faFileExcel = faFileExcel;
  protected readonly faUserPlus = faUserPlus;
  protected readonly organizerOverviewQuery = injectQuery(() =>
    this.rpc.events.getOrganizeOverview.queryOptions({
      eventId: this.eventId(),
    }),
  );
  protected readonly organizerAssignment = computed(() => {
    if (!this.organizerOverviewQuery.isSuccess()) return null;
    const assignment = this.organizerOverviewQuery.data().organizerAssignment;
    if (!assignment) return null;
    return this.eventEnded() && assignment.issue !== 'eventNotPublished'
      ? { ...assignment, issue: 'eventEnded' as const }
      : assignment;
  });
  protected readonly organizerAssignmentIssueMessage =
    organizerAssignmentIssueMessage;
  protected readonly organizerGroupId = organizerGroupId;
  protected readonly phoneNumbersEnabled = computed(
    () =>
      this.organizerOverviewQuery.isSuccess() &&
      this.organizerOverviewQuery
        .data()
        .registrationOptions.some((option) => option.canApproveRegistrations),
  );
  protected readonly phoneNumbersQuery = injectQuery(() => ({
    ...this.rpc.eventContacts.attendeePhoneNumbers.queryOptions({
      eventId: this.eventId(),
    }),
    // Shared numbers must not stay cached once the page is left.
    enabled: this.phoneNumbersEnabled(),
    gcTime: 0,
  }));
  protected readonly phoneNumbersByRegistrationId = computed(
    (): ReadonlyMap<string, string> =>
      this.phoneNumbersEnabled() && this.phoneNumbersQuery.isSuccess()
        ? new Map(
            this.phoneNumbersQuery
              .data()
              .map((entry) => [entry.registrationId, entry.phoneNumber]),
          )
        : new Map(),
  );
  protected readonly organizerRegistrationActionDisabled =
    organizerRegistrationActionDisabled;
  protected readonly organizerRegistrationApprovalDisabled =
    organizerRegistrationApprovalDisabled;
  protected readonly organizerRegistrationApprovalLabel =
    organizerRegistrationApprovalLabel;
  protected readonly organizerRegistrationCancellationActionLabel =
    organizerRegistrationCancellationActionLabel;
  protected readonly receiptCreateUploadMutation = injectMutation(() =>
    this.rpc.finance.receiptMedia.createUpload.mutationOptions(),
  );
  protected readonly receiptDialogOpen = signal(false);
  protected readonly receiptFinalizeUploadMutation = injectMutation(() =>
    this.rpc.finance.receiptMedia.finalizeUpload.mutationOptions(),
  );
  protected readonly receiptReconciliationMessage = signal<null | string>(null);
  protected readonly receiptReconciliationPending = signal(false);

  protected readonly receiptsByEventQuery = injectQuery(() =>
    this.rpc.finance.receipts.byEvent.queryOptions({
      eventId: this.eventId(),
    }),
  );
  protected readonly receiptStatusLabel = receiptStatusLabel;
  protected readonly receiptSubmissionActionDisabled =
    receiptSubmissionActionDisabled;
  protected readonly receiptSubmissionUnavailableMessage = computed(() => {
    const event = this.event();
    if (!event) {
      return 'Receipts can be added after the event has loaded.';
    }

    if (!this.receiptsByEventQuery.isSuccess()) {
      return 'Receipt history must load before a receipt can be added.';
    }

    return null;
  });
  protected readonly receiptUploadPending = signal(false);
  protected readonly registrationsExportUrl = computed(
    () =>
      `/exports/events/${encodeURIComponent(this.eventId())}/registrations.xlsx`,
  );
  protected readonly registrationsWithAnswersExportUrl = computed(
    () =>
      `${this.registrationsExportUrl()}?${includeRegistrationAnswersParam}=true`,
  );
  protected readonly registrationGroups = computed(() =>
    groupEventOrganizeRegistrationOptions(
      this.organizerOverviewQuery.data()?.registrationOptions ?? [],
    ),
  );
  protected readonly stats = computed(() =>
    computeEventOrganizeStats(this.organizerOverviewQuery.data()?.stats),
  );
  protected readonly submitReceiptMutation = injectMutation(() =>
    this.rpc.finance.receipts.submit.mutationOptions(),
  );

  protected readonly uncertainReceiptSubmission = signal<null | {
    eventId: string;
  }>(null);
  private readonly approvalPendingRegistrationId = signal<null | string>(null);
  private readonly clipboard = inject(Clipboard);
  private readonly config = inject(ConfigService);

  private readonly dialog = inject(MatDialog);

  private readonly notifications = inject(NotificationService);
  private readonly queryClient = inject(QueryClient);

  constructor() {
    const document = inject(DOCUMENT);
    afterRenderEffect((onCleanup) => {
      const start = this.eventStart();
      const end = this.eventEnd();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const refresh = () => {
        clearTimeout(timer);
        const now = Date.now();
        this.beforeEventStart.set(now < start);
        this.eventEnded.set(now >= end);
        const remaining = (now < start ? start : end) - now;
        if (remaining > 0) {
          // Browser timers overflow for events more than about 25 days away.
          timer = setTimeout(refresh, Math.min(remaining, 2_147_483_647));
        }
      };
      refresh();
      document.addEventListener('visibilitychange', refresh);
      onCleanup(() => {
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', refresh);
      });
    });
    effect(() => {
      const event = this.event();
      if (event) {
        this.config.updateTitle(`Organize ${event.title}`);
      }
    });
  }

  protected approvalPending(registrationId: string): boolean {
    return this.approvalPendingRegistrationId() === registrationId;
  }

  protected approveRegistration(
    registration: Pick<
      EventOrganizeParticipant,
      'manualApprovalAvailable' | 'paymentSetupRequired' | 'registrationId'
    >,
  ) {
    if (
      organizerRegistrationApprovalDisabled({
        manualApprovalAvailable: registration.manualApprovalAvailable,
        mutationPending: this.registrationWritePending(),
        paymentSetupRequired: registration.paymentSetupRequired,
      })
    ) {
      return;
    }

    this.approvalPendingRegistrationId.set(registration.registrationId);
    this.approveRegistrationMutation.mutate(
      {
        eventId: this.eventId(),
        registrationId: registration.registrationId,
      },
      {
        onError: (error) => {
          this.notifications.showError(
            getErrorMessage(
              error,
              'The approval result could not be confirmed. Check the current sign-up status before trying again.',
              [
                'EventRegistrationConflictError',
                'EventRegistrationNotFoundError',
              ],
            ),
          );
        },
        onSettled: async () => {
          try {
            await this.invalidateOrganizerState();
          } finally {
            this.approvalPendingRegistrationId.set(null);
          }
        },
        onSuccess: (result) => {
          this.notifications.showSuccess(
            result.status === 'confirmed'
              ? 'Ticket confirmed'
              : 'Application approved. Payment is required before confirmation.',
          );
        },
      },
    );
  }

  protected async cancelRegistration(
    registration: Pick<
      EventOrganizeParticipant,
      | 'checkedIn'
      | 'firstName'
      | 'lastName'
      | 'paymentPending'
      | 'registrationId'
      | 'status'
      | 'userId'
    >,
    organizingRegistration = false,
  ): Promise<void> {
    const expectedPaymentPending = registration.paymentPending;
    const expectedStatus = registration.status;
    const expectedUserId = registration.userId;
    if (expectedStatus === 'CANCELLED') {
      return;
    }
    if (
      organizerRegistrationActionDisabled({
        checkedIn: registration.checkedIn,
        mutationPending: this.registrationWritePending(),
      })
    ) {
      return;
    }

    const confirmed = await firstValueFrom(
      this.dialog
        .open<
          RegistrationCancellationConfirmationDialogComponent,
          RegistrationCancellationConfirmationData,
          boolean
        >(RegistrationCancellationConfirmationDialogComponent, {
          data: {
            actor: 'organizer',
            participantName: `${registration.firstName} ${registration.lastName}`,
            paymentPending: expectedPaymentPending,
            status: expectedStatus,
          },
          width: 'min(32rem, calc(100vw - 2rem))',
        })
        .afterClosed(),
    );
    if (confirmed !== true) {
      return;
    }
    if (
      organizingRegistration &&
      expectedStatus === 'CONFIRMED' &&
      !this.confirmOrganizerCancellationTime()
    ) {
      return;
    }
    if (
      organizerRegistrationActionDisabled({
        checkedIn: registration.checkedIn,
        mutationPending: this.registrationWritePending(),
      })
    ) {
      return;
    }

    this.cancelRegistrationMutation.mutate(
      {
        eventId: this.eventId(),
        expectedPaymentPending,
        expectedStatus,
        expectedUserId,
        registrationId: registration.registrationId,
      },
      {
        onError: (error) =>
          this.reportOrganizerWriteFailure(
            error,
            'The cancellation outcome could not be confirmed. Load the page again to check the current sign-up status before trying again.',
          ),
        onSuccess: () =>
          this.reportOrganizerWriteSuccess(
            registrationCancellationCompletedLabel(
              registrationCancellationKind({
                paymentPending: expectedPaymentPending,
                status: expectedStatus,
              }),
            ),
          ),
      },
    );
  }

  protected async removeOrganizer(
    registration: Pick<
      EventOrganizeParticipant,
      | 'addonPurchases'
      | 'checkedIn'
      | 'firstName'
      | 'lastName'
      | 'paymentPending'
      | 'registrationId'
      | 'status'
      | 'userId'
    >,
  ): Promise<void> {
    if (
      registration.status !== 'CONFIRMED' ||
      organizerRegistrationActionDisabled({
        checkedIn: registration.checkedIn,
        mutationPending: this.registrationWritePending(),
      })
    ) {
      return;
    }
    const name = `${registration.firstName} ${registration.lastName}`;

    const confirmed = await firstValueFrom(
      this.dialog
        .open<
          RegistrationCancellationConfirmationDialogComponent,
          RegistrationCancellationConfirmationData,
          boolean
        >(RegistrationCancellationConfirmationDialogComponent, {
          data: {
            actor: 'organizer',
            participantName: name,
            paymentPending: registration.paymentPending,
            removalRefundMayApply: registration.addonPurchases.some(
              (purchase) => purchase.unitPrice > 0,
            ),
            removeOrganizer: true,
            status: registration.status,
          },
          width: 'min(32rem, calc(100vw - 2rem))',
        })
        .afterClosed(),
    );
    if (
      confirmed !== true ||
      !this.confirmOrganizerCancellationTime() ||
      organizerRegistrationActionDisabled({
        checkedIn: registration.checkedIn,
        mutationPending: this.registrationWritePending(),
      })
    ) {
      return;
    }

    this.removeOrganizerMutation.mutate(
      {
        eventId: this.eventId(),
        expectedUserId: registration.userId,
        registrationId: registration.registrationId,
      },
      {
        onError: (error) =>
          this.reportOrganizerWriteFailure(
            error,
            error instanceof RpcForbiddenError
              ? 'You do not have permission to remove this organizer.'
              : 'The removal outcome could not be confirmed. Load the page again to check the current sign-up status before trying again.',
          ),
        onSuccess: () =>
          this.reportOrganizerWriteSuccess(
            `${name} was removed from the organizer team`,
          ),
      },
    );
  }

  protected async openAddOrganizerDialog(): Promise<void> {
    const assignment = this.organizerAssignment();
    if (assignment === null || assignment.issue !== null || this.hasEnded()) {
      return;
    }
    const result = await firstValueFrom(
      this.dialog
        .open<
          AddOrganizerDialogComponent,
          AddOrganizerDialogData,
          AddOrganizerDialogResult
        >(AddOrganizerDialogComponent, {
          data: {
            eventId: this.eventId(),
            hasEnded: this.hasEnded,
            options: () => this.organizerAssignment()?.options ?? [],
            refresh: () => {
              void this.organizerOverviewQuery.refetch({
                cancelRefetch: false,
              });
            },
            refreshFailed: this.organizerOverviewQuery.isRefetchError,
            refreshing: this.organizerOverviewQuery.isFetching,
          },
          width: 'min(32rem, calc(100vw - 2rem))',
        })
        .afterClosed(),
    );
    if (result) {
      await this.reportOrganizerWriteSuccess(
        `${result.name} was added as an organizer`,
      );
    }
  }

  protected async checkInRegistration(
    registration: Pick<
      EventOrganizeParticipant,
      'firstName' | 'lastName' | 'registrationId' | 'userId'
    >,
    mode: ManualCheckInDialogData['mode'],
  ): Promise<void> {
    const attendeeName = `${registration.firstName} ${registration.lastName}`;
    const queryKey = this.rpc.events.getOrganizeOverview.queryKey({
      eventId: this.eventId(),
    });
    const dialogRef = this.dialog.open<
      ManualCheckInDialogComponent,
      ManualCheckInDialogData,
      ManualCheckInDialogResult
    >(ManualCheckInDialogComponent, {
      data: {
        attendeeName,
        mode,
        registrationId: registration.registrationId,
        userId: registration.userId,
      },
      width: 'min(32rem, calc(100vw - 2rem))',
    });
    const { result, unconfirmed } = await firstValueFrom(
      dialogRef.beforeClosed().pipe(
        map((result) => ({
          result,
          unconfirmed: dialogRef.componentInstance.checkInUnconfirmed(),
        })),
      ),
    );
    if (!result && !unconfirmed) {
      return;
    }

    if (result) {
      this.notifications.showSuccess(
        manualCheckInSuccessMessage({ attendeeName, result }),
      );
    }
    try {
      await this.queryClient.invalidateQueries(
        { exact: true, queryKey },
        { throwOnError: true },
      );
    } catch (error) {
      consola
        .withTag('app/event-organize')
        .error('The organizer view could not refresh after check-in', error);
      this.notifications.showError(
        'The page could not be updated. Load the page again to check the current sign-up details.',
      );
    }
  }

  protected manualCheckInAction(
    user: Pick<
      EventOrganizeParticipant,
      'checkedIn' | 'remainingGuestCount' | 'status'
    > & {
      userId: string;
    },
    registrationOption: { readonly canCheckInManually: boolean },
  ): null | OrganizerManualCheckInAction {
    return organizerManualCheckInAction({
      canCheckInManually: registrationOption.canCheckInManually,
      checkedIn: user.checkedIn,
      remainingGuestCount: user.remainingGuestCount,
      selfUserId: this.maybeSelfQuery.data()?.id ?? null,
      status: user.status,
      userId: user.userId,
    });
  }

  protected copyEmailList(group: EventOrganizeEmailListGroup): void {
    const addresses = this.emailLists()[group];
    if (addresses.length === 0) return;

    // Mail clients can parse these characters as recipient list syntax.
    if (addresses.some((address) => /[,;<>:"()\\]/.test(address))) {
      this.notifications.showError(
        'The list contains a contact email address that can’t be copied. Ask the person to check their contact email.',
      );
      return;
    }

    if (this.clipboard.copy(addresses.join(', '))) {
      this.notifications.showSuccess(
        `${addresses.length} email address${addresses.length === 1 ? '' : 'es'} copied`,
      );
      return;
    }
    this.notifications.showError(
      'The email addresses could not be copied. Try again.',
    );
  }

  protected async openReceiptDialog(): Promise<void> {
    if (
      this.receiptDialogOpen() ||
      this.uncertainReceiptSubmission() !== null ||
      this.receiptReconciliationPending() ||
      receiptSubmissionActionDisabled({
        submissionUnavailable: !!this.receiptSubmissionUnavailableMessage(),
        submitPending: this.submitReceiptMutation.isPending(),
        uploadPending: this.receiptUploadPending(),
      })
    ) {
      return;
    }

    const eventId = this.eventId();
    const receiptCountrySettings = resolveReceiptCountrySettings(
      this.config.tenant.receiptSettings,
    );
    const countries = buildSelectableReceiptCountries(receiptCountrySettings);
    this.receiptDialogOpen.set(true);
    try {
      const dialogReference = this.dialog.open<
        ReceiptSubmitDialogComponent,
        ReceiptSubmitDialogData,
        ReceiptSubmitDialogResult
      >(ReceiptSubmitDialogComponent, {
        data: {
          countries,
          defaultCountry: firstReceiptCountry(
            receiptCountrySettings.receiptCountries,
          ),
          save: async (result): Promise<ReceiptSubmitSaveOutcome> => {
            let attachment: { fileName: string; uploadId: string };
            try {
              attachment = await this.prepareAttachment(
                result.file,
                result.attachmentName,
                eventId,
              );
            } catch (error) {
              return {
                ...this.receiptActionErrorOutcome(
                  error,
                  'The receipt file upload outcome could not be confirmed. Receipt submission has not started. Your file and entries are still here.',
                ),
                retryAllowed: true,
              };
            }

            const pendingSubmission = { eventId };
            this.uncertainReceiptSubmission.set(pendingSubmission);
            this.receiptReconciliationMessage.set(null);
            try {
              await this.submitReceiptMutation.mutateAsync({
                attachment,
                eventId,
                fields: {
                  ...result.fields,
                  receiptDate: result.fields.receiptDate,
                },
              });
            } catch (error) {
              const outcome = this.receiptActionErrorOutcome(
                error,
                'The receipt submission outcome could not be confirmed. Your file and entries are still here. Close this dialog, then select Show latest receipts before adding another receipt.',
              );
              if (
                outcome.retryAllowed &&
                this.uncertainReceiptSubmission() === pendingSubmission
              ) {
                this.uncertainReceiptSubmission.set(null);
              }
              return outcome;
            }
            if (this.uncertainReceiptSubmission() === pendingSubmission) {
              this.uncertainReceiptSubmission.set(null);
            }

            try {
              await this.refreshReceiptLists(eventId);
            } catch {
              return {
                message:
                  'The receipt was submitted, but the receipt lists could not be updated. Close this dialog and load the event page again to see it.',
                submitted: true,
              };
            }
            return { submitted: true };
          },
        },
        width: '640px',
      });
      const result = await firstValueFrom(dialogReference.afterClosed());
      if (result) this.notifications.showSuccess('Receipt submitted');
    } finally {
      this.receiptDialogOpen.set(false);
    }
  }

  protected async reconcileReceiptSubmission(): Promise<void> {
    const pendingSubmission = this.uncertainReceiptSubmission();
    if (
      !pendingSubmission ||
      this.receiptDialogOpen() ||
      this.submitReceiptMutation.isPending() ||
      this.receiptReconciliationPending()
    ) {
      return;
    }

    this.receiptReconciliationPending.set(true);
    this.receiptReconciliationMessage.set(null);
    try {
      await this.refreshReceiptLists(pendingSubmission.eventId, true);
      if (this.uncertainReceiptSubmission() === pendingSubmission) {
        this.uncertainReceiptSubmission.set(null);
        this.receiptReconciliationMessage.set(
          pendingSubmission.eventId === this.eventId()
            ? 'The latest receipt lists have loaded. Check whether the previous submission is listed before adding another receipt for the same expense.'
            : 'The latest receipt lists for the original event have loaded. Return to that event and check whether the previous submission is listed before adding another receipt for the same expense.',
        );
      }
    } catch {
      if (this.uncertainReceiptSubmission() === pendingSubmission) {
        this.receiptReconciliationMessage.set(
          'The latest receipt lists could not be loaded. Adding another receipt remains unavailable. Select Show latest receipts again, or load the original event page again to check its receipts.',
        );
      }
    } finally {
      this.receiptReconciliationPending.set(false);
    }
  }

  protected readonly showOrganizerRow = (
    index: number,
    row: { type?: string },
  ) => row?.type !== 'Registration Option';

  protected readonly showRegistrationOptionRow = (
    index: number,
    row: { type?: string },
  ) => row?.type === 'Registration Option';

  private confirmOrganizerCancellationTime(): boolean {
    if (Date.now() < this.eventStart()) return true;
    this.beforeEventStart.set(false);
    this.notifications.showError(
      'This organizer ticket can only be cancelled before the event starts.',
    );
    return false;
  }

  private async reportOrganizerWriteFailure(
    error: unknown,
    fallback: string,
  ): Promise<void> {
    try {
      await this.invalidateOrganizerState();
    } catch (refreshError) {
      // Callers do not await this, so a failed refresh must not escape as an
      // unhandled rejection; the write error below is what the person needs.
      consola
        .withTag('app/event-organize')
        .error(
          'Organizer change failed and the organizer view could not refresh',
          refreshError,
        );
    }
    this.notifications.showError(
      getErrorMessage(error, fallback, [
        'EventRegistrationConflictError',
        'EventRegistrationNotFoundError',
      ]),
    );
  }

  private async reportOrganizerWriteSuccess(
    completedMessage: string,
  ): Promise<void> {
    try {
      await this.invalidateOrganizerState();
    } catch (error) {
      consola
        .withTag('app/event-organize')
        .error(
          'Organizer change succeeded but the organizer view could not refresh',
          error,
        );
      this.notifications.showError(
        `${completedMessage}. The page could not be updated. Load the page again to check the current sign-up details.`,
      );
      return;
    }
    this.notifications.showSuccess(completedMessage);
  }

  private async invalidateOrganizerState(): Promise<void> {
    const eventId = this.eventId();
    await invalidateEventOrganizeStateQueries(this.queryClient, {
      eventDetails: this.rpc.events.findOne.queryKey({ id: eventId }),
      organizerAccess: this.rpc.events.canOrganize.queryKey({ eventId }),
      organizerOverview: this.rpc.events.getOrganizeOverview.queryKey({
        eventId,
      }),
      registrationStatus: this.rpc.events.getRegistrationStatus.queryKey({
        eventId,
      }),
      scannerAccess: this.rpc.users.canUseScanner.queryKey(),
      userEvents: this.rpc.users.events.queryKey(),
    });
    // Approving or cancelling changes whose shared number may be shown.
    if (this.phoneNumbersEnabled()) await this.phoneNumbersQuery.refetch();
  }

  private async prepareAttachment(
    file: File,
    attachmentName: string,
    eventId: string,
  ) {
    const originalUpload = await this.uploadReceiptOriginal(file, eventId);

    return {
      fileName: attachmentName,
      uploadId: originalUpload.uploadId,
    };
  }

  private receiptActionErrorOutcome(
    error: unknown,
    fallback: string,
  ): Extract<ReceiptSubmitSaveOutcome, { submitted: false }> {
    if (error instanceof RpcUnauthorizedError) {
      return {
        message:
          'Sign in again and check your membership in this organization before submitting. Your file and entries are still here.',
        retryAllowed: true,
        submitted: false,
      };
    }
    if (error instanceof RpcForbiddenError) {
      return {
        message:
          'You do not have permission to add this receipt. Your file and entries are still here.',
        retryAllowed: true,
        submitted: false,
      };
    }
    const message = getErrorMessage(error, fallback, [
      'RpcBadRequestError',
      'FinanceReceiptNotFoundError',
      'FinanceResourceNotFoundError',
      'ReceiptMediaBadRequestError',
      'ReceiptMediaServiceUnavailableError',
    ]);
    return { message, retryAllowed: message !== fallback, submitted: false };
  }

  private async refreshReceiptLists(
    eventId: string,
    reconcile = false,
  ): Promise<void> {
    const filters: QueryFilters[] = [
      { queryKey: this.rpc.finance.receipts.byEvent.queryKey({ eventId }) },
      this.rpc.queryFilter(['finance', 'receipts', 'my']),
      this.rpc.queryFilter(['finance', 'receipts', 'pendingApprovalGrouped']),
    ];
    const reads = filters.map(async (filter, index) => {
      const includeInactive = reconcile && index === 0;
      const invalidation = this.queryClient.invalidateQueries(
        includeInactive
          ? { ...filter, exact: true, refetchType: 'all' }
          : filter,
        { throwOnError: true },
      );
      const admittedQueries = this.queryClient
        .getQueryCache()
        .findAll(
          includeInactive
            ? { ...filter, exact: true, type: 'all' }
            : { ...filter, type: 'active' },
        )
        .filter((query) => !query.isDisabled() && !query.isStatic());
      const admittedReads = admittedQueries
        .filter((query) => query.state.fetchStatus === 'fetching')
        .map((query) => query.promise);
      const results = await Promise.allSettled([
        invalidation,
        ...admittedReads,
      ]);
      const failures: unknown[] = [];
      for (const settled of results) {
        if (settled.status === 'rejected') failures.push(settled.reason);
      }
      if (
        (includeInactive && admittedQueries.length === 0) ||
        admittedQueries.some(
          (query) =>
            query.state.fetchStatus !== 'idle' ||
            query.state.status !== 'success' ||
            query.state.isInvalidated,
        )
      ) {
        failures.push(new Error('A receipt follow-up read did not complete'));
      }
      if (failures.length > 0)
        throw new AggregateError(failures, 'Receipt follow-up reads failed');
    });
    const results = await Promise.allSettled(reads);
    const failures: unknown[] = [];
    for (const settled of results) {
      if (settled.status === 'rejected') failures.push(settled.reason);
    }
    if (failures.length > 0)
      throw new AggregateError(failures, 'Receipt follow-up reads failed');
  }

  private async uploadReceiptOriginal(
    file: File,
    eventId: string,
  ): Promise<{ uploadId: string }> {
    this.receiptUploadPending.set(true);
    try {
      const upload = await this.receiptCreateUploadMutation.mutateAsync({
        eventId,
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
      });
      const formData = new FormData();
      for (const [name, value] of Object.entries(upload.fields)) {
        formData.append(name, value);
      }
      formData.append('file', file, file.name);

      const response = await fetch(upload.url, {
        body: formData,
        credentials: 'omit',
        method: 'POST',
        mode: 'cors',
      });
      if (!response.ok) {
        throw new Error('The receipt file could not be uploaded. Try again.');
      }

      return await this.receiptFinalizeUploadMutation.mutateAsync({
        uploadId: upload.uploadId,
      });
    } finally {
      this.receiptUploadPending.set(false);
    }
  }
}
