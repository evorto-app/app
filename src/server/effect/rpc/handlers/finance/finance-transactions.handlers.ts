import { RpcForbiddenError } from '@shared/errors/rpc-errors';
import { count, desc } from 'drizzle-orm';
import { Effect } from 'effect';

import type { AppRpcHandlers } from '../shared/handler-types';

import { transactions } from '../../../../../db/schema';
import { RpcAccess } from '../shared/rpc-access.service';
import {
  loadEventMoneyAccess,
  loadEventMoneyRows,
  loadTenantEvent,
  visibleTransactionsFilter,
} from './event-money-data';
import { summarizeEventMoney } from './event-money-summary';
import {
  databaseEffect,
  normalizeFinanceTransactionRecord,
} from './finance.shared';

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
      yield* loadTenantEvent({
        eventId,
        message:
          'This event could not be found, so its money summary cannot be shown. Go back to the event list and open the event again.',
        tenantId: tenant.id,
      });
      const access = yield* loadEventMoneyAccess({ eventId });
      if (!access.canViewFinanceSummary) {
        return yield* Effect.fail(
          new RpcForbiddenError({
            message:
              'You can only see the money summary of events you organize or that you may review receipts for.',
            permission: 'events:organizeAll',
          }),
        );
      }

      const { receiptTotals, transactionRows } = yield* loadEventMoneyRows({
        eventId,
        tenantId: tenant.id,
      });

      return summarizeEventMoney({
        currency: tenant.currency,
        receiptTotals,
        transactionRows,
      });
    }),
} satisfies Partial<AppRpcHandlers>;
