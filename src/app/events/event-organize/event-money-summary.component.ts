import type { FinanceEventMoneySummary } from '@shared/rpc-contracts/app-rpcs/finance.rpcs';

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { AppRpc } from '../../core/effect-rpc-angular-client';
import { ReceiptAmountPipe } from '../../finance/shared/receipt-amount.pipe';

interface MoneyRow {
  readonly label: string;
  readonly notes: readonly string[];
  readonly value: string;
}

const minus = '−';

const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule],
  providers: [ReceiptAmountPipe],
  selector: 'app-event-money-summary',
  templateUrl: './event-money-summary.component.html',
})
export class EventMoneySummaryComponent {
  readonly eventId = input.required<string>();

  private readonly amountPipe = inject(ReceiptAmountPipe);
  private readonly rpc = AppRpc.injectClient();
  protected readonly summaryQuery = injectQuery(() =>
    this.rpc.finance.transactions.summaryByEvent.queryOptions({
      eventId: this.eventId(),
    }),
  );
  // Derived from the data instead of the query status so that a failed
  // background refresh keeps the last known numbers next to a notice.
  protected readonly view = computed(() => {
    const summary = this.summaryQuery.data();
    return summary ? this.buildView(summary) : undefined;
  });

  private buildView(summary: FinanceEventMoneySummary) {
    const format = (amount: number) =>
      this.amountPipe.transform(amount, summary.currency);
    const deduction = (amount: number) =>
      amount > 0 ? `${minus}${format(amount)}` : format(amount);

    const pendingFees = summary.paymentsWithPendingFees;
    const feesUnknown = pendingFees > 0 && summary.stripeFees === 0;
    const evortoFees = Math.max(
      summary.applicationFees.charged - summary.applicationFees.returned,
      0,
    );
    const provisional = pendingFees > 0 || summary.pendingRefunds.count > 0;
    const noRefundYet =
      summary.refunds.count === 0 && summary.pendingRefunds.count > 0;
    const pendingRefundText = `${format(summary.pendingRefunds.amount)} pending`;

    const payments: MoneyRow[] = [
      {
        label: 'Collected',
        notes: [
          ...(summary.collected.count > 0
            ? [`From ${plural(summary.collected.count, 'payment')}`]
            : []),
          ...(summary.pendingPayments.count > 0
            ? [
                `${format(summary.pendingPayments.amount)} not paid yet (${plural(summary.pendingPayments.count, 'payment')})`,
              ]
            : []),
        ],
        value: format(summary.collected.amount),
      },
      {
        label: 'Stripe fees',
        notes:
          pendingFees > 0
            ? [`Fees for ${plural(pendingFees, 'payment')} pending`]
            : [],
        value: feesUnknown ? 'Pending' : deduction(summary.stripeFees),
      },
      {
        label: 'Evorto fees',
        notes:
          summary.applicationFees.returned > 0
            ? [
                `${format(summary.applicationFees.returned)} returned with refunds`,
              ]
            : [],
        value: deduction(evortoFees),
      },
      {
        label: 'Refunds',
        notes:
          summary.pendingRefunds.count > 0 && !noRefundYet
            ? [pendingRefundText]
            : [],
        value: noRefundYet
          ? pendingRefundText
          : deduction(summary.refunds.amount),
      },
      {
        label: provisional
          ? 'Net before receipts (provisional)'
          : 'Net before receipts',
        notes: provisional
          ? ['Pending fees and refunds will still lower it.']
          : [],
        value:
          summary.netAmount < 0
            ? deduction(-summary.netAmount)
            : format(summary.netAmount),
      },
    ];

    const receipt = (
      label: string,
      total: FinanceEventMoneySummary['receipts']['submitted'],
    ): MoneyRow => ({
      label,
      notes: [plural(total.count, 'receipt')],
      value: format(total.amount),
    });
    const receipts: MoneyRow[] = [
      receipt('Awaiting review', summary.receipts.submitted),
      receipt('Approved, not reimbursed yet', summary.receipts.approved),
      receipt('Reimbursed', summary.receipts.reimbursed),
    ];

    const empty =
      summary.collected.count === 0 &&
      summary.pendingPayments.count === 0 &&
      summary.refunds.count === 0 &&
      summary.pendingRefunds.count === 0 &&
      summary.receipts.submitted.count === 0 &&
      summary.receipts.approved.count === 0 &&
      summary.receipts.reimbursed.count === 0;

    return { empty, payments, receipts };
  }
}
