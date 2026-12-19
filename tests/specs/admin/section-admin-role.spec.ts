import type { Locator, Page } from '@playwright/test';

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { and, eq } from 'drizzle-orm';

import {
  adminStateFile,
  usersToAuthenticate,
} from '../../../helpers/user-data';
import { relations } from '../../../src/db/relations';
import * as schema from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/parallel-test';
import {
  seedUserRoleAssignmentScenario,
  type UserRoleAssignmentScenario,
} from '../../support/utils/user-role-assignment-scenario';

type TestDatabase = NodePgDatabase<typeof relations>;

test.setTimeout(120_000);

test.use({ storageState: adminStateFile });

const sectionAdminExplanation =
  "Section Admins have every permission in this organization, including ones added later. This role can't be changed.";
const lastSectionAdminMessage =
  'Every organization needs at least one Section Admin. Give someone else the Section Admin role first.';

const findSectionAdminRole = async (
  database: TestDatabase,
  tenantId: string,
) => {
  const role = await database.query.roles.findFirst({
    where: { sectionAdminRole: true, tenantId },
  });
  if (!role) throw new Error('Expected the built-in Section Admin role');
  return role;
};

const openMemberRow = async (
  page: Page,
  email: string,
): Promise<{ roleSelect: Locator }> => {
  await page.goto('/admin/users');
  await expect(
    page.getByRole('heading', { name: 'All members' }),
  ).toBeVisible();
  await expect(page.locator('[ngh]')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByRole('table')).toBeVisible({ timeout: 15_000 });
  const searchInput = page.getByPlaceholder('Name or email');
  await expect(searchInput).not.toHaveAttribute('jsaction', /input/, {
    timeout: 20_000,
  });
  await searchInput.fill(email);
  await expect(searchInput).toHaveValue(email);
  const userRow = page
    .getByRole('row')
    .filter({ has: page.getByText(email, { exact: true }) });
  await expect(userRow).toBeVisible({ timeout: 15_000 });
  return {
    roleSelect: userRow.getByRole('combobox', { name: 'Assigned roles' }),
  };
};

const toggleSectionAdminOption = async (
  page: Page,
  roleSelect: Locator,
  expectedSelected: boolean,
): Promise<void> => {
  await expect(roleSelect).toBeEnabled();
  await roleSelect.press('Enter');
  await expect(roleSelect).toHaveAttribute('aria-expanded', 'true');
  const option = page.getByRole('option', {
    exact: true,
    name: 'Section Admin',
  });
  await expect(option).toHaveAttribute(
    'aria-selected',
    String(expectedSelected),
  );
  await option.click();
  await page.keyboard.press('Escape');
};

const readAssignedRoleIds = async (
  database: TestDatabase,
  userTenantId: string,
): Promise<string[]> => {
  const assignments = await database
    .select({ roleId: schema.rolesToTenantUsers.roleId })
    .from(schema.rolesToTenantUsers)
    .where(eq(schema.rolesToTenantUsers.userTenantId, userTenantId));
  return assignments.map((assignment) => assignment.roleId).sort();
};

const findAdministratorMembership = async (
  database: TestDatabase,
  tenantId: string,
) => {
  const administrator = usersToAuthenticate.find(
    (candidate) => candidate.roles === 'admin',
  );
  if (!administrator) throw new Error('Expected a seeded administrator');
  const membership = await database.query.usersToTenants.findFirst({
    where: { tenantId, userId: administrator.id },
  });
  if (!membership) throw new Error('Expected the administrator membership');
  return { administrator, membership };
};

test('marks the built-in Section Admin role and keeps it read-only @admin @permissions', async ({
  database,
  page,
  tenant,
}) => {
  const sectionAdminRole = await findSectionAdminRole(database, tenant.id);

  await page.goto('/admin/roles');
  const roleLink = page.getByRole('link', { name: /Section Admin/ });
  await expect(roleLink).toBeVisible();
  await expect(page.getByText('Built-in', { exact: true })).toBeVisible();

  await roleLink.click();
  await expect(
    page.getByRole('heading', { name: 'Section Admin' }),
  ).toBeVisible();
  const roleDetails = page.locator('app-role-details');
  await expect(roleDetails.getByText(sectionAdminExplanation)).toBeVisible();
  await expect(
    roleDetails.getByRole('link', { name: 'Edit role' }),
  ).toHaveCount(0);

  await page.goto(`/admin/roles/${sectionAdminRole.id}/edit`);
  await expect(page.getByText(sectionAdminExplanation)).toBeVisible();
  await expect(page.locator('app-role-form')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save role' })).toHaveCount(0);

  const storedRole = await findSectionAdminRole(database, tenant.id);
  expect(storedRole.permissions).toEqual([]);
});

test('keeps the last Section Admin when the role is removed @admin @permissions', async ({
  database,
  page,
  tenant,
}) => {
  const sectionAdminRole = await findSectionAdminRole(database, tenant.id);
  const { administrator, membership } = await findAdministratorMembership(
    database,
    tenant.id,
  );
  const holders = await database
    .select({ userTenantId: schema.rolesToTenantUsers.userTenantId })
    .from(schema.rolesToTenantUsers)
    .where(
      and(
        eq(schema.rolesToTenantUsers.roleId, sectionAdminRole.id),
        eq(schema.rolesToTenantUsers.tenantId, tenant.id),
      ),
    );
  expect(holders).toEqual([{ userTenantId: membership.id }]);
  const savedRoleIds = await readAssignedRoleIds(database, membership.id);
  expect(savedRoleIds).toContain(sectionAdminRole.id);

  const { roleSelect } = await openMemberRow(page, administrator.email);
  await expect(roleSelect).toContainText('Section Admin');
  await toggleSectionAdminOption(page, roleSelect, true);

  await expect(page.getByText(lastSectionAdminMessage)).toBeVisible();
  await expect(roleSelect).toContainText('Section Admin');
  expect(await readAssignedRoleIds(database, membership.id)).toEqual(
    savedRoleIds,
  );

  const reloaded = await openMemberRow(page, administrator.email);
  await expect(reloaded.roleSelect).toContainText('Section Admin');
});

test('lets a Section Admin step down once another member holds the role @admin @permissions', async ({
  database,
  page,
  registerDatabaseCleanup,
  tenant,
}) => {
  const sectionAdminRole = await findSectionAdminRole(database, tenant.id);
  const { administrator, membership } = await findAdministratorMembership(
    database,
    tenant.id,
  );
  const successor: UserRoleAssignmentScenario =
    await seedUserRoleAssignmentScenario({
      database,
      initiallyAssigned: true,
      roleName: 'Successor support',
      tenant,
      userEmail: 'successor.section-admin@evorto.test',
    });
  registerDatabaseCleanup(successor.cleanup);
  await database.insert(schema.rolesToTenantUsers).values({
    roleId: sectionAdminRole.id,
    tenantId: tenant.id,
    userTenantId: successor.userTenantId,
  });

  const { roleSelect } = await openMemberRow(page, administrator.email);
  await toggleSectionAdminOption(page, roleSelect, true);

  await expect(page.getByText('Member roles updated')).toBeVisible();
  await expect
    .poll(() => readAssignedRoleIds(database, membership.id))
    .not.toContain(sectionAdminRole.id);
  expect(await readAssignedRoleIds(database, successor.userTenantId)).toContain(
    sectionAdminRole.id,
  );
});
