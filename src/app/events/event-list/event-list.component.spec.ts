import type { Permission } from '@shared/permissions/permissions';
import type { EventsEventListDayRecord } from '@shared/rpc-contracts/app-rpcs/events.rpcs';

import {
  ApplicationRef,
  createEnvironmentInjector,
  DEFAULT_CURRENCY_CODE,
  EnvironmentInjector,
  PLATFORM_ID,
  signal,
} from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { createRpcQueryKey } from '@heddendorp/effect-angular-query';
import { provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { InfiniteQueryObserver, QueryClient } from '@tanstack/query-core';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigService } from '../../core/config.service';
import { DeviceTimezoneService } from '../../core/device-timezone.service';
import { APP_RPC_CLIENT, AppRpc } from '../../core/effect-rpc-angular-client';
import { PermissionsService } from '../../core/permissions.service';
import { TENANT_DATE_PIPE_TIMEZONE } from '../../core/tenant-date.pipe';
import {
  EVENT_LIST_PAGE_SIZE,
  eventListNextOffset,
  EventListService,
  mergeEventListPages,
} from '../event-list.service';
import {
  EventListComponent,
  eventListSignUpStateLabel,
} from './event-list.component';
import { EventPreviewService } from './event-preview.service';

const eventQueryState = signal<'error' | 'success'>('error');
const fetching = signal(false);
const hasNextPage = signal(false);
const nextPageError = signal(false);
const fetchNextPage = vi.fn(() => Promise.resolve());
const listedEvents: readonly EventsEventListDayRecord[] = [
  {
    day: '2030-01-02T00:00:00.000Z',
    events: [
      {
        announcementRoleCount: 0,
        hasRegistrationOptions: true,
        icon: { iconColor: 0xff_67_50_a4, iconName: 'calendar:fas' },
        id: 'event-1',
        organizerSlots: null,
        participantSignUp: null,
        start: '2030-01-02T10:00:00.000Z',
        status: 'APPROVED' as const,
        title: 'Recovery workshop',
        userSignUpState: null,
      },
      {
        announcementRoleCount: 0,
        hasRegistrationOptions: true,
        icon: { iconColor: 0xff_67_50_a4, iconName: 'calendar:fas' },
        id: 'event-confirmed',
        organizerSlots: null,
        participantSignUp: null,
        start: '2030-01-02T10:30:00.000Z',
        status: 'APPROVED' as const,
        title: 'Confirmed event',
        userSignUpState: 'confirmed' as const,
      },
      {
        announcementRoleCount: 0,
        hasRegistrationOptions: true,
        icon: { iconColor: 0xff_67_50_a4, iconName: 'calendar:fas' },
        id: 'event-approval',
        organizerSlots: null,
        participantSignUp: null,
        start: '2030-01-02T11:00:00.000Z',
        status: 'APPROVED' as const,
        title: 'Application event',
        userSignUpState: 'approvalPending' as const,
      },
      {
        announcementRoleCount: 0,
        hasRegistrationOptions: true,
        icon: { iconColor: 0xff_67_50_a4, iconName: 'calendar:fas' },
        id: 'event-payment',
        organizerSlots: null,
        participantSignUp: null,
        start: '2030-01-02T11:30:00.000Z',
        status: 'APPROVED' as const,
        title: 'Paid event',
        userSignUpState: 'paymentRequired' as const,
      },
      {
        announcementRoleCount: 0,
        hasRegistrationOptions: true,
        icon: { iconColor: 0xff_67_50_a4, iconName: 'calendar:fas' },
        id: 'event-waitlist',
        organizerSlots: null,
        participantSignUp: null,
        start: '2030-01-02T12:00:00.000Z',
        status: 'APPROVED' as const,
        title: 'Waitlist event',
        userSignUpState: 'waitlisted' as const,
      },
    ],
  },
];
const refetchEvents = vi.fn(async () => {
  eventQueryState.set('success');
});

const normalizeText = (fixture: ComponentFixture<EventListComponent>) =>
  fixture.nativeElement.textContent.replaceAll(/\s+/g, ' ').trim();

describe('EventListComponent load recovery', () => {
  beforeEach(async () => {
    eventQueryState.set('error');
    fetching.set(false);
    hasNextPage.set(false);
    nextPageError.set(false);
    fetchNextPage.mockClear();
    refetchEvents.mockClear();

    await TestBed.configureTestingModule({
      imports: [EventListComponent],
      providers: [
        {
          provide: EventPreviewService,
          useValue: {
            events: () => listedEvents.flatMap((day) => day.events),
            failed: () => false,
          },
        },
        provideRouter([]),
        { provide: TENANT_DATE_PIPE_TIMEZONE, useValue: 'Europe/Berlin' },
        {
          provide: DeviceTimezoneService,
          useValue: { timezone: () => 'America/New_York' },
        },
        {
          provide: ConfigService,
          useValue: { updateTitle: vi.fn() },
        },
        {
          provide: EventListService,
          useValue: {
            eventDays: () => listedEvents,
            eventQuery: {
              data: () =>
                eventQueryState() === 'success' || nextPageError()
                  ? { pageParams: [0], pages: [listedEvents] }
                  : undefined,
              error: () => new Error('Events unavailable'),
              fetchNextPage,
              hasNextPage,
              isError: () => eventQueryState() === 'error',
              isFetching: fetching,
              isFetchingNextPage: () => false,
              isFetchNextPageError: nextPageError,
              isPending: () => false,
              isSuccess: () => eventQueryState() === 'success',
              refetch: refetchEvents,
            },
            lastCapacityRefreshAt: signal(Date.now()),
          },
        },
        {
          provide: PermissionsService,
          useValue: { hasPermissionSync: () => false },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('offers View event for upcoming previews and leaves past previews unlinked', () => {
    const upcoming = listedEvents[0]?.events[0];
    if (!upcoming) throw new Error('Expected an upcoming event');
    const previews = signal([upcoming]);
    TestBed.overrideProvider(EventPreviewService, {
      useValue: { events: previews, failed: () => false },
    });
    eventQueryState.set('success');
    const fixture = TestBed.createComponent(EventListComponent);
    fixture.detectChanges();
    const preview: HTMLElement | null = fixture.nativeElement.querySelector(
      '[aria-labelledby="event-selection-heading"]',
    );
    expect(preview?.querySelector('a')?.textContent).toContain('View event');
    previews.set([
      {
        ...upcoming,
        id: 'past-preview',
        start: '2020-01-01T12:00:00.000Z',
        title: 'Last hike',
      },
    ]);
    fixture.detectChanges();
    expect(preview?.querySelector('h3')?.textContent).toContain('Last hike');
    expect(preview?.querySelector('a')).toBeNull();
  });

  it('shows full, not-yet-open and paid labels on the cards', () => {
    const base = listedEvents[0]?.events[0];
    if (!base) throw new Error('Expected a listed event');
    const card = (
      id: string,
      participantSignUp: NonNullable<typeof base.participantSignUp>,
      organizerSlots: typeof base.organizerSlots = null,
    ) => ({
      ...base,
      id,
      organizerSlots,
      participantSignUp,
      title: id,
      userSignUpState: null,
    });
    const window = {
      closesAt: '2099-02-01T00:00:00.000Z',
      exactSpots: null,
      fillLevel: 'many' as const,
      opensAt: '2020-01-01T00:00:00.000Z',
    };
    const signUp = {
      highestPrice: 0,
      lowestPrice: 0,
      snapshotAt: '2026-01-01T00:00:00.000Z',
      windows: [window],
    };
    const days: readonly EventsEventListDayRecord[] = [
      {
        day: '2099-01-02T00:00:00.000Z',
        events: [
          card('full-event', {
            ...signUp,
            windows: [{ ...window, fillLevel: 'full' }],
          }),
          card('later-event', {
            ...signUp,
            windows: [{ ...window, opensAt: '2098-12-01T09:00:00.000Z' }],
          }),
          card('many-event', signUp),
          card('some-event', {
            ...signUp,
            windows: [{ ...window, fillLevel: 'some' }],
          }),
          card('few-event', {
            ...signUp,
            windows: [{ ...window, fillLevel: 'few' }],
          }),
          card(
            'paid-event',
            {
              ...signUp,
              highestPrice: 1250,
              lowestPrice: 1250,
              windows: [
                { ...window, exactSpots: { capacity: 20, spotsLeft: 20 } },
              ],
            },
            { capacity: 4, filled: 1 },
          ),
        ],
      },
    ];
    TestBed.overrideProvider(DEFAULT_CURRENCY_CODE, { useValue: 'EUR' });
    TestBed.overrideProvider(EventListService, {
      useValue: {
        eventDays: () => days,
        eventQuery: {
          data: () => ({ pageParams: [0], pages: [days] }),
          hasNextPage: () => false,
          isError: () => false,
          isFetchingNextPage: () => false,
          isFetchNextPageError: () => false,
          isPending: () => false,
        },
      },
    });
    const fixture = TestBed.createComponent(EventListComponent);
    fixture.detectChanges();
    const cardText = (id: string) =>
      fixture.nativeElement
        .querySelector(`a[href="/${CSS.escape(id)}"]`)
        ?.textContent?.replaceAll(/\s+/g, ' ');

    expect(cardText('full-event')).toContain('Full');
    expect(cardText('later-event')).toContain(
      'Dec 1, 2098, 04:00 America/New_York',
    );
    expect(cardText('later-event')).not.toContain('GMT');
    expect(
      fixture.nativeElement
        .querySelector(':scope a[href="/later-event"] time')
        ?.getAttribute('datetime'),
    ).toBe('2098-12-01T09:00:00.000Z');
    expect(cardText('paid-event')).toContain('€12.50');
    expect(cardText('paid-event')).toContain('1 of 4 organizers');
    expect(cardText('paid-event')).toContain('20 of 20 spots left');
    expect(cardText('some-event')).toContain('Some spots left');
    expect(cardText('few-event')).toContain('Few spots left');
    expect(cardText('few-event')).not.toMatch(/\d+ of \d+/u);
    expect(cardText('many-event')).toContain('Many free spots');
    expect(cardText('many-event')).not.toMatch(/\d+ of \d+/u);
    const availability = (id: string, text: string) =>
      [
        ...fixture.nativeElement.querySelectorAll(
          `a[href="/${CSS.escape(id)}"] p`,
        ),
      ].find((paragraph) => paragraph.textContent?.trim() === text);
    expect(availability('many-event', 'Many free spots')?.className).toContain(
      'text-success',
    );
    expect(availability('some-event', 'Some spots left')?.className).toContain(
      'text-warning',
    );
    expect(availability('few-event', 'Few spots left')?.className).toContain(
      'text-warning',
    );
    expect(availability('full-event', 'Full')?.className).toContain(
      'text-error',
    );
    const paidCard: HTMLElement | null = fixture.nativeElement.querySelector(
      'a[href="/paid-event"]',
    );
    const priceRow = [...(paidCard?.querySelectorAll('p') ?? [])].find(
      (paragraph) => paragraph.textContent?.trim() === '€12.50',
    )?.parentElement;
    expect(priceRow?.textContent).toContain('20 of 20 spots left');
    expect(priceRow?.textContent).not.toContain('organizers');
    const titleRow = paidCard?.querySelector('h2')?.parentElement;
    expect(titleRow?.lastElementChild?.textContent?.trim()).toMatch(
      /^\d{1,2}:\d{2}/u,
    );
  });

  it('explains the discovery failure and recovers after retry', async () => {
    const fixture = TestBed.createComponent(EventListComponent);
    fixture.detectChanges();

    const alert: HTMLElement | null =
      fixture.nativeElement.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Events could not be loaded');
    expect(alert?.textContent).toContain(
      'No events are shown. Select Try again.',
    );

    const retryButton: HTMLButtonElement | null =
      alert?.querySelector('button') ?? null;
    expect(retryButton?.textContent?.trim()).toBe('Try again');
    retryButton?.click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('Recovery workshop');
    });
    expect(refetchEvents).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
  });

  const renderWithPermissions = (initialPermissions: Permission[]) => {
    const permissions = signal(initialPermissions);
    TestBed.overrideProvider(ConfigService, {
      useValue: {
        get permissions() {
          return permissions();
        },
        updateTitle: vi.fn(),
      },
    });
    TestBed.overrideProvider(PermissionsService, {
      useFactory: () => new PermissionsService(),
    });
    eventQueryState.set('success');
    const fixture = TestBed.createComponent(EventListComponent);
    fixture.detectChanges();
    const root: unknown = fixture.nativeElement;
    if (!(root instanceof HTMLElement))
      throw new Error('Expected the rendered event list.');
    return { fixture, permissions, root };
  };

  it.each([
    { label: 'anonymous', permissions: [] },
    { label: 'member', permissions: ['internal:viewInternalPages'] },
    { label: 'reviewer', permissions: ['events:review'] },
  ] satisfies { label: string; permissions: Permission[] }[])(
    'keeps public event links without an empty actions menu for $label',
    ({ permissions }) => {
      const { root } = renderWithPermissions(permissions);

      expect(root.querySelector('a[href="/event-1"]')?.textContent).toContain(
        'Recovery workshop',
      );
      expect(
        root.querySelector('[aria-label="Open event list actions"]'),
      ).toBeNull();
      expect(root.querySelector('a[href="/templates"]')).toBeNull();
    },
  );

  it.each(['events:create', 'events:*'] satisfies Permission[])(
    'shows one creation link for %s and removes it when access is revoked',
    async (permission) => {
      const { fixture, permissions, root } = renderWithPermissions([
        permission,
      ]);
      const createEventLinks = root.querySelectorAll('a[href="/templates"]');
      expect(createEventLinks).toHaveLength(1);
      expect(createEventLinks[0]?.textContent?.trim()).toBe('Create Event');
      permissions.set([]);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(root.querySelector('a[href="/templates"]')).toBeNull();
      expect(root.querySelector('a[href="/event-1"]')?.textContent).toContain(
        'Recovery workshop',
      );
    },
  );

  it('has no filter control without a complete filtering product flow', () => {
    TestBed.overrideProvider(PermissionsService, {
      useValue: { hasPermissionSync: () => true },
    });
    eventQueryState.set('success');
    const fixture = TestBed.createComponent(EventListComponent);
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('[aria-label="Filter events"]'),
    ).toBeNull();
  });

  it('loads another bounded page when more events may exist', () => {
    eventQueryState.set('success');
    hasNextPage.set(true);
    const fixture = TestBed.createComponent(EventListComponent);
    fixture.detectChanges();

    const loadMoreButton = [
      ...fixture.nativeElement.querySelectorAll('button'),
    ].find((button: HTMLButtonElement) =>
      button.textContent?.includes('Load more'),
    );
    expect(loadMoreButton).toBeDefined();
    fetching.set(true);
    fixture.detectChanges();
    expect(loadMoreButton.disabled).toBe(true);
    fetching.set(false);
    fixture.detectChanges();
    loadMoreButton?.click();

    expect(fetchNextPage).toHaveBeenCalledOnce();
    expect(fetchNextPage).toHaveBeenCalledWith({ cancelRefetch: false });
  });

  it('resumes the countdown and capacity deadline when a batch ends visible', () => {
    const day = listedEvents[0];
    const event = day?.events[0];
    if (!day || !event) throw new Error('Expected a listed event');
    const visibility = new Subject<boolean[]>();
    vi.useFakeTimers();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
          visibility.subscribe((states) =>
            notify(states.map((isIntersecting) => ({ isIntersecting }))),
          );
        }
        readonly observe = vi.fn();
        readonly disconnect = vi.fn();
      },
    );
    try {
      eventQueryState.set('success');
      const service = TestBed.inject(EventListService);
      service.lastCapacityRefreshAt.set(Date.now());
      const at = (seconds: number) =>
        new Date(Date.now() + seconds * 1000).toISOString();
      vi.spyOn(service, 'eventDays').mockReturnValue([
        {
          ...day,
          events: [
            {
              ...event,
              participantSignUp: {
                highestPrice: 0,
                lowestPrice: 0,
                snapshotAt: at(0),
                windows: [
                  {
                    closesAt: at(600),
                    exactSpots: null,
                    fillLevel: 'many',
                    opensAt: at(180),
                  },
                ],
              },
            },
          ],
        },
      ]);
      const fixture = TestBed.createComponent(EventListComponent);
      fixture.detectChanges();
      visibility.next([true]);
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('Opens in 3 minutes');
      visibility.next([true, false]);
      fixture.detectChanges();
      vi.advanceTimersByTime(60_000);
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('Opens in 3 minutes');
      visibility.next([false, true]);
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('Opens in 2 minutes');
      vi.advanceTimersByTime(60_000);
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('Opens in 1 minute');
      vi.advanceTimersByTime(60_000);
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('Many free spots');
      vi.advanceTimersByTime(119_999);
      expect(refetchEvents).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(refetchEvents).toHaveBeenCalledOnce();
      fixture.destroy();
    } finally {
      visibility.complete();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('keeps the full refresh deadline across pagination and list recreation', () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(
          private readonly notify: (
            entries: { isIntersecting: boolean }[],
          ) => void,
        ) {}
        observe() {
          this.notify([{ isIntersecting: true }]);
        }
        readonly disconnect = vi.fn();
      },
    );
    try {
      eventQueryState.set('success');
      TestBed.inject(EventListService).lastCapacityRefreshAt.set(Date.now());
      const fixture = TestBed.createComponent(EventListComponent);
      fixture.detectChanges();
      fixture.detectChanges();
      vi.advanceTimersByTime(240_000);
      fetching.set(true);
      fixture.detectChanges();
      vi.advanceTimersByTime(10_000);
      fetching.set(false);
      fixture.detectChanges();
      vi.advanceTimersByTime(49_999);
      expect(refetchEvents).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(refetchEvents).toHaveBeenCalledOnce();
      fixture.destroy();
      vi.advanceTimersByTime(301_000);
      expect(refetchEvents).toHaveBeenCalledOnce();
      const returned = TestBed.createComponent(EventListComponent);
      returned.detectChanges();
      returned.detectChanges();
      vi.advanceTimersByTime(1);
      expect(refetchEvents).toHaveBeenCalledTimes(2);
      returned.destroy();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('keeps loaded events visible and explains a later page failure', () => {
    eventQueryState.set('error');
    nextPageError.set(true);
    const fixture = TestBed.createComponent(EventListComponent);
    fixture.detectChanges();

    expect(normalizeText(fixture)).toContain('Recovery workshop');
    expect(normalizeText(fixture)).toContain(
      'More events could not be loaded. The events above are still available.',
    );
  });

  it('retains cached links through real next-page and background-refetch failures', async () => {
    const failures: unknown[] = [];
    let queryClient: QueryClient | undefined;
    let unsubscribe: (() => void) | undefined;
    let destroyObserver: (() => void) | undefined;
    let fixture: ComponentFixture<EventListComponent> | undefined;

    try {
      const day = listedEvents[0];
      const event = day?.events[0];
      if (!day || !event) throw new Error('Expected a listed event fixture.');
      const firstPage = [
        {
          day: day.day,
          events: Array.from({ length: EVENT_LIST_PAGE_SIZE }, (_, index) => ({
            ...event,
            id: `loaded-event-${index}`,
            title: index === 0 ? 'Recovery workshop' : `Loaded event ${index}`,
          })),
        },
      ];
      const secondPage = [
        {
          day: day.day,
          events: [
            { ...event, id: 'next-page-event', title: 'Next page workshop' },
          ],
        },
      ];
      let laterPageAttempts = 0;
      let failBackgroundRefresh = false;
      const readPage = vi.fn(async ({ pageParam }: { pageParam: number }) => {
        if (pageParam === 0) {
          if (failBackgroundRefresh) {
            failBackgroundRefresh = false;
            throw new Error('Background refresh unavailable');
          }
          return firstPage;
        }
        laterPageAttempts += 1;
        if (laterPageAttempts === 1) throw new Error('Later page unavailable');
        return secondPage;
      });
      const ownedClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      queryClient = ownedClient;
      const observer = new InfiniteQueryObserver(ownedClient, {
        getNextPageParam: eventListNextOffset,
        initialPageParam: 0,
        queryFn: readPage,
        queryKey: ['event-list-page-recovery'],
      });
      destroyObserver = () => observer.destroy();
      const result = signal(observer.getCurrentResult());
      unsubscribe = observer.subscribe((value) => result.set(value));
      TestBed.overrideProvider(EventListService, {
        useValue: {
          eventDays: () =>
            mergeEventListPages(result().data?.pages ?? [], 'Europe/Berlin'),
          eventQuery: {
            data: () => result().data,
            error: () => result().error,
            fetchNextPage: () => observer.fetchNextPage(),
            hasNextPage: () => result().hasNextPage,
            isError: () => result().isError,
            isFetching: () => result().isFetching,
            isFetchingNextPage: () => result().isFetchingNextPage,
            isFetchNextPageError: () => result().isFetchNextPageError,
            isPending: () => result().isPending,
            isSuccess: () => result().isSuccess,
            refetch: () => observer.refetch(),
          },
        },
      });
      const rendered = TestBed.createComponent(EventListComponent);
      fixture = rendered;
      const root: unknown = rendered.nativeElement;
      if (!(root instanceof HTMLElement))
        throw new Error('Expected the actual event-list element.');
      const loadMoreButton = () =>
        [...root.querySelectorAll('button')].find(
          (button) => button.textContent?.trim() === 'Load more',
        );

      await vi.waitFor(() => {
        rendered.detectChanges();
        expect(result().isSuccess).toBe(true);
        expect(
          root.querySelector('a[href="/loaded-event-0"]')?.textContent,
        ).toContain('Recovery workshop');
        expect(loadMoreButton()?.disabled).toBe(false);
      });
      loadMoreButton()?.click();

      await vi.waitFor(() => {
        rendered.detectChanges();
        expect(result().isError).toBe(true);
        expect(result().isSuccess).toBe(false);
        expect(result().isFetchNextPageError).toBe(true);
        expect(
          root.querySelector('a[href="/loaded-event-0"]')?.textContent,
        ).toContain('Recovery workshop');
        expect(root.querySelector('[role="alert"]')?.textContent).toContain(
          'More events could not be loaded. The events above are still available.',
        );
        expect(root.textContent).not.toContain('Events could not be loaded');
        expect(loadMoreButton()?.disabled).toBe(false);
      });
      loadMoreButton()?.click();

      await vi.waitFor(() => {
        rendered.detectChanges();
        expect(result().isSuccess).toBe(true);
        expect(
          root.querySelector('a[href="/loaded-event-0"]')?.textContent,
        ).toContain('Recovery workshop');
        expect(
          root.querySelector('a[href="/next-page-event"]')?.textContent,
        ).toContain('Next page workshop');
        expect(root.querySelector('[role="alert"]')).toBeNull();
        expect(loadMoreButton()).toBeUndefined();
      });
      failBackgroundRefresh = true;
      await observer.refetch();
      rendered.detectChanges();
      expect(result().isError).toBe(true);
      expect(result().isFetchNextPageError).toBe(false);
      expect(result().isRefetchError).toBe(true);
      expect(root.querySelectorAll(':scope nav a')).toHaveLength(
        EVENT_LIST_PAGE_SIZE + 1,
      );
      expect(
        root.querySelector('a[href="/loaded-event-0"]')?.textContent,
      ).toContain('Recovery workshop');
      expect(
        root.querySelector('a[href="/next-page-event"]')?.textContent,
      ).toContain('Next page workshop');
      const refreshAlert = root.querySelector('[role="alert"]');
      expect(refreshAlert?.textContent).toContain(
        'Events could not be refreshed.',
      );
      expect(root.textContent).not.toContain('Events could not be loaded');
      const retry = refreshAlert?.querySelector<HTMLButtonElement>('button');
      expect(retry?.textContent?.trim()).toBe('Try again');
      if (!retry) throw new Error('Expected the background refresh retry');
      retry.click();
      await vi.waitFor(() => {
        rendered.detectChanges();
        expect(result().isSuccess).toBe(true);
        expect(root.querySelectorAll(':scope nav a')).toHaveLength(
          EVENT_LIST_PAGE_SIZE + 1,
        );
        expect(root.querySelector('[role="alert"]')).toBeNull();
      });
      expect(readPage.mock.calls.map(([input]) => input.pageParam)).toEqual([
        0,
        EVENT_LIST_PAGE_SIZE,
        EVENT_LIST_PAGE_SIZE,
        0,
        0,
        EVENT_LIST_PAGE_SIZE,
      ]);
    } catch (error) {
      failures.push(error);
    } finally {
      for (const cleanup of [
        () => fixture?.destroy(),
        () => unsubscribe?.(),
        () => destroyObserver?.(),
        () => queryClient?.cancelQueries(),
        () => queryClient?.clear(),
      ]) {
        try {
          await cleanup();
        } catch (error) {
          failures.push(error);
        }
      }
    }
    if (failures.length > 0)
      throw new AggregateError(
        failures,
        'Event-list page recovery test or cleanup failed.',
      );
  });

  it('shows current sign-up states and marks only related events', () => {
    eventQueryState.set('success');
    const fixture = TestBed.createComponent(EventListComponent);
    fixture.detectChanges();
    const root: unknown = fixture.nativeElement;
    if (!(root instanceof HTMLElement)) {
      throw new TypeError('Expected the rendered event list element.');
    }
    const cards = [...root.querySelectorAll('a')];
    const card = (title: string) =>
      cards.find((candidate) => candidate.textContent?.includes(title));

    expect(card('Confirmed event')?.textContent).toContain('Place confirmed');
    expect(card('Application event')?.textContent).toContain(
      'Waiting for approval',
    );
    expect(card('Paid event')?.textContent).toContain('Finish payment');
    expect(card('Waitlist event')?.textContent).toContain('On waitlist');
    for (const title of [
      'Confirmed event',
      'Application event',
      'Paid event',
      'Waitlist event',
    ]) {
      expect(card(title)?.classList.contains('ring-primary')).toBe(true);
      expect(card(title)?.textContent).not.toContain('unlisted');
    }
    expect(card('Recovery workshop')?.classList.contains('ring-primary')).toBe(
      false,
    );
    expect(card('Recovery workshop')?.textContent).not.toMatch(
      /Place confirmed|Waiting for approval|Finish payment|On waitlist|unlisted/u,
    );
  });
});

type EventListRpc = ReturnType<
  typeof AppRpc.injectClient
>['events']['eventList'];

const readinessEventListKey: EventListRpc['queryKey'] = (input) =>
  createRpcQueryKey(['events', 'eventList'], {
    input,
    keyPrefix: 'rpc',
    type: 'query',
  });

const pendingEventListRead = () => {
  let resolveRead:
    ((events: readonly EventsEventListDayRecord[]) => void) | undefined;
  let rejectRead: ((error: Error) => void) | undefined;
  // Angular's browser library target does not expose Promise.withResolvers.
  // eslint-disable-next-line unicorn/prefer-promise-with-resolvers
  const promise = new Promise<readonly EventsEventListDayRecord[]>(
    (resolve, reject) => {
      resolveRead = resolve;
      rejectRead = reject;
    },
  );
  if (!resolveRead || !rejectRead)
    throw new Error('Expected a controlled event-list read.');
  return { promise, reject: rejectRead, resolve: resolveRead };
};

describe('EventListComponent server rendering readiness', () => {
  const startAfter = '2030-01-01T00:00:00.000Z';
  const canSeeDrafts = signal(false);
  let childInjector: EnvironmentInjector | undefined;
  let fixture: ComponentFixture<EventListComponent> | undefined;
  let queryClient: QueryClient;
  let read: ReturnType<typeof pendingEventListRead>;
  let loadEvents: ReturnType<typeof vi.fn<EventListRpc['call']>>;

  beforeEach(async () => {
    // Only freeze Date; keep the real query and Angular notification timers.
    vi.setSystemTime(new Date(startAfter));
    canSeeDrafts.set(false);
    read = pendingEventListRead();
    loadEvents = vi.fn<EventListRpc['call']>(() => read.promise);
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { gcTime: 0, retry: false, staleTime: Infinity },
      },
    });
    await TestBed.configureTestingModule({
      imports: [EventListComponent],
      providers: [
        provideRouter([]),
        provideTanStackQuery(queryClient),
        {
          provide: EventPreviewService,
          useValue: {
            events: () => listedEvents.flatMap((day) => day.events),
            failed: () => false,
          },
        },
        { provide: PLATFORM_ID, useValue: 'server' },
        { provide: TENANT_DATE_PIPE_TIMEZONE, useValue: 'Europe/Berlin' },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            events: {
              eventList: { call: loadEvents, queryKey: readinessEventListKey },
            },
          },
        },
        { provide: ConfigService, useValue: { updateTitle: vi.fn() } },
        {
          provide: PermissionsService,
          useValue: {
            hasPermission: (permission: Permission) =>
              permission === 'events:seeDrafts' ? canSeeDrafts : signal(false),
            hasPermissionSync: () => false,
          },
        },
      ],
    }).compileComponents();
  });

  afterEach(async () => {
    const failures: unknown[] = [];
    for (const cleanup of [
      () => childInjector?.destroy(),
      () => fixture?.destroy(),
      () => queryClient.cancelQueries(),
      () => read.resolve([]),
      () => queryClient.clear(),
      () => TestBed.resetTestingModule(),
      () => vi.useRealTimers(),
    ]) {
      try {
        await cleanup();
      } catch (error) {
        failures.push(error);
      }
    }
    childInjector = undefined;
    fixture = undefined;
    if (failures.length > 0)
      throw new AggregateError(
        failures,
        'Event-list readiness cleanup failed.',
      );
  });

  const renderEventList = () => {
    const rendered = TestBed.createComponent(EventListComponent);
    fixture = rendered;
    const root: unknown = rendered.nativeElement;
    if (!(root instanceof HTMLElement))
      throw new Error('Expected the actual event-list element.');
    rendered.detectChanges();
    return {
      fixture: rendered,
      root,
      service: TestBed.inject(EventListService),
    };
  };

  const cacheFirstPage = () => {
    queryClient.setQueryData(
      [
        ...readinessEventListKey({
          limit: EVENT_LIST_PAGE_SIZE,
          offset: 0,
          startAfter,
          status: ['APPROVED', 'DRAFT', 'PENDING_REVIEW'],
        }),
        { canSeeDrafts: false },
      ],
      { pageParams: [0], pages: [listedEvents] },
    );
  };

  it('renders event links at the first stable point after a server read succeeds', async () => {
    const { fixture: rendered, root, service } = renderEventList();
    expect(root.textContent).toContain('Loading events');
    expect(loadEvents).toHaveBeenCalledOnce();
    const firstStable = rendered.whenStable().then(() => ({
      link: root.querySelector('a[href="/event-1"]')?.textContent,
      pending: service.eventQuery.isPending(),
      text: root.textContent,
    }));

    read.resolve(listedEvents);
    const snapshot = await firstStable;

    expect(snapshot.pending).toBe(false);
    expect(snapshot.link).toContain('Recovery workshop');
    expect(snapshot.text).not.toContain('Loading events');
  });

  it('renders an explicit failure at the first stable point after a server read fails', async () => {
    const { fixture: rendered, root, service } = renderEventList();
    const firstStable = rendered.whenStable().then(() => ({
      alert: root.querySelector('[role="alert"]')?.textContent,
      pending: service.eventQuery.isPending(),
      text: root.textContent,
    }));

    read.reject(new Error('Events unavailable'));
    const snapshot = await firstStable;

    expect(snapshot.pending).toBe(false);
    expect(snapshot.alert).toContain('Events could not be loaded');
    expect(snapshot.alert).toContain('Try again');
    expect(snapshot.text).not.toContain('Loading events');
    expect(loadEvents).toHaveBeenCalledOnce();
  });

  it('renders cached server results without waiting for another request', async () => {
    cacheFirstPage();
    const { fixture: rendered, root, service } = renderEventList();

    await rendered.whenStable();

    expect(service.eventQuery.isPending()).toBe(false);
    expect(root.querySelector('a[href="/event-1"]')?.textContent).toContain(
      'Recovery workshop',
    );
    expect(root.textContent).not.toContain('Loading events');
    expect(loadEvents).not.toHaveBeenCalled();
  });

  it('waits for the changed server permissions query after a cached result was ready', async () => {
    cacheFirstPage();
    const { fixture: rendered, root, service } = renderEventList();
    await rendered.whenStable();
    canSeeDrafts.set(true);
    rendered.detectChanges();
    expect(service.eventQuery.isPending()).toBe(true);
    expect(loadEvents).toHaveBeenCalledOnce();
    expect(loadEvents).toHaveBeenLastCalledWith({
      limit: EVENT_LIST_PAGE_SIZE,
      offset: 0,
      startAfter,
      status: ['APPROVED', 'DRAFT', 'PENDING_REVIEW'],
    });
    const firstStable = rendered.whenStable().then(() => ({
      link: root.querySelector('a[href="/event-1"]')?.textContent,
      pending: service.eventQuery.isPending(),
      text: root.textContent,
    }));

    read.resolve(listedEvents);
    const snapshot = await firstStable;

    expect(snapshot.pending).toBe(false);
    expect(snapshot.link).toContain('Recovery workshop');
    expect(snapshot.text).not.toContain('Loading events');
  });

  it('keeps browser loading interactive while the first request is unresolved', async () => {
    TestBed.overrideProvider(PLATFORM_ID, { useValue: 'browser' });
    const { fixture: rendered, root, service } = renderEventList();

    await rendered.whenStable();

    expect(service.eventQuery.isPending()).toBe(true);
    expect(root.textContent).toContain('Loading events');
    read.resolve(listedEvents);
    await vi.waitFor(() => {
      rendered.detectChanges();
      expect(root.querySelector('a[href="/event-1"]')?.textContent).toContain(
        'Recovery workshop',
      );
    });
  });

  it('releases application readiness when its injector is destroyed with an unresolved read', async () => {
    const application = TestBed.inject(ApplicationRef);
    const ownedInjector = createEnvironmentInjector(
      [EventListService],
      TestBed.inject(EnvironmentInjector),
    );
    childInjector = ownedInjector;
    let stable = true;
    const subscription = application.isStable.subscribe((value) => {
      stable = value;
    });
    try {
      const service = ownedInjector.get(EventListService);
      TestBed.tick();
      expect(loadEvents).toHaveBeenCalledOnce();
      expect(service.eventQuery.isPending()).toBe(true);
      expect(stable).toBe(false);
      const firstStable = application.whenStable();

      ownedInjector.destroy();
      childInjector = undefined;
      await firstStable;

      expect(stable).toBe(true);
      expect(service.eventQuery.isPending()).toBe(true);
    } finally {
      subscription.unsubscribe();
    }
  });
});

describe('event list paging', () => {
  const event = (
    id: string,
    start: string,
  ): EventsEventListDayRecord['events'][number] => ({
    announcementRoleCount: 0,
    hasRegistrationOptions: true,
    icon: { iconColor: 0xff_67_50_a4, iconName: 'calendar:fas' },
    id,
    organizerSlots: null,
    participantSignUp: null,
    start,
    status: 'APPROVED' as const,
    title: id,
    userSignUpState: null,
  });

  it('requests the next offset only after a full page', () => {
    const fullPage = [
      {
        day: '2030-01-01T00:00:00.000Z',
        events: Array.from({ length: EVENT_LIST_PAGE_SIZE }, (_, index) =>
          event(`event-${index}`, '2030-01-01T12:00:00.000Z'),
        ),
      },
    ];

    expect(eventListNextOffset(fullPage, [fullPage])).toBe(
      EVENT_LIST_PAGE_SIZE,
    );
    const [fullDay] = fullPage;
    if (!fullDay) throw new Error('Expected a full event-list day');
    expect(
      eventListNextOffset(
        [{ ...fullDay, events: fullDay.events.slice(0, 99) }],
        [fullPage],
      ),
    ).toBeUndefined();
  });

  it('splits one Berlin day at New York midnight after DST starts', () => {
    const early = event('early', '2027-03-15T03:59:00Z');
    const late = event('late', '2027-03-15T04:00:00Z');
    const pages = [[{ day: '2027-03-14T23:00:00Z', events: [early, late] }]];
    expect(mergeEventListPages(pages, 'America/New_York')).toEqual([
      { day: '2027-03-14', events: [early] },
      { day: '2027-03-15', events: [late] },
    ]);
    expect(mergeEventListPages(pages, 'Europe/Berlin')).toEqual([
      { day: '2027-03-15', events: [early, late] },
    ]);
  });

  it('merges a viewer day split across page boundaries', () => {
    const pages = [
      [
        {
          day: '2030-01-01T00:00:00.000Z',
          events: [event('event-1', '2030-01-01T12:00:00.000Z')],
        },
      ],
      [
        {
          day: '2030-01-01T00:00:00.000Z',
          events: [event('event-2', '2030-01-01T13:00:00.000Z')],
        },
      ],
    ];

    expect(mergeEventListPages(pages, 'America/New_York')).toEqual([
      {
        day: '2030-01-01',
        events: [
          event('event-1', '2030-01-01T12:00:00.000Z'),
          event('event-2', '2030-01-01T13:00:00.000Z'),
        ],
      },
    ]);
  });
});

describe('eventListSignUpStateLabel', () => {
  it('maps each server state to concise participant copy', () => {
    expect(eventListSignUpStateLabel('confirmed')).toBe('Place confirmed');
    expect(eventListSignUpStateLabel('organizerConfirmed')).toBe(
      'Organizer confirmed',
    );
    expect(eventListSignUpStateLabel('approvalPending')).toBe(
      'Waiting for approval',
    );
    expect(eventListSignUpStateLabel('paymentRequired')).toBe('Finish payment');
    expect(eventListSignUpStateLabel('waitlisted')).toBe('On waitlist');
    expect(eventListSignUpStateLabel(null)).toBeNull();
  });
});
