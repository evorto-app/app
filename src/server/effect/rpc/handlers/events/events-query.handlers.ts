import type {
  EventsEventListFillLevel,
  EventsEventListOrganizerSlots,
  EventsEventListParticipantSignUp,
  EventsEventListUserSignUpState,
} from '@shared/rpc-contracts/app-rpcs/events.rpcs';

import { RpcForbiddenError } from '@shared/errors/rpc-errors';
import { registrationOptionMatchesRoles } from '@shared/event-discovery';
import {
  includesPermission,
  type Permission,
} from '@shared/permissions/permissions';
import { MAX_EVENT_ADDON_TYPES } from '@shared/registration-quantity-limits';
import { MAX_REGISTRATION_QUESTIONS } from '@shared/registration-question-limits';
import {
  EventConflictError,
  EventNotFoundError,
  EventRegistrationNotFoundError,
} from '@shared/rpc-contracts/app-rpcs/events.errors';
import { resolveTenantDiscountProviders } from '@shared/tenant-config';
import {
  and,
  arrayOverlaps,
  asc,
  desc,
  eq,
  exists,
  gt,
  inArray,
  lte,
  ne,
  not,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { Effect, Option } from 'effect';
import { groupBy } from 'effect/Array';
import { DateTime } from 'luxon';

import type { DatabaseClient } from '../../../../../db';
import type { RpcRequestContextShape } from '../../../../../shared/rpc-contracts/app-rpcs';
import type { AppRpcHandlers } from '../shared/handler-types';

import {
  addonToEventRegistrationOptions,
  eventAddons,
  eventInstances,
  eventRegistrationOptionDiscounts,
  eventRegistrationOptions,
  eventRegistrationQuestions,
  eventRegistrations,
  rolesToTenantUsers,
  tenantStripeTaxRates,
  transactions,
  users,
  usersToTenants,
} from '../../../../../db/schema';
import { getServerNow } from '../../../../clock';
import { serverClockConfig } from '../../../../config/server-config';
import { resolveRegistrationDiscount } from '../../../../discounts/registration-discount';
import { verifiedDiscountCardCoversEvent } from '../../../../discounts/verified-discount-card';
import { readRegistrationPriceSnapshot } from '../../../../registrations/registration-price-snapshot';
import { tenantOutboundUrl } from '../../../../tenant-outbound-url';
import { RpcAccess } from '../shared/rpc-access.service';
import { userSearchFilter } from '../users.handlers';
import { loadEventGraphDetail } from './event-graph.loader';
import {
  canEditEvent,
  databaseEffect,
  getEsnCardDiscountedPriceByOptionId,
  isEsnCardEnabled,
  missingOrganizerPermission,
  requireOrganizerManagement,
} from './events.shared';

export const eventOrganizeCapabilities = ({
  confirmedOrganizerRegistration,
  permissions,
}: {
  confirmedOrganizerRegistration: boolean;
  permissions: readonly Permission[];
}) => {
  const canManageRegistrations =
    includesPermission('events:organizeAll', permissions) ||
    confirmedOrganizerRegistration;

  return {
    canApproveRegistrations: canManageRegistrations,
    canCancelRegistrations:
      canManageRegistrations &&
      includesPermission('events:cancelRegistrations', permissions),
    canCheckInManually:
      canManageRegistrations &&
      includesPermission('events:checkInManually', permissions),
    canManageOrganizers: missingOrganizerPermission(permissions) === undefined,
    canViewOverview:
      canManageRegistrations ||
      includesPermission('finance:manageReceipts', permissions),
  };
};

export const organizeOverviewAccessAllowed = (input: {
  confirmedOrganizerRegistration: boolean;
  permissions: readonly Permission[];
}): boolean => eventOrganizeCapabilities(input).canViewOverview;

const canOrganizeEvent = Effect.fn('Events.canOrganizeEvent')(function* ({
  eventId,
  permissions,
  tenantId,
  userId,
}: {
  eventId: string;
  permissions: readonly Permission[];
  tenantId: string;
  userId: string;
}) {
  if (
    organizeOverviewAccessAllowed({
      confirmedOrganizerRegistration: false,
      permissions,
    })
  ) {
    return true;
  }

  const registrations = yield* databaseEffect((database) =>
    database
      .select({
        id: eventRegistrations.id,
      })
      .from(eventRegistrations)
      .innerJoin(
        eventRegistrationOptions,
        eq(
          eventRegistrations.registrationOptionId,
          eventRegistrationOptions.id,
        ),
      )
      .where(
        and(
          eq(eventRegistrations.tenantId, tenantId),
          eq(eventRegistrations.eventId, eventId),
          eq(eventRegistrations.userId, userId),
          eq(eventRegistrations.status, 'CONFIRMED'),
          eq(eventRegistrationOptions.organizingRegistration, true),
        ),
      )
      .limit(1),
  );

  return organizeOverviewAccessAllowed({
    confirmedOrganizerRegistration: registrations.length > 0,
    permissions,
  });
});

export { canOrganizeEvent };

export const organizerRegistrationApprovalState = ({
  registrationMode,
  registrationStatus,
  transactions,
}: {
  registrationMode: 'application' | 'fcfs';
  registrationStatus: 'CANCELLED' | 'CONFIRMED' | 'PENDING' | 'WAITLIST';
  transactions: readonly {
    status: string;
    stripeCheckoutSessionId: null | string;
    type: string;
  }[];
}) => {
  const pendingRegistrationPayment = transactions.find(
    (transaction) =>
      transaction.type === 'registration' && transaction.status === 'pending',
  );
  const paymentSetupRequired =
    pendingRegistrationPayment?.stripeCheckoutSessionId === null;

  return {
    manualApprovalAvailable:
      registrationStatus === 'PENDING' &&
      registrationMode === 'application' &&
      !pendingRegistrationPayment,
    paymentPending: pendingRegistrationPayment !== undefined,
    paymentSetupRequired,
  };
};

const canInspectTenantEvents = (permissions: readonly Permission[]): boolean =>
  includesPermission('globalAdmin:manageTenants', permissions);

export const eventDiscoveryWindow = (from: Date) =>
  gt(eventInstances.end, from);

export const eventListOrder = () => [
  asc(eventInstances.start),
  asc(eventInstances.id),
];

export const eventListUserSignUpState = ({
  hasPendingRegistrationTransaction,
  organizingRegistration,
  registrationId,
  registrationMode,
  registrationStatus,
}: {
  hasPendingRegistrationTransaction: boolean;
  organizingRegistration: boolean;
  registrationId: string;
  registrationMode: 'application' | 'fcfs';
  registrationStatus: 'CANCELLED' | 'CONFIRMED' | 'PENDING' | 'WAITLIST';
}): EventsEventListUserSignUpState => {
  switch (registrationStatus) {
    case 'CONFIRMED': {
      return organizingRegistration ? 'organizerConfirmed' : 'confirmed';
    }
    case 'WAITLIST': {
      return 'waitlisted';
    }
    case 'PENDING': {
      if (hasPendingRegistrationTransaction) {
        return 'paymentRequired';
      }
      if (registrationMode === 'application') {
        return 'approvalPending';
      }
      throw new Error(
        `Active registration ${registrationId} is pending in first-come-first-served mode without a pending registration payment`,
      );
    }
    case 'CANCELLED': {
      throw new Error(
        `Cancelled registration ${registrationId} reached the active event-list state mapper`,
      );
    }
  }
};

export const eventRegistrationOptionRoleEligibilityFilter = ({
  allowUnrestricted,
  roleIds,
}: {
  allowUnrestricted: boolean;
  roleIds: readonly string[];
}) =>
  or(
    ...(allowUnrestricted
      ? [sql`cardinality(${eventRegistrationOptions.roleIds}) = 0`]
      : []),
    ...(roleIds.length > 0
      ? [
          arrayOverlaps(
            eventRegistrationOptions.roleIds,
            sql`${sql.param([...roleIds])}::varchar[]`,
          ),
        ]
      : []),
  ) ?? sql<boolean>`false`;

const eventLinkPreview = Effect.fn('eventLinkPreview')(function* (
  tenant: RpcRequestContextShape['tenant'],
  eventId: string,
) {
  const url = yield* tenantOutboundUrl(
    tenant,
    `/events/${encodeURIComponent(eventId)}`,
  );
  const { logoUrl } = tenant;
  const imageUrl = logoUrl
    ? URL.canParse(logoUrl)
      ? logoUrl
      : yield* tenantOutboundUrl(tenant, logoUrl)
    : null;
  return { imageUrl, url };
}, Effect.orDie);

export const eventReviewMetadata = <Reviewer>({
  canEdit,
  canReview,
  canSeeDrafts,
  reviewer,
  statusComment,
}: {
  canEdit: boolean;
  canReview: boolean;
  canSeeDrafts: boolean;
  reviewer: null | Reviewer;
  statusComment: null | string;
}): {
  reviewer: null | Reviewer;
  statusComment: null | string;
} =>
  canEdit || canReview || canSeeDrafts
    ? { reviewer, statusComment }
    : { reviewer: null, statusComment: null };

export const eventRegistrationOptionsBypassEligibility = ({
  canEdit,
  canInspectAllTenantEvents,
  canReview,
  canSeeDrafts,
  status,
}: {
  canEdit: boolean;
  canInspectAllTenantEvents: boolean;
  canReview: boolean;
  canSeeDrafts: boolean;
  status: 'APPROVED' | 'DRAFT' | 'PENDING_REVIEW';
}): boolean =>
  canInspectAllTenantEvents ||
  (status !== 'APPROVED' && (canEdit || canReview || canSeeDrafts));

export type EventListSignUpOption = Pick<
  typeof eventRegistrationOptions.$inferSelect,
  | 'closeRegistrationTime'
  | 'confirmedSpots'
  | 'id'
  | 'openRegistrationTime'
  | 'organizingRegistration'
  | 'price'
  | 'registrationMode'
  | 'reservedSpots'
  | 'roleIds'
  | 'spots'
>;

/**
 * Whether the viewer may see one registration option; mirrors the
 * `events.findOne` rule (bypass for inspectors/editors, else role eligibility).
 */
export const eventListOptionVisible = ({
  allowUnrestricted,
  bypass,
  roleIds,
  viewerRoleIds,
}: {
  allowUnrestricted: boolean;
  bypass: boolean;
  roleIds: readonly string[];
  viewerRoleIds: ReadonlySet<string>;
}): boolean =>
  bypass ||
  (allowUnrestricted && roleIds.length === 0) ||
  roleIds.some((roleId) => viewerRoleIds.has(roleId));

const fillLevel = (
  capacity: number,
  spotsLeft: number,
): EventsEventListFillLevel => {
  if (spotsLeft === 0) return 'full';
  const quota = (capacity - spotsLeft) / capacity;
  if (quota < 0.5) return 'many';
  return quota < 0.8 ? 'some' : 'few';
};

const participantWindows = (
  options: readonly EventListSignUpOption[],
  showCounts: boolean,
) => {
  const changes = new Map<
    number,
    { active: number; capacity: number; spotsLeft: number }
  >();
  for (const option of options) {
    const remaining = Math.max(
      0,
      option.spots - option.confirmedSpots - option.reservedSpots,
    );
    const change = (at: number, direction: number) => {
      const delta = changes.get(at) ?? { active: 0, capacity: 0, spotsLeft: 0 };
      delta.active += direction;
      delta.capacity += direction * option.spots;
      delta.spotsLeft += direction * remaining;
      changes.set(at, delta);
    };
    change(option.openRegistrationTime.getTime(), 1);
    change(option.closeRegistrationTime.getTime() + 1, -1);
  }
  const windows: EventsEventListParticipantSignUp['windows'][number][] = [];
  let active = 0;
  let capacity = 0;
  let spotsLeft = 0;
  let start = 0;
  for (const [at, delta] of [...changes].toSorted(
    ([left], [right]) => left - right,
  )) {
    if (active > 0) {
      windows.push({
        closesAt: new Date(at - 1).toISOString(),
        exactSpots: showCounts ? { capacity, spotsLeft } : null,
        fillLevel: fillLevel(capacity, spotsLeft),
        opensAt: new Date(start).toISOString(),
      });
    }
    active += delta.active;
    capacity += delta.capacity;
    spotsLeft += delta.spotsLeft;
    start = at;
  }
  return windows;
};

export const eventListSignUpSummary = (
  now: Date,
  options: readonly EventListSignUpOption[],
  priceForOption = (option: EventListSignUpOption) => option.price,
): {
  organizerSlots: EventsEventListOrganizerSlots | null;
  participantSignUp: EventsEventListParticipantSignUp | null;
} => {
  const organizerOptions = options.filter(
    (option) => option.organizingRegistration,
  );
  const participantOptions = options.filter(
    (option) => !option.organizingRegistration,
  );
  const sum = (values: readonly number[]) =>
    values.reduce((total, value) => total + value, 0);
  const taken = (option: EventListSignUpOption) =>
    option.confirmedSpots + option.reservedSpots;
  const prices = participantOptions.map((option) => priceForOption(option));

  return {
    organizerSlots:
      organizerOptions.length === 0
        ? null
        : {
            capacity: sum(organizerOptions.map((option) => option.spots)),
            filled: sum(
              organizerOptions.map((option) =>
                Math.min(option.spots, taken(option)),
              ),
            ),
          },
    participantSignUp:
      participantOptions.length === 0
        ? null
        : {
            highestPrice: Math.max(...prices),
            lowestPrice: Math.min(...prices),
            snapshotAt: now.toISOString(),
            windows: participantWindows(
              participantOptions,
              organizerOptions.length > 0,
            ),
          },
  };
};

// A broken clock configuration is a deployment defect: fail loudly.
const eventListNow = serverClockConfig.pipe(
  Effect.map(({ E2E_NOW_ISO }) =>
    getServerNow(Option.getOrUndefined(E2E_NOW_ISO)).toJSDate(),
  ),
  Effect.orDie,
);

const eventListPageSizeBucket = (limit: number): string => {
  if (limit === 0) return 'zero';
  if (limit <= 10) return '1-10';
  if (limit <= 25) return '11-25';
  if (limit <= 50) return '26-50';
  if (limit <= 100) return '51-100';
  return 'over-100';
};

const eventListPaginationAttributes = (input: {
  limit: number;
  offset: number;
}) => ({
  'evorto.events.initial_page': input.offset === 0,
  'evorto.events.page_size_bucket': eventListPageSizeBucket(input.limit),
});

export const groupEventsByTenantDay = <EventRecord extends { start: string }>(
  events: readonly EventRecord[],
  timezone: string,
): { day: string; events: EventRecord[] }[] => {
  const groupedEvents = new Map<
    string,
    { day: string; events: EventRecord[] }
  >();

  for (const event of events) {
    const tenantStart = DateTime.fromISO(event.start, { zone: timezone });
    const dayKey = tenantStart.toISODate();
    if (!tenantStart.isValid || dayKey === null) {
      throw new Error(`Invalid event start instant: ${event.start}`);
    }

    const currentGroup = groupedEvents.get(dayKey);
    if (currentGroup) {
      currentGroup.events.push(event);
      continue;
    }

    groupedEvents.set(dayKey, {
      day: tenantStart.startOf('day').toJSDate().toISOString(),
      events: [event],
    });
  }

  return [...groupedEvents.values()];
};

const directOrganizerChoice = (database: DatabaseClient) =>
  and(
    eq(eventRegistrationOptions.organizingRegistration, true),
    eq(eventRegistrationOptions.isPaid, false),
    notExists(
      database
        .select({ id: eventRegistrationQuestions.id })
        .from(eventRegistrationQuestions)
        .where(
          eq(
            eventRegistrationQuestions.registrationOptionId,
            eventRegistrationOptions.id,
          ),
        ),
    ),
  );

const loadOrganizerAssignment = Effect.fn('Events.loadOrganizerAssignment')(
  function* ({
    eventId,
    now,
    tenantId,
  }: {
    eventId: string;
    now: Date;
    tenantId: string;
  }) {
    const [event] = yield* databaseEffect((database) =>
      database
        .select({ end: eventInstances.end, status: eventInstances.status })
        .from(eventInstances)
        .where(
          and(
            eq(eventInstances.id, eventId),
            eq(eventInstances.tenantId, tenantId),
          ),
        ),
    );
    const options = yield* databaseEffect((database) =>
      database
        .select({
          confirmedSpots: eventRegistrationOptions.confirmedSpots,
          registrationOptionId: eventRegistrationOptions.id,
          reservedSpots: eventRegistrationOptions.reservedSpots,
          spots: eventRegistrationOptions.spots,
          title: eventRegistrationOptions.title,
        })
        .from(eventRegistrationOptions)
        .innerJoin(
          eventInstances,
          and(
            eq(eventInstances.id, eventRegistrationOptions.eventId),
            eq(eventInstances.tenantId, tenantId),
          ),
        )
        .where(
          and(
            eq(eventRegistrationOptions.eventId, eventId),
            directOrganizerChoice(database),
          ),
        ),
    );
    const assignableOptions = options
      .map((option) => ({
        availableSpots: Math.max(
          0,
          option.spots - option.confirmedSpots - option.reservedSpots,
        ),
        registrationOptionId: option.registrationOptionId,
        title: option.title,
      }))
      .toSorted(
        (left, right) =>
          left.title.localeCompare(right.title) ||
          left.registrationOptionId.localeCompare(right.registrationOptionId),
      );
    const issue =
      event?.status === 'APPROVED'
        ? event.end <= now
          ? ('eventEnded' as const)
          : assignableOptions.length === 0
            ? ('noAssignableOrganizerOption' as const)
            : null
        : ('eventNotPublished' as const);
    return { issue, options: assignableOptions };
  },
);

export const eventQueryHandlers = {
  'events.canOrganize': ({ eventId }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensureAuthenticated();
      const { tenant } = yield* RpcAccess.current();
      const user = yield* RpcAccess.requireUser();

      return yield* canOrganizeEvent({
        eventId,
        permissions: user.permissions,
        tenantId: tenant.id,
        userId: user.id,
      });
    }),
  'events.eventList': (input, _options) =>
    Effect.gen(function* () {
      const { authenticated, tenant, user } = yield* RpcAccess.current();
      const userPermissions = user?.permissions ?? [];
      const canInspectAllTenantEvents = canInspectTenantEvents(userPermissions);
      yield* Effect.annotateCurrentSpan({
        'evorto.authenticated': authenticated,
        ...eventListPaginationAttributes(input),
      });

      const canInspectAllUnpublishedEvents =
        canInspectAllTenantEvents ||
        includesPermission('events:seeDrafts', userPermissions) ||
        includesPermission('events:review', userPermissions) ||
        includesPermission('events:editAll', userPermissions);

      const rolesToFilterBy = canInspectAllTenantEvents
        ? []
        : (user?.roleIds ??
          (yield* databaseEffect((database) =>
            database.query.roles
              .findMany({
                columns: { id: true },
                where: {
                  defaultUserRole: true,
                  tenantId: tenant.id,
                },
              })
              .pipe(
                Effect.map((roleRecords) => roleRecords.map((role) => role.id)),
              ),
          )));
      const optionRoleEligibility =
        eventRegistrationOptionRoleEligibilityFilter({
          allowUnrestricted: user !== null || rolesToFilterBy.length > 0,
          roleIds: rolesToFilterBy,
        });
      const announcementRoleEligibility =
        user !== null && rolesToFilterBy.length > 0
          ? arrayOverlaps(
              eventInstances.announcementRoleIds,
              sql`${sql.param([...rolesToFilterBy])}::varchar[]`,
            )
          : sql<boolean>`false`;
      const startAfter = new Date(input.startAfter);

      const selectedEvents = yield* Effect.gen(function* () {
        yield* Effect.annotateCurrentSpan({
          'db.operation.name': 'events.eventList',
          ...eventListPaginationAttributes(input),
        });
        const events = yield* databaseEffect((database) =>
          database
            .select({
              announcementRoleIds: eventInstances.announcementRoleIds,
              creatorId: eventInstances.creatorId,
              hasRegistrationOptions: exists(
                database
                  .select()
                  .from(eventRegistrationOptions)
                  .where(
                    eq(eventRegistrationOptions.eventId, eventInstances.id),
                  ),
              ),
              icon: eventInstances.icon,
              id: eventInstances.id,
              start: eventInstances.start,
              status: eventInstances.status,
              title: eventInstances.title,
            })
            .from(eventInstances)
            .where(
              and(
                eventDiscoveryWindow(startAfter),
                input.endedBefore
                  ? lte(eventInstances.end, new Date(input.endedBefore))
                  : undefined,
                eq(eventInstances.tenantId, tenant.id),
                inArray(eventInstances.status, [...input.status]),
                canInspectAllUnpublishedEvents
                  ? undefined
                  : or(
                      eq(eventInstances.status, 'APPROVED'),
                      user
                        ? eq(eventInstances.creatorId, user.id)
                        : sql<boolean>`false`,
                    ),
                ...(canInspectAllTenantEvents
                  ? []
                  : [
                      or(
                        not(eq(eventInstances.status, 'APPROVED')),
                        exists(
                          database
                            .select()
                            .from(eventRegistrationOptions)
                            .where(
                              and(
                                eq(
                                  eventRegistrationOptions.eventId,
                                  eventInstances.id,
                                ),
                                optionRoleEligibility,
                              ),
                            ),
                        ),
                        and(
                          not(
                            exists(
                              database
                                .select()
                                .from(eventRegistrationOptions)
                                .where(
                                  eq(
                                    eventRegistrationOptions.eventId,
                                    eventInstances.id,
                                  ),
                                ),
                            ),
                          ),
                          announcementRoleEligibility,
                        ),
                      ),
                    ]),
              ),
            )
            .limit(input.limit)
            .offset(input.offset)
            .orderBy(
              ...(input.endedBefore
                ? [desc(eventInstances.start), desc(eventInstances.id)]
                : eventListOrder()),
            ),
        );
        yield* Effect.annotateCurrentSpan({
          'db.response.returned_rows': events.length,
        });
        return events;
      }).pipe(Effect.withSpan('Db.events.eventList'));

      const activeUserRegistrations =
        user === null || selectedEvents.length === 0
          ? []
          : yield* databaseEffect((database) =>
              database
                .select({
                  eventId: eventRegistrations.eventId,
                  hasPendingRegistrationTransaction: exists(
                    database
                      .select()
                      .from(transactions)
                      .where(
                        and(
                          eq(
                            transactions.eventRegistrationId,
                            eventRegistrations.id,
                          ),
                          eq(transactions.tenantId, tenant.id),
                          eq(transactions.type, 'registration'),
                          eq(transactions.status, 'pending'),
                        ),
                      ),
                  ).mapWith(Boolean),
                  organizingRegistration:
                    eventRegistrationOptions.organizingRegistration,
                  registrationId: eventRegistrations.id,
                  registrationMode: eventRegistrationOptions.registrationMode,
                  registrationStatus: eventRegistrations.status,
                })
                .from(eventRegistrations)
                .innerJoin(
                  eventRegistrationOptions,
                  eq(
                    eventRegistrationOptions.id,
                    eventRegistrations.registrationOptionId,
                  ),
                )
                .where(
                  and(
                    eq(eventRegistrations.tenantId, tenant.id),
                    eq(eventRegistrations.userId, user.id),
                    inArray(
                      eventRegistrations.eventId,
                      selectedEvents.map((event) => event.id),
                    ),
                    not(eq(eventRegistrations.status, 'CANCELLED')),
                  ),
                ),
            );
      const userSignUpStateByEventId = new Map(
        activeUserRegistrations.map((registration) => [
          registration.eventId,
          eventListUserSignUpState(registration),
        ]),
      );

      // Tenant isolation: option rows are only read for event ids that the
      // tenant-filtered query above selected. One batched query, no per-event reads.
      const signUpOptionRows =
        selectedEvents.length === 0
          ? []
          : yield* databaseEffect((database) =>
              database
                .select({
                  closeRegistrationTime:
                    eventRegistrationOptions.closeRegistrationTime,
                  confirmedSpots: eventRegistrationOptions.confirmedSpots,
                  eventId: eventRegistrationOptions.eventId,
                  id: eventRegistrationOptions.id,
                  openRegistrationTime:
                    eventRegistrationOptions.openRegistrationTime,
                  organizingRegistration:
                    eventRegistrationOptions.organizingRegistration,
                  price: eventRegistrationOptions.price,
                  registrationMode: eventRegistrationOptions.registrationMode,
                  reservedSpots: eventRegistrationOptions.reservedSpots,
                  roleIds: eventRegistrationOptions.roleIds,
                  spots: eventRegistrationOptions.spots,
                })
                .from(eventRegistrationOptions)
                .where(
                  inArray(
                    eventRegistrationOptions.eventId,
                    selectedEvents.map((event) => event.id),
                  ),
                ),
            );
      const enabledDiscountTypes = new Set(
        Object.entries(resolveTenantDiscountProviders(tenant.discountProviders))
          .filter(([, provider]) => provider?.status === 'enabled')
          .map(([type]) => type),
      );
      const paidParticipantOptionIds = signUpOptionRows
        .filter((option) => !option.organizingRegistration && option.price > 0)
        .map((option) => option.id);
      const cards =
        user &&
        enabledDiscountTypes.size > 0 &&
        paidParticipantOptionIds.length > 0
          ? yield* databaseEffect((database) =>
              database.query.userDiscountCards.findMany({
                columns: { type: true, validFrom: true, validTo: true },
                where: { status: 'verified', userId: user.id },
              }),
            )
          : [];
      const discounts =
        cards.length > 0
          ? yield* databaseEffect((database) =>
              database
                .select({
                  discountedPrice:
                    eventRegistrationOptionDiscounts.discountedPrice,
                  discountType: eventRegistrationOptionDiscounts.discountType,
                  registrationOptionId:
                    eventRegistrationOptionDiscounts.registrationOptionId,
                })
                .from(eventRegistrationOptionDiscounts)
                .where(
                  inArray(
                    eventRegistrationOptionDiscounts.registrationOptionId,
                    paidParticipantOptionIds,
                  ),
                ),
            )
          : [];
      const discountsByOptionId = groupBy(
        discounts,
        (discount) => discount.registrationOptionId,
      );
      const signUpOptionsByEventId = new Map<
        string,
        (typeof signUpOptionRows)[number][]
      >();
      for (const row of signUpOptionRows) {
        const rows = signUpOptionsByEventId.get(row.eventId);
        if (rows) {
          rows.push(row);
        } else {
          signUpOptionsByEventId.set(row.eventId, [row]);
        }
      }
      // Use the registration clock for the initial server snapshot.
      const listNow = yield* eventListNow;
      const viewerRoleIds = new Set(user?.roleIds ?? rolesToFilterBy);
      const allowUnrestrictedOptions =
        user !== null || rolesToFilterBy.length > 0;
      const canReviewEvents = includesPermission(
        'events:review',
        userPermissions,
      );
      const canSeeDrafts =
        canInspectAllTenantEvents ||
        includesPermission('events:seeDrafts', userPermissions);

      const eventRecords = selectedEvents.map((event) => {
        const bypass = eventRegistrationOptionsBypassEligibility({
          canEdit: user
            ? canEditEvent({
                creatorId: event.creatorId,
                permissions: user.permissions,
                userId: user.id,
              })
            : false,
          canInspectAllTenantEvents,
          canReview: canReviewEvents,
          canSeeDrafts,
          status: event.status,
        });
        const summary = eventListSignUpSummary(
          listNow,
          (signUpOptionsByEventId.get(event.id) ?? []).filter((option) =>
            eventListOptionVisible({
              allowUnrestricted: allowUnrestrictedOptions,
              bypass:
                bypass &&
                (option.organizingRegistration || event.status !== 'APPROVED'),
              roleIds: option.roleIds,
              viewerRoleIds,
            }),
          ),
          (option) =>
            resolveRegistrationDiscount({
              basePrice: option.price,
              cards,
              discounts: discountsByOptionId[option.id] ?? [],
              enabledTypes: enabledDiscountTypes,
              eventStart: event.start,
            }).effectivePrice,
        );
        return {
          announcementRoleCount: event.announcementRoleIds.length,
          hasRegistrationOptions: Boolean(event.hasRegistrationOptions),
          icon: event.icon,
          id: event.id,
          organizerSlots: summary.organizerSlots,
          participantSignUp: summary.participantSignUp,
          start: event.start.toISOString(),
          status: event.status,
          title: event.title,
          userSignUpState: userSignUpStateByEventId.get(event.id) ?? null,
        };
      });

      return groupEventsByTenantDay(eventRecords, tenant.timezone);
    }),
  'events.findGraphForEdit': ({ id }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensureAuthenticated();
      const { tenant } = yield* RpcAccess.current();
      const user = yield* RpcAccess.requireUser();
      const event = yield* databaseEffect((database) =>
        database.query.eventInstances.findFirst({
          columns: {
            creatorId: true,
            status: true,
          },
          where: { id, tenantId: tenant.id },
        }),
      );
      if (!event) {
        return yield* Effect.fail(
          new EventNotFoundError({ id, message: 'Event not found' }),
        );
      }
      if (
        !canEditEvent({
          creatorId: event.creatorId,
          permissions: user.permissions,
          userId: user.id,
        })
      ) {
        return yield* Effect.fail(
          new RpcForbiddenError({
            message: 'You do not have permission to edit this event.',
          }),
        );
      }
      if (event.status !== 'DRAFT') {
        return yield* Effect.fail(
          new EventConflictError({
            message: 'Event cannot be edited in its current state',
          }),
        );
      }

      const graph = yield* databaseEffect((database) =>
        loadEventGraphDetail(database, tenant.id, id),
      );
      if (!graph) {
        return yield* Effect.fail(
          new EventNotFoundError({ id, message: 'Event not found' }),
        );
      }
      return graph;
    }),
  'events.findOne': ({ id }, _options) =>
    Effect.gen(function* () {
      const { tenant } = yield* RpcAccess.current();
      const { user } = yield* RpcAccess.current();
      const userPermissions = user?.permissions ?? [];
      const canInspectAllTenantEvents = canInspectTenantEvents(userPermissions);
      const canChangeAnnouncementDiscovery = includesPermission(
        'events:changeAnnouncementDiscovery',
        userPermissions,
      );

      const rolesToFilterBy = canInspectAllTenantEvents
        ? []
        : (user?.roleIds ??
          (yield* databaseEffect((database) =>
            database.query.roles
              .findMany({
                columns: { id: true },
                where: {
                  defaultUserRole: true,
                  tenantId: tenant.id,
                },
              })
              .pipe(
                Effect.map((roleRecords) => roleRecords.map((role) => role.id)),
              ),
          )));
      const event = yield* databaseEffect((database) =>
        database.query.eventInstances.findFirst({
          columns: {
            announcementRoleIds: true,
            creatorId: true,
            description: true,
            end: true,
            icon: true,
            id: true,
            location: true,
            start: true,
            status: true,
            statusComment: true,
            title: true,
          },
          where: { id, tenantId: tenant.id },
          with: {
            registrationOptions: {
              columns: {
                closeRegistrationTime: true,
                confirmedSpots: true,
                description: true,
                eventId: true,
                id: true,
                isPaid: true,
                openRegistrationTime: true,
                organizingRegistration: true,
                price: true,
                registrationMode: true,
                reservedSpots: true,
                roleIds: true,
                spots: true,
                stripeTaxRateId: true,
                title: true,
              },
            },
            reviewer: {
              columns: {
                firstName: true,
                lastName: true,
              },
            },
          },
        }),
      );
      if (!event) {
        return yield* Effect.fail(
          new EventNotFoundError({ id, message: 'Event not found' }),
        );
      }

      const canSeeDrafts =
        canInspectAllTenantEvents ||
        (user && includesPermission('events:seeDrafts', user.permissions));
      const canReviewEvents =
        user && includesPermission('events:review', user.permissions);
      const canEditEvent_ = user
        ? canEditEvent({
            creatorId: event.creatorId,
            permissions: user.permissions,
            userId: user.id,
          })
        : false;
      const reviewMetadata = eventReviewMetadata({
        canEdit: canEditEvent_,
        canReview: Boolean(canReviewEvents),
        canSeeDrafts: Boolean(canSeeDrafts),
        reviewer: event.reviewer,
        statusComment: event.statusComment ?? null,
      });
      if (
        event.status !== 'APPROVED' &&
        !canSeeDrafts &&
        !canReviewEvents &&
        !canEditEvent_
      ) {
        return yield* Effect.fail(
          new EventNotFoundError({ id, message: 'Event not found' }),
        );
      }

      // Count event-wide types, including add-ons without a visible option.
      // Reading the add-on table avoids counting one type once per mapping.
      const eventAddOnTypes = yield* databaseEffect((database) =>
        database.query.eventAddons.findMany({
          columns: { id: true },
          limit: MAX_EVENT_ADDON_TYPES + 1,
          where: { event: { tenantId: tenant.id }, eventId: event.id },
        }),
      );
      if (eventAddOnTypes.length > MAX_EVENT_ADDON_TYPES) {
        return yield* new EventConflictError({
          message:
            'Registration is unavailable because its add-on settings need to be corrected. Contact the organizer.',
        });
      }

      const bypassRegistrationOptionEligibility =
        eventRegistrationOptionsBypassEligibility({
          canEdit: canEditEvent_,
          canInspectAllTenantEvents,
          canReview: Boolean(canReviewEvents),
          canSeeDrafts: Boolean(canSeeDrafts),
          status: event.status,
        });
      const roleIdsToFilterBy = new Set(rolesToFilterBy);
      const visibleRegistrationOptions = bypassRegistrationOptionEligibility
        ? event.registrationOptions
        : event.registrationOptions.filter((registrationOption) =>
            registrationOptionMatchesRoles({
              roleIds: registrationOption.roleIds,
              signedIn: user !== null,
              viewerRoleIds: roleIdsToFilterBy,
            }),
          );
      const hasAnyRegistrationOption = event.registrationOptions.length > 0;
      const isRegistrationOptionsHiddenByEligibility =
        Boolean(user) &&
        visibleRegistrationOptions.length === 0 &&
        hasAnyRegistrationOption;

      const registrationOptionIds = visibleRegistrationOptions.map(
        (registrationOption) => registrationOption.id,
      );
      const eventAddOnRows =
        registrationOptionIds.length === 0
          ? []
          : yield* databaseEffect((database) =>
              database
                .select({
                  allowMultiple: eventAddons.allowMultiple,
                  allowPurchaseBeforeEvent:
                    eventAddons.allowPurchaseBeforeEvent,
                  allowPurchaseDuringEvent:
                    eventAddons.allowPurchaseDuringEvent,
                  allowPurchaseDuringRegistration:
                    eventAddons.allowPurchaseDuringRegistration,
                  description: eventAddons.description,
                  id: eventAddons.id,
                  includedQuantity:
                    addonToEventRegistrationOptions.includedQuantity,
                  isPaid: eventAddons.isPaid,
                  maxQuantityPerUser: eventAddons.maxQuantityPerUser,
                  optionalPurchaseQuantity:
                    addonToEventRegistrationOptions.optionalPurchaseQuantity,
                  price: eventAddons.price,
                  registrationOptionId:
                    addonToEventRegistrationOptions.registrationOptionId,
                  stripeTaxRateId: eventAddons.stripeTaxRateId,
                  title: eventAddons.title,
                  totalAvailableQuantity: eventAddons.totalAvailableQuantity,
                })
                .from(eventAddons)
                .innerJoin(
                  addonToEventRegistrationOptions,
                  eq(addonToEventRegistrationOptions.addonId, eventAddons.id),
                )
                .where(
                  and(
                    eq(eventAddons.eventId, event.id),
                    inArray(
                      addonToEventRegistrationOptions.registrationOptionId,
                      registrationOptionIds,
                    ),
                  ),
                ),
            );
      const eventQuestionRows =
        registrationOptionIds.length === 0
          ? []
          : yield* databaseEffect((database) =>
              database
                .select({
                  description: eventRegistrationQuestions.description,
                  id: eventRegistrationQuestions.id,
                  registrationOptionId:
                    eventRegistrationQuestions.registrationOptionId,
                  required: eventRegistrationQuestions.required,
                  sortOrder: eventRegistrationQuestions.sortOrder,
                  title: eventRegistrationQuestions.title,
                })
                .from(eventRegistrationQuestions)
                .where(
                  and(
                    eq(eventRegistrationQuestions.eventId, event.id),
                    inArray(
                      eventRegistrationQuestions.registrationOptionId,
                      registrationOptionIds,
                    ),
                  ),
                )
                .orderBy(
                  asc(eventRegistrationQuestions.sortOrder),
                  asc(eventRegistrationQuestions.id),
                ),
            );
      const questionsByRegistrationOptionId = groupBy(
        eventQuestionRows.toSorted((left, right) => {
          if (left.sortOrder !== right.sortOrder) {
            return left.sortOrder - right.sortOrder;
          }

          return left.title.localeCompare(right.title);
        }),
        (question) => question.registrationOptionId,
      );
      if (
        Object.values(questionsByRegistrationOptionId).some(
          (questions) => questions.length > MAX_REGISTRATION_QUESTIONS,
        )
      ) {
        return yield* new EventConflictError({
          message:
            'Registration is unavailable because its sign-up questions need to be corrected. Contact the organizer.',
        });
      }
      const registrationOptionTaxRateIds = [
        ...new Set(
          visibleRegistrationOptions
            .map((registrationOption) => registrationOption.stripeTaxRateId)
            .filter((id): id is string => typeof id === 'string'),
        ),
      ];
      const addOnTaxRateIds = [
        ...new Set(
          eventAddOnRows
            .map((addOn) => addOn.stripeTaxRateId)
            .filter((id): id is string => typeof id === 'string'),
        ),
      ];
      const taxRateIds = [
        ...new Set([...registrationOptionTaxRateIds, ...addOnTaxRateIds]),
      ];
      const optionDiscounts =
        registrationOptionIds.length === 0
          ? []
          : yield* databaseEffect((database) =>
              database
                .select({
                  discountedPrice:
                    eventRegistrationOptionDiscounts.discountedPrice,
                  discountType: eventRegistrationOptionDiscounts.discountType,
                  registrationOptionId:
                    eventRegistrationOptionDiscounts.registrationOptionId,
                })
                .from(eventRegistrationOptionDiscounts)
                .where(
                  and(
                    eq(
                      eventRegistrationOptionDiscounts.discountType,
                      'esnCard',
                    ),
                    inArray(
                      eventRegistrationOptionDiscounts.registrationOptionId,
                      registrationOptionIds,
                    ),
                  ),
                ),
            );
      const taxRates =
        taxRateIds.length === 0
          ? []
          : yield* databaseEffect((database) =>
              database
                .select({
                  displayName: tenantStripeTaxRates.displayName,
                  percentage: tenantStripeTaxRates.percentage,
                  stripeTaxRateId: tenantStripeTaxRates.stripeTaxRateId,
                })
                .from(tenantStripeTaxRates)
                .where(
                  and(
                    eq(tenantStripeTaxRates.tenantId, tenant.id),
                    eq(
                      tenantStripeTaxRates.stripeAccountId,
                      tenant.stripeAccountId ?? '',
                    ),
                    inArray(tenantStripeTaxRates.stripeTaxRateId, taxRateIds),
                  ),
                ),
            );
      const taxRateByStripeId = new Map(
        taxRates.map((taxRate) => [taxRate.stripeTaxRateId, taxRate]),
      );
      if (
        visibleRegistrationOptions.some((registrationOption) => {
          if (!registrationOption.isPaid) return false;
          const taxRate = registrationOption.stripeTaxRateId
            ? taxRateByStripeId.get(registrationOption.stripeTaxRateId)
            : undefined;
          return !taxRate?.percentage?.trim();
        })
      ) {
        return yield* new EventConflictError({
          message:
            'Registration is unavailable because its tax settings need to be corrected. Contact the organizer.',
        });
      }
      const esnCardDiscountedPriceByOptionId =
        getEsnCardDiscountedPriceByOptionId(optionDiscounts);
      const addOnsById = new Map<
        string,
        {
          allowMultiple: boolean;
          allowPurchaseBeforeEvent: boolean;
          allowPurchaseDuringEvent: boolean;
          allowPurchaseDuringRegistration: boolean;
          description: null | string;
          id: string;
          isPaid: boolean;
          maxQuantityPerUser: number;
          price: number;
          registrationOptions: {
            includedQuantity: number;
            optionalPurchaseQuantity: number;
            registrationOptionId: string;
          }[];
          stripeTaxRateId: null | string;
          taxRateDisplayName: null | string;
          taxRatePercentage: null | string;
          title: string;
          totalAvailableQuantity: number;
        }
      >();
      for (const addOn of eventAddOnRows) {
        const taxRate = addOn.stripeTaxRateId
          ? taxRateByStripeId.get(addOn.stripeTaxRateId)
          : undefined;
        const current = addOnsById.get(addOn.id) ?? {
          allowMultiple: addOn.allowMultiple,
          allowPurchaseBeforeEvent: addOn.allowPurchaseBeforeEvent,
          allowPurchaseDuringEvent: addOn.allowPurchaseDuringEvent,
          allowPurchaseDuringRegistration:
            addOn.allowPurchaseDuringRegistration,
          description: addOn.description ?? null,
          id: addOn.id,
          isPaid: addOn.isPaid,
          maxQuantityPerUser: addOn.maxQuantityPerUser,
          price: addOn.price,
          registrationOptions: [],
          stripeTaxRateId: addOn.stripeTaxRateId ?? null,
          taxRateDisplayName: taxRate?.displayName ?? null,
          taxRatePercentage: taxRate?.percentage ?? null,
          title: addOn.title,
          totalAvailableQuantity: addOn.totalAvailableQuantity,
        };
        current.registrationOptions.push({
          includedQuantity: addOn.includedQuantity,
          optionalPurchaseQuantity: addOn.optionalPurchaseQuantity,
          registrationOptionId: addOn.registrationOptionId,
        });
        addOnsById.set(addOn.id, current);
      }

      const esnCardIsEnabledForTenant = isEsnCardEnabled(
        tenant.discountProviders ?? null,
      );
      let isUserCanUseEsnCardDiscount = false;

      if (user && esnCardIsEnabledForTenant) {
        const cards = yield* databaseEffect((database) =>
          database.query.userDiscountCards.findMany({
            columns: {
              validFrom: true,
              validTo: true,
            },
            where: {
              status: 'verified',
              type: 'esnCard',
              userId: user.id,
            },
          }),
        );
        isUserCanUseEsnCardDiscount = cards.some((card) =>
          verifiedDiscountCardCoversEvent(card, event.start),
        );
      }

      return {
        addOns: [...addOnsById.values()],
        announcementRoleCount: event.announcementRoleIds.length,
        announcementRoleIds: canChangeAnnouncementDiscovery
          ? [...event.announcementRoleIds]
          : null,
        creatorId: event.creatorId,
        description: event.description,
        end: event.end.toISOString(),
        hasRegistrationOptions: hasAnyRegistrationOption,
        icon: event.icon,
        id: event.id,
        // For a signed-out caller the options left here are the ones that list
        // the event publicly. Link-only and role-restricted events have none.
        linkPreview:
          user === null &&
          event.status === 'APPROVED' &&
          visibleRegistrationOptions.length > 0
            ? yield* eventLinkPreview(tenant, event.id)
            : null,
        location: null,
        registrationOptions: visibleRegistrationOptions.map(
          (registrationOption) => {
            const esnCardDiscountedPrice =
              esnCardDiscountedPriceByOptionId.get(registrationOption.id) ??
              null;
            const userIsEligibleForEsnCardDiscount =
              registrationOption.isPaid &&
              esnCardDiscountedPrice !== null &&
              esnCardIsEnabledForTenant &&
              isUserCanUseEsnCardDiscount;
            const effectivePrice = userIsEligibleForEsnCardDiscount
              ? Math.min(registrationOption.price, esnCardDiscountedPrice)
              : registrationOption.price;
            const discountApplied =
              userIsEligibleForEsnCardDiscount &&
              effectivePrice < registrationOption.price;
            const taxRate = registrationOption.stripeTaxRateId
              ? taxRateByStripeId.get(registrationOption.stripeTaxRateId)
              : undefined;

            return {
              appliedDiscountType: discountApplied
                ? ('esnCard' as const)
                : null,
              closeRegistrationTime:
                registrationOption.closeRegistrationTime.toISOString(),
              confirmedSpots: registrationOption.confirmedSpots,
              description: registrationOption.description ?? null,
              discountApplied,
              effectivePrice,
              esnCardDiscountedPrice: discountApplied
                ? esnCardDiscountedPrice
                : null,
              eventId: registrationOption.eventId,
              id: registrationOption.id,
              isPaid: registrationOption.isPaid,
              openRegistrationTime:
                registrationOption.openRegistrationTime.toISOString(),
              organizingRegistration: registrationOption.organizingRegistration,
              price: registrationOption.price,
              questions: (
                questionsByRegistrationOptionId[registrationOption.id] ?? []
              ).map((question) => ({
                description: question.description ?? null,
                id: question.id,
                required: question.required,
                sortOrder: question.sortOrder,
                title: question.title,
              })),
              registrationMode: registrationOption.registrationMode,
              reservedSpots: registrationOption.reservedSpots,
              spots: registrationOption.spots,
              taxRateDisplayName: taxRate?.displayName ?? null,
              taxRatePercentage: taxRate?.percentage ?? null,
              title: registrationOption.title,
            };
          },
        ),
        registrationOptionsHiddenByEligibility:
          isRegistrationOptionsHiddenByEligibility,
        reviewer: reviewMetadata.reviewer,
        start: event.start.toISOString(),
        status: event.status,
        statusComment: reviewMetadata.statusComment,
        title: event.title,
        userIsCreator: user?.id === event.creatorId,
      };
    }),
  'events.findOrganizerCandidates': (
    { eventId, registrationOptionId, search },
    _options,
  ) =>
    Effect.gen(function* () {
      const { tenant, user } = yield* requireOrganizerManagement();

      const [option] = yield* databaseEffect((database) =>
        database
          .select({
            roleIds: eventRegistrationOptions.roleIds,
          })
          .from(eventRegistrationOptions)
          .innerJoin(
            eventInstances,
            and(
              eq(eventInstances.id, eventRegistrationOptions.eventId),
              eq(eventInstances.tenantId, tenant.id),
            ),
          )
          .where(
            and(
              eq(eventRegistrationOptions.id, registrationOptionId),
              eq(eventRegistrationOptions.eventId, eventId),
              directOrganizerChoice(database),
            ),
          ),
      );
      if (!option) {
        return yield* Effect.fail(
          new EventRegistrationNotFoundError({
            message: 'This organizer choice is no longer available.',
          }),
        );
      }

      const searchFilter = userSearchFilter(search);
      if (!searchFilter) return [];

      const candidates = yield* databaseEffect((database) =>
        database
          .select({
            alreadySignedUp: sql<boolean>`${exists(
              database
                .select({ id: eventRegistrations.id })
                .from(eventRegistrations)
                .where(
                  and(
                    eq(eventRegistrations.eventId, eventId),
                    eq(eventRegistrations.tenantId, tenant.id),
                    eq(eventRegistrations.userId, users.id),
                    ne(eventRegistrations.status, 'CANCELLED'),
                  ),
                ),
            )}`,
            communicationEmail: users.communicationEmail,
            email: users.email,
            firstName: users.firstName,
            id: users.id,
            lastName: users.lastName,
          })
          .from(usersToTenants)
          .innerJoin(users, eq(users.id, usersToTenants.userId))
          .where(
            and(
              eq(usersToTenants.tenantId, tenant.id),
              ne(users.id, user.id),
              searchFilter,
              // An option without roles is open to every member.
              option.roleIds.length === 0
                ? undefined
                : exists(
                    database
                      .select({ roleId: rolesToTenantUsers.roleId })
                      .from(rolesToTenantUsers)
                      .where(
                        and(
                          eq(rolesToTenantUsers.tenantId, tenant.id),
                          eq(
                            rolesToTenantUsers.userTenantId,
                            usersToTenants.id,
                          ),
                          inArray(rolesToTenantUsers.roleId, option.roleIds),
                        ),
                      ),
                  ),
            ),
          )
          .orderBy(users.lastName, users.firstName, users.id)
          .limit(10),
      );

      return candidates.map((candidate) => ({
        alreadySignedUp: candidate.alreadySignedUp,
        email: candidate.communicationEmail.trim() || candidate.email,
        firstName: candidate.firstName,
        id: candidate.id,
        lastName: candidate.lastName,
      }));
    }),
  'events.getOrganizeOverview': ({ eventId }, _options) =>
    Effect.gen(function* () {
      yield* RpcAccess.ensureAuthenticated();
      const { tenant } = yield* RpcAccess.current();
      const user = yield* RpcAccess.requireUser();

      const canOrganize = yield* canOrganizeEvent({
        eventId,
        permissions: user.permissions,
        tenantId: tenant.id,
        userId: user.id,
      });
      if (!canOrganize) {
        return yield* Effect.fail(
          new RpcForbiddenError({
            message: 'Organizer access required',
            permission: 'events:organizeAll',
          }),
        );
      }

      const registrationOptionAggregates = yield* databaseEffect((database) =>
        database
          .select({
            checkedInSpots: eventRegistrationOptions.checkedInSpots,
            confirmedSpots: eventRegistrationOptions.confirmedSpots,
            spots: eventRegistrationOptions.spots,
          })
          .from(eventRegistrationOptions)
          .innerJoin(
            eventInstances,
            and(
              eq(eventInstances.id, eventRegistrationOptions.eventId),
              eq(eventInstances.tenantId, tenant.id),
            ),
          )
          .where(eq(eventRegistrationOptions.eventId, eventId)),
      );

      const registrations = yield* databaseEffect((database) =>
        database.query.eventRegistrations.findMany({
          columns: {
            appliedDiscountedPrice: true,
            appliedDiscountType: true,
            basePriceAtRegistration: true,
            checkedInGuestCount: true,
            checkInTime: true,
            discountAmount: true,
            guestCount: true,
            id: true,
            registrationOptionId: true,
            status: true,
          },
          where: {
            eventId,
            status: { NOT: 'CANCELLED' },
            tenantId: tenant.id,
          },
          with: {
            addonPurchases: {
              columns: {
                quantity: true,
                unitPrice: true,
              },
              with: {
                addOn: {
                  columns: {
                    title: true,
                  },
                },
              },
            },
            registrationOption: {
              columns: {
                id: true,
                isPaid: true,
                organizingRegistration: true,
                price: true,
                registrationMode: true,
                title: true,
              },
            },
            transactions: {
              columns: {
                amount: true,
                status: true,
                stripeCheckoutSessionId: true,
                type: true,
              },
              where: {
                type: 'registration',
              },
            },
            user: {
              columns: {
                communicationEmail: true,
                firstName: true,
                id: true,
                lastName: true,
              },
            },
          },
        }),
      );
      const registrationsWithRelations = registrations.filter(
        (registration) =>
          registration.registrationOption &&
          registration.user &&
          (registration.status === 'CONFIRMED' ||
            (registration.status === 'PENDING' &&
              registration.registrationOption.registrationMode ===
                'application')),
      );
      const capabilities = eventOrganizeCapabilities({
        confirmedOrganizerRegistration: registrationsWithRelations.some(
          (registration) =>
            registration.status === 'CONFIRMED' &&
            registration.user.id === user.id &&
            registration.registrationOption.organizingRegistration,
        ),
        permissions: user.permissions,
      });

      const groupedRegistrations = groupBy(
        registrationsWithRelations,
        (registration) => registration.registrationOptionId,
      );

      const sortedOptions = Object.entries(groupedRegistrations).toSorted(
        ([, registrationsA], [, registrationsB]) => {
          if (
            registrationsA[0].registrationOption.organizingRegistration !==
            registrationsB[0].registrationOption.organizingRegistration
          ) {
            return registrationsB[0].registrationOption.organizingRegistration
              ? 1
              : -1;
          }

          return registrationsA[0].registrationOption.title.localeCompare(
            registrationsB[0].registrationOption.title,
          );
        },
      );

      const registrationOptions = sortedOptions.map(
        ([registrationOptionId, registrationRows]) => {
          const sortedUsers = registrationRows
            .toSorted((registrationA, registrationB) => {
              if (
                (registrationA.checkInTime === null) !==
                (registrationB.checkInTime === null)
              ) {
                return registrationA.checkInTime === null ? -1 : 1;
              }

              const firstNameCompare =
                registrationA.user.firstName.localeCompare(
                  registrationB.user.firstName,
                );
              if (firstNameCompare !== 0) {
                return firstNameCompare;
              }

              return registrationA.user.lastName.localeCompare(
                registrationB.user.lastName,
              );
            })
            .map((registration) => {
              const registrationOption = registration.registrationOption;
              const approvalState = organizerRegistrationApprovalState({
                registrationMode: registrationOption.registrationMode,
                registrationStatus: registration.status,
                transactions: registration.transactions,
              });
              const priceSnapshot = readRegistrationPriceSnapshot({
                appliedDiscountedPrice: registration.appliedDiscountedPrice,
                appliedDiscountType: registration.appliedDiscountType,
                basePriceAtRegistration: registration.basePriceAtRegistration,
                discountAmount: registration.discountAmount,
                paymentPending: approvalState.paymentPending,
                registrationId: registration.id,
                status: registration.status,
              });

              return {
                addonPurchases: registration.addonPurchases.flatMap(
                  (purchase) =>
                    purchase.addOn
                      ? {
                          quantity: purchase.quantity,
                          title: purchase.addOn.title,
                          unitPrice: purchase.unitPrice,
                        }
                      : [],
                ),
                ...priceSnapshot,
                checkedIn: registration.checkInTime !== null,
                checkInTime: registration.checkInTime?.toISOString() ?? null,
                email: registration.user.communicationEmail,
                firstName: registration.user.firstName,
                lastName: registration.user.lastName,
                ...approvalState,
                registrationId: registration.id,
                remainingGuestCount: Math.max(
                  0,
                  registration.guestCount - registration.checkedInGuestCount,
                ),
                status: registration.status,
                userId: registration.user.id,
              };
            });

          return {
            canApproveRegistrations: capabilities.canApproveRegistrations,
            canCancelRegistrations: capabilities.canCancelRegistrations,
            canCheckInManually: capabilities.canCheckInManually,
            canRemoveOrganizers:
              capabilities.canManageOrganizers &&
              registrationRows[0].registrationOption.organizingRegistration &&
              !registrationRows[0].registrationOption.isPaid,
            organizingRegistration:
              registrationRows[0].registrationOption.organizingRegistration,
            registrationOptionId,
            registrationOptionTitle:
              registrationRows[0].registrationOption.title,
            users: sortedUsers,
          };
        },
      );
      const stats = { capacity: 0, checkedIn: 0, registered: 0 };
      for (const option of registrationOptionAggregates) {
        stats.capacity += option.spots;
        stats.checkedIn += option.checkedInSpots;
        stats.registered += option.confirmedSpots;
      }

      const organizerAssignment = capabilities.canManageOrganizers
        ? yield* loadOrganizerAssignment({
            eventId,
            now: yield* eventListNow,
            tenantId: tenant.id,
          })
        : null;

      return {
        organizerAssignment,
        registrationOptions,
        stats,
      };
    }),
} satisfies Partial<AppRpcHandlers>;
