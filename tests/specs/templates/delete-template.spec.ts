import type { Page } from '@playwright/test';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { and, eq } from 'drizzle-orm';

import { getId } from '../../../helpers/get-id';
import { adminStateFile } from '../../../helpers/user-data';
import { relations } from '../../../src/db/relations';
import * as schema from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/permissions-test';
import { confirmDeleteWithKeyboard } from '../../support/utils/delete-dialog';

type TestDatabase = NodePgDatabase<typeof relations>;

test.setTimeout(120_000);

test.use({ storageState: adminStateFile });

const deleteTemplateButton = (page: Page) =>
  page.getByRole('button', { exact: true, name: 'Delete template' });

const waitForHydratedClick = async (page: Page, name: string) => {
  const control = page.getByRole('button', { exact: true, name });
  await expect(control).toBeVisible({ timeout: 20_000 });
  // The control only works once Angular replaced the server-rendered markup.
  await expect(control).not.toHaveAttribute('jsaction', /click/, {
    timeout: 15_000,
  });
  await expect(control).toBeEnabled();
  return control;
};

// A template no event was created from, in the same category as a seeded one.
const insertUnusedTemplate = async ({
  database,
  registerDatabaseCleanup,
  seededTemplateId,
  tenantId,
}: {
  database: TestDatabase;
  registerDatabaseCleanup: (
    cleanup: (database: TestDatabase) => Promise<void>,
  ) => void;
  seededTemplateId: string;
  tenantId: string;
}) => {
  const seededTemplate = await database.query.eventTemplates.findFirst({
    where: { id: seededTemplateId, tenantId },
  });
  if (!seededTemplate) throw new Error('Expected a seeded template');
  const id = getId();
  // Removes the template if the test fails before deleting it.
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(schema.eventTemplates)
      .where(
        and(
          eq(schema.eventTemplates.id, id),
          eq(schema.eventTemplates.tenantId, tenantId),
        ),
      );
  });
  const [created] = await database
    .insert(schema.eventTemplates)
    .values({
      categoryId: seededTemplate.categoryId,
      description: '<p>Template without events.</p>',
      icon: seededTemplate.icon,
      id,
      tenantId,
      title: `Unused template ${getId().slice(0, 6)}`,
    })
    .returning();
  if (!created) throw new Error('Expected the unused template to be created');
  return created;
};

test('admin deletes a template that no event was created from @templates', async ({
  database,
  page,
  registerDatabaseCleanup,
  templates,
  tenant,
}) => {
  const seededTemplate = templates[0];
  if (!seededTemplate) throw new Error('Expected a seeded template');
  const unused = await insertUnusedTemplate({
    database,
    registerDatabaseCleanup,
    seededTemplateId: seededTemplate.id,
    tenantId: tenant.id,
  });

  await page.goto(`/templates/${unused.id}`);
  await (await waitForHydratedClick(page, 'Delete template')).click();
  const dialog = page.getByRole('dialog', {
    name: `Delete template "${unused.title}"?`,
  });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("This can't be undone.");
  await dialog.getByRole('button', { name: 'Delete template' }).click();

  await expect(page).toHaveURL(/\/templates$/, { timeout: 20_000 });
  await expect(
    page.getByText(`Template "${unused.title}" was deleted`),
  ).toBeVisible();
  await expect(page.getByText(seededTemplate.title).first()).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText(unused.title, { exact: true })).toHaveCount(0);
  const remaining = await database.query.eventTemplates.findFirst({
    where: { id: unused.id, tenantId: tenant.id },
  });
  expect(remaining).toBeUndefined();
});

test('admin deletes a template from the actions menu on a phone @templates', async ({
  database,
  page,
  registerDatabaseCleanup,
  templates,
  tenant,
}) => {
  const seededTemplate = templates[0];
  if (!seededTemplate) throw new Error('Expected a seeded template');
  const unused = await insertUnusedTemplate({
    database,
    registerDatabaseCleanup,
    seededTemplateId: seededTemplate.id,
    tenantId: tenant.id,
  });

  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto(`/templates/${unused.id}`);
  await expect(deleteTemplateButton(page)).toBeHidden();
  await (await waitForHydratedClick(page, 'Open template actions')).click();
  await page.getByRole('menuitem', { name: 'Delete template' }).click();
  const dialog = page.getByRole('dialog', {
    name: `Delete template "${unused.title}"?`,
  });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Delete template' }).click();

  await expect(page).toHaveURL(/\/templates$/, { timeout: 20_000 });
  const remaining = await database.query.eventTemplates.findFirst({
    where: { id: unused.id, tenantId: tenant.id },
  });
  expect(remaining).toBeUndefined();
});

for (const device of ['desktop', 'phone']) {
  test(`deleting a used template on ${device} explains the refusal and restores focus @templates`, async ({
    database,
    page,
    templates,
    tenant,
  }) => {
    const usedTemplate = templates[0];
    if (!usedTemplate) throw new Error('Expected a seeded template');

    const phone = device === 'phone';
    if (phone) await page.setViewportSize({ height: 844, width: 390 });
    await page.goto(`/templates/${usedTemplate.id}`);
    const trigger = await waitForHydratedClick(
      page,
      phone ? 'Open template actions' : 'Delete template',
    );
    const dialog = page.getByRole('dialog', {
      name: `Delete template "${usedTemplate.title}"?`,
    });
    await confirmDeleteWithKeyboard(
      trigger,
      dialog,
      'Delete template',
      phone
        ? page.getByRole('menuitem', { name: 'Delete template' })
        : undefined,
    );

    const reason = dialog.getByRole('alert');
    await expect(reason).toBeVisible({ timeout: 20_000 });
    await expect(reason).toContainText(
      "This template can't be deleted because events were created from it.",
    );
    // A definitive refusal offers no second attempt.
    await expect(
      dialog.getByRole('button', { name: 'Delete template' }),
    ).toHaveCount(0);
    const close = dialog.getByRole('button', { name: 'Close' });
    await expect(close).toBeEnabled();
    await expect(close).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();

    await expect(page).toHaveURL(new RegExp(`/templates/${usedTemplate.id}$`));
    const remaining = await database.query.eventTemplates.findFirst({
      where: { id: usedTemplate.id, tenantId: tenant.id },
    });
    expect(remaining).toBeDefined();
  });
}

test('an admin without the delete permission can still edit but not delete @permissions', async ({
  page,
  permissionOverride,
  templates,
}) => {
  const template = templates[0];
  if (!template) throw new Error('Expected a seeded template');
  await permissionOverride({
    add: [],
    remove: ['templates:delete'],
    roleName: ['Admin', 'Section member'],
  });

  await page.goto(`/templates/${template.id}`);
  const details = page.locator('app-template-details');
  await expect(
    details.getByRole('heading', {
      exact: true,
      level: 1,
      name: template.title,
    }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    details.getByRole('button', { exact: true, name: 'Edit template' }),
  ).toBeVisible();
  await expect(deleteTemplateButton(page)).toHaveCount(0);

  await page.setViewportSize({ height: 844, width: 390 });
  await (await waitForHydratedClick(page, 'Open template actions')).click();
  await expect(
    page.getByRole('menuitem', { name: 'Edit template' }),
  ).toBeVisible();
  await expect(
    page.getByRole('menuitem', { name: 'Delete template' }),
  ).toHaveCount(0);
});

test('admin deletes an empty category @templates', async ({
  database,
  page,
  registerDatabaseCleanup,
  tenant,
}) => {
  const icon = await database.query.icons.findFirst({
    where: { tenantId: tenant.id },
  });
  if (!icon) throw new Error('Expected seeded icons for the category');
  const title = `Empty category ${getId().slice(0, 6)}`;
  const categoryId = getId();
  // Removes the category if the test fails before deleting it.
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(schema.eventTemplateCategories)
      .where(
        and(
          eq(schema.eventTemplateCategories.id, categoryId),
          eq(schema.eventTemplateCategories.tenantId, tenant.id),
        ),
      );
  });
  const [category] = await database
    .insert(schema.eventTemplateCategories)
    .values({
      icon: { iconColor: icon.sourceColor ?? 0, iconName: icon.commonName },
      id: categoryId,
      tenantId: tenant.id,
      title,
    })
    .returning();
  if (!category) throw new Error('Expected the empty category');

  await page.goto('/templates/categories');
  const table = page.getByRole('table');
  await expect(table).toBeVisible({ timeout: 20_000 });
  const row = table.getByRole('row').filter({ hasText: title });
  const deleteButton = row.getByRole('button', {
    exact: true,
    name: `Delete category ${title}`,
  });
  await expect(deleteButton).not.toHaveAttribute('jsaction', /click/, {
    timeout: 15_000,
  });
  await expect(deleteButton).toBeEnabled();
  const dialog = page.getByRole('dialog', {
    name: `Delete template category "${title}"?`,
  });
  await confirmDeleteWithKeyboard(deleteButton, dialog, 'Delete category');

  await expect(dialog).toBeHidden({ timeout: 20_000 });
  const create = page.getByRole('button', { name: 'Create category' });
  await expect(create).toBeEnabled();
  await expect(create).toBeFocused();
  await expect(table.getByRole('row').filter({ hasText: title })).toHaveCount(
    0,
  );
  const remaining = await database.query.eventTemplateCategories.findFirst({
    where: { id: category.id, tenantId: tenant.id },
  });
  expect(remaining).toBeUndefined();
});

test('a category with templates keeps its delete button unavailable and says why @templates', async ({
  database,
  page,
  templateCategories,
  tenant,
}) => {
  const category = templateCategories[0];
  if (!category) throw new Error('Expected a seeded category');
  const templateCount = await database.query.eventTemplates.findMany({
    where: { categoryId: category.id, tenantId: tenant.id },
  });
  expect(templateCount.length).toBeGreaterThan(0);

  await page.goto('/templates/categories');
  const table = page.getByRole('table');
  await expect(table).toBeVisible({ timeout: 20_000 });
  const deleteButton = table
    .getByRole('row')
    .filter({ hasText: category.title })
    .getByRole('button', {
      exact: true,
      name: `Delete category ${category.title}`,
    });
  await expect(deleteButton).toHaveAttribute('aria-disabled', 'true');
  await deleteButton.focus();
  await expect(deleteButton).toHaveAccessibleDescription(
    'Move or delete its templates first',
  );
  await deleteButton.click({ force: true });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const remaining = await database.query.eventTemplateCategories.findFirst({
    where: { id: category.id, tenantId: tenant.id },
  });
  expect(remaining).toBeDefined();
});
