import '@angular/compiler';
import { DEFAULT_CURRENCY_CODE } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { createTestRpcQueryOptions } from '@app/testing/rpc-query-test-options';
import { createRpcQueryKey } from '@heddendorp/effect-angular-query';
import { RpcForbiddenError } from '@shared/errors/rpc-errors';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigService } from '../../core/config.service';
import { APP_RPC_CLIENT, AppRpc } from '../../core/effect-rpc-angular-client';
import { NotificationService } from '../../core/notification.service';
import { TENANT_DATE_PIPE_TIMEZONE } from '../../core/tenant-date.pipe';
import { EventOrganize } from './event-organize';

describe('EventOrganize contact links', () => {
  type Client = ReturnType<typeof AppRpc.injectClient>;
  type Answers = Awaited<
    ReturnType<Client['events']['getRegistrationAnswers']['call']>
  >;
  type EventOptions = ReturnType<Client['events']['findOne']['queryOptions']>;
  type OverviewOptions = ReturnType<
    Client['events']['getOrganizeOverview']['queryOptions']
  >;
  type ByEventOptions = ReturnType<
    Client['finance']['receipts']['byEvent']['queryOptions']
  >;
  type PhoneOptions = ReturnType<
    Client['eventContacts']['attendeePhoneNumbers']['queryOptions']
  >;
  type PhoneQuery = Extract<
    NonNullable<PhoneOptions['queryFn']>,
    (...args: never[]) => unknown
  >;
  type Phones = Awaited<ReturnType<PhoneQuery>>;
  type EventRecord = Awaited<ReturnType<Client['events']['findOne']['call']>>;
  type Overview = Awaited<
    ReturnType<Client['events']['getOrganizeOverview']['call']>
  >;

  const eventRecord: EventRecord = {
    addOns: [],
    announcementRoleCount: 1,
    announcementRoleIds: ['role-attendee'],
    creatorId: 'creator-1',
    description: '<p>Workshop</p>',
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
    title: 'Workshop',
    userIsCreator: true,
  };
  const participant = (
    registrationId: string,
    firstName: string,
    lastName: string,
    email: string,
    status: 'CONFIRMED' | 'PENDING' = 'CONFIRMED',
  ): Overview['registrationOptions'][number]['users'][number] => ({
    addonPurchases: [],
    appliedDiscountedPrice: null,
    appliedDiscountType: null,
    basePriceAtRegistration: null,
    checkedIn: false,
    checkInTime: null,
    discountAmount: null,
    email,
    firstName,
    lastName,
    manualApprovalAvailable: status === 'PENDING',
    paymentPending: false,
    paymentSetupRequired: false,
    registrationId,
    remainingGuestCount: 0,
    status,
    userId: `user-${registrationId}`,
  });
  const overview = (
    canApproveRegistrations: boolean,
    adaStatus: 'CONFIRMED' | 'PENDING' = 'CONFIRMED',
  ): Overview => ({
    canReadRegistrationAnswers: canApproveRegistrations,
    registrationOptions: [
      {
        canApproveRegistrations,
        canCancelRegistrations: false,
        canCheckInManually: false,
        organizingRegistration: false,
        registrationOptionId: 'option-1',
        registrationOptionTitle: 'Participant',
        users: [
          participant(
            'registration-1',
            'Ada',
            'Lovelace-Featherstonehaugh-Cholmondeley',
            'ada@example.org',
            adaStatus,
          ),
          participant('registration-2', 'Grace', 'Hopper', 'grace@example.org'),
        ],
      },
    ],
    stats: { capacity: 10, checkedIn: 0, registered: 2 },
  });
  const phones: Phones = [
    { phoneNumber: '+447700900123', registrationId: 'registration-1' },
  ];

  let queryClient: QueryClient | undefined;
  let fixture: ComponentFixture<EventOrganize> | undefined;

  const render = async (
    canApproveRegistrations: boolean,
    findPhones: ReturnType<typeof vi.fn<PhoneQuery>>,
    actions: {
      approve?: () => Promise<unknown>;
      cancel?: () => Promise<unknown>;
      findAnswers?: () => Promise<Answers>;
      findOverview?: () => Promise<Overview>;
    } = {},
  ) => {
    const client = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { gcTime: 0, retry: false },
      },
    });
    queryClient = client;
    const unused = (name: string) => ({
      mutationFn: async () => {
        throw new Error(`${name} must not run.`);
      },
      mutationKey: [`unused-${name}`],
    });
    await TestBed.configureTestingModule({
      imports: [EventOrganize],
      providers: [
        provideRouter([]),
        provideTanStackQuery(client),
        {
          provide: MatDialog,
          useValue: { open: () => ({ afterClosed: () => of(true) }) },
        },
        { provide: DEFAULT_CURRENCY_CODE, useValue: 'EUR' },
        { provide: TENANT_DATE_PIPE_TIMEZONE, useValue: 'Europe/Berlin' },
        {
          provide: ConfigService,
          useValue: {
            tenant: {
              receiptSettings: { allowOther: false, receiptCountries: ['DE'] },
            },
            updateTitle: vi.fn(),
          },
        },
        {
          provide: NotificationService,
          useValue: { showError: vi.fn(), showSuccess: vi.fn() },
        },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            eventContacts: {
              attendeePhoneNumbers: {
                queryOptions: (input: { eventId: string }): PhoneOptions =>
                  createTestRpcQueryOptions({
                    input,
                    keyPrefix: 'rpc',
                    pathSegments: ['eventContacts', 'attendeePhoneNumbers'],
                    queryFn: findPhones,
                  }),
              },
            },
            events: {
              approveRegistration: {
                mutationOptions: () =>
                  actions.approve
                    ? {
                        mutationFn: actions.approve,
                        mutationKey: ['approve-registration'],
                      }
                    : unused('approval'),
              },
              cancelEventRegistration: {
                mutationOptions: () =>
                  actions.cancel
                    ? {
                        mutationFn: actions.cancel,
                        mutationKey: ['cancel-registration'],
                      }
                    : unused('cancellation'),
              },
              canOrganize: { queryKey: () => ['can-organize'] },
              findOne: {
                queryKey: (input: { id: string }) =>
                  createRpcQueryKey(['events', 'findOne'], {
                    input,
                    keyPrefix: 'rpc',
                    type: 'query',
                  }),
                queryOptions: (input: { id: string }): EventOptions =>
                  createTestRpcQueryOptions({
                    input,
                    keyPrefix: 'rpc',
                    pathSegments: ['events', 'findOne'],
                    queryFn: async () => ({ ...eventRecord, id: input.id }),
                  }),
              },
              getOrganizeOverview: {
                queryKey: (input: { eventId: string }) =>
                  createRpcQueryKey(['events', 'getOrganizeOverview'], {
                    input,
                    keyPrefix: 'rpc',
                    type: 'query',
                  }),
                queryOptions: (input: { eventId: string }): OverviewOptions =>
                  createTestRpcQueryOptions({
                    input,
                    keyPrefix: 'rpc',
                    pathSegments: ['events', 'getOrganizeOverview'],
                    queryFn:
                      actions.findOverview ??
                      (async () => overview(canApproveRegistrations)),
                  }),
              },
              getRegistrationAnswers: {
                queryKey: () => ['registration-answers'],
                queryOptions: () => ({
                  queryFn:
                    actions.findAnswers ??
                    (async () => ({ questions: [], registrations: [] })),
                  queryKey: ['registration-answers'],
                }),
              },
              getRegistrationStatus: {
                queryKey: () => ['registration-status'],
              },
            },
            finance: {
              receiptMedia: {
                createUpload: { mutationOptions: () => unused('upload') },
                finalizeUpload: { mutationOptions: () => unused('finalize') },
              },
              receipts: {
                byEvent: {
                  queryKey: () => ['event-receipts'],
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
              canUseScanner: { queryKey: () => ['scanner-access'] },
              events: { queryKey: () => ['user-events'] },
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
      expect(
        created.nativeElement.querySelectorAll(
          '[data-testid="event-organize-registration"]',
        ),
      ).toHaveLength(2);
    });
    const root: unknown = created.nativeElement;
    if (!(root instanceof HTMLElement)) throw new Error('Expected DOM');
    return root;
  };
  const rowLabels = (root: HTMLElement) =>
    [
      ...root.querySelectorAll('[data-testid="event-organize-registration"]'),
    ].map((row) =>
      [...row.querySelectorAll(':scope app-contact-links a')].map((link) =>
        link.getAttribute('aria-label'),
      ),
    );
  const retryButton = (root: HTMLElement) =>
    [...root.querySelectorAll('button')].find(
      (button) => button.textContent.trim() === 'Try again',
    );

  afterEach(() => {
    fixture?.destroy();
    fixture = undefined;
    queryClient?.clear();
    queryClient = undefined;
    TestBed.resetTestingModule();
  });

  it('puts email and shared phone links on each attendee row', async () => {
    const findPhones = vi.fn<PhoneQuery>().mockResolvedValue(phones);
    const root = await render(true, findPhones);
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(rowLabels(root)[0]).toHaveLength(3);
    });
    expect(rowLabels(root)).toEqual([
      [
        'Email Ada Lovelace-Featherstonehaugh-Cholmondeley',
        'Message Ada Lovelace-Featherstonehaugh-Cholmondeley on WhatsApp',
        'Call Ada Lovelace-Featherstonehaugh-Cholmondeley at +447700900123',
      ],
      ['Email Grace Hopper'],
    ]);
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(findPhones).toHaveBeenCalledOnce();
  });

  it('does not ask for phone numbers when the viewer cannot approve registrations', async () => {
    const findPhones = vi.fn<PhoneQuery>().mockResolvedValue(phones);
    const root = await render(false, findPhones);
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(rowLabels(root)).toEqual([
        ['Email Ada Lovelace-Featherstonehaugh-Cholmondeley'],
        ['Email Grace Hopper'],
      ]);
    });
    expect(findPhones).not.toHaveBeenCalled();
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps email working and offers a retry when phone numbers fail to load', async () => {
    const findPhones = vi
      .fn<PhoneQuery>()
      .mockRejectedValueOnce(new RpcForbiddenError({ message: 'No access' }))
      .mockResolvedValueOnce(phones);
    const root = await render(true, findPhones);
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(root.querySelector('[role="alert"]')).not.toBeNull();
    });
    expect(root.querySelector('[role="alert"]')?.textContent.trim()).toBe(
      'Phone numbers could not be loaded. Email still works.',
    );
    expect(rowLabels(root).map((labels) => labels.length)).toEqual([1, 1]);
    retryButton(root)?.click();
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(rowLabels(root)[0]).toHaveLength(3);
    });
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows a newly approved attendee's shared number without a reload", async () => {
    let adaConfirmed = false;
    const approve = vi.fn(async () => {
      adaConfirmed = true;
      return { status: 'confirmed' as const };
    });
    const findPhones = vi
      .fn<PhoneQuery>()
      .mockResolvedValueOnce([])
      .mockResolvedValue(phones);
    const root = await render(true, findPhones, {
      approve,
      findOverview: async () =>
        overview(true, adaConfirmed ? 'CONFIRMED' : 'PENDING'),
    });
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(findPhones).toHaveBeenCalledOnce();
      expect(rowLabels(root)[0]).toHaveLength(1);
    });
    const approveButton = [...root.querySelectorAll('button')].find(
      (button) => button.textContent.trim() === 'Approve application',
    );
    if (!approveButton) throw new Error('Expected an approve button');
    approveButton.click();
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(approve).toHaveBeenCalledOnce();
      expect(rowLabels(root)[0]).toHaveLength(3);
    });
    expect(findPhones).toHaveBeenCalledTimes(2);
  });

  it.each([
    { action: 'Approve application', enabled: true },
    { action: 'Approve application', enabled: false },
    { action: 'Cancel ticket', enabled: true },
    { action: 'Cancel ticket', enabled: false },
  ])(
    'uses updated phone access after $action when answers fail (enabled: $enabled)',
    async ({ action, enabled }) => {
      const approving = action === 'Approve application';
      const initial = overview(true, approving ? 'PENDING' : 'CONFIRMED');
      const refreshed = overview(enabled);
      const findOverview = vi
        .fn<() => Promise<Overview>>()
        .mockResolvedValueOnce({
          ...initial,
          registrationOptions: initial.registrationOptions.map((option) => ({
            ...option,
            canCancelRegistrations: !approving,
          })),
        })
        .mockResolvedValue({
          ...refreshed,
          registrationOptions: refreshed.registrationOptions.map((option) => ({
            ...option,
            users: approving ? option.users : option.users.slice(1),
          })),
        });
      const empty = { questions: [], registrations: [] };
      const findAnswers = vi
        .fn<() => Promise<Answers>>()
        .mockResolvedValueOnce(empty)
        .mockRejectedValueOnce(new Error('Answers offline'))
        .mockResolvedValue(empty);
      const mutate = vi.fn(async () =>
        approving ? { status: 'confirmed' } : undefined,
      );
      const findPhones = vi
        .fn<PhoneQuery>()
        .mockResolvedValueOnce([])
        .mockResolvedValue(
          approving
            ? phones
            : [
                {
                  phoneNumber: '+447700900124',
                  registrationId: 'registration-2',
                },
              ],
        );
      const root = await render(true, findPhones, {
        ...(approving ? { approve: mutate } : { cancel: mutate }),
        findAnswers,
        findOverview,
      });
      await vi.waitFor(() => {
        fixture?.detectChanges();
        expect(findPhones).toHaveBeenCalledOnce();
        expect(findAnswers).toHaveBeenCalledOnce();
      });
      const button = [...root.querySelectorAll('button')].find(
        (candidate) => candidate.textContent.trim() === action,
      );
      if (!button) throw new Error('Missing organizer action');
      button.click();
      await vi.waitFor(() => {
        fixture?.detectChanges();
        expect(mutate).toHaveBeenCalledOnce();
        expect(findOverview).toHaveBeenCalledTimes(2);
        expect(rowLabels(root)[0]).toHaveLength(enabled ? 3 : 1);
        if (enabled) {
          expect(root.textContent).toContain(
            'Registration answers could not be loaded',
          );
        }
      });
      if (enabled) {
        retryButton(root)?.click();
        await vi.waitFor(() => {
          fixture?.detectChanges();
          expect(findAnswers).toHaveBeenCalledTimes(3);
          expect(root.querySelector('[role="alert"]')).toBeNull();
        });
      } else {
        // Losing organizer access also removes the answers panel.
        expect(root.querySelector('app-event-registration-answers')).toBeNull();
      }
      expect(findPhones).toHaveBeenCalledTimes(enabled ? 2 : 1);
    },
  );
});
