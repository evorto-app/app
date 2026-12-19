import { FinanceResourceNotFoundError } from '@shared/rpc-contracts/app-rpcs/finance.errors';
import { and, count, desc, eq, not, sum } from 'drizzle-orm';
import { Effect } from 'effect';

import type { AppRpcHandlers } from '../shared/handler-types';

import {
  eventInstances,
  financeReceipts,
  transactions,
} from '../../../../../db/schema';
import { RpcAccess } from '../shared/rpc-access.service';
import { summarizeEventMoney } from './event-money-summary';
import {
  databaseEffect,
  normalizeFinanceTransactionRecord,
} from './finance.shared';

// One definition of "the tenant's transactions the finance views show", so the
// list and the event summary always read the same rows.
const visibleTransactionsFilter = (tenantId: string) =>
  and(
    eq(transactions.tenantId, tenantId),
    not(eq(transactions.status, 'cancelled')),
  );

export const financeTransactionsHandlers = {
  'finance.transactions.findMany': ({ limit, offset }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensurePermission('finance:viewTransactions');
      const { tenant } = yield* RpcAccess.current();
      const transactionCountResult = yield* databaseEffect((database) =>
        database
          .select({
            count: count(),
          })
          .from(transactions)
          .where(visibleTransactionsFilter(tenant.id)),
      );
      const total = transactionCountResult[0]?.count ?? 0;

      const transactionRows = yield* databaseEffect((database) =>
        database
          .select({
            amount: transactions.amount,
            appFee: transactions.appFee,
            comment: transactions.comment,
            createdAt: transactions.createdAt,
            currency: transactions.currency,
            id: transactions.id,
            method: transactions.method,
            status: transactions.status,
            stripeFee: transactions.stripeFee,
          })
          .from(transactions)
          .where(visibleTransactionsFilter(tenant.id))
          .limit(limit)
          .offset(offset)
          .orderBy(desc(transactions.createdAt)),
      );

      return {
        data: transactionRows.map((transaction) =>
          normalizeFinanceTransactionRecord(transaction),
        ),
        total,
      };
    }),
  'finance.transactions.summaryByEvent': ({ eventId }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensurePermission('finance:viewTransactions');
      const { tenant } = yield* RpcAccess.current();
      const events = yield* databaseEffect((database) =>
        database
          .select({ id: eventInstances.id })
          .from(eventInstances)
          .where(
            and(
              eq(eventInstances.id, eventId),
              eq(eventInstances.tenantId, tenant.id),
            ),
          )
          .limit(1),
      );
      if (events.length === 0) {
        return yield* Effect.fail(
          new FinanceResourceNotFoundError({
            id: eventId,
            message:
              'This event could not be found, so its money summary cannot be shown. Go back to the event list and open the event again.',
            resource: 'event',
          }),
        );
      }

      const transactionRows = yield* databaseEffect((database) =>
        database
          .select({
            amount: transactions.amount,
            appFee: transactions.appFee,
            id: transactions.id,
            method: transactions.method,
            sourceTransactionId: transactions.sourceTransactionId,
            status: transactions.status,
            stripeFee: transactions.stripeFee,
            stripeRefundApplicationFee: transactions.stripeRefundApplicationFee,
            type: transactions.type,
          })
          .from(transactions)
          .where(
            and(
              visibleTransactionsFilter(tenant.id),
              eq(transactions.eventId, eventId),
            ),
          ),
      );
      const receiptTotals = yield* databaseEffect((database) =>
        database
          .select({
            count: count(),
            status: financeReceipts.status,
            total: sum(financeReceipts.totalAmount),
          })
          .from(financeReceipts)
          .where(
            and(
              eq(financeReceipts.tenantId, tenant.id),
              eq(financeReceipts.eventId, eventId),
            ),
          )
          .groupBy(financeReceipts.status),
      );

      return summarizeEventMoney({
        currency: tenant.currency,
        receiptTotals,
        transactionRows,
      });
    }),
} satisfies Partial<AppRpcHandlers>;
