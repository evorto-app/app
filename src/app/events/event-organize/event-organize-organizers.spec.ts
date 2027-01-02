import '@angular/compiler';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog, type MatDialogConfig } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { RpcForbiddenError } from '@shared/errors/rpc-errors';
import {
  EventRegistrationConflictError,
  EventRegistrationInternalError,
} from '@shared/rpc-contracts/app-rpcs/events.errors';
import {
  onlineManager,
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { firstValueFrom, of, Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigService } from '../../core/config.service';
import {
  APP_RPC_CLIENT,
  type AppRpc,
} from '../../core/effect-rpc-angular-client';
import { NotificationService } from '../../core/notification.service';
import { TENANT_DATE_PIPE_TIMEZONE } from '../../core/tenant-date.pipe';
import {
  AddOrganizerDialogComponent,
  type AddOrganizerDialogData,
} from './add-organizer-dialog.component';
import { EventOrganize } from './event-organize';

type Client = ReturnType<typeof AppRpc.injectClient>;
type Overview = Awaited<
  ReturnType<Client['events']['getOrganizeOverview']['call']>
>;
type OverviewOption = Overview['registrationOptions'][number];
type OverviewUser = OverviewOption['users'][number];

const person = (
  id: string,
  overrides: Partial<OverviewUser> = {},
): OverviewUser => ({
  addonPurchases: [],
  appliedDiscountedPrice: null,
  appliedDiscountType: null,
  basePriceAtRegistration: null,
  canRemoveOrganizer: true,
  checkedIn: false,
  checkInTime: null,
  discountAmount: null,
  email: `${id}@example.test`,
  firstName: id,
  lastName: 'Helper',
  manualApprovalAvailable: false,
  paymentPending: false,
  paymentSetupRequired: false,
  registrationId: `registration-${id}`,
  remainingGuestCount: 0,
  status: 'CONFIRMED',
  userId: `user-${id}`,
  ...overrides,
});

const option = (
  id: string,
  overrides: Partial<OverviewOption> = {},
): OverviewOption => ({
  canApproveRegistrations: false,
  canCancelRegistrations: false,
  canCheckInManually: false,
  canRemoveOrganizers: false,
  organizingRegistration: true,
  registrationOptionId: id,
  registrationOptionTitle: id,
  users: [],
  ...overrides,
});

const overviewWith = (
  organizerAssignment: Overview['organizerAssignment'],
  registrationOptions: Overview['registrationOptions'] = [],
): Overview => ({
  organizerAssignment,
  registrationOptions,
  stats: { capacity: 10, checkedIn: 0, registered: 0 },
});

const assignmentOption = {
  availableSpots: 3,
  registrationOptionId: 'helper',
  title: 'Helper',
};

describe('EventOrganize organizer management', () => {
  const cancelRegistration = vi.fn();
  const loadOverview = vi.fn();
  const openDialog = vi.fn();
  const removeOrganizer = vi.fn();
  const showError = vi.fn<(message: string) => void>();
  const showSuccess = vi.fn<(message: string) => void>();
  let fixture: ComponentFixture<EventOrganize> | undefined;
  let queryClient: QueryClient;

  beforeEach(async () => {
    cancelRegistration.mockReset();
    loadOverview.mockReset();
    openDialog.mockReset();
    removeOrganizer.mockReset().mockResolvedValue(undefined);
    showError.mockReset();
    showSuccess.mockReset();
    queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { gcTime: 0, retry: false },
      },
    });
    vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue();
    await TestBed.configureTestingModule({
      imports: [EventOrganize],
      providers: [
        provideRouter([]),
        provideTanStackQuery(queryClient),
        { provide: ConfigService, useValue: { updateTitle: vi.fn() } },
        { provide: TENANT_DATE_PIPE_TIMEZONE, useValue: 'Europe/Berlin' },
        { provide: MatDialog, useValue: { open: openDialog } },
        { provide: NotificationService, useValue: { showError, showSuccess } },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            eventContacts: {
              attendeePhoneNumbers: {
                queryOptions: () => ({
                  queryFn: () => Promise.resolve([]),
                  queryKey: ['phone-numbers'],
                }),
              },
            },
            events: {
              approveRegistration: {
                mutationOptions: () => ({ mutationKey: ['approve'] }),
              },
              cancelEventRegistration: {
                mutationOptions: () => ({ mutationFn: cancelRegistration }),
              },
              canOrganize: { queryKey: () => ['organizer-access'] },
              findOne: {
                queryKey: () => ['event'],
                queryOptions: () => ({
                  queryFn: () =>
                    Promise.resolve({
                      end: '2030-01-02T12:00:00.000Z',
                      start: '2030-01-02T10:00:00.000Z',
                      title: 'Team event',
                    }),
                  queryKey: ['event'],
                }),
              },
              getOrganizeOverview: {
                queryKey: () => ['organizer-overview'],
                queryOptions: () => ({
                  queryFn: loadOverview,
                  queryKey: ['organizer-overview'],
                }),
              },
              getRegistrationStatus: {
                queryKey: () => ['registration-status'],
              },
              removeOrganizer: {
                mutationOptions: () => ({ mutationFn: removeOrganizer }),
              },
            },
            finance: {
              receiptMedia: {
                createUpload: {
                  mutationOptions: () => ({ mutationKey: ['upload'] }),
                },
                finalizeUpload: {
                  mutationOptions: () => ({ mutationKey: ['finalize'] }),
                },
              },
              receipts: {
                byEvent: {
                  queryKey: () => ['receipts'],
                  queryOptions: () => ({
                    queryFn: () => Promise.resolve([]),
                    queryKey: ['receipts'],
                  }),
                },
                submit: {
                  mutationOptions: () => ({ mutationKey: ['submit'] }),
                },
              },
            },
            queryFilter: (queryKey: readonly string[]) => ({ queryKey }),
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
    vi.useRealTimers();
    fixture?.destroy();
    fixture = undefined;
    queryClient.clear();
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  const render = async (
    overview: Overview,
    viewer: 'known' | 'pending' = 'known',
  ) => {
    if (viewer === 'known')
      queryClient.setQueryData(['self'], { id: 'user-Manager' });
    loadOverview.mockResolvedValue(overview);
    const created = TestBed.createComponent(EventOrganize);
    fixture = created;
    created.componentRef.setInput('eventId', 'event-1');
    await vi.waitFor(() => {
      created.detectChanges();
      expect(created.nativeElement.textContent).toContain('Overview');
    });
    const root: HTMLElement = created.nativeElement;
    return {
      button: (label: string): HTMLButtonElement | undefined =>
        [...root.querySelectorAll('button')].find(
          (candidate) =>
            candidate.textContent?.trim() === label ||
            candidate.getAttribute('aria-label') === label,
        ),
      root,
      text: () => root.textContent ?? '',
    };
  };

  describe('adding organizers', () => {
    it('offers no add button or message when the viewer may not add organizers', async () => {
      const { button, text } = await render(overviewWith(null));

      expect(button('Add organizer')).toBeUndefined();
      expect(text()).not.toContain('Publish the event');
    });

    it.each([
      {
        issue: 'eventNotPublished',
        message: 'Publish the event before adding organizers.',
      },
      {
        issue: 'eventEnded',
        message: 'This event has ended, so organizers can no longer be added.',
      },
      {
        issue: 'noAssignableOrganizerOption',
        message:
          'To add an organizer, you need a free organizer choice without sign-up questions.',
      },
    ] as const)(
      'explains $issue instead of offering the button',
      async ({ issue, message }) => {
        const { button, text } = await render(
          overviewWith({ issue, options: [] }),
        );

        expect(button('Add organizer')).toBeUndefined();
        expect(text()).toContain(message);
      },
    );

    it('rejects a late click and replaces Add at the exact end on visibility refresh', async () => {
      const end = Date.parse('2030-01-02T12:00:00.000Z');
      vi.setSystemTime(end - 1000);
      const { button, text } = await render(
        overviewWith({ issue: null, options: [assignmentOption] }),
      );
      const add = button('Add organizer');
      expect(add).toBeDefined();
      vi.setSystemTime(end);
      add?.click();
      expect(openDialog).not.toHaveBeenCalled();
      document.dispatchEvent(new Event('visibilitychange'));
      fixture?.detectChanges();
      expect(button('Add organizer')).toBeUndefined();
      expect(text()).toContain('This event has ended');
    });

    it('shows the button once, in the organizer group only', async () => {
      const { root } = await render(
        overviewWith({ issue: null, options: [assignmentOption] }, [
          option('helper'),
          option('attendee', { organizingRegistration: false }),
        ]),
      );

      const buttons = [...root.querySelectorAll('button')].filter(
        (candidate) => candidate.textContent?.trim() === 'Add organizer',
      );
      expect(buttons).toHaveLength(1);
      const group = root.querySelector('#organizer-helper-team')?.parentElement
        ?.parentElement;
      expect(group?.contains(buttons[0] ?? null)).toBe(true);
    });

    it('opens the dialog with the eligible choices and confirms an added organizer after refreshing', async () => {
      openDialog.mockReturnValue({
        afterClosed: () => of({ name: 'Alex Able' }),
      });
      const { button } = await render(
        overviewWith({ issue: null, options: [assignmentOption] }),
      );

      button('Add organizer')?.click();

      await vi.waitFor(() => {
        expect(showSuccess).toHaveBeenCalledExactlyOnceWith(
          'Alex Able was added as an organizer',
        );
      });
      const [component, config] = openDialog.mock.calls[0] as [
        unknown,
        MatDialogConfig<AddOrganizerDialogData>,
      ];
      expect(component).toBe(AddOrganizerDialogComponent);
      expect(config.data).toEqual({
        eventId: 'event-1',
        hasEnded: expect.any(Function),
        options: expect.any(Function),
        refresh: expect.any(Function),
        refreshFailed: expect.any(Function),
        refreshing: expect.any(Function),
      });
      // The dialog reads the live choices, not a copy from opening time.
      expect(config.data?.options()).toEqual([assignmentOption]);
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith(
        { exact: true, queryKey: ['organizer-overview'] },
        { throwOnError: true },
      );
      expect(showError).not.toHaveBeenCalled();
    });

    it('shares an in-flight overview request and exposes the released place', async () => {
      openDialog.mockReturnValue({ afterClosed: () => of(undefined) });
      const { button } = await render(
        overviewWith({
          issue: null,
          options: [{ ...assignmentOption, availableSpots: 0 }],
        }),
      );
      button('Add organizer')?.click();
      const [, config] = openDialog.mock.calls[0] as [
        unknown,
        MatDialogConfig<AddOrganizerDialogData>,
      ];
      const data = config.data;
      if (!data) throw new Error('Expected organizer dialog data.');
      const pending = new Subject<Overview>();
      loadOverview.mockClear().mockReturnValueOnce(firstValueFrom(pending));
      data.refresh();
      data.refresh();
      await vi.waitFor(() => expect(data.refreshing()).toBe(true));
      expect(loadOverview).toHaveBeenCalledOnce();
      pending.next(overviewWith({ issue: null, options: [assignmentOption] }));
      await vi.waitFor(() => {
        expect(data.refreshing()).toBe(false);
        expect(data.options()).toEqual([assignmentOption]);
      });
      expect(loadOverview).toHaveBeenCalledOnce();
      expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
    });

    it('does nothing when the dialog is dismissed', async () => {
      openDialog.mockReturnValue({ afterClosed: () => of(undefined) });
      const { button } = await render(
        overviewWith({ issue: null, options: [assignmentOption] }),
      );

      button('Add organizer')?.click();

      await vi.waitFor(() => {
        expect(openDialog).toHaveBeenCalledOnce();
      });
      expect(showSuccess).not.toHaveBeenCalled();
      expect(showError).not.toHaveBeenCalled();
      expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
    });

    it('reports a refresh failure after an organizer was added', async () => {
      openDialog.mockReturnValue({
        afterClosed: () => of({ name: 'Alex Able' }),
      });
      vi.mocked(queryClient.invalidateQueries).mockRejectedValue(
        new Error('Private refresh detail'),
      );
      const { button } = await render(
        overviewWith({ issue: null, options: [assignmentOption] }),
      );

      button('Add organizer')?.click();

      await vi.waitFor(() => {
        expect(showError).toHaveBeenCalledExactlyOnceWith(
          'Alex Able was added as an organizer. The page could not be updated. Load the page again to check the current sign-up details.',
        );
      });
      expect(showSuccess).not.toHaveBeenCalled();
    });
  });

  describe('removing organizers', () => {
    const helperOption = (canRemoveOrganizers: boolean) =>
      option('helper', {
        canCancelRegistrations: true,
        canRemoveOrganizers,
        users: [
          person('Alex'),
          person('Bea', { paymentPending: true, status: 'PENDING' }),
        ],
      });

    const start = Date.parse('2030-01-02T10:00:00.000Z');
    it.each([true, false])(
      'closes confirmed organizer cancellation exactly at start with removal grant %s',
      async (direct) => {
        vi.setSystemTime(start - 1000);
        const { button } = await render(
          overviewWith(null, [
            { ...helperOption(direct), canCheckInManually: true },
          ]),
        );
        const remove = 'Remove organizer Alex Helper';
        const cancel = 'Cancel ticket';
        expect(button(direct ? remove : cancel)).toBeDefined();
        for (const now of [start, start + 1]) {
          vi.setSystemTime(now);
          document.dispatchEvent(new Event('visibilitychange'));
          fixture?.detectChanges();
          expect(button(remove)).toBeUndefined();
          expect(button(cancel)).toBeUndefined();
          expect(button('Check in Alex Helper')).toBeDefined();
          expect(button('Cancel sign-up')).toBeDefined();
        }
      },
    );

    it('keeps participant ticket controls after the event starts', async () => {
      vi.setSystemTime(start + 1);
      const { button } = await render(
        overviewWith(null, [
          option('guest', {
            canCancelRegistrations: true,
            organizingRegistration: false,
            users: [person('Guest')],
          }),
        ]),
      );
      expect(button('Cancel ticket')).toBeDefined();
    });

    it.each([true, false])(
      'rechecks the start after the dialog with removal grant %s',
      async (direct) => {
        vi.setSystemTime(start - 1000);
        const { button } = await render(
          overviewWith(null, [helperOption(direct)]),
        );
        openDialog.mockImplementationOnce(() => {
          vi.setSystemTime(start);
          return { afterClosed: () => of(true) };
        });
        button(
          direct ? 'Remove organizer Alex Helper' : 'Cancel ticket',
        )?.click();
        await vi.waitFor(() =>
          expect(showError).toHaveBeenCalledWith(
            'This organizer ticket can only be cancelled before the event starts.',
          ),
        );
        expect(cancelRegistration).not.toHaveBeenCalled();
        expect(removeOrganizer).not.toHaveBeenCalled();
      },
    );

    const startIdentityLookup = () => {
      const result = new Subject<{ id: string }>();
      const lookup = queryClient.fetchQuery({
        queryFn: () => firstValueFrom(result),
        queryKey: ['self'],
      });
      return async () => {
        result.error(new Error('Identity unavailable'));
        await expect(lookup).rejects.toThrow('Identity unavailable');
        fixture?.detectChanges();
      };
    };

    it.each([
      { canCancelRegistrations: true, canRemoveOrganizers: true },
      { canCancelRegistrations: true, canRemoveOrganizers: false },
      { canCancelRegistrations: false, canRemoveOrganizers: true },
    ])(
      'keeps pending precedence and uses only authorized ticket cancellation after identity failure with %o',
      async (permissions) => {
        openDialog.mockReturnValue({ afterClosed: () => of(true) });
        const failIdentityLookup = startIdentityLookup();
        const { button } = await render(
          overviewWith(null, [
            option('helper', { ...permissions, users: [person('Alex')] }),
          ]),
          'pending',
        );
        expect(queryClient.getQueryState(['self'])).toMatchObject({
          fetchStatus: 'fetching',
          status: 'pending',
        });
        expect(button('Remove organizer Alex Helper')).toBeUndefined();
        expect(Boolean(button('Cancel ticket'))).toBe(
          !permissions.canRemoveOrganizers,
        );

        await failIdentityLookup();
        await vi.waitFor(() => {
          fixture?.detectChanges();
          expect(Boolean(button('Cancel ticket'))).toBe(
            permissions.canCancelRegistrations,
          );
        });
        expect(button('Remove organizer Alex Helper')).toBeUndefined();
        if (!permissions.canCancelRegistrations) {
          expect(openDialog).not.toHaveBeenCalled();
          return;
        }

        button('Cancel ticket')?.click();
        await vi.waitFor(() => {
          expect(cancelRegistration).toHaveBeenCalledExactlyOnceWith(
            {
              eventId: 'event-1',
              expectedPaymentPending: false,
              expectedStatus: 'CONFIRMED',
              expectedUserId: 'user-Alex',
              registrationId: 'registration-Alex',
            },
            expect.anything(),
          );
        });
        expect(openDialog.mock.calls[0]?.[1].data).toEqual({
          actor: 'organizer',
          participantName: 'Alex Helper',
          paymentPending: false,
          status: 'CONFIRMED',
        });
        expect(removeOrganizer).not.toHaveBeenCalled();
      },
    );

    it('keeps known other-row removal when an identity refetch fails', async () => {
      const { button } = await render(overviewWith(null, [helperOption(true)]));
      const failIdentityLookup = startIdentityLookup();
      await failIdentityLookup();
      expect(button('Remove organizer Alex Helper')).toBeDefined();
      expect(button('Cancel ticket')).toBeUndefined();
    });

    it('keeps check-in and start restrictions after identity failure', async () => {
      vi.setSystemTime(start - 1000);
      const failIdentityLookup = startIdentityLookup();
      const { button } = await render(
        overviewWith(null, [
          option('helper', {
            canCancelRegistrations: true,
            canRemoveOrganizers: true,
            users: [person('Alex', { checkedIn: true })],
          }),
        ]),
        'pending',
      );
      await failIdentityLookup();
      await vi.waitFor(() => {
        fixture?.detectChanges();
        expect(button('Cancel ticket')?.disabled).toBe(true);
      });
      vi.setSystemTime(start);
      document.dispatchEvent(new Event('visibilitychange'));
      fixture?.detectChanges();
      expect(button('Cancel ticket')).toBeUndefined();
    });

    it('offers Remove organizer instead of Cancel ticket for confirmed organizers', async () => {
      const { button } = await render(overviewWith(null, [helperOption(true)]));

      expect(button('Remove organizer Alex Helper')?.textContent).toContain(
        'Remove organizer',
      );
      expect(button('Cancel ticket')).toBeUndefined();
      // The pending application keeps today's action.
      expect(button('Cancel sign-up')).toBeDefined();
      expect(button('Remove organizer Bea Helper')).toBeUndefined();
    });

    it.each([
      { canCancelRegistrations: true, canRemoveOrganizers: true },
      { canCancelRegistrations: true, canRemoveOrganizers: false },
      { canCancelRegistrations: false, canRemoveOrganizers: true },
      { canCancelRegistrations: false, canRemoveOrganizers: false },
    ])(
      'requires ticket cancellation for self before start with %o',
      async (permissions) => {
        vi.setSystemTime(start - 1000);
        const { button } = await render(
          overviewWith(null, [
            option('helper', { ...permissions, users: [person('Manager')] }),
          ]),
        );
        expect(button('Remove organizer Manager Helper')).toBeUndefined();
        expect(Boolean(button('Cancel ticket'))).toBe(
          permissions.canCancelRegistrations,
        );
        vi.setSystemTime(start);
        document.dispatchEvent(new Event('visibilitychange'));
        fixture?.detectChanges();
        expect(button('Cancel ticket')).toBeUndefined();
      },
    );

    it('keeps Cancel ticket when the viewer cannot remove organizers', async () => {
      const { button } = await render(
        overviewWith(null, [helperOption(false)]),
      );

      expect(button('Cancel ticket')).toBeDefined();
      expect(button('Remove organizer Alex Helper')).toBeUndefined();
    });

    it('only offers removal on eligible rows of the same free choice', async () => {
      const { button } = await render(
        overviewWith(null, [
          option('helper', {
            canRemoveOrganizers: true,
            users: [
              person('Alex', { canRemoveOrganizer: true }),
              person('Bea', {
                addonPurchases: [
                  { quantity: 1, title: 'Shirt', unitPrice: 750 },
                ],
                canRemoveOrganizer: false,
              }),
            ],
          }),
        ]),
      );
      expect(button('Remove organizer Alex Helper')).toBeDefined();
      expect(button('Remove organizer Bea Helper')).toBeUndefined();
      expect(button('Cancel ticket')).toBeUndefined();
    });

    it('disables the removal for a checked-in organizer', async () => {
      const { button } = await render(
        overviewWith(null, [
          option('helper', {
            canRemoveOrganizers: true,
            users: [person('Alex', { checkedIn: true })],
          }),
        ]),
      );

      expect(button('Remove organizer Alex Helper')?.disabled).toBe(true);
    });

    it('confirms, removes with the expected person and reports it after refreshing', async () => {
      openDialog.mockReturnValue({ afterClosed: () => of(true) });
      const { button } = await render(overviewWith(null, [helperOption(true)]));

      button('Remove organizer Alex Helper')?.click();

      await vi.waitFor(() => {
        expect(showSuccess).toHaveBeenCalledExactlyOnceWith(
          'Alex Helper was removed from the organizer team',
        );
      });
      expect(openDialog.mock.calls[0]?.[1]).toMatchObject({
        data: {
          actor: 'organizer',
          participantName: 'Alex Helper',
          removeOrganizer: true,
          status: 'CONFIRMED',
        },
      });
      expect(removeOrganizer).toHaveBeenCalledExactlyOnceWith(
        {
          eventId: 'event-1',
          expectedUserId: 'user-Alex',
          registrationId: 'registration-Alex',
        },
        expect.anything(),
      );
      expect(cancelRegistration).not.toHaveBeenCalled();
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith(
        { exact: true, queryKey: ['organizer-overview'] },
        { throwOnError: true },
      );
    });

    it.each([
      { refund: true, unitPrice: 4 },
      { refund: false, unitPrice: 0 },
    ])(
      'passes refund flag $refund when the add-on costs $unitPrice',
      async ({ refund, unitPrice }) => {
        openDialog.mockReturnValue({ afterClosed: () => of(true) });
        const { button } = await render(
          overviewWith(null, [
            option('helper', {
              canCancelRegistrations: refund,
              canRemoveOrganizers: true,
              users: [
                person('Alex', {
                  addonPurchases: [{ quantity: 1, title: 'Shirt', unitPrice }],
                }),
              ],
            }),
          ]),
        );

        button('Remove organizer Alex Helper')?.click();

        await vi.waitFor(() => {
          expect(openDialog).toHaveBeenCalledOnce();
        });
        expect(openDialog.mock.calls[0]?.[1]).toMatchObject({
          data: { removalRefundMayApply: refund },
        });
      },
    );

    it('reports an offline failure immediately without replaying removal on reconnect', async () => {
      openDialog.mockReturnValue({ afterClosed: () => of(true) });
      removeOrganizer.mockRejectedValue(new Error('Offline'));
      const { button } = await render(overviewWith(null, [helperOption(true)]));
      const online = onlineManager.isOnline();
      try {
        onlineManager.setOnline(false);
        button('Remove organizer Alex Helper')?.click();
        await vi.waitFor(() => expect(showError).toHaveBeenCalledOnce());
        expect(removeOrganizer).toHaveBeenCalledOnce();
        expect(queryClient.isMutating()).toBe(0);
      } finally {
        onlineManager.setOnline(online);
      }
      expect(removeOrganizer).toHaveBeenCalledOnce();
    });

    it('does not remove anyone when the confirmation is declined', async () => {
      openDialog.mockReturnValue({ afterClosed: () => of(false) });
      const { button } = await render(overviewWith(null, [helperOption(true)]));

      button('Remove organizer Alex Helper')?.click();

      await vi.waitFor(() => {
        expect(openDialog).toHaveBeenCalledOnce();
      });
      expect(removeOrganizer).not.toHaveBeenCalled();
      expect(showSuccess).not.toHaveBeenCalled();
    });

    it.each([
      {
        error: new RpcForbiddenError({ message: 'Private permission detail' }),
        expected: 'You do not have permission to remove this organizer.',
      },
      {
        error: new EventRegistrationConflictError({
          message: 'This sign-up changed. Reload the page.',
        }),
        expected: 'This sign-up changed. Reload the page.',
      },
      {
        error: new EventRegistrationInternalError({
          message: 'Private database detail',
        }),
        expected:
          'The removal outcome could not be confirmed. Load the page again to check the current sign-up status before trying again.',
      },
    ])(
      'shows safe feedback and refreshes after a failed removal',
      async ({ error, expected }) => {
        openDialog.mockReturnValue({ afterClosed: () => of(true) });
        removeOrganizer.mockRejectedValue(error);
        const { button } = await render(
          overviewWith(null, [helperOption(true)]),
        );

        button('Remove organizer Alex Helper')?.click();

        await vi.waitFor(() => {
          expect(showError).toHaveBeenCalledExactlyOnceWith(expected);
        });
        expect(showSuccess).not.toHaveBeenCalled();
        expect(queryClient.invalidateQueries).toHaveBeenCalled();
      },
    );
  });
});
