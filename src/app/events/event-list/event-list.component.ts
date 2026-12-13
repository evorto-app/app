import type { EventsEventListRecord } from '@shared/rpc-contracts/app-rpcs/events.rpcs';

import { CurrencyPipe } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  DOCUMENT,
  effect,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faClock, faUsersGear } from '@fortawesome/duotone-regular-svg-icons';

import {
  TENANT_DATE_PIPE_TIMEZONE,
  TenantDatePipe,
} from '../../core/tenant-date.pipe';
import { eventStatusLabel } from '../../shared/components/event-status/event-status.component';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { Shape } from '../../shared/components/shape/shape';
import { TwoColumnLayoutComponent } from '../../shared/components/two-column-layout/two-column-layout.component';
import { IfAnyPermissionDirective } from '../../shared/directives/if-any-permission.directive';
import { EventListService } from '../event-list.service';
import { nextOpeningChange } from '../opening-countdown';
import { eventListCardDetails } from './event-list-card-details';
import {
  eventPreviewRelativeDate,
  EventPreviewService,
} from './event-preview.service';

const capacityRefreshMs = 5 * 60 * 1000;

export const eventListSignUpStateLabel = (
  state: EventsEventListRecord['userSignUpState'],
): null | string => {
  switch (state) {
    case 'approvalPending': {
      return 'Waiting for approval';
    }
    case 'confirmed': {
      return 'Place confirmed';
    }
    case null: {
      return null;
    }
    case 'organizerConfirmed': {
      return 'Organizer confirmed';
    }
    case 'paymentRequired': {
      return 'Finish payment';
    }
    case 'waitlisted': {
      return 'On waitlist';
    }
  }
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class:
      'block lg:h-full lg:min-h-0 lg:min-w-0 lg:flex-none lg:overflow-hidden',
  },
  imports: [
    TwoColumnLayoutComponent,
    FontAwesomeModule,
    MatButtonModule,
    RouterLink,
    IconComponent,
    Shape,
    RouterOutlet,
    RouterLinkActive,
    TenantDatePipe,
    CurrencyPipe,
    IfAnyPermissionDirective,
  ],
  selector: 'app-event-list',
  styles: ``,
  templateUrl: './event-list.component.html',
})
export class EventListComponent {
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  private readonly eventListService = inject(EventListService);
  private readonly list =
    viewChild.required<ElementRef<HTMLElement>>('eventList');
  private readonly listVisible = signal(false);
  protected readonly cardTime = signal<null | number>(null);

  protected readonly eventStatusLabel = eventStatusLabel;
  protected readonly eventDays = this.eventListService.eventDays;
  protected readonly eventListSignUpStateLabel = eventListSignUpStateLabel;
  protected readonly eventQuery = this.eventListService.eventQuery;
  protected readonly eventListCardDetails = eventListCardDetails;
  private readonly cardBoundaries = computed(() =>
    this.eventDays().flatMap(({ events }) =>
      events.flatMap(({ participantSignUp }) =>
        participantSignUp
          ? [
              nextOpeningChange(
                Date.parse(participantSignUp.opensAt),
                this.cardTime() ?? 0,
              ),
              Date.parse(participantSignUp.closesAt) + 1,
              ...(participantSignUp.gapEndsAt
                ? [Date.parse(participantSignUp.gapEndsAt)]
                : []),
              ...(participantSignUp.capacityValidUntil === null
                ? []
                : [Date.parse(participantSignUp.capacityValidUntil)]),
            ]
          : [],
      ),
    ),
  );
  protected readonly faClock = faClock;
  protected readonly faUsersGear = faUsersGear;
  protected readonly outletActive = signal(false);
  private readonly previewReady = signal(false);
  protected readonly previewIndex = signal(0);
  protected readonly loadedPreviewIcons = signal<ReadonlySet<string>>(
    new Set(),
  );
  protected readonly previewPaused = signal(false);
  protected readonly previews = inject(EventPreviewService);
  private readonly timezone = inject(TENANT_DATE_PIPE_TIMEZONE);
  protected readonly previewEvent = computed(() => {
    const events = this.previews.events();
    return events[this.previewIndex() % events.length];
  });
  protected readonly previewIcon = computed(
    () => this.previewEvent()?.icon ?? { iconColor: 0, iconName: 'calendar' },
  );
  protected readonly previewUpcoming = computed(() =>
    this.eventDays().some((day) =>
      day.events.some((event) => event.id === this.previewEvent()?.id),
    ),
  );
  protected readonly previewDate = computed(() => {
    const event = this.previewEvent();
    return event
      ? eventPreviewRelativeDate(
          event.start,
          new Date().toISOString(),
          this.timezone,
        )
      : null;
  });

  constructor() {
    afterNextRender(() => {
      this.previewReady.set(true);
      this.watchListVisibility();
    });
    effect((onCleanup) => {
      if (!this.listVisible() || this.eventQuery.isFetching()) return;
      const nextRefreshAt =
        this.eventListService.lastCapacityRefreshAt() + capacityRefreshMs;
      const delay = Math.max(0, nextRefreshAt - Date.now());
      const timer = setTimeout(
        () => {
          this.eventListService.lastCapacityRefreshAt.set(Date.now());
          void this.eventQuery.refetch({ cancelRefetch: false });
        },
        Math.min(delay, capacityRefreshMs),
      );
      onCleanup(() => clearTimeout(timer));
    });
    effect((onCleanup) => {
      const now = this.cardTime();
      if (!this.listVisible() || now === null) return;

      let next = Infinity;
      for (const boundary of this.cardBoundaries()) {
        if (boundary > now) next = Math.min(next, boundary);
      }
      if (!Number.isFinite(next)) return;
      const delay = Math.min(capacityRefreshMs, Math.max(0, next - Date.now()));
      const timer = setTimeout(() => this.cardTime.set(Date.now()), delay);
      onCleanup(() => clearTimeout(timer));
    });
    effect((onCleanup) => {
      const count = this.previews.events().length;
      if (!this.previewReady() || this.outletActive() || count < 2) return;

      const desktopMotion = globalThis.matchMedia(
        '(min-width: 64rem) and (prefers-reduced-motion: no-preference)',
      );
      const interval = setInterval(() => {
        if (document.hidden || !desktopMotion.matches || this.previewPaused())
          return;
        const ready = this.previews
          .events()
          .flatMap((event, index) =>
            index !== this.previewIndex() &&
            this.loadedPreviewIcons().has(event.icon.iconName)
              ? [index]
              : [],
          );
        const next = ready[Math.floor(Math.random() * ready.length)];
        if (next !== undefined) this.previewIndex.set(next);
      }, 6000);
      onCleanup(() => clearInterval(interval));
    });
  }

  protected previewIconLoaded(name: string) {
    this.loadedPreviewIcons.update((icons) => new Set([...icons, name]));
  }

  private watchListVisibility() {
    let intersects = false;
    const updateVisibility = () => {
      const visible = intersects && !this.document.hidden;
      if (visible) this.cardTime.set(Date.now());
      this.listVisible.set(visible);
    };
    const observer = new IntersectionObserver(([entry]) => {
      intersects = entry?.isIntersecting ?? false;
      updateVisibility();
    });
    observer.observe(this.list().nativeElement);
    this.document.addEventListener('visibilitychange', updateVisibility);
    this.destroyRef.onDestroy(() => {
      observer.disconnect();
      this.document.removeEventListener('visibilitychange', updateVisibility);
    });
  }
}
