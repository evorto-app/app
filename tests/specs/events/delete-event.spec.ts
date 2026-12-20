import type { Page } from '@playwright/test';

import { eq } from 'drizzle-orm';

import { getId } from '../../../helpers/get-id';
import {
  adminStateFile,
  userStateFile,
  usersToAuthenticate,
} from '../../../helpers/user-data';
import * as schema from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/parallel-test';
import { confirmDeleteWithKeyboard } from '../../support/utils/delete-dialog';
import { seedFreeAddonRegistrationEvent } from '../../support/utils/seed-registration-addons';
import { futureServerEventWindow } from '../../support/utils/server-test-clock';

test.setTimeout(120_000);

test.use({ storageState: adminStateFile });

const deleteEventButton = (page: Page) =>
  page.getByRole('button', { exact: true, name: 'Delete event' });

const waitForDeleteButton = async (page: Page) => {
  const trigger = deleteEventButton(page);
  await expect(trigger).toBeVisible({ timeout: 20_000 });
  // The control only works once Angular replaced the server-rendered markup.
  await expect(trigger).not.toHaveAttribute('jsaction', /click/, {
    timeout: 15_000,
  });
  await expect(trigger).toBeEnabled();
  return trigger;
};

const openDeleteDialog = async (page: Page, title: string) => {
  await (await waitForDeleteButton(page)).click();
  const dialog = page.getByRole('dialog', {
    name: `Delete event "${title}"?`,
  });
  await expect(dialog).toBeVisible();
  return dialog;
};

type SeedArguments = Parameters<typeof seedFreeAddonRegistrationEvent>[0];

const seedOwnEvent = async ({
  database,
  registerDatabaseCleanup,
  seeded,
  status,
  tenantId,
  title,
}: {
  seeded: {
    scenario: { events: { freeOpen: { eventId: string; optionId: string } } };
  };
  status: 'APPROVED' | 'DRAFT';
  title: string;
} & Pick<
  SeedArguments,
  'database' | 'registerDatabaseCleanup' | 'tenantId'
>) => {
  const event = await seedFreeAddonRegistrationEvent({
    database,
    registerDatabaseCleanup,
    sourceEventId: seeded.scenario.events.freeOpen.eventId,
    sourceOptionId: seeded.scenario.events.freeOpen.optionId,
    tenantId,
    window: futureServerEventWindow(),
  });
  await database
    .update(schema.eventInstances)
    .set({
      status,
      title,
      // The seeded event is approved; a draft must not carry review data.
      ...(status === 'DRAFT' && {
        reviewedAt: null,
        reviewedBy: null,
        statusComment: null,
      }),
    })
    .where(eq(schema.eventInstances.id, event.eventId));
  return event;
};

test('admin deletes a draft event without sign-ups @events', async ({
  database,
  page,
  registerDatabaseCleanup,
  seeded,
  tenant,
}) => {
  const title = `Draft to delete ${getId().slice(0, 6)}`;
  const event = await seedOwnEvent({
    database,
    registerDatabaseCleanup,
    seeded,
    status: 'DRAFT',
    tenantId: tenant.id,
    title,
  });

  await page.goto(`/events/${event.eventId}`);
  const dialog = await openDeleteDialog(page, title);
  await expect(dialog).toContainText("This can't be undone.");
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Delete event' }).click();

  await expect(page).toHaveURL(/\/events$/, { timeout: 20_000 });
  await expect(page.getByText(`Event "${title}" was deleted`)).toBeVisible();
  await expect(page.getByText(title, { exact: true })).toHaveCount(0);
  const remaining = await database.query.eventInstances.findFirst({
    where: { id: event.eventId, tenantId: tenant.id },
  });
  expect(remaining).toBeUndefined();
  const remainingOptions =
    await database.query.eventRegistrationOptions.findMany({
      where: { eventId: event.eventId },
    });
  expect(remainingOptions).toHaveLength(0);
});

test('admin deletes a published event without sign-ups and it leaves the event list @events', async ({
  database,
  page,
  registerDatabaseCleanup,
  seeded,
  tenant,
}) => {
  const title = `Published to delete ${getId().slice(0, 6)}`;
  const event = await seedOwnEvent({
    database,
    registerDatabaseCleanup,
    seeded,
    status: 'APPROVED',
    tenantId: tenant.id,
    title,
  });

  await page.goto('/events');
  await expect(page.getByText(title, { exact: true }).first()).toBeVisible({
    timeout: 20_000,
  });

  await page.goto(`/events/${event.eventId}`);
  const dialog = await openDeleteDialog(page, title);
  await dialog.getByRole('button', { name: 'Delete event' }).click();

  await expect(page).toHaveURL(/\/events$/, { timeout: 20_000 });
  await expect(page.getByText(`Event "${title}" was deleted`)).toBeVisible();
  await expect(page.getByText(title, { exact: true })).toHaveCount(0);
  const remaining = await database.query.eventInstances.findFirst({
    where: { id: event.eventId, tenantId: tenant.id },
  });
  expect(remaining).toBeUndefined();
});

test('deleting an event with a cancelled sign-up is refused with a visible reason @events', async ({
  database,
  page,
  registerDatabaseCleanup,
  seeded,
  tenant,
}) => {
  const title = `Cancelled sign-up ${getId().slice(0, 6)}`;
  const event = await seedOwnEvent({
    database,
    registerDatabaseCleanup,
    seeded,
    status: 'APPROVED',
    tenantId: tenant.id,
    title,
  });
  const participant = usersToAuthenticate.find(
    (candidate) => candidate.roles === 'user',
  );
  if (!participant) throw new Error('Expected the regular participant');
  await database.insert(schema.eventRegistrations).values({
    basePriceAtRegistration: 0,
    discountAmount: 0,
    eventId: event.eventId,
    id: getId(),
    registrationOptionId: event.optionId,
    status: 'CANCELLED',
    tenantId: tenant.id,
    userId: participant.id,
  });

  await page.goto(`/events/${event.eventId}`);
  const trigger = await waitForDeleteButton(page);
  const dialog = page.getByRole('dialog', { name: `Delete event "${title}"?` });
  await confirmDeleteWithKeyboard(trigger, dialog, 'Delete event');

  const reason = dialog.getByRole('alert');
  await expect(reason).toBeVisible({ timeout: 20_000 });
  await expect(reason).toContainText(
    "This event can't be deleted because people have signed up for it. Cancelled sign-ups count too.",
  );
  // A definitive refusal offers no second attempt.
  await expect(
    dialog.getByRole('button', { name: 'Delete event' }),
  ).toHaveCount(0);
  const close = dialog.getByRole('button', { name: 'Close' });
  await expect(close).toBeEnabled();
  await expect(close).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();

  await expect(page).toHaveURL(new RegExp(`/events/${event.eventId}$`));
  await expect(
    page.getByRole('heading', { level: 1, name: title }),
  ).toBeVisible();
  const remaining = await database.query.eventInstances.findFirst({
    where: { id: event.eventId, tenantId: tenant.id },
  });
  expect(remaining).toBeDefined();
});

test.describe('without event deletion access', () => {
  test.use({ storageState: userStateFile });

  test('a regular member sees no delete control on a published event @events', async ({
    page,
    seeded,
  }) => {
    await page.goto(`/events/${seeded.scenario.events.freeOpen.eventId}`);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(deleteEventButton(page)).toHaveCount(0);
  });
});

test('an admin without edit-all access sees no delete control on a published event @permissions', async ({
  page,
  permissionOverride,
  seeded,
}) => {
  await permissionOverride({
    add: [],
    remove: ['events:editAll'],
    roleName: ['Admin', 'Section member'],
  });
  await page.goto(`/events/${seeded.scenario.events.freeOpen.eventId}`);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({
    timeout: 20_000,
  });
  await expect(deleteEventButton(page)).toHaveCount(0);
});
