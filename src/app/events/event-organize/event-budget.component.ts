import type { FinanceEventBudget } from '@shared/rpc-contracts/app-rpcs/finance.rpcs';

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { AppRpc } from '../../core/effect-rpc-angular-client';
import { ReceiptAmountPipe } from '../../finance/shared/receipt-amount.pipe';

interface BudgetFigure {
  readonly label: string;
  readonly note: string;
  readonly value: string;
}

const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

const people = (count: number): string =>
  `${Number.isInteger(count) ? count : count.toFixed(1)} people`;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, RouterLink],
  providers: [ReceiptAmountPipe],
  selector: 'app-event-budget',
  templateUrl: './event-budget.component.html',
})
export class EventBudgetComponent {
  readonly canViewFinanceSummary = input(false);
  readonly eventId = input.required<string>();

  protected readonly budgetQuery = injectQuery(() =>
    this.rpc.finance.events.budget.queryOptions({
      eventId: this.eventId(),
    }),
  );
  // Derived from the data instead of the query status so that a failed
  // background refresh keeps the last known numbers next to a notice.
  protected readonly view = computed(() => {
    const budget = this.budgetQuery.data();
    return budget ? this.buildView(budget) : undefined;
  });

  private readonly amountPipe = inject(ReceiptAmountPipe);
  private readonly rpc = AppRpc.injectClient();

  private buildView(budget: FinanceEventBudget) {
    const format = (amount: number) =>
      this.amountPipe.transform(amount, budget.currency);
    const expected = budget.expectedCosts;

    let expectedCosts: BudgetFigure;
    if (
      expected.amount === null ||
      expected.averageCost === null ||
      expected.averageHeadcount === null
    ) {
      expectedCosts = {
        label: 'Expected costs',
        note:
          expected.unavailableReason === 'noConfirmedPeople'
            ? 'Earlier runs had no confirmed people'
            : 'No earlier runs of this event to compare with',
        value: 'Not available',
      };
    } else {
      expectedCosts = {
        label: 'Expected costs',
        note: `Based on the last ${plural(expected.sampleSize, 'run')} of this event: ${format(expected.averageCost)} on average for ${people(expected.averageHeadcount)}, scaled to ${plural(expected.capacity, 'place')}`,
        value: format(expected.amount),
      };
    }

    const awaitingReview = budget.actualCosts.awaitingReview;
    const income: BudgetFigure[] = [
      {
        label: 'Expected income',
        note: 'If every participant place sells at its listed price',
        value: format(budget.expectedIncome),
      },
      {
        label: 'Actual income',
        note: 'Paid so far, after refunds',
        value: format(budget.actualIncome),
      },
    ];
    const costs: BudgetFigure[] = [
      expectedCosts,
      {
        label: 'Actual costs',
        note:
          awaitingReview > 0
            ? `Includes ${format(awaitingReview)} awaiting review`
            : 'Receipts submitted, approved and reimbursed',
        value: format(budget.actualCosts.total),
      },
    ];

    return { costs, income };
  }
}
