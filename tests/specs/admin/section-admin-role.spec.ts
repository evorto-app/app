import type { Locator, Page } from '@playwright/test';

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { and, eq, inArray } from 'drizzle-orm';

import {
  adminStateFile,
  gaStateFile,
  userStateFile,
  usersToAuthenticate,
} from '../../../helpers/user-data';
import { relations } from '../../../src/db/relations';
import * as schema from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/parallel-test';
import { openAuthenticatedTestPage } from '../../support/utils/authenticated-test-page';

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

const findMember = async (
  database: TestDatabase,
  tenantId: string,
  storageState: string,
) => {
  const member = usersToAuthenticate.find(
    (candidate) => candidate.stateFile === storageState,
  );
  if (!member) throw new Error('Expected a seeded member');
  const membership = await database.query.usersToTenants.findFirst({
    where: { tenantId, userId: member.id },
  });
  if (!membership) throw new Error('Expected a seeded membership');
  return { member, membership };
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
  const { member, membership } = await findMember(
    database,
    tenant.id,
    adminStateFile,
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

  const { roleSelect } = await openMemberRow(page, member.email);
  await expect(roleSelect).toContainText('Section Admin');
  await toggleSectionAdminOption(page, roleSelect, true);

  await expect(page.getByText(lastSectionAdminMessage)).toBeVisible();
  await expect(roleSelect).toContainText('Section Admin');
  expect(await readAssignedRoleIds(database, membership.id)).toEqual(
    savedRoleIds,
  );

  const reloaded = await openMemberRow(page, member.email);
  await expect(reloaded.roleSelect).toContainText('Section Admin');
});

const appoint = async (page: Page, email: string) => {
  const { roleSelect } = await openMemberRow(page, email);
  await toggleSectionAdminOption(page, roleSelect, false);
  await expect(page.getByText('Member roles updated')).toBeVisible();
  await expect((await openMemberRow(page, email)).roleSelect).toContainText(
    'Section Admin',
  );
};

const expectRoleManagement = async (page: Page, allowed: boolean) => {
  await page.goto('/admin/roles');
  if (allowed) {
    await expect(
      page
        .locator('app-role-list a')
        .filter({ hasText: 'Create role' })
        .first(),
    ).toBeVisible();
  } else {
    await expect(page).toHaveURL(/\/403(?:\?|$)/);
  }
};

for (const onlyRole of [true, false]) {
  const title = onlyRole
    ? 'platform appoints the first Section Admin and a successor clears their only role'
    : 'a Section Admin appoints a successor and steps down keeping other roles';
  test(`${title} @admin @permissions`, async ({
    baseURL,
    browser,
    database,
    page,
    registerDatabaseCleanup,
    tenant,
    testClock,
  }) => {
    if (!baseURL) throw new Error('Expected a configured Playwright baseURL');
    const session = {
      baseUrl: baseURL,
      browser,
      tenantDomain: tenant.domain,
      testClock,
    };
    const role = await findSectionAdminRole(database, tenant.id);
    const outgoing = await findMember(database, tenant.id, adminStateFile);
    const successor = await findMember(database, tenant.id, userStateFile);
    const outgoingId = outgoing.membership.id;
    const successorId = successor.membership.id;
    const assignments = schema.rolesToTenantUsers;
    const memberRoles = and(
      eq(assignments.tenantId, tenant.id),
      inArray(assignments.userTenantId, [outgoingId, successorId]),
    );
    const original = await database
      .select()
      .from(assignments)
      .where(memberRoles);
    expect(
      original.some(
        (row) => row.roleId === role.id && row.userTenantId === outgoingId,
      ),
    ).toBe(true);
    registerDatabaseCleanup(async (db) => {
      await db.transaction(async (tx) => {
        await tx.delete(assignments).where(memberRoles);
        await tx.insert(assignments).values(original);
      });
    });
    const originalRoles = (id: string) =>
      original
        .filter((row) => row.userTenantId === id)
        .map((row) => row.roleId)
        .sort();
    const retained = originalRoles(outgoingId).filter((id) => id !== role.id);
    expect(retained.length).toBeGreaterThan(0);
    const successorRoles = originalRoles(successorId);
    expect(successorRoles).not.toContain(role.id);

    if (onlyRole) {
      // Reproduce a joined member without roles in a section awaiting its first appointment.
      await database
        .delete(assignments)
        .where(
          and(
            eq(assignments.tenantId, tenant.id),
            eq(assignments.userTenantId, outgoingId),
          ),
        );
      expect(
        await database
          .select()
          .from(assignments)
          .where(eq(assignments.roleId, role.id)),
      ).toEqual([]);
      await expectRoleManagement(page, false);
      const platform = await openAuthenticatedTestPage({
        ...session,
        storageState: gaStateFile,
      });
      try {
        await appoint(platform.page, outgoing.member.email);
      } finally {
        await platform.close();
      }
      expect(await readAssignedRoleIds(database, outgoingId)).toEqual([
        role.id,
      ]);
    }

    await expectRoleManagement(page, true);
    const expectedSuccessorRoles = [...successorRoles, role.id].sort();
    const next = await openAuthenticatedTestPage({
      ...session,
      storageState: userStateFile,
    });
    try {
      await expectRoleManagement(next.page, false);
      await appoint(page, successor.member.email);
      expect(await readAssignedRoleIds(database, successorId)).toEqual(
        expectedSuccessorRoles,
      );
      await expectRoleManagement(next.page, true);
      const { roleSelect } = await openMemberRow(page, outgoing.member.email);
      await toggleSectionAdminOption(page, roleSelect, true);
      if (onlyRole) {
        await expect(
          page.getByText('You cannot remove all of your own roles.'),
        ).toBeVisible();
        await expect(roleSelect).toContainText('Section Admin');
        expect(await readAssignedRoleIds(database, outgoingId)).toEqual([
          role.id,
        ]);
        await expectRoleManagement(page, true);
        const row = await openMemberRow(next.page, outgoing.member.email);
        await toggleSectionAdminOption(next.page, row.roleSelect, true);
        await expect(next.page.getByText('Member roles updated')).toBeVisible();
      } else {
        // The retained seed roles do not grant directory access. Check the
        // automatic reload before any test navigation can refresh permissions.
        await expect(page).toHaveURL(/\/403(?:\?|$)/);
        await expect(
          page.getByRole('combobox', { name: 'Assigned roles' }),
        ).toHaveCount(0);
      }
      await expectRoleManagement(page, false);
      expect(await readAssignedRoleIds(database, outgoingId)).toEqual(
        onlyRole ? [] : retained,
      );
      expect(await readAssignedRoleIds(database, successorId)).toEqual(
        expectedSuccessorRoles,
      );
      await expectRoleManagement(next.page, true);
    } finally {
      await next.close();
    }
  });
}
