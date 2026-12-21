import { Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import {
  ALL_PERMISSIONS,
  includesPermission,
  partitionTenantRolePermissions,
  PERMISSION_GROUPS,
  permissionLabel,
  PermissionSchema,
  resolveRolePermissions,
  TenantPermissionSchema,
  TenantRolePermissionSchema,
} from './permissions';

it('keeps own receipt approval explicit outside finance and available to all-permissions admins', () => {
  const permission = Schema.decodeUnknownSync(TenantRolePermissionSchema)(
    'receipts:approveOwn',
  );
  expect(includesPermission(permission, ['finance:*'])).toBe(false);
  const previousGrants = ALL_PERMISSIONS.filter(
    (grant) => grant !== permission,
  );
  expect(includesPermission(permission, previousGrants)).toBe(false);
  expect(includesPermission(permission, ALL_PERMISSIONS)).toBe(true);
  expect(includesPermission('finance:approveReceipts', [permission])).toBe(
    false,
  );
});

describe('event discovery permissions', () => {
  it('rejects retired listing permissions at both permission boundaries', () => {
    for (const permission of [
      'events:changeListing',
      'events:seeUnlisted',
      'events:viewPublic',
    ]) {
      expect(() =>
        Schema.decodeUnknownSync(PermissionSchema)(permission),
      ).toThrow();
      expect(() =>
        Schema.decodeUnknownSync(TenantRolePermissionSchema)(permission),
      ).toThrow();
    }
  });

  it('exposes announcement discovery as an explicit tenant capability', () => {
    const permission = 'events:changeAnnouncementDiscovery';
    expect(Schema.decodeUnknownSync(PermissionSchema)(permission)).toBe(
      permission,
    );
    expect(
      Schema.decodeUnknownSync(TenantRolePermissionSchema)(permission),
    ).toBe(permission);
    expect(permissionLabel(permission)).toBe(
      'Change who can find announcements',
    );
  });

  it('keeps announcement discovery separate from review and editing', () => {
    expect(
      includesPermission('events:changeAnnouncementDiscovery', [
        'events:changeAnnouncementDiscovery',
      ]),
    ).toBe(true);
    for (const permission of ['events:review', 'events:editAll'] as const) {
      expect(
        includesPermission(permission, ['events:changeAnnouncementDiscovery']),
      ).toBe(false);
    }
    expect(includesPermission('events:seeDrafts', ['events:review'])).toBe(
      true,
    );
  });
});

describe('PermissionSchema', () => {
  it('rejects the retired tax alias at both permission boundaries', () => {
    expect(() =>
      Schema.decodeUnknownSync(PermissionSchema)('admin:manageTaxes'),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(TenantRolePermissionSchema)('admin:manageTaxes'),
    ).toThrow();
  });

  it('encodes permissions as their string literal values', () => {
    const encoded = Schema.encodeSync(Schema.Array(PermissionSchema))([
      'admin:manageRoles',
      'globalAdmin:manageTenants',
    ]);

    expect(encoded).toEqual(['admin:manageRoles', 'globalAdmin:manageTenants']);
  });

  it('decodes every configured permission', () => {
    expect(
      Schema.decodeUnknownSync(Schema.Array(PermissionSchema))([
        ...ALL_PERMISSIONS,
        'globalAdmin:*',
        'globalAdmin:manageTenants',
      ]),
    ).toContain('events:create');
  });
});

describe('TenantRolePermissionSchema', () => {
  it('accepts concrete tenant permissions and tenant wildcards', () => {
    expect(
      Schema.decodeUnknownSync(Schema.Array(TenantRolePermissionSchema))([
        'events:create',
        'events:*',
        'admin:tax',
      ]),
    ).toEqual(['events:create', 'events:*', 'admin:tax']);
  });

  it('rejects both platform-global permissions', () => {
    for (const permission of ['globalAdmin:*', 'globalAdmin:manageTenants']) {
      expect(() =>
        Schema.decodeUnknownSync(TenantRolePermissionSchema)(permission),
      ).toThrow();
    }
  });

  it('partitions platform-global permissions from tenant role write input', () => {
    expect(
      partitionTenantRolePermissions([
        'events:create',
        'events:*',
        'globalAdmin:*',
        'globalAdmin:manageTenants',
      ]),
    ).toEqual({
      accepted: ['events:create', 'events:*'],
      platformOnly: ['globalAdmin:*', 'globalAdmin:manageTenants'],
      sectionAdminOnly: [],
    });
  });

  it('partitions the Section Admin permissions from the rest', () => {
    expect(
      partitionTenantRolePermissions([
        'events:create',
        'admin:manageRoles',
        'users:assignRoles',
        'globalAdmin:*',
      ]),
    ).toEqual({
      accepted: ['events:create'],
      platformOnly: ['globalAdmin:*'],
      sectionAdminOnly: ['admin:manageRoles', 'users:assignRoles'],
    });
  });

  it('rejects the Section Admin permissions but keeps wildcards', () => {
    for (const permission of ['admin:manageRoles', 'users:assignRoles']) {
      expect(() =>
        Schema.decodeUnknownSync(TenantRolePermissionSchema)(permission),
      ).toThrow();
      expect(Schema.decodeUnknownSync(TenantPermissionSchema)(permission)).toBe(
        permission,
      );
    }
    expect(
      Schema.decodeUnknownSync(TenantRolePermissionSchema)('admin:*'),
    ).toBe('admin:*');
  });

  it('does not let group wildcards imply the Section Admin permissions', () => {
    for (const permission of [
      'admin:manageRoles',
      'users:assignRoles',
    ] as const) {
      expect(includesPermission(permission, ['admin:*', 'users:*'])).toBe(
        false,
      );
    }
    expect(includesPermission('admin:tax', ['admin:*'])).toBe(true);
  });
});

describe('resolveRolePermissions', () => {
  it('resolves the Section Admin role to every tenant permission', () => {
    const resolved = resolveRolePermissions({
      permissions: [],
      sectionAdminRole: true,
    });

    expect(resolved).toEqual(ALL_PERMISSIONS);
    expect(resolved).toEqual(
      expect.arrayContaining(['admin:manageRoles', 'users:assignRoles']),
    );
    expect(new Set(resolved).size).toBe(resolved.length);
  });

  it('returns the stored grants of a regular role', () => {
    expect(
      resolveRolePermissions({
        permissions: ['events:create', 'events:*'],
        sectionAdminRole: false,
      }),
    ).toEqual(['events:create', 'events:*']);
  });

  it('fails for a regular role that stores a Section Admin permission', () => {
    expect(() =>
      resolveRolePermissions({
        permissions: ['events:create', 'admin:manageRoles'],
        sectionAdminRole: false,
      }),
    ).toThrow();
  });
});

describe('PERMISSION_GROUPS', () => {
  it('describes payment permissions in product language', () => {
    const adminGroup = PERMISSION_GROUPS.find((group) => group.key === 'admin');

    expect(adminGroup?.permissions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'admin:changeSettings',
          label: 'Change organization settings',
        }),
        expect.objectContaining({
          description:
            'View whether paid sign-ups are ready, and manage currency, accepted receipt countries, cancellation refund fees, and ESNcard discounts.',
          key: 'admin:managePayments',
          label: 'Manage payments',
        }),
        expect.objectContaining({
          key: 'admin:tax',
          label: 'Manage tax rates',
        }),
      ]),
    );
  });

  it('defines admin-facing labels and descriptions for every visible permission', () => {
    for (const permission of PERMISSION_GROUPS.flatMap(
      (group) => group.permissions,
    )) {
      expect(permission.label).not.toContain(':');
      expect(permission.label.trim().length).toBeGreaterThan(0);
      expect(permission.description?.trim().length).toBeGreaterThan(0);
    }
  });

  it('describes the implemented role-assignment capability explicitly', () => {
    const usersGroup = PERMISSION_GROUPS.find((group) => group.key === 'users');
    expect(usersGroup?.permissions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          description: expect.stringContaining('Only Section Admins'),
          key: 'users:assignRoles',
          label: 'Assign member roles',
        }),
      ]),
    );
  });

  it('describes Members Hub access in product language', () => {
    const membersHubGroup = PERMISSION_GROUPS.find(
      (group) => group.key === 'internal',
    );

    expect(membersHubGroup).toMatchObject({
      label: 'Members Hub',
      permissions: expect.arrayContaining([
        {
          description:
            'Open Members Hub to see organization roles and members that are marked for display there.',
          key: 'internal:viewInternalPages',
          label: 'View Members Hub',
        },
      ]),
    });
  });
});

describe('permissionLabel', () => {
  it('returns admin-facing labels for dependency copy', () => {
    expect(permissionLabel('templates:view')).toBe('View templates');
    expect(permissionLabel('events:seeDrafts')).toBe('See draft events');
    expect(permissionLabel('internal:viewInternalPages')).toBe(
      'View Members Hub',
    );
  });

  it('falls back to the key for technical permissions that are not role-form entries', () => {
    expect(permissionLabel('globalAdmin:manageTenants')).toBe(
      'globalAdmin:manageTenants',
    );
  });
});

describe('includesPermission', () => {
  it('grants payment management without organization settings or tax authority', () => {
    const permission = 'admin:managePayments';
    expect(Schema.decodeUnknownSync(PermissionSchema)(permission)).toBe(
      permission,
    );
    expect(
      Schema.decodeUnknownSync(TenantRolePermissionSchema)(permission),
    ).toBe(permission);
    expect(includesPermission(permission, [permission])).toBe(true);
    expect(includesPermission(permission, ['admin:*'])).toBe(true);
    expect(includesPermission(permission, ['admin:changeSettings'])).toBe(
      false,
    );
    expect(includesPermission('admin:changeSettings', [permission])).toBe(
      false,
    );
    expect(includesPermission('admin:tax', [permission])).toBe(false);
  });

  it('allows direct permissions', () => {
    expect(includesPermission('templates:view', ['templates:view'])).toBe(true);
  });

  it('allows configured permission dependencies', () => {
    expect(includesPermission('templates:view', ['events:create'])).toBe(true);
  });

  it.each([
    'templates:create',
    'templates:editAll',
    'templates:manageCategories',
  ] as const)('%s grants viewing without other template actions', (grant) => {
    expect(includesPermission('templates:view', [grant])).toBe(true);
    for (const permission of [
      'templates:create',
      'templates:delete',
      'templates:editAll',
      'templates:manageCategories',
    ] as const) {
      expect(includesPermission(permission, [grant])).toBe(
        permission === grant,
      );
    }
  });

  it('keeps viewing from granting template management', () => {
    for (const permission of [
      'templates:create',
      'templates:delete',
      'templates:editAll',
      'templates:manageCategories',
    ] as const) {
      expect(includesPermission(permission, ['templates:view'])).toBe(false);
    }
  });

  it('keeps the current tax grant limited to tax authority', () => {
    expect(includesPermission('admin:tax', ['admin:tax'])).toBe(true);
    expect(includesPermission('admin:*', ['admin:tax'])).toBe(true);
    expect(includesPermission('admin:manageRoles', ['admin:tax'])).toBe(false);
  });

  it('keeps tax authority within the tenant admin wildcard', () => {
    expect(includesPermission('admin:tax', ['admin:*'])).toBe(true);
    expect(includesPermission('admin:tax', ['globalAdmin:*'])).toBe(false);
  });

  it('keeps implied template access visible through group checks', () => {
    expect(includesPermission('templates:*', ['events:create'])).toBe(true);
    expect(includesPermission('templates:create', ['events:create'])).toBe(
      false,
    );
  });

  it('resolves dependencies of concrete permissions granted by a wildcard', () => {
    expect(includesPermission('templates:view', ['events:*'])).toBe(true);
    expect(includesPermission('templates:*', ['events:*'])).toBe(true);
    expect(includesPermission('templates:create', ['events:*'])).toBe(false);
  });

  it('keeps platform authority separate from tenant permissions', () => {
    for (const permission of ALL_PERMISSIONS) {
      expect(includesPermission(permission, ['globalAdmin:*'])).toBe(false);
      expect(
        includesPermission(permission, ['globalAdmin:manageTenants']),
      ).toBe(false);
    }
    expect(
      includesPermission('globalAdmin:manageTenants', ALL_PERMISSIONS),
    ).toBe(false);
    expect(includesPermission('globalAdmin:*', ALL_PERMISSIONS)).toBe(false);
  });

  it('allows group wildcard checks against concrete permissions', () => {
    expect(includesPermission('templates:*', ['templates:view'])).toBe(true);
  });

  it('allows concrete permission checks against granted group wildcards', () => {
    expect(
      includesPermission('globalAdmin:manageTenants', ['globalAdmin:*']),
    ).toBe(true);
  });

  it('rejects unrelated permissions', () => {
    expect(includesPermission('templates:create', ['templates:view'])).toBe(
      false,
    );
  });
});
