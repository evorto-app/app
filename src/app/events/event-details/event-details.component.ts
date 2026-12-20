import type {
  EventReviewStatus,
  EventsOutgoingRegistrationTransferRecord,
} from '@shared/rpc-contracts/app-rpcs/events.rpcs';

import { CurrencyPipe, NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  input,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { RouterLink } from '@angular/router';
import { IconComponent } from '@app/shared/components/icon/icon.component';
import { Shape } from '@app/shared/components/shape/shape';
import { MaterialThemeDirective } from '@app/shared/directives/material-theme.directive';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faArrowLeft, faUsers } from '@fortawesome/duotone-regular-svg-icons';
import {
  eventDiscoveryDescription,
  eventDiscoveryLabel,
} from '@shared/event-discovery';
import {
  injectMutation,
  injectQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import consola from 'consola/browser';
import { DateTime } from 'luxon';
import { firstValueFrom } from 'rxjs';

import { ConfigService } from '../../core/config.service';
import {
  DeviceTimezoneService,
  shouldShowTimezone,
} from '../../core/device-timezone.service';
import { AppRpc } from '../../core/effect-rpc-angular-client';
import { getErrorMessage } from '../../core/error-message';
import { NotificationService } from '../../core/notification.service';
import { PermissionsService } from '../../core/permissions.service';
import { holdServerRenderWhile } from '../../core/server-render-pending';
import {
  TENANT_DATE_PIPE_TIMEZONE,
  TenantDatePipe,
} from '../../core/tenant-date.pipe';
import { EventStatusComponent } from '../../shared/components/event-status/event-status.component';
import { PriceWithTaxComponent } from '../../shared/components/inclusive-price-label/price-with-tax.component';
import { IfAnyPermissionDirective } from '../../shared/directives/if-any-permission.directive';
import { DeleteEventComponent } from '../delete-event/delete-event.component';
import { EventActiveRegistrationComponent } from '../event-active-registration/event-active-registration.component';
import { eventDocumentTitle } from '../event-document-title';
import { eventLinkPreview } from '../event-link-preview';
import { EventRegistrationOptionComponent } from '../event-registration-option/event-registration-option.component';
import {
  EventReviewDialogComponent,
  type EventReviewDialogData,
} from '../event-review-dialog/event-review-dialog.component';
import {
  eventLoadErrorTitle,
  eventReviewActionErrorRequiresRefresh,
} from '../event-rpc-error';
import { EventShareButtonComponent } from '../event-share-button/event-share-button.component';
import { SubmitEventDialogComponent } from '../submit-event-dialog/submit-event-dialog.component';
import {
  UpdateAnnouncementDiscoveryDialogComponent,
  type UpdateAnnouncementDiscoveryDialogResult,
} from '../update-announcement-discovery-dialog/update-announcement-discovery-dialog.component';

const logger = consola.withTag('app/events/details');

export type RegistrationOptionsState =
  'hiddenByEligibility' | 'none' | 'requiresSignIn' | 'visible';

export const registrationOptionsState = (event: {
  hasRegistrationOptions: boolean;
  registrationOptions: readonly unknown[];
  registrationOptionsHiddenByEligibility: boolean;
}): RegistrationOptionsState => {
  if (event.registrationOptions.length > 0) {
    return 'visible';
  }
  if (event.registrationOptionsHiddenByEligibility) {
    return 'hiddenByEligibility';
  }
  return event.hasRegistrationOptions ? 'requiresSignIn' : 'none';
};

export const outgoingRegistrationTransferCopy = (
  transfer: Pick<EventsOutgoingRegistrationTransferRecord, 'refundStatus'>,
): {
  nextStep: string;
  summary: string;
  title: string;
  tone: 'error' | 'info' | 'success';
} => {
  switch (transfer.refundStatus) {
    case 'completed': {
      return {
        nextStep: 'No action is needed.',
        summary:
          'This transfer moved the ticket to its recipient, and all refunds due to you completed.',
        title: 'Transfer refund completed',
        tone: 'success',
      };
    }
    case 'needsAttention': {
      return {
        nextStep:
          'Contact an organizer for an update. Do not pay or register again to retry the refund.',
        summary:
          'This transfer moved the ticket to its recipient, but one or more refunds due to you may not have reached you.',
        title: 'Transfer refund needs attention',
        tone: 'error',
      };
    }
    case 'notRequired': {
      return {
        nextStep: 'No action is needed.',
        summary:
          'This transfer moved the ticket to its recipient. No refund was due for this transfer.',
        title: 'Ticket transfer completed',
        tone: 'success',
      };
    }
    case 'processing': {
      return {
        nextStep:
          'No action is needed. Do not pay or register again to retry the refund.',
        summary:
          'This transfer moved the ticket to its recipient, and one or more refunds due to you are being processed.',
        title: 'Transfer refund is in progress',
        tone: 'info',
      };
    }
  }
};

export const eventRegistrationOptionGroups = <
  TOption extends { organizingRegistration: boolean },
>(
  registrationOptions: readonly TOption[],
): {
  organizerOptions: readonly TOption[];
  participantOptions: readonly TOption[];
} => ({
  organizerOptions: registrationOptions.filter(
    (option) => option.organizingRegistration,
  ),
  participantOptions: registrationOptions.filter(
    (option) => !option.organizingRegistration,
  ),
});

export const eventReviewActionDisabled = ({
  canReview,
  controlsInteractive,
  mutationPending,
  status,
}: {
  canReview: boolean;
  controlsInteractive: boolean;
  mutationPending: boolean;
  status: EventReviewStatus;
}): boolean =>
  !controlsInteractive ||
  !canReview ||
  status !== 'PENDING_REVIEW' ||
  mutationPending;

export const eventSubmitForReviewActionDisabled = ({
  canEdit,
  controlsInteractive,
  mutationPending,
  status,
}: {
  canEdit: boolean;
  controlsInteractive: boolean;
  mutationPending: boolean;
  status: EventReviewStatus;
}): boolean =>
  !controlsInteractive || !canEdit || status !== 'DRAFT' || mutationPending;

export const eventReviewErrorMessage = (error: unknown): string =>
  getErrorMessage(
    error,
    'The outcome could not be confirmed. Load this event again to check its status before making another change.',
    ['EventConflictError', 'EventNotFoundError', 'RpcBadRequestError'],
  );

export const eventCanEdit = ({
  canEditAll,
  isCreator,
  status,
}: {
  canEditAll: boolean;
  isCreator: boolean;
  status: EventReviewStatus;
}): boolean => status === 'DRAFT' && (canEditAll || isCreator);

export const eventCanDelete = ({
  canEditAll,
  isCreator,
  status,
}: {
  canEditAll: boolean;
  isCreator: boolean;
  status: EventReviewStatus;
}): boolean => canEditAll || (isCreator && status === 'DRAFT');

export const eventCanSeeStatus = ({
  canEdit,
  canReview,
  canSeeDrafts,
  isCreator,
}: {
  canEdit: boolean;
  canReview: boolean;
  canSeeDrafts: boolean;
  isCreator: boolean;
}): boolean => canReview || canEdit || canSeeDrafts || isCreator;

export const eventAddonPurchaseTiming = (addOn: {
  allowPurchaseBeforeEvent: boolean;
  allowPurchaseDuringEvent: boolean;
  allowPurchaseDuringRegistration: boolean;
}): string => {
  const windows = [
    addOn.allowPurchaseDuringRegistration ? 'During sign-up' : null,
    addOn.allowPurchaseBeforeEvent ? 'Before event' : null,
    addOn.allowPurchaseDuringEvent ? 'During event' : null,
  ].filter((window): window is string => window !== null);

  return windows.length > 0 ? windows.join(', ') : 'Unavailable';
};

export const eventRegistrationOptionTitle = (
  event: {
    registrationOptions: readonly { id: string; title: string }[];
  },
  registrationOptionId: string,
): string =>
  event.registrationOptions.find((option) => option.id === registrationOptionId)
    ?.title ?? 'Sign-up choice is missing from this event';

export const eventAddonsForRegistrationOption = <
  TAddOn extends {
    allowPurchaseDuringRegistration: boolean;
    registrationOptions: readonly {
      includedQuantity: number;
      registrationOptionId: string;
    }[];
  },
>(
  event: {
    addOns: readonly TAddOn[];
  },
  registrationOptionId: string,
) =>
  event.addOns.filter((addOn) => {
    const mapping = addOn.registrationOptions.find(
      (option) => option.registrationOptionId === registrationOptionId,
    );
    return (
      !!mapping &&
      (addOn.allowPurchaseDuringRegistration || mapping.includedQuantity > 0)
    );
  });

@Injectable({ providedIn: 'root' })
export class EventDetailsOperations {
  private readonly rpc = AppRpc.injectClient();

  authentication() {
    return this.rpc.config.isAuthenticated.queryOptions();
  }

  canOrganize(eventId: string) {
    return this.rpc.events.canOrganize.queryOptions({ eventId });
  }

  eventListFilter() {
    return this.rpc.queryFilter(['events', 'eventList']);
  }

  eventQueryKey(id: string) {
    return this.rpc.events.findOne.queryKey({ id });
  }

  findEvent(id: string) {
    return this.rpc.events.findOne.queryOptions({ id });
  }

  myCards() {
    return this.rpc.discounts.getMyCards.queryOptions();
  }

  pendingReviewsFilter() {
    return this.rpc.queryFilter(['events', 'getPendingReviews']);
  }

  registrationStatus(eventId: string) {
    return this.rpc.events.getRegistrationStatus.queryOptions({ eventId });
  }

  reviewEvent() {
    return this.rpc.events.reviewEvent.mutationOptions();
  }

  submitForReview() {
    return this.rpc.events.submitForReview.mutationOptions();
  }

  updateAnnouncementDiscovery() {
    return this.rpc.events.updateAnnouncementDiscovery.mutationOptions();
  }
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.aria-busy]':
      '!controlsInteractive() || reviewActionInProgress() || null',
  },
  imports: [
    CurrencyPipe,
    NgTemplateOutlet,
    TenantDatePipe,
    MatButtonModule,
    RouterLink,
    FontAwesomeModule,
    EventRegistrationOptionComponent,
    EventActiveRegistrationComponent,
    EventShareButtonComponent,
    EventStatusComponent,
    DeleteEventComponent,
    IfAnyPermissionDirective,
    Shape,
    IconComponent,
    MaterialThemeDirective,
    PriceWithTaxComponent,
  ],
  styles: `
    header {
      view-transition-name: header;
      transition:
        background-color 350ms ease-in-out,
        color 350ms ease-in-out;
    }
    @media (prefers-reduced-motion: reduce) {
      header {
        transition: none;
      }
    }
    .description {
      view-transition-name: event-description;
    }
  `,
  templateUrl: './event-details.component.html',
})
export class EventDetailsComponent {
  public eventId = input.required<string>();
  private readonly config = inject(ConfigService);
  protected readonly discountCardsRequired = computed(
    () => this.config.tenant.discountProviders?.esnCard?.status === 'enabled',
  );
  private readonly operations = inject(EventDetailsOperations);
  protected readonly authenticationQuery = injectQuery(() => ({
    ...this.operations.authentication(),
    enabled: this.discountCardsRequired(),
  }));
  protected readonly eventQuery = injectQuery(() =>
    this.operations.findEvent(this.eventId()),
  );
  protected readonly eventLoadErrorTag = computed(() => {
    const error = this.eventQuery.error();
    return error !== null &&
      typeof error === 'object' &&
      '_tag' in error &&
      typeof error._tag === 'string'
      ? error._tag
      : undefined;
  });
  private readonly isEventCreator = computed(
    () => this.eventQuery.data()?.userIsCreator === true,
  );
  private permissions = inject(PermissionsService);
  protected readonly canEdit = computed(() => {
    const event = this.eventQuery.data();
    if (!event) {
      return false;
    }
    return eventCanEdit({
      canEditAll: this.permissions.hasPermission('events:editAll')(),
      isCreator: this.isEventCreator(),
      status: event.status,
    });
  });
  protected readonly canDelete = computed(() => {
    const event = this.eventQuery.data();
    return event
      ? eventCanDelete({
          canEditAll: this.permissions.hasPermission('events:editAll')(),
          isCreator: this.isEventCreator(),
          status: event.status,
        })
      : false;
  });
  protected readonly canOrganizeQuery = injectQuery(() =>
    this.operations.canOrganize(this.eventId()),
  );
  protected readonly canOrganize = computed(() => {
    return this.canOrganizeQuery.isSuccess()
      ? this.canOrganizeQuery.data()
      : false;
  });
  protected readonly canReview =
    this.permissions.hasPermission('events:review');
  protected readonly canSeeStatus = computed(() => {
    return eventCanSeeStatus({
      canEdit: this.canEdit(),
      canReview: this.canReview(),
      canSeeDrafts: this.permissions.hasPermission('events:seeDrafts')(),
      isCreator: this.isEventCreator(),
    });
  });
  protected readonly isAuthenticated = computed(
    () =>
      this.authenticationQuery.isSuccess() &&
      !this.authenticationQuery.isFetching() &&
      this.authenticationQuery.data() === true,
  );
  protected readonly myCardsQuery = injectQuery(() => ({
    ...this.operations.myCards(),
    enabled: this.isAuthenticated() && this.discountCardsRequired(),
  }));
  protected readonly cardExpiresBeforeEvent = computed(() => {
    if (!this.isAuthenticated() || !this.discountCardsRequired()) return false;
    if (!this.eventQuery.isSuccess() || !this.myCardsQuery.isSuccess()) {
      return false;
    }
    const event = this.eventQuery.data();
    const cards = this.myCardsQuery.data();
    const verified = cards.filter((c) => c.status === 'verified');
    if (verified.length === 0) return false;
    const latestValidTo = verified
      .map((card) => (card.validTo ? new Date(card.validTo) : undefined))
      .filter((date): date is Date => !!date && !Number.isNaN(date.getTime()))
      .toSorted((a, b) => b.getTime() - a.getTime())[0];
    if (!latestValidTo) return false;
    return latestValidTo <= new Date(event.start);
  });
  protected readonly controlsInteractive = signal(false);
  protected readonly eventAddonPurchaseTiming = eventAddonPurchaseTiming;
  protected readonly eventAddonsForRegistrationOption =
    eventAddonsForRegistrationOption;
  protected readonly eventDiscoveryDescription = eventDiscoveryDescription;
  protected readonly eventDiscoveryLabel = eventDiscoveryLabel;
  protected readonly eventIconColor = computed(() => {
    const event = this.eventQuery.data();
    if (!event) {
      return;
    }
    return event.icon.iconColor;
  });
  protected readonly eventReviewActionDisabled = eventReviewActionDisabled;
  protected readonly eventSubmitForReviewActionDisabled =
    eventSubmitForReviewActionDisabled;
  private readonly deviceTimezone = inject(DeviceTimezoneService);
  protected readonly eventTimezone = inject(TENANT_DATE_PIPE_TIMEZONE);
  protected readonly showEventTimezone = computed(() =>
    shouldShowTimezone(this.eventTimezone, this.deviceTimezone.timezone()),
  );
  protected readonly eventIsSameDay = computed(() => {
    const event = this.eventQuery.data();
    return event
      ? DateTime.fromISO(event.start, { zone: this.eventTimezone }).hasSame(
          DateTime.fromISO(event.end, { zone: this.eventTimezone }),
          'day',
        )
      : false;
  });

  protected readonly faArrowLeft = faArrowLeft;
  protected readonly faUsers = faUsers;
  protected readonly outgoingRegistrationTransferCopy =
    outgoingRegistrationTransferCopy;
  protected readonly registrationChoices = computed(() => {
    const { organizerOptions, participantOptions } =
      eventRegistrationOptionGroups(
        this.eventQuery.data()?.registrationOptions ?? [],
      );
    return [...organizerOptions, ...participantOptions];
  });
  protected readonly registrationOptionsState = computed(() => {
    const event = this.eventQuery.data();
    return event ? registrationOptionsState(event) : 'none';
  });
  protected readonly registrationOptionTitle = eventRegistrationOptionTitle;
  protected readonly registrationStatusQuery = injectQuery(() =>
    this.operations.registrationStatus(this.eventId()),
  );
  protected readonly reviewActionInProgress = signal(false);
  private readonly reviewActionFeedback = signal<null | {
    eventId: string;
    message: string;
    messageAfterDetailRead?: string | undefined;
  }>(null);
  protected readonly reviewActionMessage = computed(() => {
    const feedback = this.reviewActionFeedback();
    return feedback?.eventId === this.eventId() ? feedback.message : '';
  });
  protected readonly reviewMutation = injectMutation(() =>
    this.operations.reviewEvent(),
  );
  protected readonly submitForReviewMutation = injectMutation(() =>
    this.operations.submitForReview(),
  );
  protected readonly updateAnnouncementDiscoveryMutation = injectMutation(() =>
    this.operations.updateAnnouncementDiscovery(),
  );
  private dialog = inject(MatDialog);
  private notifications = inject(NotificationService);
  private queryClient = inject(QueryClient);
  private readonly retainedAnnouncementSelection = signal<null | {
    announcementRoleIds: string[];
    eventId: string;
  }>(null);
  private readonly retainedReviewComment = signal<null | {
    comment: string;
    eventId: string;
  }>(null);

  constructor() {
    holdServerRenderWhile(
      () =>
        this.eventQuery.isPending() ||
        this.registrationStatusQuery.isPending() ||
        this.canOrganizeQuery.isPending(),
    );
    afterNextRender(() => this.controlsInteractive.set(true));

    effect(() => {
      if (this.eventQuery.isSuccess()) {
        const event = this.eventQuery.data();
        this.config.updateTitle(
          eventDocumentTitle(event, this.config.signedOutServerRender),
        );
        this.config.updateLinkPreview(
          eventLinkPreview(event, this.eventTimezone),
        );
      } else if (this.eventQuery.isError()) {
        this.config.updateTitle(eventLoadErrorTitle(this.eventQuery.error()));
        this.config.updateLinkPreview(null);
      }
    });
    inject(DestroyRef).onDestroy(() => this.config.updateLinkPreview(null));
  }

  protected eventAddonTaxRate(addOn: {
    taxRateDisplayName: null | string;
    taxRatePercentage: null | string;
  }) {
    return addOn.taxRateDisplayName && addOn.taxRatePercentage
      ? {
          displayName: addOn.taxRateDisplayName,
          percentage: addOn.taxRatePercentage,
        }
      : undefined;
  }

  protected async retryEventDetails(): Promise<void> {
    const eventId = this.eventId();
    const feedback = this.reviewActionFeedback();
    const result = await this.eventQuery.refetch();
    if (
      !result.isSuccess ||
      result.fetchStatus !== 'idle' ||
      result.data.id !== eventId ||
      this.eventId() !== eventId ||
      !feedback?.messageAfterDetailRead ||
      feedback.eventId !== eventId ||
      this.reviewActionFeedback() !== feedback
    ) {
      return;
    }
    this.reviewActionFeedback.set({
      eventId,
      message: feedback.messageAfterDetailRead,
    });
  }

  protected async reviewEvent(approved: boolean): Promise<void> {
    const eventId = this.eventId();
    const event = this.eventQuery.data();
    if (
      !event ||
      event.id !== eventId ||
      eventReviewActionDisabled({
        canReview: this.canReview(),
        controlsInteractive: this.controlsInteractive(),
        mutationPending:
          this.reviewActionInProgress() || this.reviewMutation.isPending(),
        status: event.status,
      })
    ) {
      return;
    }

    this.reviewActionInProgress.set(true);
    let actionStep: 'confirmation' | 'mutation' | 'refresh' = 'confirmation';
    try {
      if (approved) {
        this.reviewActionFeedback.set(null);
        actionStep = 'mutation';
        await this.reviewMutation.mutateAsync({
          approved,
          eventId,
        });
      } else {
        const retained = this.retainedReviewComment();
        const dialogReference = this.dialog.open<
          EventReviewDialogComponent,
          EventReviewDialogData,
          string
        >(EventReviewDialogComponent, {
          data: {
            initialComment:
              retained?.eventId === eventId ? retained.comment : '',
          },
        });
        const comment = await firstValueFrom(dialogReference.afterClosed());
        if (!comment || this.eventId() !== eventId) return;
        this.retainedReviewComment.set({ comment, eventId });
        this.reviewActionFeedback.set(null);
        actionStep = 'mutation';
        await this.reviewMutation.mutateAsync({
          approved,
          comment,
          eventId,
        });
      }
      actionStep = 'refresh';
      await this.refreshReviewState(eventId);
      if (this.eventId() !== eventId) return;
      this.retainedReviewComment.set(null);
      const updatedEvent = this.eventQuery.data();
      if (this.eventId() === eventId && updatedEvent?.id === eventId) {
        this.notifications.showEventReviewed(approved, updatedEvent.title);
      }
    } catch (error) {
      logger.error('Event review action failed', error);
      if (actionStep === 'refresh') {
        this.showReviewActionError(
          eventId,
          approved
            ? 'The event was approved, but some event information could not be refreshed. Load this event again before making another change.'
            : 'The event was returned to draft, but some event information could not be refreshed. Load this event again before making another change.',
        );
      } else if (actionStep === 'confirmation') {
        this.showReviewActionError(
          eventId,
          'The action could not be confirmed. Try opening it again.',
        );
      } else {
        await this.handleReviewActionError(error, eventId);
      }
    } finally {
      this.reviewActionInProgress.set(false);
    }
  }

  protected async submitForReview(): Promise<void> {
    const eventId = this.eventId();
    const event = this.eventQuery.data();
    if (
      !event ||
      event.id !== eventId ||
      eventSubmitForReviewActionDisabled({
        canEdit: this.canEdit(),
        controlsInteractive: this.controlsInteractive(),
        mutationPending:
          this.reviewActionInProgress() ||
          this.submitForReviewMutation.isPending(),
        status: event.status,
      })
    ) {
      return;
    }

    this.reviewActionInProgress.set(true);
    let actionStep: 'confirmation' | 'mutation' | 'refresh' = 'confirmation';
    try {
      const dialogReference = this.dialog.open<
        SubmitEventDialogComponent,
        undefined,
        boolean
      >(SubmitEventDialogComponent);
      const confirmed = await firstValueFrom(dialogReference.afterClosed());
      if (!confirmed || this.eventId() !== eventId) return;
      this.reviewActionFeedback.set(null);
      actionStep = 'mutation';
      await this.submitForReviewMutation.mutateAsync({
        eventId,
      });
      actionStep = 'refresh';
      await this.refreshReviewState(eventId);
      const updatedEvent = this.eventQuery.data();
      if (this.eventId() === eventId && updatedEvent?.id === eventId) {
        this.notifications.showEventSubmitted(updatedEvent.title);
      }
    } catch (error) {
      logger.error('Event submission action failed', error);
      if (actionStep === 'refresh') {
        this.showReviewActionError(
          eventId,
          'The event was submitted for review, but some event information could not be refreshed. Load this event again before making another change.',
        );
      } else if (actionStep === 'confirmation') {
        this.showReviewActionError(
          eventId,
          'The action could not be confirmed. Try opening it again.',
        );
      } else {
        await this.handleReviewActionError(error, eventId);
      }
    } finally {
      this.reviewActionInProgress.set(false);
    }
  }

  protected async updateAnnouncementDiscovery(): Promise<void> {
    const eventId = this.eventId();
    if (
      !this.controlsInteractive() ||
      !this.eventQuery.isSuccess() ||
      this.reviewActionInProgress() ||
      this.updateAnnouncementDiscoveryMutation.isPending()
    ) {
      return;
    }
    const event = this.eventQuery.data();
    if (event.id !== eventId || event.hasRegistrationOptions) return;
    if (event.announcementRoleIds === null) {
      this.showReviewActionError(
        eventId,
        'Who can find this announcement could not be loaded. No change can be made right now.',
      );
      return;
    }

    this.reviewActionInProgress.set(true);
    let actionStep: 'confirmation' | 'mutation' | 'refresh' = 'confirmation';
    try {
      const retained = this.retainedAnnouncementSelection();
      const result = await firstValueFrom(
        this.dialog
          .open<
            UpdateAnnouncementDiscoveryDialogComponent,
            {
              event: { announcementRoleIds: readonly string[]; title: string };
            },
            UpdateAnnouncementDiscoveryDialogResult
          >(UpdateAnnouncementDiscoveryDialogComponent, {
            data: {
              event: {
                ...event,
                announcementRoleIds:
                  retained?.eventId === eventId
                    ? retained.announcementRoleIds
                    : event.announcementRoleIds,
              },
            },
          })
          .afterClosed(),
      );
      if (!result || this.eventId() !== eventId) return;
      this.retainedAnnouncementSelection.set({
        announcementRoleIds: [...result.announcementRoleIds],
        eventId,
      });
      this.reviewActionFeedback.set(null);
      actionStep = 'mutation';
      await this.updateAnnouncementDiscoveryMutation.mutateAsync({
        announcementRoleIds: result.announcementRoleIds,
        eventId,
      });
      actionStep = 'refresh';
      await this.refreshReviewState(eventId);
      if (this.eventId() !== eventId) return;
      this.retainedAnnouncementSelection.set(null);
      this.notifications.showSuccess(
        'Who can find the announcement was updated',
      );
    } catch (error) {
      logger.error('Announcement discovery action failed', error);
      if (actionStep === 'refresh') {
        this.showReviewActionError(
          eventId,
          'Who can find the announcement was updated, but some event information could not be refreshed. Load this event again before making another change.',
        );
      } else if (actionStep === 'confirmation') {
        this.showReviewActionError(
          eventId,
          'The action could not be confirmed. Try opening it again.',
        );
      } else {
        const message = getErrorMessage(
          error,
          'The outcome could not be confirmed. Load this event again to check who can find the announcement before making another change.',
          ['EventNotFoundError', 'RpcBadRequestError'],
        );
        this.showReviewActionError(eventId, message);
        try {
          await this.refreshReviewState(eventId);
        } catch (refreshError) {
          logger.error(
            'Event read after announcement error failed',
            new AggregateError(
              [error, refreshError],
              'Announcement change and follow-up read failed',
              { cause: refreshError },
            ),
          );
          this.showReviewActionError(
            eventId,
            message +
              ' Some event information could not be refreshed. Check the event list before making another change.',
          );
        }
      }
    } finally {
      this.reviewActionInProgress.set(false);
    }
  }

  private async handleReviewActionError(
    error: unknown,
    eventId: string,
  ): Promise<void> {
    const message = eventReviewErrorMessage(error);
    if (eventReviewActionErrorRequiresRefresh(error)) {
      try {
        await this.refreshReviewState(eventId);
        this.showReviewActionError(eventId, message);
      } catch (refreshError) {
        logger.error(
          'Event read after review conflict failed',
          new AggregateError(
            [error, refreshError],
            'Review conflict and follow-up read failed',
            { cause: refreshError },
          ),
        );
        this.showReviewActionError(
          eventId,
          message +
            ' Some event information could not be refreshed. Load this event again before making another change.',
          message,
        );
      }
      return;
    }
    this.showReviewActionError(eventId, message);
  }

  private async refreshReviewState(eventId: string): Promise<void> {
    const filters = [
      { queryKey: this.operations.eventQueryKey(eventId) },
      this.operations.eventListFilter(),
      this.operations.pendingReviewsFilter(),
    ];
    // Broad invalidation uses fail-fast Promise.all internally. Own each matching
    // query separately so one failed read cannot release another read's lock.
    const reads = filters.flatMap((filter) =>
      this.queryClient
        .getQueryCache()
        .findAll(filter)
        .map((query) => async () => {
          await this.queryClient.invalidateQueries(
            { ...filter, exact: true, queryKey: query.queryKey },
            { throwOnError: true },
          );
          if (query.isActive() && query.state.fetchStatus !== 'idle') {
            throw new Error('An event follow-up read did not complete.');
          }
        }),
    );
    const results = await Promise.allSettled(reads.map(async (read) => read()));
    const failures: unknown[] = results
      .filter((result) => result.status === 'rejected')
      .map((result) => result.reason);
    if (failures.length > 0) {
      throw new AggregateError(failures, 'Event follow-up reads failed', {
        cause: failures[0],
      });
    }
  }

  private showReviewActionError(
    eventId: string,
    message: string,
    messageAfterDetailRead?: string,
  ): void {
    if (this.eventId() !== eventId) return;
    this.reviewActionFeedback.set({ eventId, message, messageAfterDetailRead });
    this.notifications.showError(message);
  }
}
