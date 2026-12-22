import { DEFAULT_CURRENCY_CODE } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigService } from '../../core/config.service';
import { APP_RPC_CLIENT } from '../../core/effect-rpc-angular-client';
import { NotificationService } from '../../core/notification.service';
import { TENANT_DATE_PIPE_TIMEZONE } from '../../core/tenant-date.pipe';
import { EventOrganize } from './event-organize';

const budgetKey = ['budget', 'event-1'];
const overviewKey = ['organizer-overview'];

interface MoneyAccess {
  readonly canViewBudget: boolean;
  readonly canViewFinanceSummary: boolean;
}

describe('EventOrganize budget', () => {
  let fixture: ComponentFixture<EventOrganize> | undefined;
  let queryClient: QueryClient | undefined;

  const loadBudget = vi.fn();
  const cancelRegistration = vi.fn();

  const render = async (moneyAccess: MoneyAccess) => {
    queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { gcTime: Infinity, retry: false },
      },
    });
    loadBudget.mockResolvedValue({
      actualCosts: { awaitingReview: 0, total: 1000 },
      actualIncome: 4200,
      currency: 'EUR',
      expectedCosts: {
        amount: null,
        averageCost: null,
        averageHeadcount: null,
        capacity: 10,
        sampleSize: 0,
        unavailableReason: 'noHistory',
      },
      expectedIncome: 9000,
    });
    cancelRegistration.mockResolvedValue(undefined);
    const inactive = (key: string) => ({
      queryKey: () => [key],
      queryOptions: () => ({ enabled: false, queryKey: [key] }),
    });
    await TestBed.configureTestingModule({
      imports: [EventOrganize],
      providers: [
        provideRouter([]),
        provideTanStackQuery(queryClient),
        { provide: DEFAULT_CURRENCY_CODE, useValue: 'EUR' },
        { provide: TENANT_DATE_PIPE_TIMEZONE, useValue: 'Europe/Berlin' },
        {
          provide: ConfigService,
          useValue: {
            permissions: [],
            tenant: {
              receiptSettings: { allowOther: false, receiptCountries: ['NL'] },
            },
            updateTitle: vi.fn(),
          },
        },
        {
          provide: MatDialog,
          useValue: { open: () => ({ afterClosed: () => of(true) }) },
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
                queryKey: () => ['attendee-phone-numbers'],
                queryOptions: () => ({
                  queryFn: () => Promise.resolve([]),
                  queryKey: ['attendee-phone-numbers'],
                }),
              },
            },
            events: {
              approveRegistration: {
                mutationOptions: () => ({ mutationKey: ['approve'] }),
              },
              cancelEventRegistration: {
                mutationOptions: () => ({
                  mutationFn: cancelRegistration,
                  mutationKey: ['cancel'],
                }),
              },
              canOrganize: inactive('organizer-access'),
              findOne: {
                queryKey: () => ['event'],
                queryOptions: () => ({
                  initialData: {
                    start: '2026-09-04T10:00:00.000Z',
                    title: 'Team event',
                  },
                  queryKey: ['event'],
                  staleTime: Infinity,
                }),
              },
              getOrganizeOverview: {
                queryKey: () => overviewKey,
                queryOptions: () => ({
                  queryFn: () =>
                    Promise.resolve({
                      moneyAccess,
                      registrationOptions: [],
                      stats: { capacity: 10, checkedIn: 0, registered: 0 },
                    }),
                  queryKey: overviewKey,
                }),
              },
              getRegistrationStatus: inactive('registration-status'),
            },
            finance: {
              events: {
                budget: {
                  queryKey: () => budgetKey,
                  queryOptions: () => ({
                    queryFn: loadBudget,
                    queryKey: budgetKey,
                  }),
                },
              },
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
    fixture = TestBed.createComponent(EventOrganize);
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  };

  afterEach(async () => {
    fixture?.destroy();
    fixture = undefined;
    await queryClient?.cancelQueries();
    queryClient?.clear();
    TestBed.resetTestingModule();
    vi.resetAllMocks();
  });

  const link = (view: ComponentFixture<EventOrganize>) =>
    [...view.nativeElement.querySelectorAll('a')].find(
      (candidate) =>
        candidate.textContent?.trim() === 'Open money summary in Finance',
    );

  it('shows the budget to people who may view it', async () => {
    const view = await render({
      canViewBudget: true,
      canViewFinanceSummary: false,
    });

    await vi.waitFor(() => {
      view.detectChanges();
      expect(
        view.nativeElement.querySelector('app-event-budget'),
      ).not.toBeNull();
      expect(view.nativeElement.textContent).toContain('€90.00');
    });
    expect(loadBudget).toHaveBeenCalledOnce();
    expect(link(view)).toBeUndefined();
  });

  it('links to the Finance money summary when that may be opened', async () => {
    const view = await render({
      canViewBudget: true,
      canViewFinanceSummary: true,
    });

    await vi.waitFor(() => {
      view.detectChanges();
      expect(link(view)?.getAttribute('href')).toBe('/finance/events/event-1');
    });
  });

  it('has no budget and sends no request without access', async () => {
    const view = await render({
      canViewBudget: false,
      canViewFinanceSummary: false,
    });

    await vi.waitFor(() => {
      view.detectChanges();
      expect(view.nativeElement.textContent).toContain('Overview');
    });
    expect(view.nativeElement.querySelector('app-event-budget')).toBeNull();
    expect(view.nativeElement.textContent).not.toContain('Budget');
    expect(loadBudget).not.toHaveBeenCalled();
  });

  it('reloads the budget after a registration is cancelled', async () => {
    const view = await render({
      canViewBudget: true,
      canViewFinanceSummary: false,
    });
    await vi.waitFor(() => expect(loadBudget).toHaveBeenCalledOnce());
    const client = TestBed.inject(QueryClient);
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await view.componentInstance['cancelRegistration']({
      checkedIn: false,
      firstName: 'Alex',
      lastName: 'Attendee',
      paymentPending: false,
      registrationId: 'registration-1',
      status: 'CONFIRMED',
      userId: 'attendee-1',
    });

    await vi.waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({
        exact: true,
        queryKey: budgetKey,
      });
      expect(loadBudget).toHaveBeenCalledTimes(2);
    });
  });
});
