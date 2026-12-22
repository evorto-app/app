import {
  RpcBadRequestError,
  RpcForbiddenError,
} from '@shared/errors/rpc-errors';
import { eq } from 'drizzle-orm';
import { Effect } from 'effect';

import { Database, type DatabaseClient } from '../../../../../db';
import {
  eventRegistrationOptionDiscounts,
  users,
} from '../../../../../db/schema';
import {
  includesPermission,
  type Permission,
} from '../../../../../shared/permissions/permissions';
import { RpcAccess } from '../shared/rpc-access.service';
import { EventRegistrationInternalError } from './events.errors';

// Take this lock after eligibility checks and before the final time check.
// FOR SHARE keeps a concurrent profile edit from changing the recipient until commit.
export const lockOrganizerNotificationEmail = Effect.fn(
  'Events.lockOrganizerNotificationEmail',
)(function* (tx: Pick<DatabaseClient, 'select'>, userId: string) {
  const [recipient] = yield* tx
    .select({
      communicationEmail: users.communicationEmail,
      email: users.email,
    })
    .from(users)
    .where(eq(users.id, userId))
    .for('share');
  if (!recipient) {
    return yield* Effect.fail(
      new EventRegistrationInternalError({
        message: 'The organizer could not be verified. Nothing was changed.',
      }),
    );
  }
  return recipient.communicationEmail.trim() || recipient.email;
});

const organizerManagementPermissions = [
  'events:organizeAll',
  'users:viewAll',
  'organizers:modify',
] as const satisfies readonly Permission[];

export const missingOrganizerPermission = (
  permissions: readonly Permission[],
) =>
  organizerManagementPermissions.find(
    (grant) => !includesPermission(grant, permissions),
  );

export const requireOrganizerManagement = Effect.fn(
  'Events.requireOrganizerManagement',
)(function* (targetUserId?: string) {
  yield* RpcAccess.ensureAuthenticated();
  const context = yield* RpcAccess.current();
  const permission = missingOrganizerPermission(context.permissions);
  if (permission) {
    return yield* Effect.fail(
      new RpcForbiddenError({
        message: 'You do not have permission to modify organizers.',
        permission,
      }),
    );
  }
  const user = yield* RpcAccess.requireUser();
  if (targetUserId === user.id) {
    return yield* Effect.fail(
      new RpcForbiddenError({
        message: 'Use the event page to manage your own sign-up.',
      }),
    );
  }
  return { tenant: context.tenant, user };
});

export const registrationOptionPriceError = (option: {
  readonly isPaid: boolean;
  readonly price: number;
}): null | RpcBadRequestError => {
  if (option.isPaid && option.price <= 0) {
    return new RpcBadRequestError({
      message: 'Paid event registration options require a positive price',
      reason: 'paidEventRegistrationOptionRequiresPositivePrice',
    });
  }
  if (!option.isPaid && option.price !== 0) {
    return new RpcBadRequestError({
      message: 'Free event registration options require a zero price',
      reason: 'freeEventRegistrationOptionRequiresZeroPrice',
    });
  }
  return null;
};

export const databaseEffect = <A>(
  operation: (database: DatabaseClient) => Effect.Effect<A, unknown, never>,
): Effect.Effect<A, never, Database> =>
  Database.use((database) => operation(database).pipe(Effect.orDie));

export const getEsnCardDiscountedPriceByOptionId = (
  discounts: readonly {
    discountedPrice: number;
    discountType: string;
    registrationOptionId: string;
  }[],
) => {
  const map = new Map<string, number>();
  for (const discount of discounts) {
    if (discount.discountType !== 'esnCard') {
      continue;
    }

    const current = map.get(discount.registrationOptionId);
    if (current === undefined || discount.discountedPrice < current) {
      map.set(discount.registrationOptionId, discount.discountedPrice);
    }
  }

  return map;
};

export const isEsnCardEnabled = (providers: unknown) => {
  if (!providers || typeof providers !== 'object') {
    return false;
  }

  const esnCard = (
    providers as {
      esnCard?: {
        status?: unknown;
      };
    }
  ).esnCard;

  return esnCard?.status === 'enabled';
};

export const canEditEvent = ({
  creatorId,
  permissions,
  userId,
}: {
  creatorId: string;
  permissions: readonly Permission[];
  userId: string;
}) => creatorId === userId || includesPermission('events:editAll', permissions);

export type EventRegistrationOptionDiscountInsert =
  typeof eventRegistrationOptionDiscounts.$inferInsert;
