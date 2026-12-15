import { describe, expect, it } from '@effect/vitest';

import {
  type EventMoneyTransactionRow,
  summarizeEventMoney,
} from './event-money-summary';

const payment = (
  id: string,
  overrides: Partial<EventMoneyTransactionRow> = {},
): EventMoneyTransactionRow => ({
  amount: 1000,
  appFee: 30,
  id,
  method: 'stripe',
  sourceTransactionId: null,
  status: 'successful',
  stripeFee: 40,
  stripeRefundApplicationFee: null,
  type: 'registration',
  ...overrides,
});

const refund = (
  id: string,
  sourceTransactionId: string,
  amount: number,
  overrides: Partial<EventMoneyTransactionRow> = {},
): EventMoneyTransactionRow => ({
  amount: -amount,
  appFee: null,
  id,
  method: 'stripe',
  sourceTransactionId,
  status: 'successful',
  stripeFee: null,
  stripeRefundApplicationFee: true,
  type: 'refund',
  ...overrides,
});

const summarize = (transactionRows: readonly EventMoneyTransactionRow[]) =>
  summarizeEventMoney({ currency: 'EUR', receiptTotals: [], transactionRows });

describe('summarizeEventMoney', () => {
  it('reports zeros for an event without money movements', () => {
    expect(summarize([])).toEqual({
      applicationFees: { charged: 0, returned: 0 },
      collected: { amount: 0, count: 0 },
      currency: 'EUR',
      netAmount: 0,
      paymentsWithPendingFees: 0,
      pendingPayments: { amount: 0, count: 0 },
      pendingRefunds: { amount: 0, count: 0 },
      receipts: {
        approved: { amount: 0, count: 0 },
        reimbursed: { amount: 0, count: 0 },
        submitted: { amount: 0, count: 0 },
      },
      refunds: { amount: 0, count: 0 },
      stripeFees: 0,
    });
  });

  it('returns the whole fee for a full refund and a rounded share for partial ones', () => {
    const summary = summarize([
      payment('full', { appFee: 33 }),
      refund('full-refund', 'full', 1000),
      payment('partial', { amount: 1000, appFee: 25 }),
      // 25 * 500 / 1000 = 12.5, rounded half up
      refund('partial-refund', 'partial', 500),
    ]);
    expect(summary.applicationFees).toEqual({ charged: 58, returned: 46 });
    expect(summary.refunds).toEqual({ amount: 1500, count: 2 });
  });

  it('groups fee-returning refunds by source before rounding and ignores the others', () => {
    const summary = summarize([
      payment('source', { amount: 1000, appFee: 25 }),
      // 7.5 per refund would round to 24 one by one, the group gives 22.5 -> 23
      refund('a', 'source', 300),
      refund('b', 'source', 300),
      refund('c', 'source', 300),
      refund('kept', 'source', 100, { stripeRefundApplicationFee: false }),
    ]);
    expect(summary.applicationFees.returned).toBe(23);
    expect(summary.refunds).toEqual({ amount: 1000, count: 4 });
  });

  it('never returns more than the charged fee', () => {
    const summary = summarize([
      payment('source', { amount: 100, appFee: 3 }),
      refund('a', 'source', 100),
      refund('b', 'source', 100),
    ]);
    expect(summary.applicationFees).toEqual({ charged: 3, returned: 3 });
  });

  it('counts completed Stripe payments with missing fees but still sums the known part', () => {
    const summary = summarize([
      payment('known'),
      payment('no-stripe-fee', { stripeFee: null }),
      payment('no-app-fee', { appFee: null }),
    ]);
    expect(summary.paymentsWithPendingFees).toBe(2);
    expect(summary.stripeFees).toBe(80);
    expect(summary.applicationFees.charged).toBe(60);
  });

  it('keeps receipt reimbursements, pending rows and cancelled rows out of refunds and net', () => {
    const reimbursement = refund('reimbursement', 'ignored', 500, {
      method: 'transfer',
      sourceTransactionId: null,
      stripeRefundApplicationFee: null,
    });
    const summary = summarizeEventMoney({
      currency: 'EUR',
      receiptTotals: [
        { count: 2, status: 'submitted', total: '700' },
        { count: 1, status: 'rejected', total: '900' },
        { count: 1, status: 'refunded', total: '500' },
      ],
      transactionRows: [
        payment('paid'),
        payment('checkout', { status: 'pending' }),
        payment('expired', { status: 'cancelled' }),
        refund('refund-pending', 'paid', 200, { status: 'pending' }),
        reimbursement,
      ],
    });
    expect(summary.netAmount).toBe(1000 - 40 - 30);
    expect(summary.pendingPayments).toEqual({ amount: 1000, count: 1 });
    expect(summary.pendingRefunds).toEqual({ amount: 200, count: 1 });
    expect(summary.refunds).toEqual({ amount: 0, count: 0 });
    expect(summary.receipts).toEqual({
      approved: { amount: 0, count: 0 },
      reimbursed: { amount: 500, count: 1 },
      submitted: { amount: 700, count: 2 },
    });
  });
});
