import {
  RpcBadRequestError,
  RpcForbiddenError,
} from '@shared/errors/rpc-errors';
import { SECTION_ADMIN_ROLE } from '@shared/rpc-contracts/app-rpcs/role-write.shared';
import { UserLastSectionAdminError } from '@shared/rpc-contracts/app-rpcs/users.errors';
import { and, arrayContains, count, eq, inArray, ne, sql } from 'drizzle-orm';
import { Effect } from 'effect';

import { type DatabaseClient } from '../../db';
import {
  eventInstances,
  eventRegistrationOptions,
  eventTemplates,
  roles,
  rolesToTenantUsers,
  templateRegistrationOptions,
  usersToTenants,
} from '../../db/schema';

type TenantRoleGraphDatabase = Pick<DatabaseClient, 'select'>;

export const uniqueTenantRoleIds = (roleIds: readonly string[]): string[] =>
  [...new Set(roleIds)].toSorted();

export const lockTenantRoleGraph = Effect.fn(
  'TenantRoleGraph.lockTenantRoleGraph',
)(function* (database: Pick<DatabaseClient, 'execute'>, tenantId: string) {
  yield* database
    .execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`evorto:tenant-role-graph:${tenantId}`}, 0))`,
    )
    .pipe(Effect.asVoid);
});

export const tenantRoleIdsExist = Effect.fn(
  'TenantRoleGraph.tenantRoleIdsExist',
)(function* (
  database: Pick<DatabaseClient, 'select'>,
  tenantId: string,
  roleIds: readonly string[],
) {
  const uniqueRoleIds = uniqueTenantRoleIds(roleIds);
  if (uniqueRoleIds.length === 0) {
    return true;
  }

  const matchingRoles = yield* database
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.tenantId, tenantId), inArray(roles.id, uniqueRoleIds)));

  return matchingRoles.length === uniqueRoleIds.length;
});

export const ensureTenantRetainsAnotherDefaultUserRole = Effect.fn(
  'TenantRoleGraph.ensureTenantRetainsAnotherDefaultUserRole',
)(function* (
  database: Pick<DatabaseClient, 'select'>,
  tenantId: string,
  excludedRoleId: string,
) {
  const otherDefaults = yield* database
    .select({ total: count() })
    .from(roles)
    .where(
      and(
        eq(roles.tenantId, tenantId),
        eq(roles.defaultUserRole, true),
        ne(roles.id, excludedRoleId),
      ),
    );
  if ((otherDefaults[0]?.total ?? 0) === 0) {
    return yield* new RpcBadRequestError({
      message:
        'Keep at least one role that is assigned automatically to new members.',
      reason: 'lastDefaultUserRole',
    });
  }
});

export const createSectionAdminRole = Effect.fn(
  'TenantRoleGraph.createSectionAdminRole',
)(function* (database: Pick<DatabaseClient, 'insert'>, tenantId: string) {
  yield* database.insert(roles).values({ ...SECTION_ADMIN_ROLE, tenantId });
});

export const ensureRoleIsNotSectionAdminRole = Effect.fn(
  'TenantRoleGraph.ensureRoleIsNotSectionAdminRole',
)(function* (role: { readonly sectionAdminRole: boolean }) {
  if (role.sectionAdminRole) {
    return yield* new RpcBadRequestError({
      message:
        'The Section Admin role is built in and cannot be changed or deleted.',
      reason: 'sectionAdminRoleProtected',
    });
  }
});

// A request resolves its permissions before it waits for the role-graph lock.
// Checking the actor again under the lock keeps someone who just lost the role
// from taking it back.
export const ensureActorIsStillSectionAdmin = Effect.fn(
  'TenantRoleGraph.ensureActorIsStillSectionAdmin',
)(function* (
  database: Pick<DatabaseClient, 'select'>,
  tenantId: string,
  actorUserId: string,
) {
  const heldAssignments = yield* database
    .select({ roleId: rolesToTenantUsers.roleId })
    .from(rolesToTenantUsers)
    .innerJoin(roles, eq(roles.id, rolesToTenantUsers.roleId))
    .innerJoin(
      usersToTenants,
      eq(usersToTenants.id, rolesToTenantUsers.userTenantId),
    )
    .where(
      and(
        eq(rolesToTenantUsers.tenantId, tenantId),
        eq(roles.sectionAdminRole, true),
        eq(usersToTenants.userId, actorUserId),
      ),
    )
    .limit(1);
  if (heldAssignments.length === 0) {
    return yield* new RpcForbiddenError({
      message: 'You do not have permission to do this.',
      permission: 'users:assignRoles',
    });
  }
});

// Callers hold the tenant role-graph lock, so the count cannot change under them.
export const ensureTenantRetainsAnotherSectionAdmin = Effect.fn(
  'TenantRoleGraph.ensureTenantRetainsAnotherSectionAdmin',
)(function* (
  database: Pick<DatabaseClient, 'select'>,
  tenantId: string,
  excludedMembershipId: string,
) {
  const otherHolders = yield* database
    .select({ total: count() })
    .from(rolesToTenantUsers)
    .innerJoin(roles, eq(roles.id, rolesToTenantUsers.roleId))
    .where(
      and(
        eq(rolesToTenantUsers.tenantId, tenantId),
        eq(roles.tenantId, tenantId),
        eq(roles.sectionAdminRole, true),
        ne(rolesToTenantUsers.userTenantId, excludedMembershipId),
      ),
    );
  if ((otherHolders[0]?.total ?? 0) === 0) {
    return yield* new UserLastSectionAdminError({
      message:
        'Every organization needs at least one Section Admin. Give someone else the Section Admin role first.',
    });
  }
});

export const ensureTenantRoleIsUnreferenced = Effect.fn(
  'TenantRoleGraph.ensureTenantRoleIsUnreferenced',
)(function* (
  database: TenantRoleGraphDatabase,
  tenantId: string,
  roleId: string,
) {
  const roleAssignments = yield* database
    .select({ roleId: rolesToTenantUsers.roleId })
    .from(rolesToTenantUsers)
    .where(
      and(
        eq(rolesToTenantUsers.roleId, roleId),
        eq(rolesToTenantUsers.tenantId, tenantId),
      ),
    )
    .limit(1);
  if (roleAssignments.length > 0) {
    return yield* new RpcBadRequestError({
      message:
        'This role is still assigned to organization members. Remove those assignments before deleting the role.',
      reason: 'roleInUseByUserAssignments',
    });
  }

  const eventAnnouncements = yield* database
    .select({ id: eventInstances.id })
    .from(eventInstances)
    .where(
      and(
        eq(eventInstances.tenantId, tenantId),
        arrayContains(
          eventInstances.announcementRoleIds,
          sql`${sql.param([roleId])}::varchar[]`,
        ),
      ),
    )
    .limit(1);
  if (eventAnnouncements.length > 0) {
    return yield* new RpcBadRequestError({
      message:
        'This role is still used to show an information-only event. Remove it from that event before deleting the role.',
      reason: 'roleInUseByEventAnnouncement',
    });
  }

  const eventOptions = yield* database
    .select({ id: eventRegistrationOptions.id })
    .from(eventRegistrationOptions)
    .innerJoin(
      eventInstances,
      eq(eventInstances.id, eventRegistrationOptions.eventId),
    )
    .where(
      and(
        eq(eventInstances.tenantId, tenantId),
        arrayContains(
          eventRegistrationOptions.roleIds,
          sql`${sql.param([roleId])}::varchar[]`,
        ),
      ),
    )
    .limit(1);
  if (eventOptions.length > 0) {
    return yield* new RpcBadRequestError({
      message:
        'This role is still used by an event sign-up choice. Remove it from that choice before deleting the role.',
      reason: 'roleInUseByEventOption',
    });
  }

  const templateOptions = yield* database
    .select({ id: templateRegistrationOptions.id })
    .from(templateRegistrationOptions)
    .innerJoin(
      eventTemplates,
      eq(eventTemplates.id, templateRegistrationOptions.templateId),
    )
    .where(
      and(
        eq(eventTemplates.tenantId, tenantId),
        arrayContains(
          templateRegistrationOptions.roleIds,
          sql`${sql.param([roleId])}::varchar[]`,
        ),
      ),
    )
    .limit(1);
  if (templateOptions.length > 0) {
    return yield* new RpcBadRequestError({
      message:
        'This role is still used by a template sign-up choice. Remove it from that choice before deleting the role.',
      reason: 'roleInUseByTemplateOption',
    });
  }
});
