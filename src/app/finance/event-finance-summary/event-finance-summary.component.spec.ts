import { DEFAULT_CURRENCY_CODE } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_RPC_CLIENT } from '../../core/effect-rpc-angular-client';
import { EventFinanceSummaryComponent } from './event-finance-summary.component';

const none = { amount: 0, count: 0 };

describe('EventFinanceSummaryComponent', () => {
  const loadEvent = vi.fn();
  let fixture: ComponentFixture<EventFinanceSummaryComponent> | undefined;
  let queryClient: QueryClient;

  const root = (): HTMLElement => {
    if (!fixture) throw new Error('Nothing rendered');
    return fixture.nativeElement;
  };

  beforeEach(async () => {
    loadEvent.mockReset();
    loadEvent.mockResolvedValue({ id: 'event-1', title: 'Hiking weekend' });
    queryClient = new QueryClient({
      defaultOptions: { queries: { gcTime: 0, retry: false } },
    });
    await TestBed.configureTestingModule({
      imports: [EventFinanceSummaryComponent],
      providers: [
        provideRouter([]),
        provideTanStackQuery(queryClient),
        { provide: DEFAULT_CURRENCY_CODE, useValue: 'EUR' },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            events: {
              findOne: {
                queryOptions: (input: { id: string }) => ({
                  queryFn: loadEvent,
                  queryKey: ['event', input.id],
                }),
              },
            },
            finance: {
              transactions: {
                summaryByEvent: {
                  queryOptions: (input: { eventId: string }) => ({
                    queryFn: () =>
                      Promise.resolve({
                        applicationFees: { charged: 0, returned: 0 },
                        collected: { amount: 4200, count: 1 },
                        currency: 'EUR',
                        netAmount: 4200,
                        paymentsWithPendingFees: 0,
                        pendingPayments: none,
                        pendingRefunds: none,
                        receipts: {
                          approved: none,
                          reimbursed: none,
                          submitted: none,
                        },
                        refunds: none,
                        stripeFees: 0,
                      }),
                    queryKey: ['money-summary', input.eventId],
                  }),
                },
              },
            },
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(EventFinanceSummaryComponent);
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture?.destroy();
    fixture = undefined;
    queryClient.clear();
    TestBed.resetTestingModule();
  });

  it('shows the event title as the page heading', async () => {
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(root().querySelector('h1')?.textContent?.trim()).toBe(
        'Hiking weekend',
      );
    });
  });

  it('links back to organizing the event', () => {
    const link = [...root().querySelectorAll('a')].find(
      (candidate) => candidate.textContent?.trim() === 'Back to organizing',
    );

    expect(link?.getAttribute('href')).toBe('/events/event-1/organize');
  });

  it('renders the detailed money summary of the event', async () => {
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(
        root().querySelector('app-event-money-summary')?.textContent,
      ).toContain('€42.00');
    });
  });
});
