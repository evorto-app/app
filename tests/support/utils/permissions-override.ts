import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { and, eq } from 'drizzle-orm';

import { relations } from '../../../src/db/relations';
import * as schema from '../../../src/db/schema';
import {
  partitionTenantRolePermissions,
  ROLE_GRANTABLE_PERMISSIONS,
  type TenantPermission,
  type TenantRolePermission,
} from '../../../src/shared/permissions/permissions';

export type PermissionDiff = {
  roleName: string | string[];
  add?: TenantPermission[];
  remove?: TenantPermission[];
};

const isRoleGrantable = (
  permission: TenantPermission,
): permission is TenantRolePermission =>
  partitionTenantRolePermissions([permission]).sectionAdminOnly.length === 0;

export async function applyPermissionDiff(
  database: NodePgDatabase<typeof relations>,
  tenant: { id: string },
  diff: PermissionDiff,
): Promise<void> {
  await database.transaction(async (transaction) => {
    const rolesToUpdate: (typeof schema.roles.$inferSelect)[] = [];
    for (const roleName of [diff.roleName].flat()) {
      const rows = await transaction
        .select()
        .from(schema.roles)
        .where(
          and(
            eq(schema.roles.tenantId, tenant.id),
            eq(schema.roles.name, roleName),
          ),
        )
        .limit(1);
      const role = rows[0];
      if (!role) throw new Error(`Role not found: ${roleName}`);
      rolesToUpdate.push(role);
    }

    for (const role of rolesToUpdate) {
      const removed = new Set<TenantPermission>(diff.remove ?? []);
      if (role.sectionAdminRole) {
        // The built-in role cannot lose a permission. Demote the row of this
        // test tenant to an ordinary role with everything except the removals.
        if (removed.size === 0) continue;
        await transaction
          .update(schema.roles)
          .set({
            permissions: ROLE_GRANTABLE_PERMISSIONS.filter(
              (permission) => !removed.has(permission),
            ),
            sectionAdminRole: false,
          })
          .where(
            and(
              eq(schema.roles.id, role.id),
              eq(schema.roles.tenantId, tenant.id),
            ),
          );
        continue;
      }

      const current = new Set<TenantRolePermission>(role.permissions);
      for (const permission of diff.add ?? []) {
        if (!isRoleGrantable(permission)) {
          throw new Error(
            `Role "${role.name}" cannot store "${permission}"; only the Section Admin role has it.`,
          );
        }
        current.add(permission);
      }
      for (const permission of removed) {
        if (isRoleGrantable(permission)) current.delete(permission);
      }
      await transaction
        .update(schema.roles)
        .set({ permissions: Array.from(current) })
        .where(
          and(
            eq(schema.roles.id, role.id),
            eq(schema.roles.tenantId, tenant.id),
          ),
        );
    }
  });
}
