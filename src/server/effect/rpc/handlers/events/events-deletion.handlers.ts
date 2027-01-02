import { RpcForbiddenError } from '@shared/errors/rpc-errors';
import { includesPermission } from '@shared/permissions/permissions';
import {
  EventConflictError,
  EventNotFoundError,
} from '@shared/rpc-contracts/app-rpcs/events.errors';
import { and, eq } from 'drizzle-orm';
import { Effect } from 'effect';

import type { AppRpcHandlers } from '../shared/handler-types';

import { Database } from '../../../../../db';
import {
  eventAddons,
  eventInstances,
  eventRegistrationOptions,
  eventRegistrations,
  financeReceipts,
  financeReceiptUploads,
  transactions,
} from '../../../../../db/schema';
import { RpcAccess } from '../shared/rpc-access.service';

const eventInUseError = (reason: string) =>
  new EventConflictError({
    message: `This event can't be deleted because ${reason}`,
  });

export const eventDeletionHandlers = {
  'events.delete': ({ eventId }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensureAuthenticated();
      const { tenant } = yield* RpcAccess.current();
      const user = yield* RpcAccess.requireUser();

      yield* Database.use((database) =>
        database
          .transaction((transaction) =>
            Effect.gen(function* () {
              // Sign-up locks the tenant and then this event row, so locking
              // only the event cannot invert that order. A sign-up that is
              // still in flight holds the event lock and makes this wait, and
              // one that starts later waits for this transaction and then
              // finds no event.
              const lockedEvents = yield* transaction
                .select({
                  creatorId: eventInstances.creatorId,
                  id: eventInstances.id,
                  status: eventInstances.status,
                })
                .from(eventInstances)
                .where(
                  and(
                    eq(eventInstances.id, eventId),
                    eq(eventInstances.tenantId, tenant.id),
                  ),
                )
                .for('update');
              const event = lockedEvents[0];
              if (!event) {
                return yield* Effect.fail(
                  new EventNotFoundError({
                    id: eventId,
                    message: 'Event not found',
                  }),
                );
              }

              // Decide permission on the locked row, before any in-use check,
              // so a caller without permission learns nothing about the event.
              const mayDelete =
                includesPermission('events:editAll', user.permissions) ||
                (event.creatorId === user.id && event.status === 'DRAFT');
              if (!mayDelete) {
                return yield* Effect.fail(
                  new RpcForbiddenError({
                    message: 'You do not have permission to delete this event.',
                  }),
                );
              }

              // Each guard is its own statement, issued after the event lock,
              // so READ COMMITTED sees everything committed while we waited.
              const registrations = yield* transaction
                .select({ id: eventRegistrations.id })
                .from(eventRegistrations)
                .where(eq(eventRegistrations.eventId, eventId))
                .limit(1);
              if (registrations.length > 0) {
                return yield* Effect.fail(
                  eventInUseError(
                    'people have signed up for it. Cancelled sign-ups count too.',
                  ),
                );
              }
              const payments = yield* transaction
                .select({ id: transactions.id })
                .from(transactions)
                .where(eq(transactions.eventId, eventId))
                .limit(1);
              if (payments.length > 0) {
                return yield* Effect.fail(
                  eventInUseError('payments are recorded for it.'),
                );
              }
              // A receipt always has an upload row, so check receipts first
              // to report the more specific reason.
              const receipts = yield* transaction
                .select({ id: financeReceipts.id })
                .from(financeReceipts)
                .where(eq(financeReceipts.eventId, eventId))
                .limit(1);
              if (receipts.length > 0) {
                return yield* Effect.fail(
                  eventInUseError('receipts were submitted for it.'),
                );
              }
              const receiptUploads = yield* transaction
                .select({ status: financeReceiptUploads.status })
                .from(financeReceiptUploads)
                .where(eq(financeReceiptUploads.eventId, eventId))
                .limit(1);
              const upload = receiptUploads[0];
              if (upload) {
                // Rejected and abandoned uploads stay until the scheduled
                // cleanup removes them; their foreign key still blocks.
                const uploading =
                  upload.status === 'pending' || upload.status === 'finalizing';
                return yield* Effect.fail(
                  new EventConflictError({
                    message: uploading
                      ? "This event can't be deleted because a receipt is still being uploaded for it. Try again later."
                      : "This event can't be deleted yet because an unused receipt upload is still stored for it. It is removed automatically; try again later.",
                  }),
                );
              }

              // Options, questions, discounts and add-on mappings go with
              // these rows (cascading foreign keys).
              yield* transaction
                .delete(eventRegistrationOptions)
                .where(eq(eventRegistrationOptions.eventId, eventId));
              yield* transaction
                .delete(eventAddons)
                .where(eq(eventAddons.eventId, eventId));
              const deletedEvents = yield* transaction
                .delete(eventInstances)
                .where(
                  and(
                    eq(eventInstances.id, eventId),
                    eq(eventInstances.tenantId, tenant.id),
                  ),
                )
                .returning({ id: eventInstances.id });
              if (deletedEvents.length === 0) {
                return yield* Effect.die(
                  new Error(
                    `Locked event ${eventId} was not deleted for tenant ${tenant.id}`,
                  ),
                );
              }
            }),
          )
          .pipe(
            Effect.catch((error) =>
              error instanceof EventConflictError ||
              error instanceof EventNotFoundError ||
              error instanceof RpcForbiddenError
                ? Effect.fail(error)
                : Effect.die(error),
            ),
          ),
      );

      yield* Effect.logInfo('Event deleted').pipe(
        Effect.annotateLogs({
          actorUserId: user.id,
          eventId,
          tenantId: tenant.id,
        }),
      );
    }),
} satisfies Partial<AppRpcHandlers>;
