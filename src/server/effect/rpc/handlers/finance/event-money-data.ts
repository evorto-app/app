import { FinanceResourceNotFoundError } from '@shared/rpc-contracts/app-rpcs/finance.errors';
import { and, count, eq, not, sum } from 'drizzle-orm';
import { Effect } from 'effect';

import {
  eventInstances,
  financeReceipts,
  transactions,
} from '../../../../../db/schema';
import {
  eventMoneyAccess,
  hasConfirmedOrganizerRegistration,
} from '../events/events-query.handlers';
import { RpcAccess } from '../shared/rpc-access.service';
import { databaseEffect } from './finance.shared';

// One definition of "the tenant's transactions the finance views show", so the
// list, the event summary and the event budget always read the same rows.
export const visibleTransactionsFilter = (tenantId: string) =>
  and(
    eq(transactions.tenantId, tenantId),
    not(eq(transactions.status, 'cancelled')),
  );

/** The event, or a not-found error for events of other tenants and unknown ids. */
export const loadTenantEvent = Effect.fn('Finance.loadTenantEvent')(function* ({
  eventId,
  message,
  tenantId,
}: {
  eventId: string;
  message: string;
  tenantId: string;
}) {
  const events = yield* databaseEffect((database) =>
    database
      .select({ id: eventInstances.id, templateId: eventInstances.templateId })
      .from(eventInstances)
      .where(
        and(
          eq(eventInstances.id, eventId),
          eq(eventInstances.tenantId, tenantId),
        ),
      )
      .limit(1),
  );
  const [event] = events;
  if (!event) {
    return yield* Effect.fail(
      new FinanceResourceNotFoundError({
        id: eventId,
        message,
        resource: 'event',
      }),
    );
  }
  return event;
});

/** The money views the current viewer may open for the event. */
export const loadEventMoneyAccess = Effect.fn('Finance.loadEventMoneyAccess')(
  function* ({ eventId }: { eventId: string }) {
    const { permissions, tenant } = yield* RpcAccess.current();
    const user = yield* RpcAccess.requireUser();
    const confirmedOrganizerRegistration =
      yield* hasConfirmedOrganizerRegistration({
        eventId,
        tenantId: tenant.id,
        userId: user.id,
      });

    return eventMoneyAccess({ confirmedOrganizerRegistration, permissions });
  },
);

/** The rows `summarizeEventMoney` works on, shared by the summary and the budget. */
export const loadEventMoneyRows = Effect.fn('Finance.loadEventMoneyRows')(
  function* ({ eventId, tenantId }: { eventId: string; tenantId: string }) {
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
            visibleTransactionsFilter(tenantId),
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
            eq(financeReceipts.tenantId, tenantId),
            eq(financeReceipts.eventId, eventId),
          ),
        )
        .groupBy(financeReceipts.status),
    );

    return { receiptTotals, transactionRows };
  },
);
