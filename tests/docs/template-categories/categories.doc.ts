import { and, eq } from 'drizzle-orm';

import { adminStateFile } from '../../../helpers/user-data';
import * as schema from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/parallel-test';
import { takeScreenshot } from '../../support/reporters/documentation-reporter';

test.use({ storageState: adminStateFile });

test('Manage template categories', async ({
  database,
  page,
  tenant,
  registerDatabaseCleanup,
}, testInfo) => {
  const categoryTitle = 'Outdoor activities';
  const updatedCategoryTitle = 'Outdoor adventures';

  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(schema.eventTemplateCategories)
      .where(
        and(
          eq(schema.eventTemplateCategories.tenantId, tenant.id),
          eq(schema.eventTemplateCategories.title, categoryTitle),
        ),
      );
  });
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(schema.eventTemplateCategories)
      .where(
        and(
          eq(schema.eventTemplateCategories.tenantId, tenant.id),
          eq(schema.eventTemplateCategories.title, updatedCategoryTitle),
        ),
      );
  });
  {
    await page.goto('.');
    await testInfo.attach('markdown', {
      body: `
{% callout type="note" title="Who can do this" %}
You need **Manage template categories** access to create and edit categories.
{% /callout %}
Template categories keep related templates together and make them easier for members to find.

Members who can view templates without **Manage template categories** access can still open the category overview through **View categories**. They can browse categories but cannot create or edit them, and the page tells them to ask an administrator for access.

Start on **Templates**, open the list actions menu next to the search button and select **Manage categories**. Here you can see an overview of the existing template categories.
Select **Create category** to create a new category.`,
    });
    await page.getByRole('link', { name: 'Templates' }).click();
    const listActions = page.getByRole('button', {
      name: 'Open template list actions',
    });
    await expect(listActions).not.toHaveAttribute('jsaction', /click/);
    await listActions.click();
    await page.getByRole('menuitem', { name: 'Manage categories' }).click();
    const categoriesTable = page.getByRole('table');
    await expect(categoriesTable).toBeVisible();
    const createCategoryButton = page.getByRole('button', {
      name: 'Create category',
    });
    await takeScreenshot(
      testInfo,
      createCategoryButton,
      page,
      'Template categories page with the Create category action',
    );
    await expect(createCategoryButton).not.toHaveAttribute(
      'jsaction',
      /click/,
      { timeout: 15_000 },
    );
    await expect(createCategoryButton).toBeEnabled();
    await createCategoryButton.click();
    await expect(
      page.getByRole('textbox', { name: 'Category title' }),
    ).toBeVisible();
    await testInfo.attach('markdown', {
      body: `
Review or choose an icon, enter the **Category title**, and select **Save**. The new category appears in the list.`,
    });
    await page
      .getByRole('textbox', { name: 'Category title' })
      .fill(categoryTitle);
    await page.getByRole('button', { name: 'Save' }).click();

    const categoryRow = categoriesTable
      .getByRole('row')
      .filter({ hasText: categoryTitle })
      .first();
    await expect(categoryRow).toBeVisible();

    const createdCategory =
      await database.query.eventTemplateCategories.findFirst({
        where: {
          tenantId: tenant.id,
          title: categoryTitle,
        },
      });
    if (!createdCategory) {
      throw new Error(
        'Expected generated category docs to persist the category',
      );
    }
    await testInfo.attach('markdown', {
      body: `
To change a category's title or icon, find it in the list, select **Edit**, make the changes, and select **Save**.`,
    });

    const editCategoryButton = categoryRow.getByRole('button', {
      exact: true,
      name: 'Edit',
    });
    await expect(editCategoryButton).not.toHaveAttribute('jsaction', /click/, {
      timeout: 15_000,
    });
    await expect(editCategoryButton).toBeEnabled();
    await editCategoryButton.click();
    await expect(
      page.getByRole('textbox', { name: 'Category title' }),
    ).toBeVisible();
    await expect(
      page.getByRole('textbox', { name: 'Category title' }),
    ).toHaveValue(categoryTitle);
    await page
      .getByRole('textbox', { name: 'Category title' })
      .fill(updatedCategoryTitle);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(
      categoriesTable
        .getByRole('row')
        .filter({ hasText: updatedCategoryTitle })
        .first(),
    ).toBeVisible();

    const updatedCategory =
      await database.query.eventTemplateCategories.findFirst({
        where: {
          id: createdCategory.id,
          tenantId: tenant.id,
        },
      });
    if (!updatedCategory) {
      throw new Error(
        'Expected generated category docs to update the category',
      );
    }
    expect(updatedCategory.title).toBe(updatedCategoryTitle);

    await testInfo.attach('markdown', {
      body: `
To delete a category that is no longer needed, find it in the list, select **Delete**, and confirm. Deleting removes only the category. This can't be undone.

A category that still contains templates cannot be deleted: its **Delete** button stays unavailable and explains that you need to move or delete its templates first.`,
    });
    const updatedRow = categoriesTable
      .getByRole('row')
      .filter({ hasText: updatedCategoryTitle })
      .first();
    const deleteCategoryButton = updatedRow.getByRole('button', {
      name: `Delete category ${updatedCategoryTitle}`,
    });
    await expect(deleteCategoryButton).not.toHaveAttribute(
      'jsaction',
      /click/,
      { timeout: 15_000 },
    );
    await expect(deleteCategoryButton).toBeEnabled();
    await deleteCategoryButton.click();
    const deleteDialog = page.getByRole('dialog', {
      name: `Delete template category "${updatedCategoryTitle}"?`,
    });
    await expect(deleteDialog).toBeVisible();
    await takeScreenshot(
      testInfo,
      deleteDialog,
      page,
      'Confirm that the category should be deleted',
    );
    await deleteDialog.getByRole('button', { name: 'Delete category' }).click();
    await expect(deleteDialog).toBeHidden();
    await expect(
      categoriesTable
        .getByRole('row')
        .filter({ hasText: updatedCategoryTitle }),
    ).toHaveCount(0);
    const deletedCategory =
      await database.query.eventTemplateCategories.findFirst({
        where: { id: createdCategory.id, tenantId: tenant.id },
      });
    expect(deletedCategory).toBeUndefined();
  }
});
