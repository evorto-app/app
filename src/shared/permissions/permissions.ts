import {
  faCalendarDay,
  faFileEdit,
  faGear,
  faLock,
  faMoneyBill,
  faUser,
} from '@fortawesome/duotone-regular-svg-icons';
import { IconDefinition } from '@fortawesome/fontawesome-common-types';
import { Schema } from 'effect';

// Define the permission groups as const
const ADMIN_GROUP = {
  key: 'admin',
  permissions: [
    'manageRoles',
    'changeSettings',
    'managePayments',
    'tax',
  ] as const,
} as const;

const EVENTS_GROUP = {
  key: 'events',
  permissions: [
    'changeAnnouncementDiscovery',
    'cancelRegistrations',
    'create',
    'editAll',
    'review',
    'organizeAll',
    'checkInManually',
    'seeDrafts',
  ] as const,
} as const;

const TEMPLATES_GROUP = {
  key: 'templates',
  permissions: [
    'create',
    'delete',
    'editAll',
    'manageCategories',
    'view',
  ] as const,
} as const;

const USERS_GROUP = {
  key: 'users',
  permissions: ['viewAll', 'assignRoles'] as const,
} as const;

const INTERNAL_GROUP = {
  key: 'internal',
  permissions: ['viewInternalPages', 'manageResources'] as const,
} as const;

const FINANCE_GROUP = {
  key: 'finance',
  permissions: [
    'approveReceipts',
    'manageReceipts',
    'createTransactions',
    'refundReceipts',
    'viewTransactions',
  ] as const,
} as const;

// Union type of all effective permissions and permission checks.
export type Permission =
  | 'receipts:approveOwn'
  | AdminPermissions
  | EventsPermissions
  | FinancePermissions
  | GlobalAdminPermissions
  | InternalPermissions
  | TemplatesPermissions
  | UsersPermissions;

export interface PermissionGroup {
  icon: IconDefinition;
  key: string;
  label: string;
  permissions: PermissionMeta[];
}

export interface PermissionMeta {
  description?: string;
  key: TenantPermission;
  label: string;
}

// Capabilities that can hand out any other tenant capability. Only the
// built-in Section Admin role and platform authority grant them, so they are
// not part of what a custom role can store.
export type SectionAdminPermission = 'admin:manageRoles' | 'users:assignRoles';

// Every tenant-scoped capability a request can hold, plus group wildcards.
// Platform globals are resolved outside tenant roles.
export type TenantPermission = Exclude<Permission, GlobalAdminPermissions>;

// What a custom tenant role can store and grant.
export type TenantRolePermission = Exclude<
  TenantPermission,
  SectionAdminPermission
>;

// Type definitions using the const groups

type AdminPermissions =
  | `${typeof ADMIN_GROUP.key}:${(typeof ADMIN_GROUP.permissions)[number]}`
  | `${typeof ADMIN_GROUP.key}:*`;

type EventsPermissions =
  | `${typeof EVENTS_GROUP.key}:${(typeof EVENTS_GROUP.permissions)[number]}`
  | `${typeof EVENTS_GROUP.key}:*`;

type FinancePermissions =
  | `${typeof FINANCE_GROUP.key}:${(typeof FINANCE_GROUP.permissions)[number]}`
  | `${typeof FINANCE_GROUP.key}:*`;

type GlobalAdminPermissions = `globalAdmin:*` | `globalAdmin:manageTenants`;

type InternalPermissions =
  | `${typeof INTERNAL_GROUP.key}:${(typeof INTERNAL_GROUP.permissions)[number]}`
  | `${typeof INTERNAL_GROUP.key}:*`;

type TemplatesPermissions =
  | `${typeof TEMPLATES_GROUP.key}:${(typeof TEMPLATES_GROUP.permissions)[number]}`
  | `${typeof TEMPLATES_GROUP.key}:*`;

type UsersPermissions =
  | `${typeof USERS_GROUP.key}:${(typeof USERS_GROUP.permissions)[number]}`
  | `${typeof USERS_GROUP.key}:*`;

const PERMISSION_METADATA = {
  'admin:changeSettings': {
    description:
      'Change organization details, sign-up rules, appearance, legal pages, and time zone.',
    label: 'Change organization settings',
  },
  'admin:managePayments': {
    description:
      'View whether paid sign-ups are ready, and manage currency, accepted receipt countries, cancellation refund fees, and ESNcard discounts.',
    label: 'Manage payments',
  },
  'admin:manageRoles': {
    description:
      'Create, change, and delete organization roles, and choose what each role can do. Only Section Admins have this.',
    label: 'Manage roles',
  },
  'admin:tax': {
    description:
      'Manage the tax rates used for paid sign-up choices and add available tax rates to Evorto.',
    label: 'Manage tax rates',
  },
  'events:cancelRegistrations': {
    description:
      'Cancel attendee tickets or unused event add-ons, with an optional refund when one is available.',
    label: 'Cancel tickets and add-ons',
  },
  'events:changeAnnouncementDiscovery': {
    description:
      'Choose which organization roles can find announcements without sign-up choices. People with a direct link can still open them, and this choice does not give members new permissions or send them a message.',
    label: 'Change who can find announcements',
  },
  'events:checkInManually': {
    description:
      'Check in attendees and their guests from the attendee list of events you can organize, without scanning their ticket.',
    label: 'Manual check-in',
  },
  'events:create': {
    description:
      'Create events for the current organization, starting with a blank event or a template.',
    label: 'Create events',
  },
  'events:editAll': {
    description:
      'Edit organization events even when you did not create or organize them.',
    label: 'Edit all events',
  },
  'events:organizeAll': {
    description:
      'Open organizer views, manage event receipts, and check in attendees for any organization event.',
    label: 'Organize all events',
  },
  'events:review': {
    description:
      'Review submitted events and publish them or return them with feedback.',
    label: 'Review events',
  },
  'events:seeDrafts': {
    description:
      'See drafts and events waiting for review that are hidden from normal event lists.',
    label: 'See draft events',
  },
  'finance:approveReceipts': {
    description:
      'Review submitted receipts and approve or reject them for reimbursement.',
    label: 'Approve receipts',
  },
  'finance:createTransactions': {
    description: 'Record money received or spent outside Evorto payments.',
    label: 'Record money received or spent',
  },
  'finance:manageReceipts': {
    description: 'View and submit receipts for any organization event.',
    label: 'Manage receipts',
  },
  'finance:refundReceipts': {
    description: 'Record when an approved receipt has been reimbursed.',
    label: 'Record receipt reimbursements',
  },
  'finance:viewTransactions': {
    description:
      'View money received and spent, including amounts, payment methods, fees, and comments.',
    label: 'View money received and spent',
  },
  'internal:manageResources': {
    description: 'Add, edit, remove, and reorder links in Members Hub.',
    label: 'Manage hub resources',
  },
  'internal:viewInternalPages': {
    description:
      'Open Members Hub to see organization roles and members that are marked for display there.',
    label: 'View Members Hub',
  },
  'receipts:approveOwn': {
    description:
      'Approve receipts you submitted. Also requires Approve receipts under Finance.',
    label: 'Approve own receipts',
  },
  'templates:create': {
    description:
      'Create reusable event templates with default sign-up choices.',
    label: 'Create templates',
  },
  'templates:delete': {
    description:
      'Delete reusable event templates from the current organization.',
    label: 'Delete templates',
  },
  'templates:editAll': {
    description:
      'Edit reusable event templates regardless of who originally created them.',
    label: 'Edit all templates',
  },
  'templates:manageCategories': {
    description:
      'Create and edit the categories used to organize reusable event templates.',
    label: 'Manage template categories',
  },
  'templates:view': {
    description:
      'View reusable event templates and use them while creating events.',
    label: 'View templates',
  },
  'users:assignRoles': {
    description:
      'Give organization roles to members and take them away. Only Section Admins have this.',
    label: 'Assign member roles',
  },
  'users:viewAll': {
    description:
      'View the organization member list, including profile names, email addresses, and role names.',
    label: 'View all members',
  },
} satisfies Record<
  Exclude<TenantPermission, `${string}:*`>,
  Omit<PermissionMeta, 'key'>
>;

const permissionMeta = (key: TenantPermission): PermissionMeta => ({
  key,
  ...PERMISSION_METADATA[key as keyof typeof PERMISSION_METADATA],
});

export const permissionLabel = (permission: Permission): string =>
  PERMISSION_METADATA[permission as keyof typeof PERMISSION_METADATA]?.label ??
  permission;

export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    icon: faGear,
    key: ADMIN_GROUP.key,
    label: 'Admin',
    permissions: ADMIN_GROUP.permissions.map((perm) =>
      permissionMeta(`${ADMIN_GROUP.key}:${perm}` as TenantPermission),
    ),
  },
  {
    icon: faLock,
    key: INTERNAL_GROUP.key,
    label: 'Members Hub',
    permissions: INTERNAL_GROUP.permissions.map((perm) =>
      permissionMeta(`${INTERNAL_GROUP.key}:${perm}` as TenantPermission),
    ),
  },
  {
    icon: faCalendarDay,
    key: EVENTS_GROUP.key,
    label: 'Events',
    permissions: EVENTS_GROUP.permissions.map((perm) =>
      permissionMeta(`${EVENTS_GROUP.key}:${perm}` as TenantPermission),
    ),
  },
  {
    icon: faFileEdit,
    key: TEMPLATES_GROUP.key,
    label: 'Templates',
    permissions: TEMPLATES_GROUP.permissions.map((perm) =>
      permissionMeta(`${TEMPLATES_GROUP.key}:${perm}` as TenantPermission),
    ),
  },
  {
    icon: faUser,
    key: USERS_GROUP.key,
    label: 'Members',
    permissions: USERS_GROUP.permissions.map((perm) =>
      permissionMeta(`${USERS_GROUP.key}:${perm}` as TenantPermission),
    ),
  },
  {
    icon: faMoneyBill,
    key: FINANCE_GROUP.key,
    label: 'Finance',
    permissions: FINANCE_GROUP.permissions.map((perm) =>
      permissionMeta(`${FINANCE_GROUP.key}:${perm}` as TenantPermission),
    ),
  },
  {
    icon: faLock,
    key: 'receipts',
    label: 'Receipt exceptions',
    permissions: [permissionMeta('receipts:approveOwn')],
  },
] as const;

// Get all permission keys as a flat array with proper typing
export const ALL_PERMISSIONS = PERMISSION_GROUPS.flatMap((group) =>
  group.permissions.map((perm) => perm.key),
) satisfies TenantPermission[];

const isSectionAdminPermission = (
  permission: Permission,
): permission is SectionAdminPermission =>
  permission === 'admin:manageRoles' || permission === 'users:assignRoles';

const isRoleGrantablePermission = (
  permission: TenantPermission,
): permission is TenantRolePermission => !isSectionAdminPermission(permission);

// The concrete permissions a custom role can grant.
export const ROLE_GRANTABLE_PERMISSIONS = ALL_PERMISSIONS.filter((permission) =>
  isRoleGrantablePermission(permission),
);

export interface RolePermissionGroup extends Omit<
  PermissionGroup,
  'permissions'
> {
  permissions: (Omit<PermissionMeta, 'key'> & { key: TenantRolePermission })[];
}

export const ROLE_GRANTABLE_PERMISSION_GROUPS: RolePermissionGroup[] =
  PERMISSION_GROUPS.map((group) => ({
    ...group,
    permissions: group.permissions.flatMap((permission) =>
      isRoleGrantablePermission(permission.key)
        ? [{ ...permission, key: permission.key }]
        : [],
    ),
  })).filter((group) => group.permissions.length > 0);

const PERMISSION_GROUP_WILDCARDS = [
  'admin:*',
  'events:*',
  'finance:*',
  'internal:*',
  'templates:*',
  'users:*',
] as const satisfies readonly TenantRolePermission[];

const TENANT_ROLE_PERMISSION_LITERALS = [
  ...PERMISSION_GROUP_WILDCARDS,
  ...ROLE_GRANTABLE_PERMISSIONS,
] as const satisfies readonly TenantRolePermission[];

const TENANT_PERMISSION_LITERALS = [
  ...PERMISSION_GROUP_WILDCARDS,
  ...ALL_PERMISSIONS,
] as const satisfies readonly TenantPermission[];

export const TenantRolePermissionSchema = Schema.Union(
  TENANT_ROLE_PERMISSION_LITERALS.map((permission) =>
    Schema.Literal(permission),
  ),
);

export const TenantPermissionSchema = Schema.Union(
  TENANT_PERMISSION_LITERALS.map((permission) => Schema.Literal(permission)),
);

const decodePersistedRoleGrants = Schema.decodeUnknownSync(
  Schema.Array(TenantRolePermissionSchema),
);

/**
 * The capabilities one persisted role grants. The built-in Section Admin role
 * stores no grants: it resolves to the current permission list, so a permission
 * added later applies without touching stored roles. Every other role must
 * store only grants a custom role can hold; anything else fails loudly.
 */
export const resolveRolePermissions = (role: {
  readonly permissions: unknown;
  readonly sectionAdminRole: boolean;
}): readonly TenantPermission[] =>
  role.sectionAdminRole
    ? ALL_PERMISSIONS
    : decodePersistedRoleGrants(role.permissions);

const isPlatformGlobalPermission = (
  permission: Permission,
): permission is GlobalAdminPermissions =>
  permission === 'globalAdmin:*' || permission === 'globalAdmin:manageTenants';

export const partitionTenantRolePermissions = (
  permissions: readonly Permission[],
): {
  accepted: TenantRolePermission[];
  platformOnly: GlobalAdminPermissions[];
  sectionAdminOnly: SectionAdminPermission[];
} => {
  const accepted: TenantRolePermission[] = [];
  const platformOnly: GlobalAdminPermissions[] = [];
  const sectionAdminOnly: SectionAdminPermission[] = [];

  for (const permission of permissions) {
    if (isPlatformGlobalPermission(permission)) {
      platformOnly.push(permission);
    } else if (isSectionAdminPermission(permission)) {
      sectionAdminOnly.push(permission);
    } else {
      accepted.push(permission);
    }
  }

  return { accepted, platformOnly, sectionAdminOnly };
};

const PERMISSION_LITERALS = [
  ...TENANT_PERMISSION_LITERALS,
  'globalAdmin:*',
  'globalAdmin:manageTenants',
] as const satisfies readonly Permission[];

export const PermissionSchema = Schema.Union(
  PERMISSION_LITERALS.map((permission) => Schema.Literal(permission)),
);

export const PERMISSION_DEPENDENCIES: Partial<
  Record<TenantPermission, TenantRolePermission[]>
> = Object.fromEntries(
  PERMISSION_GROUPS.flatMap((group) =>
    group.permissions.map((perm) => {
      switch (perm.key) {
        case 'events:create':
        case 'templates:create':
        case 'templates:editAll':
        case 'templates:manageCategories': {
          return [perm.key, ['templates:view']];
        }
        case 'events:review': {
          return [perm.key, ['events:seeDrafts']];
        }
        case 'users:assignRoles': {
          return [perm.key, ['users:viewAll']];
        }
        default: {
          return [perm.key, []];
        }
      }
    }),
  ),
) as Partial<Record<TenantPermission, TenantRolePermission[]>>;

export const includesPermission = (
  permission: Permission,
  permissions: readonly Permission[],
): boolean => {
  if (isPlatformGlobalPermission(permission)) {
    return (
      permissions.includes('globalAdmin:*') ||
      permissions.includes(permission) ||
      (permission === 'globalAdmin:*' &&
        permissions.some((granted) => isPlatformGlobalPermission(granted)))
    );
  }

  const effectivePermissions = new Set<Permission>(permissions);
  const pendingPermissions = [...permissions];
  while (pendingPermissions.length > 0) {
    const granted = pendingPermissions.pop();
    if (granted === undefined || isPlatformGlobalPermission(granted)) continue;

    const impliedPermissions = [
      ...(granted.endsWith(':*')
        ? ROLE_GRANTABLE_PERMISSIONS.filter((concretePermission) =>
            concretePermission.startsWith(granted.slice(0, -1)),
          )
        : []),
      ...(PERMISSION_DEPENDENCIES[granted] ?? []),
    ];
    for (const impliedPermission of impliedPermissions) {
      if (effectivePermissions.has(impliedPermission)) {
        continue;
      }

      effectivePermissions.add(impliedPermission);
      pendingPermissions.push(impliedPermission);
    }
  }

  return permission.endsWith(':*')
    ? [...effectivePermissions].some((granted) =>
        granted.startsWith(permission.slice(0, -1)),
      )
    : effectivePermissions.has(permission);
};
