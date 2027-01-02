import type { FinanceEventBudget } from '@shared/rpc-contracts/app-rpcs/finance.rpcs';

import { DEFAULT_CURRENCY_CODE } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_RPC_CLIENT } from '../../core/effect-rpc-angular-client';
import { EventBudgetComponent } from './event-budget.component';

const budgetOf = (
  overrides: Partial<FinanceEventBudget> = {},
): FinanceEventBudget => ({
  actualCosts: { awaitingReview: 0, total: 8000 },
  actualIncome: 12_000,
  currency: 'EUR',
  expectedCosts: {
    amount: 15_000,
    averageCost: 10_000,
    averageHeadcount: 10,
    capacity: 15,
    sampleSize: 2,
    unavailableReason: null,
  },
  expectedIncome: 30_000,
  ...overrides,
});

const unavailable = (
  unavailableReason: 'noConfirmedPeople' | 'noHistory',
): FinanceEventBudget['expectedCosts'] => ({
  amount: null,
  averageCost: null,
  averageHeadcount: null,
  capacity: 15,
  sampleSize: 0,
  unavailableReason,
});

describe('EventBudgetComponent', () => {
  const loadBudget = vi.fn<() => Promise<FinanceEventBudget>>();
  let fixture: ComponentFixture<EventBudgetComponent> | undefined;
  let queryClient: QueryClient;

  const root = (): HTMLElement => {
    if (!fixture) throw new Error('Nothing rendered');
    return fixture.nativeElement;
  };

  const create = (canViewFinanceSummary = false) => {
    fixture = TestBed.createComponent(EventBudgetComponent);
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.componentRef.setInput(
      'canViewFinanceSummary',
      canViewFinanceSummary,
    );
    fixture.detectChanges();
  };

  const render = async (
    budget: FinanceEventBudget,
    canViewFinanceSummary = false,
  ) => {
    loadBudget.mockResolvedValue(budget);
    create(canViewFinanceSummary);
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(root().querySelector('[role="status"]')).toBeNull();
    });
  };

  const row = (label: string): string => {
    const term = [...root().querySelectorAll('dt')].find(
      (candidate) => candidate.textContent?.trim() === label,
    );
    if (!term?.parentElement) throw new Error(`Missing row ${label}`);
    return [...term.parentElement.children]
      .map((child) => (child.textContent ?? '').trim())
      .join(' | ');
  };

  const link = () =>
    [...root().querySelectorAll('a')].find(
      (candidate) =>
        candidate.textContent?.trim() === 'Open money summary in Finance',
    );

  beforeEach(async () => {
    loadBudget.mockReset();
    queryClient = new QueryClient({
      defaultOptions: { queries: { gcTime: 0, retry: false } },
    });
    await TestBed.configureTestingModule({
      imports: [EventBudgetComponent],
      providers: [
        provideRouter([]),
        provideTanStackQuery(queryClient),
        { provide: DEFAULT_CURRENCY_CODE, useValue: 'EUR' },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            finance: {
              events: {
                budget: {
                  queryKey: (input: { eventId: string }) => [
                    'budget',
                    input.eventId,
                  ],
                  queryOptions: (input: { eventId: string }) => ({
                    queryFn: loadBudget,
                    queryKey: ['budget', input.eventId],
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

  it('shows the four totals with their notes', async () => {
    await render(budgetOf());

    expect(root().querySelector('h2')?.textContent).toBe('Budget');
    expect(row('Expected income')).toBe(
      'Expected income | €300.00 | If every participant place sells at its listed price',
    );
    expect(row('Actual income')).toBe(
      'Actual income | €120.00 | Paid so far, after refunds',
    );
    expect(row('Expected costs')).toBe(
      'Expected costs | €150.00 | Based on the last 2 runs of this event: €100.00 on average for 10 people, scaled to 15 places',
    );
    expect(row('Actual costs')).toBe(
      'Actual costs | €80.00 | Receipts submitted, approved and reimbursed',
    );
  });

  it('uses the singular for a single run and shows at most one decimal of people', async () => {
    await render(
      budgetOf({
        expectedCosts: {
          amount: 15_000,
          averageCost: 10_000,
          averageHeadcount: 8.3333,
          capacity: 1,
          sampleSize: 1,
          unavailableReason: null,
        },
      }),
    );

    expect(row('Expected costs')).toContain(
      'Based on the last 1 run of this event: €100.00 on average for 8.3 people, scaled to 1 place',
    );
  });

  it('says there is no estimate instead of showing zero when there is no history', async () => {
    await render(budgetOf({ expectedCosts: unavailable('noHistory') }));

    expect(row('Expected costs')).toBe(
      'Expected costs | Not available | No earlier runs of this event to compare with',
    );
  });

  it('explains an estimate that is missing because earlier runs had nobody', async () => {
    await render(budgetOf({ expectedCosts: unavailable('noConfirmedPeople') }));

    expect(row('Expected costs')).toBe(
      'Expected costs | Not available | Earlier runs had no confirmed people',
    );
  });

  it('mentions costs that still await review', async () => {
    await render(
      budgetOf({ actualCosts: { awaitingReview: 2500, total: 8000 } }),
    );

    expect(row('Actual costs')).toContain('Includes €25.00 awaiting review');
    expect(row('Actual costs')).not.toContain('Receipts submitted');
  });

  it('links to the money summary in Finance only when it may be opened', async () => {
    await render(budgetOf(), true);
    expect(link()?.getAttribute('href')).toBe('/finance/events/event-1');

    fixture?.destroy();
    await render(budgetOf(), false);
    expect(link()).toBeUndefined();
  });

  it('shows a loading status first', () => {
    loadBudget.mockImplementation(
      () =>
        new Promise<FinanceEventBudget>(() => {
          /* Never settles: keeps the loading state on screen. */
        }),
    );
    create();

    expect(root().querySelector('[role="status"]')?.textContent).toContain(
      'Loading budget',
    );
  });

  it('shows an error with a retry that loads the numbers', async () => {
    loadBudget.mockRejectedValueOnce(new Error('offline'));
    create();
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(root().querySelector('[role="alert"]')).not.toBeNull();
    });
    expect(root().querySelector('[role="alert"]')?.textContent).toContain(
      'Budget could not be loaded',
    );

    loadBudget.mockResolvedValue(budgetOf());
    const retry = [...root().querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Try again',
    );
    retry?.click();
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(row('Actual income')).toContain('€120.00');
    });
    expect(root().querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps the last numbers but says they may be out of date when a refresh fails', async () => {
    await render(budgetOf());
    loadBudget.mockRejectedValue(new Error('offline'));

    await queryClient.invalidateQueries({ queryKey: ['budget'] });
    await vi.waitFor(() => {
      fixture?.detectChanges();
      expect(
        root().querySelector('[role="status"]')?.textContent ?? '',
      ).toContain('may be out of date');
    });

    expect(row('Actual income')).toContain('€120.00');
    expect(root().querySelector('[role="alert"]')).toBeNull();
  });
});
