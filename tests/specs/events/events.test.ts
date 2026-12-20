import { getId } from '../../../helpers/get-id';
import { organizerStateFile } from '../../../helpers/user-data';
import type { Locator, Page } from '@playwright/test';
import { DateTime } from 'luxon';
import { expect, test } from '../../support/fixtures/axe-test';
import { waitForEventCreationFormReady } from '../../support/utils/event-creation-form';

test.setTimeout(120_000);

test.use({
  storageState: organizerStateFile,
  timezoneId: 'America/Los_Angeles',
});

const eventOptionEditorByTitle = async (
  page: Page,
  title: string,
): Promise<Locator> => {
  const editors = page.locator('app-event-registration-option-editor');
  const titleInputs = editors.getByRole('textbox', {
    name: 'Sign-up choice name',
    exact: true,
  });
  let matchingIndex = -1;

  await expect
    .poll(
      async () => {
        const titles = await titleInputs.evaluateAll((elements) =>
          elements.map((element) => {
            if (!(element instanceof HTMLInputElement)) {
              throw new Error('Expected an event option title input');
            }
            return element.value;
          }),
        );
        matchingIndex = titles.indexOf(title);
        return matchingIndex;
      },
      {
        message: `Expected event registration option "${title}"`,
        timeout: 15_000,
      },
    )
    .toBeGreaterThanOrEqual(0);

  return editors.nth(matchingIndex);
};

test.describe('Unavailable event links', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('offers an accessible route back to events for a missing event', async ({
    makeAxeBuilder,
    page,
  }) => {
    await page.goto(`/events/${getId()}`);

    const errorPanel = page.getByRole('alert');
    await expect(
      errorPanel.getByRole('heading', { exact: true, name: 'Event not found' }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', {
        exact: true,
        level: 1,
        name: 'Event not found',
      }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { exact: true, name: 'Event not found' }),
    ).toHaveCount(1);
    await expect(
      page.getByRole('region', { name: 'Selected event' }).locator('app-shape'),
    ).toHaveCount(0);
    await expect(errorPanel).toContainText(
      'This event could not be found or is not available to you.',
    );
    await expect(errorPanel).not.toContainText('Check your connection');
    await expect(
      errorPanel.getByRole('button', { name: 'Try again' }),
    ).toHaveCount(0);

    const backLink = errorPanel.getByRole('link', {
      exact: true,
      name: 'Back to events',
    });
    await expect(backLink).toHaveAttribute('href', '/events');
    // The server-rendered error panel can be replaced during hydration.
    await expect(backLink).not.toHaveAttribute('jsaction', /click/);
    const accessibilityScan = await makeAxeBuilder()
      .include('[role="alert"]')
      .analyze();
    expect(accessibilityScan.violations).toEqual([]);

    await backLink.focus();
    await expect(backLink).toBeFocused();
    await backLink.press('Enter');
    await expect(page).toHaveURL(/\/events$/);
    await expect(
      page.getByRole('heading', { exact: true, level: 1, name: 'Events' }),
    ).toBeVisible();
  });
});

test('event creation has one named, keyboard-operable action', async ({
  makeAxeBuilder,
  page,
  permissionOverride,
}) => {
  await permissionOverride({
    add: ['events:seeDrafts'],
    roleName: 'Section member',
  });
  await page.goto('/events');

  const eventNavigation = page.locator('app-event-list nav');
  await expect(
    eventNavigation.locator('a[href^="/events/"]').first(),
  ).toBeVisible({ timeout: 20_000 });
  await expect(eventNavigation).not.toContainText('Error:');

  const createEvent = page.getByRole('link', {
    name: 'Create Event',
    exact: true,
  });
  await expect(createEvent).toHaveCount(1);
  await expect(createEvent).toBeVisible();
  await expect(createEvent).not.toHaveAttribute('jsaction', /click/);
  const accessibilityScan = await makeAxeBuilder()
    .include('app-event-list [twoColumnHeader]')
    .analyze();
  expect(accessibilityScan.violations).toEqual([]);
  await createEvent.focus();
  await expect(createEvent).toBeFocused();
  await createEvent.press('Enter');
  await expect(page).toHaveURL(/\/templates$/);
});

test('event authoring controls expose accessible names and keyboard interaction', async ({
  events,
  makeAxeBuilder,
  page,
  roles,
}) => {
  const draftEvent = events.find(
    (event) => event.status === 'DRAFT' && event.registrationOptions.length > 0,
  );
  if (!draftEvent) {
    throw new Error('Expected seeded draft event for accessibility checks');
  }

  const registrationOption = draftEvent.registrationOptions[0];
  const selectedRole = roles.find((role) =>
    registrationOption.roleIds.includes(role.id),
  );
  if (!selectedRole) {
    throw new Error(
      `Expected seeded draft event "${draftEvent.title}" to have a selected role`,
    );
  }

  await page.goto(`/events/${draftEvent.id}/edit`);
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: draftEvent.title,
      exact: true,
    }),
  ).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('link', { name: 'Back to event' })).toBeVisible();

  const registrationOptionEditor = await eventOptionEditorByTitle(
    page,
    registrationOption.title,
  );
  const roleSelect = registrationOptionEditor.locator('app-role-select');
  await expect(roleSelect).toHaveCount(1);
  await expect(
    roleSelect.getByRole('button', {
      name: `Remove ${selectedRole.name}`,
      exact: true,
    }),
  ).toBeAttached();
  const authoringAccessibilityScan = await makeAxeBuilder()
    .include('app-event-edit > div:first-child')
    .include('app-role-select')
    .analyze();
  expect(authoringAccessibilityScan.violations).toEqual([]);

  const roleChips = roleSelect.locator('mat-chip-row');
  const initialRoleCount = registrationOption.roleIds.length;
  await expect(roleChips).toHaveCount(initialRoleCount);
  const roleInput = roleSelect.getByRole('combobox', {
    name: 'Selected roles',
  });
  await expect(roleInput).not.toHaveAttribute('jsaction', /keydown/);
  await expect(roleInput).not.toHaveClass(/mat-input-server/);
  const emptyChipGrid = roleSelect.locator('mat-chip-grid');
  await expect(async () => {
    const currentRoleCount = await roleChips.count();
    for (let remaining = currentRoleCount; remaining > 0; remaining -= 1) {
      await roleInput.press('Backspace');
      await page.keyboard.press('Delete');
      await expect(roleChips).toHaveCount(remaining - 1);
    }
    await expect(emptyChipGrid).not.toHaveAttribute('role');
    await expect(emptyChipGrid).not.toHaveAttribute('aria-label');
  }).toPass({ timeout: 15_000 });
  await expect(roleInput).toHaveAccessibleName('Selected roles');
  await roleInput.fill('accessibility-state-check');
  await expect(emptyChipGrid).toHaveAttribute('role', 'grid');
  await expect(emptyChipGrid).toHaveAttribute('aria-label', 'Selected roles');
  const searchingRoleSelectAccessibilityScan = await makeAxeBuilder()
    .include('app-role-select')
    .analyze();
  expect(searchingRoleSelectAccessibilityScan.violations).toEqual([]);
  await roleInput.fill('');
  await expect(emptyChipGrid).not.toHaveAttribute('role');
  await expect(emptyChipGrid).not.toHaveAttribute('aria-label');
  const emptyRoleSelectAccessibilityScan = await makeAxeBuilder()
    .include('app-role-select')
    .analyze();
  expect(emptyRoleSelectAccessibilityScan.violations).toEqual([]);

  const changeIconButton = page.getByRole('button', { name: 'Change Icon' });
  await changeIconButton.focus();
  await page.keyboard.press('Enter');

  const iconDialog = page.locator('app-icon-selector-dialog');
  await expect(iconDialog).toBeVisible();
  const iconDialogContainer = page
    .locator('mat-dialog-container')
    .filter({ has: iconDialog });
  await expect(iconDialogContainer).toHaveClass(/mdc-dialog--open/);
  await expect(
    iconDialogContainer.locator('.mat-mdc-dialog-inner-container'),
  ).toHaveCSS('opacity', '1');
  const iconChoice = iconDialog
    .getByRole('button', { name: /^Select .+ icon$/ })
    .first();
  await expect(iconChoice).toBeVisible();
  const dialogAccessibilityScan = await makeAxeBuilder()
    .include('app-icon-selector-dialog')
    .analyze();
  expect(dialogAccessibilityScan.violations).toEqual([]);

  await iconChoice.focus();
  await page.keyboard.press('Enter');
  await expect(iconDialog).toBeHidden();
});

test('create event form template', async ({ database, page, templates }) => {
  const template = templates.find((candidate) => candidate.seedKey === 'hike');
  if (!template) {
    throw new Error('Expected seeded hike template for event creation');
  }

  const options = await database.query.templateRegistrationOptions.findMany({
    where: { templateId: template.id },
  });
  if (options.length === 0) {
    throw new Error(
      `Expected seeded template "${template.title}" to have registration options`,
    );
  }
  if (
    options.some((option) => option.isPaid && option.stripeTaxRateId === null)
  ) {
    throw new Error(
      `Expected seeded template "${template.title}" paid options to have tax rates`,
    );
  }

  await page.goto('.');
  await page.getByRole('link', { name: 'Templates' }).click();
  await expect(page).toHaveURL(/\/templates/);
  await page.getByRole('link', { name: template.title }).click();
  await page.getByRole('link', { name: 'Create event' }).click();
  await expect(page).toHaveURL(`/templates/${template.id}/create-event`);
  await waitForEventCreationFormReady(page);
  await expect(page.getByLabel('Event title')).toHaveValue(template.title, {
    timeout: 20_000,
  });

  await expect(
    page.getByText('Enter dates and times in Europe/Berlin.'),
  ).toHaveCount(2);
  const eventForm = page.locator('app-event-general-form');
  const futureStart = DateTime.now().plus({ months: 2 });
  await eventForm
    .getByRole('textbox', { name: 'Start date' })
    .fill(futureStart.setLocale('de-DE').toLocaleString(DateTime.DATE_SHORT));
  await eventForm.getByRole('combobox', { name: 'Start time' }).fill('13:00');
  await eventForm
    .getByRole('textbox', { name: 'End date' })
    .fill(futureStart.setLocale('de-DE').toLocaleString(DateTime.DATE_SHORT));
  await eventForm.getByRole('combobox', { name: 'End time' }).fill('17:00');

  const taxRateSelects = page.getByLabel('Tax rate');
  const taxRateCount = await taxRateSelects.count();
  for (let index = 0; index < taxRateCount; index += 1) {
    await taxRateSelects.nth(index).click();
    const option = page.getByRole('option').filter({ hasText: /%/ }).first();
    await expect(option).toBeVisible();
    await option.click();
  }
  const createButton = page.getByRole('button', { name: 'Create event' });
  await expect(createButton).toBeVisible();
  await expect(createButton).toBeEnabled();
  await createButton.click();
  await page.waitForURL(/\/events\//, { timeout: 20000 });
  await expect(page).toHaveURL(/\/events\/[a-z0-9]+/);

  const createdEventId = page.url().split('/').at(-1);
  if (!createdEventId) {
    throw new Error('Expected created event id in the detail URL');
  }
  const createdEvent = await database.query.eventInstances.findFirst({
    where: { id: createdEventId },
  });
  const createdEventTenant = createdEvent
    ? await database.query.tenants.findFirst({
        where: { id: createdEvent.tenantId },
      })
    : undefined;
  if (!createdEvent || !createdEventTenant) {
    throw new Error('Expected created event and tenant runtime settings');
  }

  const tenantStart = DateTime.fromObject(
    {
      day: futureStart.day,
      hour: 13,
      month: futureStart.month,
      year: futureStart.year,
    },
    { zone: createdEventTenant.timezone },
  );
  expect(createdEvent.start.toISOString()).toBe(
    tenantStart.toJSDate().toISOString(),
  );
  expect(createdEvent.end.toISOString()).toBe(
    tenantStart.plus({ hours: 4 }).toJSDate().toISOString(),
  );

  const windows = () =>
    database.query.eventRegistrationOptions.findMany({
      where: { eventId: createdEventId },
      columns: {
        id: true,
        openRegistrationTime: true,
        closeRegistrationTime: true,
        cancellationDeadlineHoursBeforeStart: true,
        transferDeadlineHoursBeforeStart: true,
      },
      orderBy: { id: 'asc' },
    });
  const originalWindows = await windows();
  expect(originalWindows.length).toBeGreaterThan(0);
  await page.goto(`/events/${createdEventId}/edit`);
  await expect(page.getByTestId('event-mode-simple')).toBeEnabled();
  await expect(
    page.getByText('Enter dates and times in Europe/Berlin.'),
  ).toHaveCount(2);
  await expect(page.getByRole('combobox', { name: 'Start time' })).toHaveValue(
    '13:00',
  );
  const endTime = page.getByRole('combobox', { name: 'End time' });
  await expect(endTime).toHaveValue('17:00');
  await endTime.fill('17:30');
  await endTime.press('Tab');
  await expect(endTime).toHaveValue('17:30');
  await page.getByTestId('save-event-graph').click();
  await expect(page).toHaveURL(`/events/${createdEventId}`);
  const edited = await database.query.eventInstances.findFirst({
    where: { id: createdEventId, tenantId: createdEvent.tenantId },
  });
  expect(edited?.start).toEqual(createdEvent.start);
  expect(edited?.end).toEqual(
    tenantStart.plus({ hours: 4, minutes: 30 }).toJSDate(),
  );
  expect(await windows()).toEqual(originalWindows);
});

test('event edit form hides selected roles in autocomplete', async ({
  events,
  page,
  roles,
}) => {
  const draftEvent = events.find(
    (event) => event.status === 'DRAFT' && event.registrationOptions.length > 0,
  );
  if (!draftEvent) {
    throw new Error('Expected seeded draft event for event role autocomplete');
  }

  const registrationOption = draftEvent.registrationOptions[0];
  const selectedRole = roles.find((role) =>
    registrationOption.roleIds.includes(role.id),
  );
  if (!selectedRole) {
    throw new Error(
      `Expected seeded draft event "${draftEvent.title}" to have selected registration roles`,
    );
  }

  const roleSearchScenario = roles
    .filter((role) => !registrationOption.roleIds.includes(role.id))
    .flatMap((role) => {
      const searchTerm = Array.from(selectedRole.name.toLocaleLowerCase()).find(
        (character) =>
          /[\p{L}\p{N}]/u.test(character) &&
          role.name.toLocaleLowerCase().includes(character),
      );

      return searchTerm ? [{ role, searchTerm }] : [];
    })[0];
  if (!roleSearchScenario) {
    throw new Error(
      `Expected seeded draft event "${draftEvent.title}" to have an unselected role sharing a search term with "${selectedRole.name}"`,
    );
  }
  const { role: unselectedRole, searchTerm } = roleSearchScenario;

  await page.goto(`/events/${draftEvent.id}/edit`);
  await expect(page).toHaveURL(`/events/${draftEvent.id}/edit`);
  await expect(
    page.locator('app-event-edit').getByRole('heading', {
      name: draftEvent.title,
    }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('event-mode-simple')).toBeEnabled({
    timeout: 20_000,
  });
  const registrationOptionEditor = await eventOptionEditorByTitle(
    page,
    registrationOption.title,
  );
  await expect(
    registrationOptionEditor.getByRole('button', {
      name: `Remove ${selectedRole.name}`,
    }),
  ).toBeVisible({ timeout: 15_000 });

  const roleInput = registrationOptionEditor.getByPlaceholder('Add role…');
  await expect(roleInput).toBeEditable({ timeout: 15_000 });
  const roleListbox = page.getByRole('listbox', { name: 'Selected roles' });
  const selectedRoleOption = roleListbox.getByRole('option', {
    exact: true,
    name: selectedRole.name,
  });
  const unselectedRoleOption = roleListbox.getByRole('option', {
    exact: true,
    name: unselectedRole.name,
  });
  await expect(async () => {
    await roleInput.fill(searchTerm);
    await expect(roleInput).toHaveValue(searchTerm);
    await expect(roleListbox).toBeVisible();
    await expect(unselectedRoleOption).toBeVisible();
    await expect(selectedRoleOption).toHaveCount(0);
  }).toPass({ timeout: 15_000 });

  await unselectedRoleOption.click();
  await expect(
    registrationOptionEditor.getByRole('button', {
      name: `Remove ${unselectedRole.name}`,
    }),
  ).toBeVisible();

  await expect(async () => {
    await roleInput.fill(searchTerm);
    await expect(roleInput).toHaveValue(searchTerm);
    await expect(unselectedRoleOption).toHaveCount(0);
  }).toPass({ timeout: 15_000 });
});
