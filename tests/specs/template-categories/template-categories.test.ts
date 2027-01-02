import { adminStateFile } from '../../../helpers/user-data';
import { expect, test } from '../../support/fixtures/parallel-test';

test.setTimeout(120000);

test.use({ storageState: adminStateFile });

test('create template category', async ({
  database,
  page,
  seedDate,
  tenant,
}) => {
  const categoryTitle = `Mountain trips ${seedDate.getTime()}`;

  await page.goto('.');
  await page.getByRole('link', { name: 'Templates' }).click();
  await expect(page).toHaveURL(/\/templates/);
  const listActions = page.getByRole('button', {
    name: 'Open template list actions',
  });
  // The menu needs the hydrated click listener (event replay marker gone).
  await expect(listActions).not.toHaveAttribute('jsaction', /click/);
  await listActions.click();
  await page.getByRole('menuitem', { name: 'Manage categories' }).click();
  await expect(page).toHaveURL(/\/templates\/categories/);
  const categoriesTable = page.getByRole('table');
  await expect(categoriesTable).toBeVisible();
  const createCategoryButton = page.getByRole('button', {
    name: 'Create category',
  });
  // Event replay removes `jsaction` once Angular has attached the click
  // listener. Clicking the server-rendered button before then is a no-op.
  await expect(createCategoryButton).not.toHaveAttribute('jsaction', /click/, {
    timeout: 15_000,
  });
  await expect(createCategoryButton).toBeEnabled();
  await createCategoryButton.click();
  await expect(page.getByLabel('Category title')).toBeVisible();
  await page.getByLabel('Category title').fill(categoryTitle);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(
    categoriesTable.getByRole('row').filter({ hasText: categoryTitle }),
  ).toBeVisible();

  const createdCategory =
    await database.query.eventTemplateCategories.findFirst({
      where: {
        tenantId: tenant.id,
        title: categoryTitle,
      },
    });
  if (!createdCategory) {
    throw new Error('Expected created template category row after save');
  }
  expect(createdCategory).toEqual(
    expect.objectContaining({
      tenantId: tenant.id,
      title: categoryTitle,
    }),
  );
});

test('edit template category', async ({
  database,
  page,
  seedDate,
  templateCategories,
  tenant,
}) => {
  const category = templateCategories[0];
  if (!category) {
    throw new Error('Expected seeded template category before editing');
  }
  const updatedTitle = `Mountain trips ${seedDate.getTime()}`;

  await page.goto('.');
  await page.getByRole('link', { name: 'Templates' }).click();
  await expect(page).toHaveURL(/\/templates/);
  const listActions = page.getByRole('button', {
    name: 'Open template list actions',
  });
  // The menu needs the hydrated click listener (event replay marker gone).
  await expect(listActions).not.toHaveAttribute('jsaction', /click/);
  await listActions.click();
  await page.getByRole('menuitem', { name: 'Manage categories' }).click();
  await expect(page).toHaveURL(/\/templates\/categories/);
  const categoriesTable = page.getByRole('table');
  await expect(categoriesTable).toBeVisible();
  const categoryRow = categoriesTable
    .getByRole('row')
    .filter({ hasText: category.title });
  const editCategoryButton = categoryRow.getByRole('button', {
    exact: true,
    name: 'Edit',
  });
  // Event replay removes `jsaction` once Angular has attached the click
  // listener. Clicking the server-rendered button before then is a no-op.
  await expect(editCategoryButton).not.toHaveAttribute('jsaction', /click/, {
    timeout: 15_000,
  });
  await expect(editCategoryButton).toBeEnabled();
  await editCategoryButton.click();
  await expect(page.getByLabel('Category title')).toBeVisible();
  await expect(page.getByLabel('Category title')).toHaveValue(category.title);
  await page.getByLabel('Category title').fill(updatedTitle);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(
    categoriesTable.getByRole('row').filter({ hasText: updatedTitle }),
  ).toBeVisible();

  const updatedCategory =
    await database.query.eventTemplateCategories.findFirst({
      where: {
        id: category.id,
        tenantId: tenant.id,
      },
    });
  if (!updatedCategory) {
    throw new Error('Expected edited template category row after save');
  }
  expect(updatedCategory).toEqual(
    expect.objectContaining({
      id: category.id,
      tenantId: tenant.id,
      title: updatedTitle,
    }),
  );
});
