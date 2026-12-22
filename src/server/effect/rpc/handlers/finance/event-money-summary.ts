import type { FinanceEventMoneySummary } from '@shared/rpc-contracts/app-rpcs/finance.rpcs';

import { financeReceipts, transactions } from '../../../../../db/schema';

export type EventMoneyReceiptTotal = Pick<
  typeof financeReceipts.$inferSelect,
  'status'
> & {
  readonly count: number;
  /** Postgres returns `sum(integer)` as a bigint string, and null without rows. */
  readonly total: null | string;
};

export type EventMoneyTransactionRow = Pick<
  typeof transactions.$inferSelect,
  | 'amount'
  | 'appFee'
  | 'id'
  | 'method'
  | 'sourceTransactionId'
  | 'status'
  | 'stripeFee'
  | 'stripeRefundApplicationFee'
  | 'type'
>;

type MoneyTotal = FinanceEventMoneySummary['collected'];

const emptyTotal = (): MoneyTotal => ({ amount: 0, count: 0 });

const addToTotal = (total: MoneyTotal, amount: number): MoneyTotal => ({
  amount: total.amount + amount,
  count: total.count + 1,
});

export const parseSqlInteger = (value: null | string): number => {
  if (value === null) return 0;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new TypeError('Unexpected aggregate value from the database');
  }
  return parsed;
};

/**
 * Share of the application fee that Stripe returns for a (partial) refund:
 * proportional to the refunded amount, never above the fee.
 */
const returnedApplicationFee = (
  sourceAmount: number,
  sourceAppFee: number,
  refundedAmount: number,
): number => {
  if (sourceAmount <= 0 || sourceAppFee <= 0) return 0;
  return Math.min(
    sourceAppFee,
    Math.round((sourceAppFee * refundedAmount) / sourceAmount),
  );
};

export const summarizeEventMoney = ({
  currency,
  receiptTotals,
  transactionRows,
}: {
  currency: FinanceEventMoneySummary['currency'];
  receiptTotals: readonly EventMoneyReceiptTotal[];
  transactionRows: readonly EventMoneyTransactionRow[];
}): FinanceEventMoneySummary => {
  let collected = emptyTotal();
  let pendingPayments = emptyTotal();
  let refunds = emptyTotal();
  let pendingRefunds = emptyTotal();
  let stripeFees = 0;
  let charged = 0;
  let paymentsWithPendingFees = 0;
  const successfulPayments = new Map<string, EventMoneyTransactionRow>();
  const feeReturningRefundsBySource = new Map<string, number>();

  for (const row of transactionRows) {
    if (row.status === 'cancelled') continue;
    if (row.type === 'refund') {
      // Without a source this is a recorded receipt reimbursement, which is
      // reported from the receipts instead.
      if (row.sourceTransactionId === null) continue;
      const amount = Math.abs(row.amount);
      if (row.status === 'pending') {
        pendingRefunds = addToTotal(pendingRefunds, amount);
        continue;
      }
      refunds = addToTotal(refunds, amount);
      if (row.stripeRefundApplicationFee === true) {
        feeReturningRefundsBySource.set(
          row.sourceTransactionId,
          (feeReturningRefundsBySource.get(row.sourceTransactionId) ?? 0) +
            amount,
        );
      }
      continue;
    }
    if (row.status === 'pending') {
      pendingPayments = addToTotal(pendingPayments, row.amount);
      continue;
    }
    collected = addToTotal(collected, row.amount);
    successfulPayments.set(row.id, row);
    stripeFees += row.stripeFee ?? 0;
    charged += row.appFee ?? 0;
    if (
      row.method === 'stripe' &&
      (row.stripeFee === null || row.appFee === null)
    ) {
      paymentsWithPendingFees += 1;
    }
  }

  let returned = 0;
  for (const [sourceId, refundedAmount] of feeReturningRefundsBySource) {
    const source = successfulPayments.get(sourceId);
    if (!source?.appFee) continue;
    returned += returnedApplicationFee(
      source.amount,
      source.appFee,
      refundedAmount,
    );
  }

  let approvedReceipts = emptyTotal();
  let reimbursedReceipts = emptyTotal();
  let submittedReceipts = emptyTotal();
  for (const entry of receiptTotals) {
    const total = { amount: parseSqlInteger(entry.total), count: entry.count };
    switch (entry.status) {
      case 'approved': {
        approvedReceipts = total;
        break;
      }
      case 'refunded': {
        reimbursedReceipts = total;
        break;
      }
      case 'rejected': {
        break;
      }
      case 'submitted': {
        submittedReceipts = total;
        break;
      }
    }
  }

  return {
    applicationFees: { charged, returned },
    collected,
    currency,
    netAmount:
      collected.amount - stripeFees - (charged - returned) - refunds.amount,
    paymentsWithPendingFees,
    pendingPayments,
    pendingRefunds,
    receipts: {
      approved: approvedReceipts,
      reimbursed: reimbursedReceipts,
      submitted: submittedReceipts,
    },
    refunds,
    stripeFees,
  };
};
