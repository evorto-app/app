import { RpcForbiddenError } from '@shared/errors/rpc-errors';
import { and, desc, eq, inArray, lt, ne, sum } from 'drizzle-orm';
import { Clock, Effect } from 'effect';

import type { AppRpcHandlers } from '../shared/handler-types';

import {
  eventInstances,
  eventRegistrationOptions,
  financeReceipts,
} from '../../../../../db/schema';
import { RpcAccess } from '../shared/rpc-access.service';
import {
  buildEventBudget,
  estimateExpectedCosts,
  type EventBudgetHistoryRun,
} from './event-budget';
import {
  loadEventMoneyAccess,
  loadEventMoneyRows,
  loadTenantEvent,
} from './event-money-data';
import { parseSqlInteger, summarizeEventMoney } from './event-money-summary';
import { databaseEffect } from './finance.shared';

/** How many completed earlier runs of the same template the estimate uses. */
const BUDGET_HISTORY_RUNS = 3;

const loadHistoryRuns = Effect.fn('Finance.loadBudgetHistoryRuns')(function* ({
  eventId,
  templateId,
  tenantId,
}: {
  eventId: string;
  templateId: string;
  tenantId: string;
}) {
  const now = new Date(yield* Clock.currentTimeMillis);
  const runs = yield* databaseEffect((database) =>
    database
      .select({ id: eventInstances.id })
      .from(eventInstances)
      .where(
        and(
          eq(eventInstances.tenantId, tenantId),
          eq(eventInstances.templateId, templateId),
          ne(eventInstances.id, eventId),
          eq(eventInstances.status, 'APPROVED'),
          lt(eventInstances.end, now),
        ),
      )
      .orderBy(desc(eventInstances.end), desc(eventInstances.id))
      .limit(BUDGET_HISTORY_RUNS),
  );
  if (runs.length === 0) return [];
  const runIds = runs.map((run) => run.id);

  const costRows = yield* databaseEffect((database) =>
    database
      .select({
        eventId: financeReceipts.eventId,
        total: sum(financeReceipts.totalAmount),
      })
      .from(financeReceipts)
      .where(
        and(
          eq(financeReceipts.tenantId, tenantId),
          inArray(financeReceipts.eventId, runIds),
          // Rejected receipts never cost anything.
          inArray(financeReceipts.status, [
            'approved',
            'refunded',
            'submitted',
          ]),
        ),
      )
      .groupBy(financeReceipts.eventId),
  );
  const headcountRows = yield* databaseEffect((database) =>
    database
      .select({
        eventId: eventRegistrationOptions.eventId,
        total: sum(eventRegistrationOptions.confirmedSpots),
      })
      .from(eventRegistrationOptions)
      .where(inArray(eventRegistrationOptions.eventId, runIds))
      .groupBy(eventRegistrationOptions.eventId),
  );
  const costByEvent = new Map(
    costRows.map((row) => [row.eventId, parseSqlInteger(row.total)]),
  );
  const headcountByEvent = new Map(
    headcountRows.map((row) => [row.eventId, parseSqlInteger(row.total)]),
  );

  return runIds.map((id): EventBudgetHistoryRun => ({
    cost: costByEvent.get(id) ?? 0,
    headcount: headcountByEvent.get(id) ?? 0,
  }));
});

export const financeEventsHandlers = {
  'finance.events.budget': ({ eventId }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensureAuthenticated();
      const { tenant } = yield* RpcAccess.current();
      const event = yield* loadTenantEvent({
        eventId,
        message:
          'This event could not be found, so its budget cannot be shown. Go back to the event list and open the event again.',
        tenantId: tenant.id,
      });
      const access = yield* loadEventMoneyAccess({ eventId });
      if (!access.canViewBudget) {
        return yield* Effect.fail(
          new RpcForbiddenError({
            message: 'Only the organizers of this event can see its budget.',
            permission: 'events:organizeAll',
          }),
        );
      }

      const options = yield* databaseEffect((database) =>
        database
          .select({
            organizingRegistration:
              eventRegistrationOptions.organizingRegistration,
            price: eventRegistrationOptions.price,
            spots: eventRegistrationOptions.spots,
          })
          .from(eventRegistrationOptions)
          .where(eq(eventRegistrationOptions.eventId, eventId)),
      );
      let capacity = 0;
      let expectedIncome = 0;
      for (const option of options) {
        capacity += option.spots;
        if (!option.organizingRegistration) {
          expectedIncome += option.price * option.spots;
        }
      }

      const runs = yield* loadHistoryRuns({
        eventId,
        templateId: event.templateId,
        tenantId: tenant.id,
      });
      const { receiptTotals, transactionRows } = yield* loadEventMoneyRows({
        eventId,
        tenantId: tenant.id,
      });

      return buildEventBudget({
        expectedCosts: estimateExpectedCosts({ capacity, runs }),
        expectedIncome,
        summary: summarizeEventMoney({
          currency: tenant.currency,
          receiptTotals,
          transactionRows,
        }),
      });
    }),
} satisfies Partial<AppRpcHandlers>;
