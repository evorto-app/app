import { describe, expect, it } from '@effect/vitest';

import type { EventMoneyReceiptTotal } from './event-money-summary';

import { buildEventBudget, estimateExpectedCosts } from './event-budget';
import { summarizeEventMoney } from './event-money-summary';

describe('estimateExpectedCosts', () => {
  it('scales the average cost per person to the capacity', () => {
    expect(
      estimateExpectedCosts({
        capacity: 45,
        runs: [
          { cost: 26_000, headcount: 20 },
          { cost: 30_000, headcount: 30 },
          { cost: 34_000, headcount: 40 },
        ],
      }),
    ).toEqual({
      amount: 45_000,
      averageCost: 30_000,
      averageHeadcount: 30,
      capacity: 45,
      sampleSize: 3,
      unavailableReason: null,
    });
  });

  it('works with a single run', () => {
    expect(
      estimateExpectedCosts({
        capacity: 20,
        runs: [{ cost: 10_000, headcount: 10 }],
      }),
    ).toMatchObject({ amount: 20_000, sampleSize: 1 });
  });

  it('averages two runs', () => {
    expect(
      estimateExpectedCosts({
        capacity: 30,
        runs: [
          { cost: 10_000, headcount: 10 },
          { cost: 20_000, headcount: 20 },
        ],
      }),
    ).toMatchObject({
      amount: 30_000,
      averageCost: 15_000,
      averageHeadcount: 15,
      sampleSize: 2,
    });
  });

  it('reports no history without earlier runs', () => {
    expect(estimateExpectedCosts({ capacity: 40, runs: [] })).toEqual({
      amount: null,
      averageCost: null,
      averageHeadcount: null,
      capacity: 40,
      sampleSize: 0,
      unavailableReason: 'noHistory',
    });
  });

  it('gives no estimate when nobody attended the earlier runs', () => {
    expect(
      estimateExpectedCosts({
        capacity: 40,
        runs: [
          { cost: 500, headcount: 0 },
          { cost: 0, headcount: 0 },
        ],
      }),
    ).toEqual({
      amount: null,
      averageCost: 250,
      averageHeadcount: 0,
      capacity: 40,
      sampleSize: 2,
      unavailableReason: 'noConfirmedPeople',
    });
  });

  it('rounds to whole minor units', () => {
    // 1000 / 3 people × 10 places = 3333.33…
    expect(
      estimateExpectedCosts({
        capacity: 10,
        runs: [{ cost: 1000, headcount: 3 }],
      }).amount,
    ).toBe(3333);
    // 1001 / 2 people × 5 places = 2502.5, rounded half up
    expect(
      estimateExpectedCosts({
        capacity: 5,
        runs: [{ cost: 1001, headcount: 2 }],
      }).amount,
    ).toBe(2503);
  });

  it('estimates zero costs for earlier runs without receipts', () => {
    expect(
      estimateExpectedCosts({
        capacity: 10,
        runs: [{ cost: 0, headcount: 8 }],
      }),
    ).toMatchObject({ amount: 0, averageCost: 0, unavailableReason: null });
  });
});

describe('buildEventBudget', () => {
  const expectedCosts = estimateExpectedCosts({ capacity: 10, runs: [] });
  const budgetFor = (receiptTotals: readonly EventMoneyReceiptTotal[]) =>
    buildEventBudget({
      expectedCosts,
      expectedIncome: 7000,
      summary: summarizeEventMoney({
        currency: 'EUR',
        receiptTotals,
        transactionRows: [
          {
            amount: 5000,
            appFee: null,
            id: 'payment-1',
            method: 'stripe',
            sourceTransactionId: null,
            status: 'successful',
            stripeFee: null,
            stripeRefundApplicationFee: null,
            type: 'registration',
          },
          {
            amount: -1200,
            appFee: null,
            id: 'refund-1',
            method: 'stripe',
            sourceTransactionId: 'payment-1',
            status: 'successful',
            stripeFee: null,
            stripeRefundApplicationFee: false,
            type: 'refund',
          },
        ],
      }),
    });
  const receipt = (
    status: EventMoneyReceiptTotal['status'],
    total: number,
  ): EventMoneyReceiptTotal => ({ count: 1, status, total: String(total) });

  it('counts every receipt once and keeps rejected ones out', () => {
    const budget = budgetFor([
      receipt('approved', 12_000),
      receipt('refunded', 6000),
      receipt('submitted', 4000),
      receipt('rejected', 1500),
    ]);
    expect(budget.actualCosts).toEqual({ awaitingReview: 4000, total: 22_000 });
    expect(budget.actualIncome).toBe(3800);
    expect(budget.currency).toBe('EUR');
    expect(budget.expectedIncome).toBe(7000);
  });

  it('keeps the total when the submitted receipt is approved', () => {
    expect(
      budgetFor([
        receipt('approved', 16_000),
        receipt('refunded', 6000),
        receipt('rejected', 1500),
      ]).actualCosts,
    ).toEqual({ awaitingReview: 0, total: 22_000 });
  });

  it('keeps the total when the submitted receipt is reimbursed', () => {
    expect(
      budgetFor([
        receipt('approved', 12_000),
        receipt('refunded', 10_000),
        receipt('rejected', 1500),
      ]).actualCosts,
    ).toEqual({ awaitingReview: 0, total: 22_000 });
  });

  it('reduces the total when the submitted receipt is rejected', () => {
    expect(
      budgetFor([
        receipt('approved', 12_000),
        receipt('refunded', 6000),
        receipt('rejected', 5500),
      ]).actualCosts,
    ).toEqual({ awaitingReview: 0, total: 18_000 });
  });
});
