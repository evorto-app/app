import type { FinanceEventMoneySummary } from '@shared/rpc-contracts/app-rpcs/finance.rpcs';

import { DEFAULT_CURRENCY_CODE } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_RPC_CLIENT } from '../../core/effect-rpc-angular-client';
import { EventMoneySummaryComponent } from './event-money-summary.component';

const none = { amount: 0, count: 0 };

const summaryOf = (
  overrides: Partial<FinanceEventMoneySummary> = {},
): FinanceEventMoneySummary => ({
  applicationFees: { charged: 0, returned: 0 },
  collected: none,
  currency: 'EUR',
  netAmount: 0,
  paymentsWithPendingFees: 0,
  pendingPayments: none,
  pendingRefunds: none,
  receipts: { approved: none, reimbursed: none, submitted: none },
  refunds: none,
  stripeFees: 0,
  ...overrides,
});

describe('EventMoneySummaryComponent', () => {
  const loadSummary = vi.fn<() => Promise<FinanceEventMoneySummary>>();
  let fixture: ComponentFixture<EventMoneySummaryComponent> | undefined;
  let queryClient: QueryClient;

  const render = async (
    first: FinanceEventMoneySummary | Promise<never> | Promise<unknown>,
  ) => {
    loadSummary.mockImplementation(() => Promise.resolve(first as never));
    fixture = TestBed.createComponent(EventMoneySummaryComponent);
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(root().querySelector('[role="status"]')).toBeNull();
    });
    return fixture;
  };

  const root = (): HTMLElement => {
    if (!fixture) throw new Error('Nothing rendered');
    return fixture.nativeElement;
  };

  const row = (label: string): string => {
    const term = [...root().querySelectorAll('dt')].find(
      (candidate) => candidate.textContent?.trim() === label,
    );
    if (!term?.parentElement) throw new Error(`Missing row ${label}`);
    return [...term.parentElement.children]
      .map((child) => (child.textContent ?? '').trim())
      .join(' ');
  };

  beforeEach(async () => {
    loadSummary.mockReset();
    queryClient = new QueryClient({
      defaultOptions: { queries: { gcTime: 0, retry: false } },
    });
    await TestBed.configureTestingModule({
      imports: [EventMoneySummaryComponent],
      providers: [
        provideTanStackQuery(queryClient),
        { provide: DEFAULT_CURRENCY_CODE, useValue: 'EUR' },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            finance: {
              transactions: {
                summaryByEvent: {
                  queryKey: (input: { eventId: string }) => [
                    'money-summary',
                    input.eventId,
                  ],
                  queryOptions: (input: { eventId: string }) => ({
                    queryFn: loadSummary,
                    queryKey: ['money-summary', input.eventId],
                  }),
                },
              },
            },
          },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    fixture?.destroy();
    fixture = undefined;
    queryClient.clear();
    TestBed.resetTestingModule();
  });

  it('shows complete numbers without pending hints', async () => {
    await render(
      summaryOf({
        applicationFees: { charged: 300, returned: 0 },
        collected: { amount: 12_000, count: 4 },
        netAmount: 11_280,
        receipts: {
          approved: { amount: 2000, count: 1 },
          reimbursed: { amount: 500, count: 1 },
          submitted: { amount: 1500, count: 2 },
        },
        stripeFees: 420,
      }),
    );

    expect(root().querySelector('h2')?.textContent).toBe('Money summary');
    expect(row('Collected')).toBe('Collected €120.00 From 4 payments');
    expect(row('Stripe fees')).toBe('Stripe fees −€4.20');
    expect(row('Evorto fees')).toBe('Evorto fees −€3.00');
    expect(row('Refunds')).toBe('Refunds €0.00');
    expect(row('Net before receipts')).toBe('Net before receipts €112.80');
    expect(row('Awaiting review')).toBe('Awaiting review €15.00 2 receipts');
    expect(row('Approved, not reimbursed yet')).toBe(
      'Approved, not reimbursed yet €20.00 1 receipt',
    );
    expect(row('Reimbursed')).toBe('Reimbursed €5.00 1 receipt');
    expect(root().textContent).not.toContain('−€0.00');
    expect(root().textContent).not.toContain('provisional');
  });

  it('shows fees, refunds and payments that are not final as pending', async () => {
    await render(
      summaryOf({
        collected: { amount: 10_000, count: 3 },
        netAmount: 9000,
        paymentsWithPendingFees: 2,
        pendingPayments: { amount: 2000, count: 1 },
        pendingRefunds: { amount: 1000, count: 1 },
        refunds: { amount: 500, count: 1 },
        stripeFees: 120,
      }),
    );

    expect(row('Stripe fees')).toBe(
      'Stripe fees −€1.20 Fees for 2 payments pending',
    );
    expect(row('Refunds')).toBe('Refunds −€5.00 €10.00 pending');
    expect(row('Collected')).toContain('€20.00 not paid yet (1 payment)');
    expect(row('Net before receipts (provisional)')).toBe(
      'Net before receipts (provisional) €90.00 Pending fees and refunds will still lower it.',
    );
  });

  it('does not turn unknown fees or refunds into zero', async () => {
    await render(
      summaryOf({
        collected: { amount: 5000, count: 1 },
        netAmount: 5000,
        paymentsWithPendingFees: 1,
        pendingRefunds: { amount: 1000, count: 1 },
      }),
    );

    expect(row('Stripe fees')).toBe(
      'Stripe fees Pending Fees for 1 payment pending',
    );
    expect(row('Refunds')).toBe('Refunds €10.00 pending');
  });

  it('shows the Evorto fee after returned amounts with a note', async () => {
    await render(
      summaryOf({
        applicationFees: { charged: 500, returned: 200 },
        collected: { amount: 5000, count: 1 },
        netAmount: 4700,
      }),
    );

    expect(row('Evorto fees')).toBe(
      'Evorto fees −€3.00 €2.00 returned with refunds',
    );
  });

  it('shows a negative net amount', async () => {
    await render(
      summaryOf({
        collected: { amount: 1000, count: 1 },
        netAmount: -250,
        refunds: { amount: 1250, count: 1 },
      }),
    );

    expect(row('Net before receipts')).toBe('Net before receipts −€2.50');
  });

  it('explains that there is nothing to show yet', async () => {
    await render(summaryOf());

    expect(root().textContent).toContain(
      'No payments, refunds or receipts to settle for this event yet.',
    );
    expect(root().querySelector('dl')).toBeNull();
  });

  it('shows a loading status first', () => {
    loadSummary.mockImplementation(
      () =>
        new Promise<FinanceEventMoneySummary>(() => {
          /* Never settles: keeps the loading state on screen. */
        }),
    );
    fixture = TestBed.createComponent(EventMoneySummaryComponent);
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.detectChanges();

    expect(root().querySelector('[role="status"]')?.textContent).toContain(
      'Loading money summary',
    );
  });

  it('shows an error with a retry that loads the numbers', async () => {
    loadSummary.mockRejectedValueOnce(new Error('offline'));
    fixture = TestBed.createComponent(EventMoneySummaryComponent);
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(root().querySelector('[role="alert"]')).not.toBeNull();
    });
    expect(root().querySelector('[role="alert"]')?.textContent).toContain(
      'Money summary could not be loaded',
    );

    loadSummary.mockResolvedValue(
      summaryOf({ collected: { amount: 1000, count: 1 }, netAmount: 1000 }),
    );
    const retry = [...root().querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Try again',
    );
    retry?.click();
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(row('Collected')).toContain('€10.00');
    });
    expect(root().querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps the last numbers but says they may be out of date when a refresh fails', async () => {
    await render(
      summaryOf({ collected: { amount: 1000, count: 1 }, netAmount: 1000 }),
    );
    loadSummary.mockRejectedValue(new Error('offline'));

    await queryClient.invalidateQueries({ queryKey: ['money-summary'] });
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(
        root().querySelector('[role="status"]')?.textContent ?? '',
      ).toContain('may be out of date');
    });

    expect(row('Collected')).toContain('€10.00');
    expect(root().querySelector('[role="alert"]')).toBeNull();
  });
});
