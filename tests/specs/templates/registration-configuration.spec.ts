import type { Locator, Page } from '@playwright/test';

import { eq } from 'drizzle-orm';
import { DateTime } from 'luxon';

import { getId } from '../../../helpers/get-id';
import { adminStateFile } from '../../../helpers/user-data';
import * as schema from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/parallel-test';
import { waitForEventCreationFormReady } from '../../support/utils/event-creation-form';

test.setTimeout(120_000);

test.use({ storageState: adminStateFile });

async function checkMappingLimits(editor: Locator, stockLabel: string) {
  const stock = editor.getByRole('spinbutton', { name: stockLabel });
  const perPerson = editor.getByRole('spinbutton', {
    name: /Maximum each person/,
  });
  const included = editor.getByRole('spinbutton', { name: 'Included items' });
  const optional = editor.getByRole('spinbutton', {
    name: 'Items people can buy',
  });
  const moreIncluded = editor.getByRole('button', {
    name: 'Increase Included items',
  });
  const moreOptional = editor.getByRole('button', {
    name: 'Increase Items people can buy',
  });
  await optional.fill('3');
  await expect(moreOptional).toBeDisabled();
  await moreOptional.press('Enter');
  await expect(optional).toHaveValue('3');
  await perPerson.fill('4');
  await moreOptional.click();
  await expect(optional).toHaveValue('4');
  await perPerson.fill('3');
  await expect(optional).toHaveValue('4');
  await expect(
    editor.getByText(/Optional quantity cannot exceed/),
  ).toBeVisible();
  await editor
    .getByRole('button', { name: 'Decrease Items people can buy' })
    .click();
  await expect(optional).toHaveValue('3');
  await included.fill('7');
  await expect(moreIncluded).toBeDisabled();
  await moreIncluded.press('Space');
  await expect(included).toHaveValue('7');
  await included.fill('8');
  await included.blur();
  await expect(
    editor.getByText(
      /Included and optional items cannot exceed 10 per sign-up/,
    ),
  ).toBeVisible();
  await editor.getByRole('button', { name: 'Decrease Included items' }).click();
  await expect(included).toHaveValue('7');
  await included.fill('2');
  await stock.fill('5');
  await expect(moreIncluded).toBeDisabled();
  await perPerson.fill('5');
  if (stockLabel === 'Items available') {
    await expect(
      editor.getByRole('button', {
        name: 'Increase Maximum each person can get',
      }),
    ).toBeDisabled();
  }
  await expect(moreOptional).toBeDisabled();
  await stock.fill('6');
  await expect(moreIncluded).toBeEnabled();
  await expect(moreOptional).toBeEnabled();
  await stock.fill('12');
  await perPerson.fill('3');
}

const addEditor = async (
  page: Page,
  buttonName: string,
  selector: string,
): Promise<Locator> => {
  const editors = page.locator(selector);
  const previousCount = await editors.count();
  await page.getByRole('button', { name: buttonName, exact: true }).click();
  await expect(editors).toHaveCount(previousCount + 1);
  return editors.nth(previousCount);
};

const optionEditorByTitle = async (
  page: Page,
  editorSelector: string,
  inputLabel: string,
  title: string,
  kind: string,
): Promise<Locator> => {
  const editors = page.locator(editorSelector);
  const inputs = editors.getByLabel(inputLabel, { exact: true });
  let matchingIndex = -1;

  await expect
    .poll(
      async () => {
        const inputValues = await inputs.evaluateAll((elements) =>
          elements.map((element) => {
            if (!(element instanceof HTMLInputElement)) {
              throw new Error('Expected a registration option input');
            }
            return element.value;
          }),
        );
        matchingIndex = inputValues.indexOf(title);
        return matchingIndex;
      },
      {
        message: `Expected ${kind} registration option "${title}"`,
        timeout: 15_000,
      },
    )
    .toBeGreaterThanOrEqual(0);

  return editors.nth(matchingIndex);
};

const templateOptionEditorByTitle = async (
  page: Page,
  title: string,
): Promise<Locator> => {
  return optionEditorByTitle(
    page,
    'app-template-registration-option-editor',
    'Sign-up choice name',
    title,
    'template',
  );
};

const eventOptionEditorByTitle = async (
  page: Page,
  title: string,
): Promise<Locator> => {
  return optionEditorByTitle(
    page,
    'app-event-registration-option-editor',
    'Sign-up choice name',
    title,
    'event',
  );
};

const openTemplateEdit = async (
  page: Page,
  templateId: string,
): Promise<void> => {
  await page.goto(`/templates/${templateId}/edit`);
  const templateEdit = page.locator('app-template-edit');
  await expect(templateEdit).toBeVisible();
  await expect(templateEdit).not.toHaveAttribute('ngh', /.*/, {
    timeout: 20_000,
  });
};

const confirmTemplateMode = async (
  page: Page,
  mode: 'advanced' | 'simple',
): Promise<void> => {
  const modeButton = page.getByRole('main').getByRole('button', {
    name: `Use ${mode} setup`,
  });
  await modeButton.click();
  const confirmationDialog = page.getByRole('dialog', {
    name: `Switch to ${mode} setup?`,
  });
  await expect(confirmationDialog).toBeVisible();
  await confirmationDialog
    .getByRole('button', { name: `Use ${mode} setup`, exact: true })
    .click();
  await expect(modeButton).toHaveAttribute('aria-pressed', 'true');
};

const confirmEventMode = async (
  page: Page,
  mode: 'advanced' | 'simple',
): Promise<void> => {
  const modeButton = page.getByTestId(`event-mode-${mode}`);
  await expect(modeButton).toBeEnabled({ timeout: 15_000 });
  await modeButton.click();
  await expect(
    page.getByRole('heading', {
      name: 'Change sign-up setup?',
    }),
  ).toBeVisible({ timeout: 15_000 });
  await page
    .getByRole('button', { name: `Use ${mode} setup`, exact: true })
    .click();
  await expect(page.getByTestId(`event-mode-${mode}`)).toHaveAttribute(
    'aria-pressed',
    'true',
  );
};

const fillEventDates = async (page: Page, start: DateTime): Promise<void> => {
  const eventForm = page.locator('app-event-general-form');
  const date = start.setLocale('de-DE').toLocaleString(DateTime.DATE_SHORT);
  await eventForm.getByRole('textbox', { name: 'Start date' }).fill(date);
  await eventForm.getByRole('combobox', { name: 'Start time' }).fill('13:00');
  await eventForm.getByRole('textbox', { name: 'End date' }).fill(date);
  await eventForm.getByRole('combobox', { name: 'End time' }).fill('17:00');
};

test('tenant template graph confirms mode changes, warns without blocking, and preserves mappings when returning to simple', async ({
  database,
  page,
  templates,
}) => {
  const template = templates.find(
    (candidate) => candidate.seedKey === 'city-tour',
  );
  if (!template) {
    throw new Error('Expected a seeded city-tour template');
  }

  const initialOptions =
    await database.query.templateRegistrationOptions.findMany({
      where: { templateId: template.id },
    });
  const initialOrganizer = initialOptions.find(
    (option) => option.organizingRegistration,
  );
  const initialParticipant = initialOptions.find(
    (option) => !option.organizingRegistration,
  );
  if (!initialOrganizer || !initialParticipant || initialOptions.length !== 2) {
    throw new Error(
      'Expected the seeded template to start with one organizer and one participant option',
    );
  }

  await openTemplateEdit(page, template.id);
  // The edit route renders its shell before the client-side template query
  // completes, so wait for the actual editor state rather than the route load.
  await expect(
    page.getByRole('button', { name: 'Use simple setup' }),
  ).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 });

  await page.getByRole('button', { name: 'Use advanced setup' }).click();
  await expect(
    page.getByRole('heading', {
      name: 'Switch to advanced setup?',
    }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Keep current setup' }).click();
  await expect(
    page.getByRole('button', { name: 'Use simple setup' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('template-addons-section')).toHaveCount(0);

  await confirmTemplateMode(page, 'advanced');
  await expect(page.getByTestId('template-addons-section')).toBeVisible();

  const addedOptionTitle = `Volunteers ${getId().slice(0, 6)}`;
  const addedOptionEditor = await addEditor(
    page,
    'Add sign-up choice',
    'app-template-registration-option-editor',
  );
  await addedOptionEditor
    .getByLabel('Sign-up choice name')
    .fill(addedOptionTitle);

  const organizerEditor = await templateOptionEditorByTitle(
    page,
    initialOrganizer.title,
  );
  await organizerEditor
    .getByRole('checkbox', {
      name: 'Organizer choice',
      exact: true,
    })
    .uncheck();
  await expect(page.getByTestId('template-graph-warning')).toContainText(
    'No organizer sign-up choice has been added.',
  );

  const addOnTitle = `Template equipment ${getId().slice(0, 6)}`;
  const addOnEditor = await addEditor(
    page,
    'Add add-on',
    'app-template-addon-editor',
  );
  await addOnEditor.getByLabel('Add-on name').fill(addOnTitle);
  await addOnEditor
    .getByRole('spinbutton', { name: 'Items available', exact: true })
    .fill('12');
  await addOnEditor
    .getByRole('spinbutton', {
      name: 'Maximum each person can get',
      exact: true,
    })
    .fill('3');
  await addOnEditor
    .getByRole('spinbutton', { name: 'Included items', exact: true })
    .fill('2');
  await checkMappingLimits(addOnEditor, 'Items available');
  await addOnEditor
    .getByRole('spinbutton', { name: 'Items people can buy', exact: true })
    .fill('1');
  await addOnEditor
    .getByRole('button', { name: 'Add sign-up choice', exact: true })
    .click();
  await addOnEditor
    .getByRole('spinbutton', { name: 'Included items', exact: true })
    .nth(1)
    .fill('0');
  await addOnEditor
    .getByRole('spinbutton', { name: 'Items people can buy', exact: true })
    .nth(1)
    .fill('3');

  const questionTitle = `Accessibility ${getId().slice(0, 6)}`;
  const questionEditor = await addEditor(
    page,
    'Add question',
    'app-template-question-editor',
  );
  await questionEditor
    .getByRole('textbox', { name: 'Question', exact: true })
    .fill(questionTitle);

  const saveTemplate = page.getByTestId('save-template-graph');
  await expect(saveTemplate).toBeEnabled();
  await saveTemplate.click();
  await expect(page).toHaveURL(`/templates/${template.id}`, {
    timeout: 15_000,
  });

  const advancedTemplate = await database.query.eventTemplates.findFirst({
    where: { id: template.id },
  });
  const advancedOptions =
    await database.query.templateRegistrationOptions.findMany({
      where: { templateId: template.id },
    });
  expect(advancedTemplate?.simpleModeEnabled).toBe(false);
  expect(advancedOptions).toHaveLength(3);
  expect(
    advancedOptions.every((option) => !option.organizingRegistration),
  ).toBe(true);

  const savedAddOn = await database.query.templateEventAddons.findFirst({
    where: { templateId: template.id, title: addOnTitle },
  });
  if (!savedAddOn) {
    throw new Error('Expected the advanced template add-on to persist');
  }
  const savedMappings =
    await database.query.addonToTemplateRegistrationOptions.findMany({
      where: { addonId: savedAddOn.id },
    });
  expect(
    savedMappings
      .map(({ includedQuantity, optionalPurchaseQuantity }) => ({
        includedQuantity,
        optionalPurchaseQuantity,
      }))
      .sort((left, right) => left.includedQuantity - right.includedQuantity),
  ).toEqual([
    { includedQuantity: 0, optionalPurchaseQuantity: 3 },
    { includedQuantity: 2, optionalPurchaseQuantity: 1 },
  ]);
  const savedQuestion =
    await database.query.templateRegistrationQuestions.findFirst({
      where: { templateId: template.id, title: questionTitle },
    });
  if (!savedQuestion) {
    throw new Error('Expected the advanced template question to persist');
  }

  const advancedOptionIds = advancedOptions.map((option) => option.id).sort();
  const mappingSnapshot = savedMappings
    .map((mapping) => ({
      includedQuantity: mapping.includedQuantity,
      optionalPurchaseQuantity: mapping.optionalPurchaseQuantity,
      registrationOptionId: mapping.registrationOptionId,
    }))
    .sort((left, right) =>
      left.registrationOptionId.localeCompare(right.registrationOptionId),
    );

  await openTemplateEdit(page, template.id);
  await page.getByRole('button', { name: 'Use simple setup' }).click();
  await expect(page.getByTestId('template-graph-mode-error')).toContainText(
    'Simple setup needs exactly one organizer choice and one attendee choice.',
  );
  await expect(
    page.getByRole('heading', { name: 'Switch to simple setup?' }),
  ).toHaveCount(0);

  const reloadedOrganizer = await templateOptionEditorByTitle(
    page,
    initialOrganizer.title,
  );
  await reloadedOrganizer
    .getByRole('checkbox', {
      name: 'Organizer choice',
      exact: true,
    })
    .check();
  const reloadedAddedOption = await templateOptionEditorByTitle(
    page,
    addedOptionTitle,
  );
  await reloadedAddedOption
    .getByRole('button', { name: 'Remove choice', exact: true })
    .click();

  await page.getByTestId('save-template-graph').click();
  await expect(page).toHaveURL(`/templates/${template.id}`, {
    timeout: 15_000,
  });
  const compatibleAdvancedTemplate =
    await database.query.eventTemplates.findFirst({
      where: { id: template.id },
    });
  const compatibleAdvancedOptions =
    await database.query.templateRegistrationOptions.findMany({
      where: { templateId: template.id },
    });
  expect(compatibleAdvancedTemplate?.simpleModeEnabled).toBe(false);
  expect(compatibleAdvancedOptions.map((option) => option.id).sort()).toEqual(
    [initialOrganizer.id, initialParticipant.id].sort(),
  );

  await openTemplateEdit(page, template.id);
  await confirmTemplateMode(page, 'simple');
  await expect(page.getByTestId('template-addons-section')).toHaveCount(0);
  await page.getByTestId('save-template-graph').click();
  await expect(page).toHaveURL(`/templates/${template.id}`, {
    timeout: 15_000,
  });

  const simpleTemplate = await database.query.eventTemplates.findFirst({
    where: { id: template.id },
  });
  const simpleOptions =
    await database.query.templateRegistrationOptions.findMany({
      where: { templateId: template.id },
    });
  const preservedAddOn = await database.query.templateEventAddons.findFirst({
    where: { id: savedAddOn.id },
  });
  const preservedMappings =
    await database.query.addonToTemplateRegistrationOptions.findMany({
      where: { addonId: savedAddOn.id },
    });
  const preservedQuestion =
    await database.query.templateRegistrationQuestions.findFirst({
      where: { id: savedQuestion.id },
    });

  expect(simpleTemplate?.simpleModeEnabled).toBe(true);
  expect(simpleOptions.map((option) => option.id).sort()).toEqual(
    advancedOptionIds.filter(
      (id) => id === initialOrganizer.id || id === initialParticipant.id,
    ),
  );
  expect(preservedAddOn?.id).toBe(savedAddOn.id);
  expect(
    preservedMappings
      .map((mapping) => ({
        includedQuantity: mapping.includedQuantity,
        optionalPurchaseQuantity: mapping.optionalPurchaseQuantity,
        registrationOptionId: mapping.registrationOptionId,
      }))
      .sort((left, right) =>
        left.registrationOptionId.localeCompare(right.registrationOptionId),
      ),
  ).toEqual(mappingSnapshot);
  expect(preservedQuestion?.id).toBe(savedQuestion.id);
});

test('draft event graph supports arbitrary options and preserves hidden add-ons when returning to simple', async ({
  database,
  events,
  page,
}) => {
  const event = events.find(
    (candidate) =>
      candidate.status === 'DRAFT' &&
      candidate.registrationOptions.length === 2,
  );
  if (!event) {
    throw new Error('Expected a seeded draft event with two options');
  }
  const initialOrganizer = event.registrationOptions.find(
    (option) => option.organizingRegistration,
  );
  const initialParticipant = event.registrationOptions.find(
    (option) => !option.organizingRegistration,
  );
  if (!initialOrganizer || !initialParticipant) {
    throw new Error(
      'Expected the seeded draft event to have organizer and participant options',
    );
  }

  await page.goto(`/events/${event.id}/edit`);
  await confirmEventMode(page, 'advanced');
  await expect(page.getByTestId('event-addons-section')).toBeVisible();

  const addedOptionTitle = `Event helpers ${getId().slice(0, 6)}`;
  const addedOptionEditor = await addEditor(
    page,
    'Add sign-up choice',
    'app-event-registration-option-editor',
  );
  const addedOptionName = addedOptionEditor.getByLabel('Sign-up choice name');
  await expect(addedOptionName).toHaveValue('New sign-up choice');
  await addedOptionName.fill(addedOptionTitle);
  const organizerEditor = await eventOptionEditorByTitle(
    page,
    initialOrganizer.title,
  );
  await organizerEditor
    .getByRole('checkbox', {
      name: 'This choice is for organizers or helpers',
    })
    .uncheck();
  await expect(page.getByTestId('event-graph-warning')).toContainText(
    'This event has no organizer sign-up choice.',
  );

  const addOnTitle = `Event equipment ${getId().slice(0, 6)}`;
  const addOnEditor = await addEditor(
    page,
    'Add add-on',
    'app-event-addon-editor',
  );
  await addOnEditor.getByLabel('Add-on name').fill(addOnTitle);
  await addOnEditor
    .getByRole('spinbutton', { name: 'Total available', exact: true })
    .fill('12');
  await addOnEditor
    .getByRole('spinbutton', {
      name: 'Maximum each person can buy',
      exact: true,
    })
    .fill('3');
  await addOnEditor
    .getByRole('spinbutton', { name: 'Included items', exact: true })
    .fill('2');
  await checkMappingLimits(addOnEditor, 'Total available');
  await addOnEditor
    .getByRole('spinbutton', { name: 'Items people can buy', exact: true })
    .fill('1');
  await addOnEditor
    .getByRole('button', { name: 'Add sign-up choice', exact: true })
    .click();
  await addOnEditor
    .getByRole('spinbutton', { name: 'Included items', exact: true })
    .nth(1)
    .fill('0');
  await addOnEditor
    .getByRole('spinbutton', { name: 'Items people can buy', exact: true })
    .nth(1)
    .fill('3');

  const saveEvent = page.getByTestId('save-event-graph');
  await expect(saveEvent).toBeEnabled();
  await saveEvent.click();
  await expect(page).toHaveURL(`/events/${event.id}`, {
    timeout: 15_000,
  });

  const advancedEvent = await database.query.eventInstances.findFirst({
    where: { id: event.id },
  });
  const advancedOptions =
    await database.query.eventRegistrationOptions.findMany({
      where: { eventId: event.id },
    });
  const savedAddOn = await database.query.eventAddons.findFirst({
    where: { eventId: event.id, title: addOnTitle },
  });
  if (!savedAddOn) {
    throw new Error('Expected the event add-on to persist');
  }
  const savedMappings =
    await database.query.addonToEventRegistrationOptions.findMany({
      where: { addonId: savedAddOn.id, eventId: event.id },
    });
  expect(advancedEvent?.simpleModeEnabled).toBe(false);
  expect(advancedOptions).toHaveLength(3);
  expect(
    advancedOptions.every((option) => !option.organizingRegistration),
  ).toBe(true);
  expect(
    savedMappings
      .map(({ includedQuantity, optionalPurchaseQuantity }) => ({
        includedQuantity,
        optionalPurchaseQuantity,
      }))
      .sort((left, right) => left.includedQuantity - right.includedQuantity),
  ).toEqual([
    { includedQuantity: 0, optionalPurchaseQuantity: 3 },
    { includedQuantity: 2, optionalPurchaseQuantity: 1 },
  ]);

  const mappingSnapshot = savedMappings
    .map((mapping) => ({
      includedQuantity: mapping.includedQuantity,
      optionalPurchaseQuantity: mapping.optionalPurchaseQuantity,
      registrationOptionId: mapping.registrationOptionId,
    }))
    .sort((left, right) =>
      left.registrationOptionId.localeCompare(right.registrationOptionId),
    );

  await page.goto(`/events/${event.id}/edit`);
  const simpleModeButton = page.getByTestId('event-mode-simple');
  await expect(simpleModeButton).toBeEnabled({ timeout: 15_000 });
  await simpleModeButton.click();
  await expect(page.getByRole('alert')).toContainText(
    'Simple setup needs exactly one organizer choice and one attendee choice.',
    { timeout: 15_000 },
  );
  await expect(
    page.getByRole('heading', {
      name: 'Change sign-up setup?',
    }),
  ).toHaveCount(0);

  const reloadedOrganizer = await eventOptionEditorByTitle(
    page,
    initialOrganizer.title,
  );
  await reloadedOrganizer
    .getByRole('checkbox', {
      name: 'This choice is for organizers or helpers',
    })
    .check();
  const reloadedAddedOption = await eventOptionEditorByTitle(
    page,
    addedOptionTitle,
  );
  await reloadedAddedOption
    .getByRole('button', { name: 'Remove choice' })
    .click();

  await page.getByTestId('save-event-graph').click();
  await expect(page).toHaveURL(`/events/${event.id}`, {
    timeout: 15_000,
  });
  const compatibleAdvancedEvent = await database.query.eventInstances.findFirst(
    {
      where: { id: event.id },
    },
  );
  const compatibleAdvancedOptions =
    await database.query.eventRegistrationOptions.findMany({
      where: { eventId: event.id },
    });
  expect(compatibleAdvancedEvent?.simpleModeEnabled).toBe(false);
  expect(compatibleAdvancedOptions.map((option) => option.id).sort()).toEqual(
    [initialOrganizer.id, initialParticipant.id].sort(),
  );

  await page.goto(`/events/${event.id}/edit`);
  await confirmEventMode(page, 'simple');
  await expect(page.getByTestId('event-addons-section')).toHaveCount(0);
  await page.getByTestId('save-event-graph').click();
  await expect(page).toHaveURL(`/events/${event.id}`, {
    timeout: 15_000,
  });

  const simpleEvent = await database.query.eventInstances.findFirst({
    where: { id: event.id },
  });
  const simpleOptions = await database.query.eventRegistrationOptions.findMany({
    where: { eventId: event.id },
  });
  const preservedAddOn = await database.query.eventAddons.findFirst({
    where: { id: savedAddOn.id },
  });
  const preservedMappings =
    await database.query.addonToEventRegistrationOptions.findMany({
      where: { addonId: savedAddOn.id, eventId: event.id },
    });

  expect(simpleEvent?.simpleModeEnabled).toBe(true);
  expect(simpleOptions.map((option) => option.id).sort()).toEqual(
    [initialOrganizer.id, initialParticipant.id].sort(),
  );
  expect(preservedAddOn?.id).toBe(savedAddOn.id);
  expect(
    preservedMappings
      .map((mapping) => ({
        includedQuantity: mapping.includedQuantity,
        optionalPurchaseQuantity: mapping.optionalPurchaseQuantity,
        registrationOptionId: mapping.registrationOptionId,
      }))
      .sort((left, right) =>
        left.registrationOptionId.localeCompare(right.registrationOptionId),
      ),
  ).toEqual(mappingSnapshot);
});

test('event creation snapshots an advanced template before later page-backed template edits', async ({
  database,
  page,
  roles,
  templates,
  testClock,
}) => {
  const template = templates.find(
    (candidate) => candidate.seedKey === 'city-trip',
  );
  const participantRole = roles.find((role) => role.defaultUserRole);
  if (!template || !participantRole) {
    throw new Error(
      'Expected a seeded city-trip template and participant role',
    );
  }
  const sourceOptions =
    await database.query.templateRegistrationOptions.findMany({
      where: { templateId: template.id },
    });
  if (sourceOptions.length !== 2) {
    throw new Error('Expected the source template to start with two options');
  }

  const extraOptionId = getId();
  const extraOptionTitle = `Alumni ${getId().slice(0, 6)}`;
  const sourceAddOnId = getId();
  const sourceAddOnTitle = `Snapshot kit ${getId().slice(0, 6)}`;
  const sourceQuestionTitle = `Snapshot note ${getId().slice(0, 6)}`;
  const firstSourceOption = sourceOptions[0];
  if (!firstSourceOption) {
    throw new Error('Expected a source registration option');
  }

  await database
    .update(schema.eventTemplates)
    .set({ simpleModeEnabled: false })
    .where(eq(schema.eventTemplates.id, template.id));
  await database.insert(schema.templateRegistrationOptions).values({
    closeRegistrationOffset: 1,
    id: extraOptionId,
    isPaid: false,
    openRegistrationOffset: 168,
    organizingRegistration: false,
    price: 0,
    registrationMode: 'fcfs',
    roleIds: [participantRole.id],
    spots: 12,
    templateId: template.id,
    title: extraOptionTitle,
  });
  await database.insert(schema.templateEventAddons).values({
    allowMultiple: true,
    allowPurchaseBeforeEvent: false,
    allowPurchaseDuringEvent: false,
    allowPurchaseDuringRegistration: true,
    id: sourceAddOnId,
    isPaid: false,
    maxQuantityPerUser: 3,
    price: 0,
    templateId: template.id,
    title: sourceAddOnTitle,
    totalAvailableQuantity: 20,
  });
  await database.insert(schema.addonToTemplateRegistrationOptions).values([
    {
      addonId: sourceAddOnId,
      includedQuantity: 2,
      optionalPurchaseQuantity: 1,
      registrationOptionId: firstSourceOption.id,
      templateId: template.id,
    },
    {
      addonId: sourceAddOnId,
      includedQuantity: 0,
      optionalPurchaseQuantity: 3,
      registrationOptionId: extraOptionId,
      templateId: template.id,
    },
  ]);
  await database.insert(schema.templateRegistrationQuestions).values({
    registrationOptionId: extraOptionId,
    required: true,
    sortOrder: 0,
    templateId: template.id,
    title: sourceQuestionTitle,
  });

  await page.goto('.');
  await page.getByRole('link', { name: 'Templates' }).click();
  await page.locator(`a[href="/templates/${template.id}"]`).click();
  await page.getByRole('link', { name: 'Create event' }).click();
  await expect(page).toHaveURL(`/templates/${template.id}/create-event`);
  await waitForEventCreationFormReady(page);

  const eventTitle = `Independent snapshot ${getId().slice(0, 6)}`;
  await page.getByLabel('Event title').fill(eventTitle);
  await fillEventDates(page, testClock.plus({ months: 2 }));
  await page.getByRole('button', { name: 'Create event' }).click();
  await page.waitForURL(/\/events\/[a-z0-9]+$/, { timeout: 20_000 });

  const createdEvent = await database.query.eventInstances.findFirst({
    where: { tenantId: template.tenantId, title: eventTitle },
  });
  if (!createdEvent) {
    throw new Error('Expected the page flow to create an event');
  }
  const eventOptionsBeforeTemplateEdit =
    await database.query.eventRegistrationOptions.findMany({
      orderBy: { id: 'asc' },
      where: { eventId: createdEvent.id },
    });
  const eventAddOn = await database.query.eventAddons.findFirst({
    where: { eventId: createdEvent.id, title: sourceAddOnTitle },
  });
  const eventQuestion =
    await database.query.eventRegistrationQuestions.findFirst({
      where: { eventId: createdEvent.id, title: sourceQuestionTitle },
    });
  if (!eventAddOn || !eventQuestion) {
    throw new Error('Expected the complete template graph to be snapshotted');
  }
  const eventMappingsBeforeTemplateEdit =
    await database.query.addonToEventRegistrationOptions.findMany({
      orderBy: { registrationOptionId: 'asc' },
      where: { addonId: eventAddOn.id, eventId: createdEvent.id },
    });
  expect(createdEvent.simpleModeEnabled).toBe(false);
  expect(
    eventOptionsBeforeTemplateEdit.map((option) => option.title).sort(),
  ).toEqual(
    [...sourceOptions.map((option) => option.title), extraOptionTitle].sort(),
  );
  expect(eventMappingsBeforeTemplateEdit).toHaveLength(2);

  const sourceTitleBeforeEdit = firstSourceOption.title;
  const changedSourceTitle = `${sourceTitleBeforeEdit} updated`;
  await openTemplateEdit(page, template.id);
  const sourceOptionEditor = await templateOptionEditorByTitle(
    page,
    sourceTitleBeforeEdit,
  );
  const sourceAddOnEditor = page
    .locator('app-template-addon-editor')
    .filter({ hasText: sourceAddOnTitle });
  const sourceMappingEditor = sourceAddOnEditor
    .getByTestId('template-addon-mapping')
    .filter({
      has: page
        .getByRole('combobox', {
          name: 'Sign-up choice',
          exact: true,
        })
        .getByText(sourceTitleBeforeEdit, { exact: true }),
    });
  await expect(sourceMappingEditor).toHaveCount(1);
  await sourceMappingEditor
    .getByRole('spinbutton', {
      name: 'Included items',
      exact: true,
    })
    .fill('4');
  await sourceOptionEditor
    .getByLabel('Sign-up choice name')
    .fill(changedSourceTitle);
  await page.getByTestId('save-template-graph').click();
  await expect(page).toHaveURL(`/templates/${template.id}`, {
    timeout: 15_000,
  });

  const editedTemplateOption =
    await database.query.templateRegistrationOptions.findFirst({
      where: { id: firstSourceOption.id, templateId: template.id },
    });
  const editedTemplateMapping =
    await database.query.addonToTemplateRegistrationOptions.findFirst({
      where: {
        addonId: sourceAddOnId,
        registrationOptionId: firstSourceOption.id,
      },
    });
  const eventAfterTemplateEdit = await database.query.eventInstances.findFirst({
    where: { id: createdEvent.id },
  });
  const eventOptionsAfterTemplateEdit =
    await database.query.eventRegistrationOptions.findMany({
      orderBy: { id: 'asc' },
      where: { eventId: createdEvent.id },
    });
  const eventMappingsAfterTemplateEdit =
    await database.query.addonToEventRegistrationOptions.findMany({
      orderBy: { registrationOptionId: 'asc' },
      where: { addonId: eventAddOn.id, eventId: createdEvent.id },
    });

  expect(editedTemplateOption?.title).toBe(changedSourceTitle);
  expect(editedTemplateMapping?.includedQuantity).toBe(4);
  expect(eventAfterTemplateEdit?.simpleModeEnabled).toBe(false);
  expect(eventOptionsAfterTemplateEdit).toEqual(eventOptionsBeforeTemplateEdit);
  expect(eventMappingsAfterTemplateEdit).toEqual(
    eventMappingsBeforeTemplateEdit,
  );
});
