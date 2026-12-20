import type {
  EventsPurchaseRegistrationAddonResult,
  EventsRegistrationAddonRecord,
  EventsRegistrationStatus,
  EventsRegistrationStatusRecord,
} from '@shared/rpc-contracts/app-rpcs/events.rpcs';

import { CurrencyPipe, DOCUMENT, NgOptimizedImage } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  Injectable,
  input,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { NumberStepperComponent } from '@app/shared/components/controls/number-stepper/number-stepper.component';
import {
  registrationCancellationFailureMessage,
  registrationCancellationKind,
} from '@shared/registration-cancellation';
import { RegistrationTransfersRpcError } from '@shared/rpc-contracts/app-rpcs/registration-transfers.errors';
import { normalizeStripeCheckoutUrl } from '@shared/stripe-checkout-url';
import { isWebUrl } from '@shared/web-url';
import {
  injectMutation,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { Schema } from 'effect';
import { firstValueFrom } from 'rxjs';

import { AppRpc } from '../../core/effect-rpc-angular-client';
import { getErrorMessage } from '../../core/error-message';
import { PriceWithTaxComponent } from '../../shared/components/inclusive-price-label/price-with-tax.component';
import { EventDetailTimeComponent } from '../event-detail-time.component';
import { EventOrganizerContactsComponent } from '../event-organizer-contacts/event-organizer-contacts.component';
import {
  type RegistrationCancellationConfirmationData,
  RegistrationCancellationConfirmationDialogComponent,
} from '../registration-cancellation-confirmation-dialog.component';
import {
  clampRegistrationAddonQuantity,
  reconcileRegistrationAddonPurchaseAttempts,
  registrationAddonHasCanonicalPendingOrder,
  registrationAddonKey,
  type RegistrationAddonPurchaseAttempt,
  registrationAddonPurchaseBlockedCopy,
  registrationHasPendingAddonPayment,
  resolveRegistrationAddonPurchaseAttempt,
} from './event-active-registration-addon-purchase';
import {
  EventRegistrationTransferDialogComponent,
  type EventRegistrationTransferDialogData,
} from './event-registration-transfer-dialog.component';

interface RegistrationAddonPurchaseNotice {
  readonly kind: 'completed' | 'error' | 'pending';
  readonly message: string;
}

const withoutRecordEntry = <Value>(
  record: Readonly<Record<string, Value>>,
  key: string,
): Readonly<Record<string, Value>> =>
  Object.fromEntries(
    Object.entries(record).filter(([entryKey]) => entryKey !== key),
  );

interface RegistrationStatusQueryData {
  readonly isRegistered: boolean;
  readonly registrations: readonly EventsRegistrationStatusRecord[];
}

type RegistrationTransferBlockedReason =
  EventsRegistrationStatusRecord['transferBlockedReason'];

const isRegistrationTransferRpcError = Schema.is(RegistrationTransfersRpcError);

export const registrationTransferCancellationErrorCopy = (
  error: unknown,
): string => {
  if (!isRegistrationTransferRpcError(error)) {
    return 'We could not confirm whether the transfer was cancelled. Load the page again to check its current status before trying again.';
  }

  switch (error._tag) {
    case 'RegistrationTransferConflictError':
    case 'RegistrationTransferNotFoundError': {
      return error.message;
    }
    case 'RegistrationTransferInternalError': {
      return 'We could not confirm whether the transfer was cancelled. Load the page again to check its current status before trying again.';
    }
    case 'RegistrationTransferUnauthorizedError': {
      return 'Sign in to cancel this transfer. Nothing changed.';
    }
  }
};

export const registrationTransferOfferErrorCopy = (error: unknown): string => {
  if (!isRegistrationTransferRpcError(error)) {
    return 'We could not confirm whether the transfer offer was created. Load the page again to check for an existing offer before trying again.';
  }

  switch (error._tag) {
    case 'RegistrationTransferConflictError':
    case 'RegistrationTransferNotFoundError': {
      return error.message;
    }
    case 'RegistrationTransferInternalError': {
      return 'We could not confirm whether the transfer offer was created. Load the page again to check for an existing offer before trying again.';
    }
    case 'RegistrationTransferUnauthorizedError': {
      return 'Sign in to create a transfer offer. Nothing changed.';
    }
  }
};

@Injectable({ providedIn: 'root' })
export class EventActiveRegistrationOperations {
  private readonly rpc = AppRpc.injectClient();

  cancelRegistration() {
    return this.rpc.events.cancelRegistration.mutationOptions();
  }

  cancelTransfer() {
    return this.rpc.registrationTransfers.cancel.mutationOptions();
  }

  createTransfer() {
    return this.rpc.registrationTransfers.createOffer.mutationOptions();
  }

  eventListFilter() {
    return this.rpc.queryFilter(['events', 'eventList']);
  }

  eventDetailsQueryKey(eventId: string) {
    return this.rpc.events.findOne.queryKey({ id: eventId });
  }

  eventOrganizerAccessQueryKey(eventId: string) {
    return this.rpc.events.canOrganize.queryKey({ eventId });
  }

  eventOrganizerAccessQueryOptions(eventId: string) {
    return this.rpc.events.canOrganize.queryOptions({ eventId });
  }

  purchaseRegistrationAddon() {
    return this.rpc.events.purchaseRegistrationAddon.mutationOptions();
  }

  registrationStatusQueryKey(eventId: string) {
    return this.rpc.events.getRegistrationStatus.queryKey({ eventId });
  }

  scannerAccessQueryKey() {
    return this.rpc.users.canUseScanner.queryKey();
  }

  userEventsQueryKey() {
    return this.rpc.users.events.queryKey();
  }
}

export const registrationAudienceCopy = (
  registration: Pick<
    EventsRegistrationStatusRecord,
    'organizingRegistration' | 'paymentPending' | 'status'
  >,
): {
  audienceLabel: string;
  confirmedStatus: string;
  paymentPendingStatus: string;
  pendingApprovalStatus: string;
  qrAlt: string;
} =>
  registration.organizingRegistration
    ? {
        audienceLabel: 'Organizer/helper',
        confirmedStatus: 'Organizer/helper ticket confirmed',
        paymentPendingStatus:
          'Complete payment to confirm your organizer/helper place. Organizer access starts only after payment succeeds.',
        pendingApprovalStatus:
          'Organizer/helper application pending. Organizer access starts only after approval and any required payment.',
        qrAlt: 'QR code for the organizer/helper pass',
      }
    : {
        audienceLabel: 'Participant',
        confirmedStatus: 'Your ticket is confirmed',
        paymentPendingStatus: 'Complete payment to confirm your ticket.',
        pendingApprovalStatus: 'Your ticket is pending organizer approval.',
        qrAlt: 'QR code for your event ticket',
      };

export const recipientTransferCheckoutPending = (registration: {
  activeTransfer: EventsRegistrationStatusRecord['activeTransfer'];
  status: EventsRegistrationStatus;
}): boolean =>
  registration.status === 'PENDING' &&
  registration.activeTransfer?.registrationSide === 'recipient' &&
  registration.activeTransfer.status === 'checkout_pending';

export const registrationCancellationCopy = (registration: {
  activeTransfer: EventsRegistrationStatusRecord['activeTransfer'];
  cancellationAvailable: boolean;
  cancellationBlockedReason: EventsRegistrationStatusRecord['cancellationBlockedReason'];
  guestCount: number;
  paymentPending: boolean;
  status: EventsRegistrationStatus;
}): null | {
  buttonLabel: null | string;
  helperText: string;
} => {
  const pendingPlaceNoun =
    registration.guestCount > 0 ? 'all selected places' : 'the reserved place';
  const confirmedPlaceNoun =
    registration.guestCount > 0 ? 'all selected places' : 'your place';

  // Only the open/Checkout ownership handoff locks the ticket. After ownership
  // moved, a previous-owner refund that is pending or failed does not stop the
  // current owner from cancelling under the normal rules.
  if (
    registration.activeTransfer?.status === 'open' ||
    registration.activeTransfer?.status === 'checkout_pending'
  ) {
    return null;
  }

  if (!registration.cancellationAvailable) {
    switch (registration.cancellationBlockedReason) {
      case 'checkedIn': {
        return {
          buttonLabel: null,
          helperText:
            'This ticket has already been checked in and can no longer be cancelled.',
        };
      }
      case 'deadlinePassed': {
        return {
          buttonLabel: null,
          helperText:
            'The cancellation deadline has passed. Your ticket is still active, no place has been released, and no refund has started.',
        };
      }
      case 'eventStarted': {
        return {
          buttonLabel: null,
          helperText:
            'The event has started, so this ticket can no longer be cancelled.',
        };
      }
      case 'none': {
        return {
          buttonLabel: null,
          helperText:
            "Evorto could not confirm the ticket's latest status, so cancellation is unavailable. Open this event again, then try once more or ask an organizer for help.",
        };
      }
    }
  }

  if (registration.status === 'PENDING') {
    return {
      buttonLabel: registration.paymentPending
        ? 'Cancel sign-up'
        : 'Withdraw application',
      helperText: registration.paymentPending
        ? `This closes the unpaid payment page and cancels your sign-up, releasing ${pendingPlaceNoun}. If payment has already completed, your ticket will stay active.`
        : 'This withdraws your pending application before organizer approval.',
    };
  }

  if (registration.status === 'CONFIRMED') {
    return {
      buttonLabel: 'Cancel ticket',
      helperText: `This cancels your ticket and releases ${confirmedPlaceNoun}. If a refund applies, Evorto starts it automatically after cancellation. It may take time to appear; do not pay or sign up again to retry it.`,
    };
  }

  if (registration.status === 'WAITLIST') {
    return {
      buttonLabel: 'Leave waitlist',
      helperText:
        'This removes you from the waitlist and gives up your current position.',
    };
  }

  return null;
};

export const registrationDeferredActionCopy = (registration: {
  status: EventsRegistrationStatus;
}): null | string => {
  if (registration.status === 'PENDING') {
    return 'Transfer/resale is not available while a sign-up is pending.';
  }

  if (registration.status === 'WAITLIST') {
    return 'Transfer/resale is not available while you are on the waitlist.';
  }

  return null;
};

export const registrationTransferBlockedCopy = (
  reason: RegistrationTransferBlockedReason,
): string => {
  switch (reason) {
    case 'activeTransfer': {
      return 'A transfer offer is already active for this ticket.';
    }
    case 'addonPaymentPending': {
      return 'Finish an available add-on payment, or wait for that payment page to expire, before transferring this ticket. If no payment link is available, contact an organizer to review it.';
    }
    case 'deadlinePassed': {
      return 'The transfer deadline for this event has passed.';
    }
    case 'eventUnavailable': {
      return 'This event is not currently available for ticket transfers.';
    }
    case 'none': {
      return '';
    }
    case 'registrationStatus': {
      return 'Only confirmed tickets can be transferred.';
    }
  }
};

export const registrationTransferActionCopy = (registration: {
  status: EventsRegistrationStatus;
  transferAvailable: boolean;
  transferBlockedReason: RegistrationTransferBlockedReason;
}): null | {
  buttonLabel: string;
  helperText: string;
} => {
  if (registration.status !== 'CONFIRMED') {
    return null;
  }

  if (registration.transferAvailable) {
    return {
      buttonLabel: 'Create transfer link',
      helperText: 'Share your ticket privately with another eligible member.',
    };
  }

  return {
    buttonLabel: 'Transfer unavailable',
    helperText: registrationTransferBlockedCopy(
      registration.transferBlockedReason,
    ),
  };
};

export const registrationActiveTransferStatusCopy = (
  activeTransfer: NonNullable<EventsRegistrationStatusRecord['activeTransfer']>,
): {
  body: string;
  cancelLabel: null | string;
  showExpiry: boolean;
  title: string;
  tone: 'error' | 'info' | 'success';
} => {
  switch (activeTransfer.status) {
    case 'checkout_pending': {
      return activeTransfer.registrationSide === 'recipient'
        ? {
            body: 'Canceling stops this payment and keeps the original ticket with its current owner.',
            cancelLabel: 'Cancel pending transfer payment',
            showExpiry: true,
            title: 'Transfer payment is pending',
            tone: 'info',
          }
        : {
            body: 'Your ticket remains confirmed until the recipient payment is confirmed.',
            cancelLabel: 'Cancel private transfer',
            showExpiry: true,
            title: 'Recipient payment is pending',
            tone: 'info',
          };
    }
    case 'open': {
      return {
        body: 'Your ticket remains confirmed until a recipient completes the transfer.',
        cancelLabel: 'Cancel private transfer',
        showExpiry: true,
        title: 'Transfer offer is active',
        tone: 'info',
      };
    }
    case 'refund_failed': {
      return {
        body:
          activeTransfer.registrationSide === 'recipient'
            ? 'The ticket transfer is complete and your ticket remains confirmed. The previous owner refund still needs follow-up; you do not need to do anything.'
            : 'The ticket transfer is complete, but your refund still needs follow-up and may not have reached you. Do not pay or register again; contact an organizer for an update.',
        cancelLabel: null,
        showExpiry: false,
        title: 'Transfer refund needs attention',
        tone: 'error',
      };
    }
    case 'refund_pending': {
      if (activeTransfer.refundLifecycle?.state === 'actionRequired') {
        return {
          body:
            activeTransfer.registrationSide === 'recipient'
              ? 'The ticket transfer is complete and your ticket remains confirmed. The previous owner refund still needs follow-up; you do not need to do anything.'
              : 'The ticket transfer is complete, but your refund still needs follow-up and may not have reached you. Do not pay or register again; contact an organizer for an update.',
          cancelLabel: null,
          showExpiry: false,
          title: 'Transfer refund needs attention',
          tone: 'error',
        };
      }
      if (activeTransfer.refundLifecycle?.state === 'succeeded') {
        return {
          body:
            activeTransfer.registrationSide === 'recipient'
              ? 'The ticket transfer is complete and the previous owner refund completed. Your ticket remains confirmed.'
              : 'The ticket transfer is complete and your recorded refund completed.',
          cancelLabel: null,
          showExpiry: false,
          title: 'Transfer refund completed',
          tone: 'success',
        };
      }
      if (activeTransfer.refundLifecycle?.state !== 'processing') {
        return {
          body:
            activeTransfer.registrationSide === 'recipient'
              ? 'The ticket transfer is complete and your ticket remains confirmed. The previous owner refund still needs follow-up; you do not need to do anything.'
              : 'The ticket transfer is complete, but your refund still needs follow-up and may not have reached you. Do not pay or register again; contact an organizer for an update.',
          cancelLabel: null,
          showExpiry: false,
          title: 'Transfer refund needs attention',
          tone: 'error',
        };
      }
      return {
        body:
          activeTransfer.registrationSide === 'recipient'
            ? 'The ticket transfer is complete while the previous owner refund is processed. Your ticket remains confirmed.'
            : 'The ticket transfer is complete and your refund is being processed. The transfer can no longer be cancelled.',
        cancelLabel: null,
        showExpiry: false,
        title: 'Transfer refund is in progress',
        tone: 'success',
      };
    }
  }
};

export const registrationCancellationActionDisabled = (input: {
  addonPurchasePending: boolean;
  cancellationPending: boolean;
  transferPending: boolean;
}): boolean =>
  input.addonPurchasePending ||
  input.cancellationPending ||
  input.transferPending;

export const registrationTransferActionDisabled = (input: {
  addonPurchasePending: boolean;
  cancellationPending: boolean;
  transferAvailable: boolean;
  transferPending: boolean;
}): boolean =>
  !input.transferAvailable ||
  input.addonPurchasePending ||
  input.cancellationPending ||
  input.transferPending;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NumberStepperComponent,
    CurrencyPipe,
    EventDetailTimeComponent,
    EventOrganizerContactsComponent,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    NgOptimizedImage,
    PriceWithTaxComponent,
  ],
  selector: 'app-event-active-registration',
  styles: `
    .ticket-pass {
      mask-image:
        radial-gradient(circle at 9.5rem 0, transparent 11px, #000 12px),
        radial-gradient(circle at 9.5rem 100%, transparent 11px, #000 12px),
        radial-gradient(circle at 0 50%, transparent 7px, #000 8px),
        radial-gradient(circle at 100% 50%, transparent 7px, #000 8px);
      mask-composite: intersect;
    }
  `,
  templateUrl: './event-active-registration.component.html',
})
export class EventActiveRegistrationComponent {
  protected readonly isWebUrl = isWebUrl;
  public readonly eventId = input.required<string>();
  public readonly registrations =
    input.required<readonly EventsRegistrationStatusRecord[]>();
  protected readonly hasConfirmedRegistration = computed(() =>
    this.registrations().some(
      (registration) => registration.status === 'CONFIRMED',
    ),
  );

  protected readonly activePurchaseKey = signal<null | string>(null);

  protected readonly cancellationCopy = registrationCancellationCopy;
  private readonly operations = inject(EventActiveRegistrationOperations);
  protected readonly cancelRegistrationMutation = injectMutation(() =>
    this.operations.cancelRegistration(),
  );
  protected readonly cancelTransferMutation = injectMutation(() =>
    this.operations.cancelTransfer(),
  );
  protected readonly deferredActionCopy = registrationDeferredActionCopy;
  protected readonly purchaseRegistrationAddonMutation = injectMutation(() =>
    this.operations.purchaseRegistrationAddon(),
  );
  protected readonly recipientTransferCheckoutPending =
    recipientTransferCheckoutPending;
  protected readonly registrationActiveTransferStatusCopy =
    registrationActiveTransferStatusCopy;
  protected readonly registrationAddonHasCanonicalPendingOrder =
    registrationAddonHasCanonicalPendingOrder;
  protected readonly registrationAddonPurchaseBlockedCopy =
    registrationAddonPurchaseBlockedCopy;
  protected readonly registrationAudienceCopy = registrationAudienceCopy;
  protected readonly registrationCancellationActionDisabled =
    registrationCancellationActionDisabled;
  protected readonly registrationHasPendingAddonPayment =
    registrationHasPendingAddonPayment;
  protected readonly registrationTransferActionDisabled =
    registrationTransferActionDisabled;
  protected readonly registrationTransferCancellationErrorCopy =
    registrationTransferCancellationErrorCopy;
  protected readonly registrationTransferOfferErrorCopy =
    registrationTransferOfferErrorCopy;

  protected readonly transferActionCopy = registrationTransferActionCopy;
  protected readonly transferRegistrationMutation = injectMutation(() =>
    this.operations.createTransfer(),
  );

  protected readonly reopenTransferMutation = injectMutation(() =>
    this.operations.createTransfer(),
  );
  protected readonly transferCodeError = () => {
    const error = this.reopenTransferMutation.error();
    return isRegistrationTransferRpcError(error) &&
      error._tag !== 'RegistrationTransferInternalError'
      ? error.message
      : 'The transfer code could not be opened. Try again.';
  };

  protected reopenTransfer(registrationId: string): void {
    if (
      this.reopenTransferMutation.isPending() ||
      this.cancelTransferMutation.isPending()
    )
      return;
    this.reopenTransferMutation.mutate(
      { registrationId },
      {
        onSuccess: (offer) => this.openTransferDialog(offer),
      },
    );
  }

  private openTransferDialog(offer: EventRegistrationTransferDialogData): void {
    this.dialog.open<
      EventRegistrationTransferDialogComponent,
      EventRegistrationTransferDialogData
    >(EventRegistrationTransferDialogComponent, {
      autoFocus: 'first-heading',
      data: offer,
      maxHeight: 'calc(100dvh - 32px)',
      maxWidth: 'calc(100vw - 32px)',
      width: '560px',
    });
  }

  private readonly dialog = inject(MatDialog);
  private readonly document = inject(DOCUMENT);
  private readonly localCheckoutUrls = signal<Readonly<Record<string, string>>>(
    {},
  );
  private readonly purchaseAttempts = signal<
    Readonly<Record<string, RegistrationAddonPurchaseAttempt>>
  >({});
  private readonly purchaseNotices = signal<
    Readonly<Record<string, RegistrationAddonPurchaseNotice>>
  >({});
  private readonly queryClient = inject(QueryClient);
  private readonly selectedAddonQuantities = signal<
    Readonly<Record<string, number>>
  >({});

  constructor() {
    effect(() => {
      const registrations = this.registrations();
      untracked(() => this.reconcileOwnerPurchaseAttempts(registrations));
    });
  }

  async cancelRegistration(
    registration: EventsRegistrationStatusRecord,
  ): Promise<void> {
    const expectedPaymentPending = registration.paymentPending;
    const expectedStatus = registration.status;
    if (expectedStatus === 'CANCELLED' || !registration.cancellationAvailable) {
      return;
    }
    if (
      !registration.cancellationAvailable ||
      recipientTransferCheckoutPending(registration) ||
      registrationCancellationActionDisabled({
        addonPurchasePending:
          this.purchaseRegistrationAddonMutation.isPending() ||
          registrationHasPendingAddonPayment(registration),
        cancellationPending: this.cancelRegistrationMutation.isPending(),
        transferPending:
          this.transferRegistrationMutation.isPending() ||
          this.cancelTransferMutation.isPending(),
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
            actor: 'participant',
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
      recipientTransferCheckoutPending(registration) ||
      registrationCancellationActionDisabled({
        addonPurchasePending:
          this.purchaseRegistrationAddonMutation.isPending() ||
          registrationHasPendingAddonPayment(registration),
        cancellationPending: this.cancelRegistrationMutation.isPending(),
        transferPending:
          this.transferRegistrationMutation.isPending() ||
          this.cancelTransferMutation.isPending(),
      })
    ) {
      return;
    }

    this.cancelRegistrationMutation.mutate(
      {
        expectedPaymentPending,
        expectedStatus,
        registrationId: registration.id,
      },
      {
        onError: async () => {
          await this.invalidateOwnerQueries(false);
        },
        onSuccess: async () => {
          await this.invalidateOwnerQueries(false);
        },
      },
    );
  }

  cancelTransfer(transferId: string): void {
    if (
      this.purchaseRegistrationAddonMutation.isPending() ||
      this.transferRegistrationMutation.isPending() ||
      this.cancelTransferMutation.isPending()
    ) {
      return;
    }
    this.cancelTransferMutation.mutate(
      { transferId },
      {
        onError: async () => {
          await this.invalidateOwnerQueries(false);
        },
        onSuccess: async () => {
          await this.invalidateOwnerQueries(false);
        },
      },
    );
  }

  transferRegistration(registration: EventsRegistrationStatusRecord): void {
    if (
      registrationTransferActionDisabled({
        addonPurchasePending:
          this.purchaseRegistrationAddonMutation.isPending() ||
          registrationHasPendingAddonPayment(registration),
        cancellationPending: this.cancelRegistrationMutation.isPending(),
        transferAvailable: registration.transferAvailable,
        transferPending:
          this.transferRegistrationMutation.isPending() ||
          this.cancelTransferMutation.isPending(),
      })
    ) {
      return;
    }

    this.transferRegistrationMutation.mutate(
      {
        registrationId: registration.id,
      },
      {
        onError: async () => {
          await this.invalidateOwnerQueries(false);
        },
        onSuccess: async (offer) => {
          this.openTransferDialog(offer);
          await this.invalidateOwnerQueries(false);
        },
      },
    );
  }

  protected addOnTaxRate(addOn: EventsRegistrationAddonRecord): null | {
    displayName: null | string;
    percentage: null | string;
  } {
    if (
      addOn.nextPurchaseTaxRateDisplayName === null &&
      addOn.nextPurchaseTaxRatePercentage === null
    ) {
      return null;
    }

    return {
      displayName: addOn.nextPurchaseTaxRateDisplayName,
      percentage: addOn.nextPurchaseTaxRatePercentage,
    };
  }

  protected cancellationErrorMessage(): string {
    const submitted = this.cancelRegistrationMutation.variables();
    const recoveryMessage = submitted
      ? registrationCancellationFailureMessage(
          registrationCancellationKind({
            paymentPending: submitted.expectedPaymentPending,
            status: submitted.expectedStatus,
          }),
        )
      : 'The cancellation outcome could not be confirmed. Load the page again to check the current sign-up status before trying again.';
    return getErrorMessage(
      this.cancelRegistrationMutation.error(),
      recoveryMessage,
      ['EventRegistrationConflictError', 'EventRegistrationNotFoundError'],
    );
  }

  protected checkoutUrl(
    registrationId: string,
    addOn: EventsRegistrationAddonRecord,
  ): null | string {
    if (addOn.pendingCheckoutUrl !== null) {
      return normalizeStripeCheckoutUrl(addOn.pendingCheckoutUrl);
    }

    return (
      this.localCheckoutUrls()[
        registrationAddonKey(registrationId, addOn.addOnId)
      ] ?? null
    );
  }

  protected pendingCheckoutUrlInvalid(
    addOn: EventsRegistrationAddonRecord,
  ): boolean {
    return (
      addOn.pendingCheckoutUrl !== null &&
      normalizeStripeCheckoutUrl(addOn.pendingCheckoutUrl) === null
    );
  }

  protected purchaseNotice(
    registrationId: string,
    addOnId: string,
  ): RegistrationAddonPurchaseNotice | undefined {
    return this.purchaseNotices()[
      registrationAddonKey(registrationId, addOnId)
    ];
  }

  protected async purchaseRegistrationAddon(
    registrationId: string,
    addOn: EventsRegistrationAddonRecord,
  ): Promise<void> {
    if (this.purchaseRegistrationAddonMutation.isPending()) {
      return;
    }

    const key = registrationAddonKey(registrationId, addOn.addOnId);
    const attempt = resolveRegistrationAddonPurchaseAttempt({
      addOn,
      createOperationKey: () => crypto.randomUUID(),
      existingAttempt: this.purchaseAttempts()[key],
      quantity: this.selectedAddonQuantity(registrationId, addOn),
    });
    if (!attempt) {
      return;
    }

    this.activePurchaseKey.set(key);
    this.setPurchaseAttempt(key, attempt);
    this.clearLocalCheckoutUrl(key);
    this.clearPurchaseNotice(key);

    try {
      const result = await this.purchaseRegistrationAddonMutation.mutateAsync({
        addOnId: addOn.addOnId,
        operationKey: attempt.operationKey,
        quantity: attempt.quantity,
        registrationId,
      });
      await this.handlePurchaseSuccess({
        addOn,
        attempt,
        key,
        result,
      });
    } catch (error) {
      await this.handlePurchaseFailure({ error, key });
    } finally {
      this.activePurchaseKey.set(null);
    }
  }

  protected registrationCheckoutUrl(
    checkoutUrl: null | string | undefined,
  ): null | string {
    return normalizeStripeCheckoutUrl(checkoutUrl);
  }

  protected selectedAddonQuantity(
    registrationId: string,
    addOn: EventsRegistrationAddonRecord,
  ): number {
    const key = registrationAddonKey(registrationId, addOn.addOnId);
    return clampRegistrationAddonQuantity(
      this.selectedAddonQuantities()[key] ?? 1,
      addOn.maxPurchasableQuantity,
    );
  }

  protected updateAddonQuantity(
    registrationId: string,
    addOn: EventsRegistrationAddonRecord,
    event: Event,
  ): void {
    if (this.purchaseRegistrationAddonMutation.isPending()) {
      return;
    }

    const target = event.target;
    if (!(target instanceof HTMLInputElement)) {
      return;
    }

    const key = registrationAddonKey(registrationId, addOn.addOnId);
    const quantity = clampRegistrationAddonQuantity(
      Number(target.value),
      addOn.maxPurchasableQuantity,
    );
    this.selectedAddonQuantities.update((quantities) => ({
      ...quantities,
      [key]: quantity,
    }));

    const attempt = this.purchaseAttempts()[key];
    if (attempt && attempt.quantity !== quantity) {
      this.clearPurchaseAttempt(key);
    }
    this.clearPurchaseNotice(key);
  }

  private clearLocalCheckoutUrl(key: string): void {
    this.localCheckoutUrls.update((urls) => withoutRecordEntry(urls, key));
  }

  private clearPurchaseAttempt(key: string): void {
    this.purchaseAttempts.update((attempts) =>
      withoutRecordEntry(attempts, key),
    );
  }

  private clearPurchaseNotice(key: string): void {
    this.purchaseNotices.update((notices) => withoutRecordEntry(notices, key));
  }

  private async handlePurchaseFailure(input: {
    error: unknown;
    key: string;
  }): Promise<void> {
    const refreshed = await this.invalidateOwnerQueries(true);
    const refreshCopy = refreshed
      ? ''
      : 'The latest ticket status could not be confirmed. ';
    const message = getErrorMessage(input.error, 'Add-on purchase failed', [
      'EventRegistrationConflictError',
      'EventRegistrationNotFoundError',
    ]);
    this.setPurchaseNotice(input.key, {
      kind: 'error',
      message: `${message} ${refreshCopy}Trying again will not create a duplicate purchase. If the payment page has expired, start the add-on purchase again.`,
    });
  }

  private async handlePurchaseSuccess(input: {
    addOn: EventsRegistrationAddonRecord;
    attempt: RegistrationAddonPurchaseAttempt;
    key: string;
    result: EventsPurchaseRegistrationAddonResult;
  }): Promise<void> {
    const refreshed = await this.invalidateOwnerQueries(true);

    if (input.result.status === 'completed') {
      this.clearPurchaseAttempt(input.key);
      this.clearLocalCheckoutUrl(input.key);
      this.setPurchaseNotice(input.key, {
        kind: 'completed',
        message: refreshed
          ? `${input.attempt.quantity} × ${input.addOn.title} added to your ticket.`
          : `${input.attempt.quantity} × ${input.addOn.title} added to your ticket. The displayed quantities could not be updated.`,
      });
      return;
    }

    if (
      !this.purchaseAttempts()[input.key] &&
      input.attempt.source === 'local'
    ) {
      this.setPurchaseAttempt(input.key, input.attempt);
    }
    const checkoutUrl = normalizeStripeCheckoutUrl(input.result.checkoutUrl);
    if (!checkoutUrl) {
      this.setPurchaseNotice(input.key, {
        kind: 'error',
        message:
          'Evorto received an invalid payment link and did not open it. Contact an organizer before trying again.',
      });
      return;
    }

    this.localCheckoutUrls.update((urls) => ({
      ...urls,
      [input.key]: checkoutUrl,
    }));
    this.setPurchaseNotice(input.key, {
      kind: 'pending',
      message: refreshed
        ? 'Payment page is ready. Your ticket updates only after the online payment is confirmed.'
        : 'Payment page is ready, but the latest ticket status could not be confirmed. Your ticket updates only after the online payment is confirmed.',
    });

    try {
      this.document.location.assign(checkoutUrl);
    } catch {
      this.setPurchaseNotice(input.key, {
        kind: 'pending',
        message:
          'Payment page is ready but could not be opened automatically. Continue with the same payment page below.',
      });
    }
  }

  private async invalidateOwnerQueries(
    reconcileAttempts: boolean,
  ): Promise<boolean> {
    const eventId = this.eventId();
    const registrationStatusQueryKey =
      this.operations.registrationStatusQueryKey(eventId);
    const eventDetailsQueryKey = this.operations.eventDetailsQueryKey(eventId);
    const eventOrganizerAccessQueryKey =
      this.operations.eventOrganizerAccessQueryKey(eventId);
    const eventOrganizerAccessQueryOptions =
      this.operations.eventOrganizerAccessQueryOptions(eventId);
    const scannerAccessQueryKey = this.operations.scannerAccessQueryKey();
    const userEventsQueryKey = this.operations.userEventsQueryKey();
    const previousOwnerStatus =
      this.queryClient.getQueryData<RegistrationStatusQueryData>(
        registrationStatusQueryKey,
      );
    const previousUpdatedAt =
      this.queryClient.getQueryState(registrationStatusQueryKey)
        ?.dataUpdatedAt ?? 0;

    const [
      registrationStatusResult,
      eventDetailsResult,
      eventOrganizerAccessResult,
      scannerAccessResult,
      userEventsResult,
      eventListResult,
    ] = await Promise.allSettled([
      this.queryClient.invalidateQueries(
        { exact: true, queryKey: registrationStatusQueryKey },
        { throwOnError: true },
      ),
      this.queryClient.invalidateQueries(
        { exact: true, queryKey: eventDetailsQueryKey },
        { throwOnError: true },
      ),
      this.refreshOrganizerAccess(
        eventOrganizerAccessQueryKey,
        eventOrganizerAccessQueryOptions,
      ),
      this.queryClient.invalidateQueries(
        { exact: true, queryKey: scannerAccessQueryKey },
        { throwOnError: true },
      ),
      this.queryClient.invalidateQueries(
        { exact: true, queryKey: userEventsQueryKey },
        { throwOnError: true },
      ),
      this.queryClient.invalidateQueries(this.operations.eventListFilter(), {
        throwOnError: true,
      }),
    ]);

    if (registrationStatusResult.status === 'fulfilled' && reconcileAttempts) {
      const ownerStatus =
        this.queryClient.getQueryData<RegistrationStatusQueryData>(
          registrationStatusQueryKey,
        );
      const updatedAt =
        this.queryClient.getQueryState(registrationStatusQueryKey)
          ?.dataUpdatedAt ?? 0;
      if (
        ownerStatus &&
        (ownerStatus !== previousOwnerStatus || updatedAt > previousUpdatedAt)
      ) {
        this.reconcileOwnerPurchaseAttempts(ownerStatus.registrations);
      }
    }

    return (
      registrationStatusResult.status === 'fulfilled' &&
      eventDetailsResult.status === 'fulfilled' &&
      eventOrganizerAccessResult.status === 'fulfilled' &&
      scannerAccessResult.status === 'fulfilled' &&
      userEventsResult.status === 'fulfilled' &&
      eventListResult.status === 'fulfilled'
    );
  }

  private reconcileOwnerPurchaseAttempts(
    registrations: readonly EventsRegistrationStatusRecord[],
  ): void {
    const previousAttempts = this.purchaseAttempts();
    const reconciledAttempts = reconcileRegistrationAddonPurchaseAttempts(
      previousAttempts,
      registrations,
    );
    this.purchaseAttempts.set(reconciledAttempts);
    for (const [key, attempt] of Object.entries(previousAttempts)) {
      if (
        attempt.source !== 'canonical' ||
        reconciledAttempts[key] !== undefined
      ) {
        continue;
      }

      this.clearLocalCheckoutUrl(key);
      this.clearPurchaseNotice(key);
    }
  }

  private async refreshOrganizerAccess(
    queryKey: ReturnType<
      EventActiveRegistrationOperations['eventOrganizerAccessQueryKey']
    >,
    queryOptions: ReturnType<
      EventActiveRegistrationOperations['eventOrganizerAccessQueryOptions']
    >,
  ): Promise<void> {
    await this.queryClient.resetQueries(
      { exact: true, queryKey },
      { throwOnError: true },
    );

    if (this.queryClient.getQueryData<boolean>(queryKey) === undefined) {
      await this.queryClient.fetchQuery(queryOptions);
    }
  }

  private setPurchaseAttempt(
    key: string,
    attempt: RegistrationAddonPurchaseAttempt,
  ): void {
    this.purchaseAttempts.update((attempts) => ({
      ...attempts,
      [key]: attempt,
    }));
  }

  private setPurchaseNotice(
    key: string,
    notice: RegistrationAddonPurchaseNotice,
  ): void {
    this.purchaseNotices.update((notices) => ({
      ...notices,
      [key]: notice,
    }));
  }
}
