import type {
  FinanceEventBudget,
  FinanceEventMoneySummary,
} from '@shared/rpc-contracts/app-rpcs/finance.rpcs';

/** One earlier run of the same template, reduced to what the estimate needs. */
export interface EventBudgetHistoryRun {
  /** Receipt costs of the run (submitted, approved and reimbursed). */
  readonly cost: number;
  /** Confirmed people of the run, guests included. */
  readonly headcount: number;
}

export const estimateExpectedCosts = ({
  capacity,
  runs,
}: {
  /** Places across all options of the event the estimate is for. */
  capacity: number;
  runs: readonly EventBudgetHistoryRun[];
}): FinanceEventBudget['expectedCosts'] => {
  if (runs.length === 0) {
    return {
      amount: null,
      averageCost: null,
      averageHeadcount: null,
      capacity,
      sampleSize: 0,
      unavailableReason: 'noHistory',
    };
  }

  let totalCost = 0;
  let totalHeadcount = 0;
  for (const run of runs) {
    totalCost += run.cost;
    totalHeadcount += run.headcount;
  }
  const averageCost = totalCost / runs.length;
  const averageHeadcount = totalHeadcount / runs.length;
  const base = {
    averageCost,
    averageHeadcount,
    capacity,
    sampleSize: runs.length,
  };
  if (averageHeadcount === 0) {
    return { ...base, amount: null, unavailableReason: 'noConfirmedPeople' };
  }

  return {
    ...base,
    amount: Math.round((averageCost * capacity) / averageHeadcount),
    unavailableReason: null,
  };
};

export const buildEventBudget = ({
  expectedCosts,
  expectedIncome,
  summary,
}: {
  expectedCosts: FinanceEventBudget['expectedCosts'];
  expectedIncome: number;
  summary: Pick<
    FinanceEventMoneySummary,
    'collected' | 'currency' | 'receipts' | 'refunds'
  >;
}): FinanceEventBudget => ({
  actualCosts: {
    awaitingReview: summary.receipts.submitted.amount,
    // Rejected receipts are not part of the summary's receipt totals.
    total:
      summary.receipts.submitted.amount +
      summary.receipts.approved.amount +
      summary.receipts.reimbursed.amount,
  },
  actualIncome: summary.collected.amount - summary.refunds.amount,
  currency: summary.currency,
  expectedCosts,
  expectedIncome,
});
