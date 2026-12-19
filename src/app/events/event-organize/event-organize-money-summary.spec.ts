import type { Permission } from '@shared/permissions/permissions';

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

const none = { amount: 0, count: 0 };
const summaryKey = ['money-summary', 'event-1'];

describe('EventOrganize money summary', () => {
  let fixture: ComponentFixture<EventOrganize> | undefined;
  let queryClient: QueryClient | undefined;

  const loadSummary = vi.fn();
  const cancelRegistration = vi.fn();

  const render = async (permissions: Permission[]) => {
    queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { gcTime: Infinity, retry: false },
      },
    });
    loadSummary.mockResolvedValue({
      applicationFees: { charged: 0, returned: 0 },
      collected: { amount: 4200, count: 1 },
      currency: 'EUR',
      netAmount: 4200,
      paymentsWithPendingFees: 0,
      pendingPayments: none,
      pendingRefunds: none,
      receipts: { approved: none, reimbursed: none, submitted: none },
      refunds: none,
      stripeFees: 0,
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
            permissions,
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
              getOrganizeOverview: inactive('organizer-overview'),
              getRegistrationStatus: inactive('registration-status'),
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
              transactions: {
                summaryByEvent: {
                  queryKey: () => summaryKey,
                  queryOptions: () => ({
                    queryFn: loadSummary,
                    queryKey: summaryKey,
                  }),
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

  it('shows the money summary to people who may view transactions', async () => {
    const view = await render(['finance:viewTransactions']);

    await vi.waitFor(() => {
      view.detectChanges();
      expect(
        view.nativeElement.querySelector('app-event-money-summary'),
      ).not.toBeNull();
      expect(view.nativeElement.textContent).toContain('€42.00');
    });
    expect(loadSummary).toHaveBeenCalledOnce();
  });

  it('has no money summary and sends no request without the permission', async () => {
    const view = await render([]);

    expect(
      view.nativeElement.querySelector('app-event-money-summary'),
    ).toBeNull();
    expect(view.nativeElement.textContent).not.toContain('Money summary');
    expect(loadSummary).not.toHaveBeenCalled();
  });

  it('reloads the money summary after a registration is cancelled', async () => {
    const view = await render(['finance:viewTransactions']);
    await vi.waitFor(() => expect(loadSummary).toHaveBeenCalledOnce());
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
        queryKey: summaryKey,
      });
      expect(loadSummary).toHaveBeenCalledTimes(2);
    });
  });
});
