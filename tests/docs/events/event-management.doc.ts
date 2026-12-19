import type { Locator, Page, Route } from '@playwright/test';

import { and, eq } from 'drizzle-orm';
import { DateTime } from 'luxon';

import { getId } from '../../../helpers/get-id';
import {
  adminStateFile,
  emptyStateFile,
  usersToAuthenticate,
} from '../../../helpers/user-data';
import {
  eventInstances,
  eventRegistrationOptions,
  eventRegistrations,
} from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/parallel-test';
import { takeScreenshot } from '../../support/reporters/documentation-reporter';
import { fillScannerGuestCheckInCount } from '../../support/utils/scanner-result-page';

test.use({ storageState: adminStateFile });

const eventOptionEditorByTitle = async (
  page: Page,
  title: string,
): Promise<Locator> => {
  const editors = page.locator('app-event-registration-option-editor');
  const titleInputs = editors.getByRole('textbox', {
    exact: true,
    name: 'Sign-up choice name',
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

test('Create and manage events', async ({
  database,
  events,
  page,
  roles,
  seeded,
  tenant,
  testClock,
  registerDatabaseCleanup,
}, testInfo) => {
  const target = events.find(
    (event) => event.id === seeded.scenario.events.freeOpen.eventId,
  );
  if (!target) {
    throw new Error(
      'Seeded freeOpen scenario event was not found for event-management docs',
    );
  }
  const sourceEvent = await database.query.eventInstances.findFirst({
    where: { id: target.id, tenantId: target.tenantId },
  });
  if (!sourceEvent) {
    throw new Error(
      'Seeded freeOpen event row was not found for event-management docs',
    );
  }

  await page.goto('.');
  await expect(page.getByRole('link', { name: 'Admin Tools' })).toBeVisible();
  await testInfo.attach('markdown', {
    body: `
{% callout type="note" title="Before you begin" %}
Use an account that can create events and manage all events.
{% /callout %}


The event management feature allows you to create, edit, and manage events in the application. This includes setting up sign-up choices, managing attendees, and publishing events.
The current management surface is intentionally focused: event details, sign-up choices, review and announcement discovery actions, organizer attendee overview, and event receipts.

## Event List

Start by navigating to the **Events** section from the main menu to see a list of all events.
`,
  });

  await page.getByRole('link', { name: 'Events' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Events' }).first(),
  ).toBeVisible();
  await expect(
    page.locator(`app-event-list nav a[href="/events/${target.id}"]`),
  ).toBeVisible();
  await takeScreenshot(
    testInfo,
    page.getByRole('heading', { level: 1, name: 'Events' }).first(),
    page,
    'Published and draft events with dates and publishing stages',
  );

  await testInfo.attach('markdown', {
    body: `
The event list groups the events available to you by date. Each card shows:

- Event title and start time
- Whether it is a sign-up event or an announcement
- Draft or pending-review status when applicable
- Your sign-up status when you have started signing up

Open the event details to see its location and full schedule.
`,
  });

  await testInfo.attach('markdown', {
    body: `
## Creating a New Event

To create a new event, click the **Create Event** link on the event list page. This will take you to the templates page where you can select a template for your new event.
`,
  });

  await page.getByRole('link', { name: 'Create Event' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Event templates' }).first(),
  ).toBeVisible();
  const templateName = 'Partnach Gorge hike';
  const templateLink = page.getByRole('link', { name: templateName });
  await expect(templateLink).toBeVisible();
  await takeScreenshot(
    testInfo,
    page.getByRole('heading', { level: 1, name: 'Event templates' }).first(),
    page,
    'Choose a template for the new event',
  );

  await testInfo.attach('markdown', {
    body: `
On the templates page, you can browse different event templates organized by category. Select a template that matches the type of event you want to create.

Once you've selected a template, you'll be able to customize it with your event details:

- Event title
- Event description
- Date and time
- Location
- Sign-up choices

After selecting a template and customizing your event, you can create it and proceed to the event details page.
`,
  });

  // Select a template from the list
  await templateLink.click();

  // The remaining screenshots use a seeded event with the same event-details surface.
  await page.goto(`/events/${target.id}`);

  // Wait for the event details page to load
  await expect(
    page.locator(`h1:has-text("${target.title}")`).first(),
  ).toBeVisible({ timeout: 15_000 });

  await testInfo.attach('markdown', {
    body: `
## Event Details

After creating an event, you'll be taken to the event details page. This page shows the event title, description, sign-up section, review status, and organizer actions that are available to your account.
`,
  });

  // Use a more specific selector that's guaranteed to be on the page
  await takeScreenshot(
    testInfo,
    page.locator(`h1:has-text("${target.title}")`).first(),
    page,
    'New event details and available organizer actions',
  );

  await testInfo.attach('markdown', {
    body: `
The event details page has several sections:

- **Basic Information**: Title, description, date, location
- **Your sign-up**: Available choices or your active ticket
- **Review and discovery actions**: Status, submit/review actions, edit link, and announcement discovery controls when your account has access
- **Organize this event**: A link to the organizer surface when you are allowed to organize the event

Let's look at each section in detail.
`,
  });

  await testInfo.attach('markdown', {
    body: `
## Sign-up choices

Sign-up choices determine how people can sign up for your event. Templates can create one or more sign-up choices that are then shown on the event details page.
Reusable add-ons copied from the template are shown separately on the event detail page with their price, purchase timing, quantity limits, and attached sign-up choices.

Each draft event has its own sign-up setup, independent of the template. **Simple** keeps exactly one organizer choice and one attendee choice. **Advanced** supports any number of named choices and lets you choose which choices can use each reusable add-on, with separate included and optional quantities. Missing organizer or attendee choices are warnings, not save blockers.

Every setup change asks for confirmation. To return an advanced event to simple setup, keep exactly one organizer choice and one attendee choice, moving questions and add-ons before removing any extra choices. Confirm the setup change and save the changes together. Existing choices and hidden add-ons are preserved.

When editing a draft event, sign-up choices can include:

- Option title
- Price (free or paid)
- Sign-up period (when sign-up opens and closes)
- Maximum number of tickets
- Required roles (if the option is restricted to certain user roles)
- Organizer/helper distinction

Set up the options according to your event's needs and click **Save changes**.

Note: The event created from the template already has sign-up choices set.
`,
  });

  // Take a screenshot of the existing registration options section
  await expect(
    page.getByRole('heading', { level: 2, name: 'Your sign-up' }).first(),
  ).toBeVisible();
  await takeScreenshot(
    testInfo,
    page.getByRole('heading', { level: 2, name: 'Your sign-up' }).first(),
    page,
    'Sign-up choices on the event page',
  );

  const draftEvent = events.find(
    (event) => event.id === seeded.scenario.events.draft.eventId,
  );
  if (!draftEvent) {
    throw new Error(
      'Expected seeded draft event for event-management role autocomplete docs',
    );
  }
  const registrationOption = draftEvent.registrationOptions[0];
  const selectedRole = roles.find((role) =>
    registrationOption.roleIds.includes(role.id),
  );
  if (!selectedRole) {
    throw new Error(
      `Expected seeded event-management docs draft event "${draftEvent.title}" to have selected registration roles`,
    );
  }
  const unselectedRole = roles.find(
    (role) => !registrationOption.roleIds.includes(role.id),
  );
  if (!unselectedRole) {
    throw new Error(
      `Expected seeded event-management docs draft event "${draftEvent.title}" to have an unselected role for autocomplete`,
    );
  }

  await page.goto(`/events/${draftEvent.id}/edit`);
  await expect(page).toHaveURL(`/events/${draftEvent.id}/edit`);
  await expect(
    page.locator('app-event-edit').getByRole('heading', {
      name: draftEvent.title,
    }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('event-mode-simple')).toBeVisible();
  await expect(page.getByTestId('event-mode-advanced')).toBeVisible();
  await takeScreenshot(
    testInfo,
    page.getByLabel('Sign-up setup'),
    page,
    'Simple and advanced sign-up setup',
  );
  const registrationOptionEditors = page.locator(
    'app-event-registration-option-editor',
  );
  const registrationOptionTitleInputs = registrationOptionEditors.getByRole(
    'textbox',
    { exact: true, name: 'Sign-up choice name' },
  );
  let registrationOptionEditorIndex = -1;
  await expect
    .poll(
      async () => {
        const optionTitles = await registrationOptionTitleInputs.evaluateAll(
          (elements) =>
            elements.map((element) => {
              if (!(element instanceof HTMLInputElement)) {
                throw new Error('Expected an event option title input');
              }
              return element.value;
            }),
        );
        registrationOptionEditorIndex = optionTitles.indexOf(
          registrationOption.title,
        );
        return registrationOptionEditorIndex;
      },
      {
        message: `Expected event registration option "${registrationOption.title}"`,
        timeout: 15_000,
      },
    )
    .toBeGreaterThanOrEqual(0);
  const registrationOptionEditor = registrationOptionEditors.nth(
    registrationOptionEditorIndex,
  );
  await expect(
    registrationOptionEditor.getByRole('button', {
      name: `Remove ${selectedRole.name}`,
    }),
  ).toBeVisible({ timeout: 15_000 });
  const roleInput = registrationOptionEditor.getByPlaceholder('Add role…');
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
    await roleInput.fill(selectedRole.name);
    await expect(roleInput).toHaveValue(selectedRole.name);
    await expect(selectedRoleOption).toHaveCount(0);
  }).toPass({ timeout: 15_000 });

  await expect(async () => {
    await roleInput.fill(unselectedRole.name);
    await expect(roleInput).toHaveValue(unselectedRole.name);
    await expect(roleListbox).toBeVisible();
    await expect(unselectedRoleOption).toBeVisible();
  }).toPass({ timeout: 15_000 });
  await unselectedRoleOption.click();

  await expect(async () => {
    await roleInput.fill(unselectedRole.name);
    await expect(roleInput).toHaveValue(unselectedRole.name);
    await expect(unselectedRoleOption).toHaveCount(0);
  }).toPass({ timeout: 15_000 });
  await page.keyboard.press('Escape');

  await testInfo.attach('markdown', {
    body: `
Already selected roles are hidden from suggestions so the same role that allows this sign-up choice cannot be added twice.
`,
  });
  await takeScreenshot(
    testInfo,
    page.getByRole('heading', { name: draftEvent.title }).first(),
    page,
    'Choose which roles can use a sign-up choice',
  );

  const editableEventId = getId();
  const editableParticipantOptionId = getId();
  const initialEditableTitle = `Disposable draft ${getId().slice(0, 6)}`;
  const savedEditableTitle = `${initialEditableTitle} updated`;
  const savedEditableDescription =
    'Meet beside the information desk fifteen minutes before departure.';
  const initialParticipantOptionTitle = 'Disposable participants';
  const savedParticipantOptionTitle = 'Participants with manual approval';
  const editableStart = DateTime.now().plus({ days: 28 }).startOf('hour');
  const editableEnd = editableStart.plus({ hours: 3 });

  await database.insert(eventInstances).values({
    creatorId: sourceEvent.creatorId,
    description: '<p>Disposable event before editing.</p>',
    end: editableEnd.toJSDate(),
    icon: sourceEvent.icon,
    id: editableEventId,
    simpleModeEnabled: true,
    start: editableStart.toJSDate(),
    status: 'DRAFT',
    templateId: sourceEvent.templateId,
    tenantId: target.tenantId,
    title: initialEditableTitle,
  });

  try {
    await database.insert(eventRegistrationOptions).values([
      {
        closeRegistrationTime: editableStart.minus({ hours: 1 }).toJSDate(),
        description: 'Help run this disposable event.',
        eventId: editableEventId,
        isPaid: false,
        openRegistrationTime: editableStart.minus({ days: 7 }).toJSDate(),
        organizingRegistration: true,
        price: 0,
        registeredDescription: 'Organizer place confirmed.',
        registrationMode: 'fcfs',
        roleIds: [],
        spots: 4,
        title: 'Disposable organizers',
      },
      {
        closeRegistrationTime: editableStart.minus({ hours: 1 }).toJSDate(),
        description: 'Join this disposable event.',
        eventId: editableEventId,
        id: editableParticipantOptionId,
        isPaid: false,
        openRegistrationTime: editableStart.minus({ days: 7 }).toJSDate(),
        organizingRegistration: false,
        price: 0,
        registeredDescription: 'Participant place confirmed.',
        registrationMode: 'fcfs',
        roleIds: [],
        spots: 20,
        title: initialParticipantOptionTitle,
      },
    ]);

    await page.goto(`/events/${editableEventId}`);
    await expect(
      page.getByRole('heading', {
        exact: true,
        level: 1,
        name: initialEditableTitle,
      }),
    ).toBeVisible({ timeout: 20_000 });
    const openEditor = page.getByRole('link', {
      exact: true,
      name: 'Edit Event',
    });
    await expect(openEditor).toBeVisible();

    await testInfo.attach('markdown', {
      body: `
## Edit an existing draft event

Only **Draft** events can be changed with the normal event form. Open the draft from **Events**, then select **Edit Event**. Pending-review and published events deliberately do not offer this action.

This walkthrough uses a disposable draft so every saved field can be read back without changing a shared event. It updates both general information and the event-owned sign-up setup.
`,
    });

    await openEditor.click();
    await expect(page).toHaveURL(`/events/${editableEventId}/edit`);
    const eventDetailsEditor = page
      .getByRole('heading', { exact: true, name: 'Event details' })
      .locator('xpath=ancestor::section')
      .first();
    const editableTitle = eventDetailsEditor.getByLabel('Event title');
    await expect(editableTitle).toHaveValue(initialEditableTitle, {
      timeout: 20_000,
    });
    const descriptionEditor = eventDetailsEditor.locator('app-editor');
    const descriptionPlaceholder = descriptionEditor.getByTestId(
      'rich-editor-placeholder',
    );
    await expect(descriptionPlaceholder).not.toHaveAttribute(
      'jsaction',
      /click/u,
      { timeout: 20_000 },
    );

    await editableTitle.fill(savedEditableTitle);
    await descriptionPlaceholder.click();
    const descriptionContent = descriptionEditor.getByTestId(
      'rich-editor-content',
    );
    await expect(descriptionContent).toBeEditable({ timeout: 20_000 });
    await descriptionContent.fill(savedEditableDescription);

    const simpleModeButton = page.getByTestId('event-mode-simple');
    const advancedModeButton = page.getByTestId('event-mode-advanced');
    await expect(simpleModeButton).toHaveAttribute('aria-pressed', 'true');
    await advancedModeButton.click();
    const modeDialog = page
      .getByRole('dialog')
      .filter({
        has: page.getByRole('heading', {
          exact: true,
          name: 'Change sign-up setup?',
        }),
      })
      .last();
    await expect(modeDialog).toContainText(
      'Advanced setup keeps both current choices',
    );
    await expect(modeDialog).toContainText(
      'This change remains reversible until you save',
    );
    await takeScreenshot(
      testInfo,
      modeDialog,
      page,
      'Confirm a change to the draft event sign-up setup',
    );

    await modeDialog
      .getByRole('button', { exact: true, name: 'Keep current setup' })
      .click();
    await expect(modeDialog).toBeHidden();
    await expect(simpleModeButton).toHaveAttribute('aria-pressed', 'true');
    await expect(editableTitle).toHaveValue(savedEditableTitle);

    await testInfo.attach('markdown', {
      body: `
### Choose simple or advanced sign-up setup

- **Simple** keeps exactly one organizer/helper choice and one attendee choice. Use it when those two choices are enough.
- **Advanced** keeps the existing choices but allows any number of named choices and shows add-ons.

Selecting a setup first opens a confirmation. Choose **Keep current setup** if you clicked by mistake or need to review the form; this closes the dialog without changing the setup or discarding the other unsaved fields. To return an advanced event to simple setup, first keep exactly one organizer/helper choice and one attendee choice. Move questions and add-ons before removing any extra choices, then confirm the setup change and save everything together. Evorto does not silently delete extra choices, questions, add-ons, or the choices selected for each add-on.
`,
    });

    await advancedModeButton.click();
    await expect(modeDialog).toBeVisible();
    await modeDialog
      .getByRole('button', { exact: true, name: 'Use advanced setup' })
      .click();
    await expect(advancedModeButton).toHaveAttribute('aria-pressed', 'true');

    const participantEditor = await eventOptionEditorByTitle(
      page,
      initialParticipantOptionTitle,
    );
    await participantEditor
      .getByLabel('Sign-up choice name')
      .fill(savedParticipantOptionTitle);
    await participantEditor
      .getByRole('spinbutton', { name: 'Number of places', exact: true })
      .fill('37');
    await participantEditor.getByLabel('How sign-ups are confirmed').click();
    await page
      .getByRole('option', { exact: true, name: 'Manual approval' })
      .click();
    await takeScreenshot(
      testInfo,
      participantEditor,
      page,
      'Edited draft event sign-up choice',
    );

    await testInfo.attach('markdown', {
      body: `
### Update the draft and save it

Change the general event fields you need, such as **Event title** and **Description**. Sign-up setup is saved with the same form. In this example, the attendee choice receives a clearer name, **Number of places** is set to **37**, and **How sign-ups are confirmed** is set to **Manual approval**.

Select **Save changes** once. A successful save returns to the event details page. If the save is refused, read the reason and correct any form entries before trying again. If Evorto cannot confirm whether the event was saved, load the page again and check the event before trying again. If Evorto confirms the event was saved but cannot load or open its latest details, open it from **Events**; do not save again just to open the page. Changes are not saved just because they appear in the form.

Your entries remain in the editor. For a specific validation problem, correct the named field before trying again.
`,
    });

    const saveChanges = page.getByTestId('save-event-graph');
    await expect(saveChanges).toBeEnabled();
    await saveChanges.click();
    await expect(page).toHaveURL(`/events/${editableEventId}`, {
      timeout: 20_000,
    });
    await expect(
      page.getByRole('heading', {
        exact: true,
        level: 1,
        name: savedEditableTitle,
      }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(savedEditableDescription)).toBeVisible();
    await expect(
      page.locator('app-event-registration-option').getByRole('heading', {
        exact: true,
        name: savedParticipantOptionTitle,
      }),
    ).toBeVisible();
    await expect(
      page.locator('app-event-registration-option').getByRole('heading', {
        exact: true,
        name: initialParticipantOptionTitle,
      }),
    ).toHaveCount(0);
    await page.reload();
    await expect(
      page.getByRole('heading', {
        exact: true,
        level: 1,
        name: savedEditableTitle,
      }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(savedEditableDescription)).toBeVisible();

    const persistedEvent = await database.query.eventInstances.findFirst({
      where: { id: editableEventId, tenantId: target.tenantId },
    });
    const persistedParticipantOption =
      await database.query.eventRegistrationOptions.findFirst({
        where: {
          eventId: editableEventId,
          id: editableParticipantOptionId,
        },
      });
    expect(persistedEvent?.title).toBe(savedEditableTitle);
    expect(persistedEvent?.description).toContain(savedEditableDescription);
    expect(persistedEvent?.simpleModeEnabled).toBe(false);
    expect(persistedParticipantOption?.title).toBe(savedParticipantOptionTitle);
    expect(persistedParticipantOption?.spots).toBe(37);
    expect(persistedParticipantOption?.registrationMode).toBe('application');

    await page.getByRole('link', { exact: true, name: 'Edit Event' }).click();
    await expect(page).toHaveURL(`/events/${editableEventId}/edit`);
    await expect(page.getByLabel('Event title')).toHaveValue(
      savedEditableTitle,
      { timeout: 20_000 },
    );
    await expect(advancedModeButton).toHaveAttribute('aria-pressed', 'true');
    const reloadedParticipantEditor = await eventOptionEditorByTitle(
      page,
      savedParticipantOptionTitle,
    );
    await expect(
      reloadedParticipantEditor.getByRole('spinbutton', {
        name: 'Number of places',
        exact: true,
      }),
    ).toHaveValue('37');
    await expect(
      reloadedParticipantEditor.getByLabel('How sign-ups are confirmed'),
    ).toContainText('Manual approval');
    await takeScreenshot(
      testInfo,
      page.locator('app-event-edit'),
      page,
      'Saved draft event with updated details',
    );

    await testInfo.attach('markdown', {
      body: `
### Confirm the saved result

Open the event details page again and check the new title and description. Open **Edit Event** again and verify that **Advanced**, the sign-up choice name, number of places, and **Manual approval** selection are still present. This confirms that the saved event differs from any unsaved changes still in the open form.
`,
    });
  } finally {
    await database
      .delete(eventRegistrationOptions)
      .where(eq(eventRegistrationOptions.eventId, editableEventId));
    await database
      .delete(eventInstances)
      .where(eq(eventInstances.id, editableEventId));
  }

  await testInfo.attach('markdown', {
    body: `
## Event Status and Discovery

Event status controls publication. Sign-up events appear in **Events** according to their sign-up choices.

Event status values:

- **Draft**
- **In review**
- **Published**

When a reviewer requests changes, the event returns to **Draft** and the
review feedback remains visible on its details page.

Sign-up events have no separate listing setting. A published upcoming event appears when at least one sign-up choice allows one of your organization roles, including attendee and organizer/helper choices. Sign-up windows, remaining places, and payment requirements still apply when you open the event. Before signing in, visitors can discover choices open to the organization's default new-member roles or unrestricted choices, but must sign in before signing up. A shared link to a published event still opens its public details; it does not bypass sign-up requirements.

Announcements have no sign-up choices. **Choose who can find this announcement** selects the organization roles that should see it in **Events**. Without a selected role, the announcement opens only through a shared link. This setting does not give anyone a role or send a message. Announcements do not appear before sign-in.

For the review and approval steps, see [Review and publish an event](/docs/review-and-publish-an-event).
`,
  });

  // Take a screenshot of the event status section
  const statusChip = page.getByText(/Draft|In review|Published/i).first();
  try {
    await statusChip.waitFor({ state: 'visible', timeout: 2000 });
    await takeScreenshot(testInfo, statusChip, page, 'Event status section');
  } catch {
    await testInfo.attach('markdown', {
      body: `
_Note: Event status is not displayed in this view in the current build._
`,
    });
  }

  await testInfo.attach('markdown', {
    body: `
## Organizer View

Once people start signing up for your event, organizers can open the **Organize this event** view from the event details page.

The organizer view currently includes:

- Event capacity overview
- Checked-in count
- Attendees grouped by sign-up choice
- ESNcard discount markers where applicable
- Add-ons each attendee bought while signing up
- Event receipt submission and receipt list

Organizers check in attendees from the dedicated QR scanner. Attendees open their ticket QR code from the event sign-up page after a confirmed ticket, and organizers scan it from **Scanner**. The **Ticket scanned** page shows the attendee, event, sign-up choice, ESNcard discount marker when applicable, guest check-in progress when guests are attached to the sign-up, and warnings for self-scan, unavailable check-in, non-confirmed tickets, and already checked-in tickets.

Check-in is available to event organizers and users with event-wide organize access during the current check-in window. The scanner shows **Check-in not open** before that window opens and **Check-in closed** more than two hours after the event ends. Check-in opens one hour before the event starts and closes two hours after it ends. Confirming check-in records the ticket check-in time and updates the checked-in count shown on the organizer overview. When a sign-up includes guests, the organizer chooses how many guests arrived with the attendee, and the checked-in count increases by the attendee plus the selected guests.
Organizers can also cancel an attendee's confirmed ticket from the organizer overview before check-in, which releases the confirmed spot and submits the appropriate refunds for paid event and add-on payments. Event sign-up and add-on payments are handled through online payments only; without a connected payment account for the organization, sign-up choices and add-ons must remain free.
Tickets move through a private transfer started by the current ticket owner, for both free and paid bundles. Organizers cannot directly move someone else's ticket or create that owner's private offer. The intended recipient signs in, opens the private offer with its transfer code, confirms current sign-up requirements, and provides their own current answers before ownership changes. For paid tickets, the recipient reviews the fixed bundle and pays the current base prices with only their own current discounts. Guest quantity, all included/free/purchased add-on quantities, and check-in/fulfillment history move unchanged. Existing check-in or add-on redemption does not erase that history or let the recipient omit fulfilled items. The previous owner receives exact refunds for every original online payment; the organizer overview intentionally does not directly transfer a paid ticket.

It does not currently include downloading attendee lists, attendee messaging, or check-in controls outside QR scanning. Attendee cancellation and private free or paid transfer are covered in the [Cancel a ticket](/docs/cancel-a-ticket) and [Transfer your ticket privately](/docs/transfer-your-ticket-privately) guides.
`,
  });

  let organizerOverviewFailureCount = 0;
  let receiptFailureCount = 0;
  const failOrganizerPageDataOnce = async (route: Route) => {
    const request = route.request();
    const requestBody = request.postData() ?? '';
    if (
      organizerOverviewFailureCount === 0 &&
      request.method() === 'POST' &&
      requestBody.includes('events.getOrganizeOverview')
    ) {
      organizerOverviewFailureCount += 1;
      await route.abort('failed');
      return;
    }
    if (
      receiptFailureCount === 0 &&
      request.method() === 'POST' &&
      requestBody.includes('finance.receipts.byEvent')
    ) {
      receiptFailureCount += 1;
      await route.abort('failed');
      return;
    }

    await route.fallback();
  };

  await page.route('**/rpc/**', failOrganizerPageDataOnce);
  await page.goto(`/events/${target.id}/organize`);
  const organizerLoadAlert = page.getByRole('alert').filter({
    hasText: 'Attendees could not be loaded',
  });
  const receiptLoadAlert = page.getByRole('alert').filter({
    hasText: 'Receipts could not be loaded',
  });
  const addReceiptButton = page.getByRole('button', { name: 'Add receipt' });
  await expect(organizerLoadAlert).toBeVisible({ timeout: 20_000 });
  await expect(receiptLoadAlert).toBeVisible({ timeout: 20_000 });
  expect(organizerOverviewFailureCount).toBe(1);
  expect(receiptFailureCount).toBe(1);
  await expect(organizerLoadAlert).toContainText(
    'Attendees could not be loaded',
  );
  await expect(organizerLoadAlert).toContainText(
    'No current sign-up counts or attendee actions are shown. Select Try again.',
  );
  await expect(page.getByText('Signed up', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancel ticket' })).toHaveCount(
    0,
  );
  await expect(addReceiptButton).toBeDisabled();
  await expect(
    page.getByText('Receipt history must load before a receipt can be added.'),
  ).toBeVisible();
  await takeScreenshot(
    testInfo,
    page.locator('app-event-organize'),
    page,
    'Organizer overview explains why attendee information is unavailable',
  );

  await testInfo.attach('markdown', {
    body: `
### Recover when attendee data does not load

If the organizer overview request fails, Evorto hides every sign-up count and attendee action. The warning explicitly says that missing counts are **not zero** and must not be treated as current event data.

1. Do not cancel, transfer, or approve a sign-up based on an empty-looking page.
2. Check that your network connection is available.
3. Select **Try again** in the warning.
4. Wait for the **Overview** and **Attendee sign-ups** sections to return before continuing.

Receipt history has its own warning and **Try again** action. A receipt-loading warning means existing receipts may still be present; it is not a verified empty list. **Add receipt** stays unavailable until that history loads, preventing a duplicate submission based on incomplete information.
`,
  });

  await organizerLoadAlert.getByRole('button', { name: 'Try again' }).click();
  await expect(organizerLoadAlert).toHaveCount(0);
  await expect(
    page.getByRole('heading', { name: 'Overview', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByTestId('event-organize-registered-stat'),
  ).toBeVisible();
  await expect(receiptLoadAlert).toContainText(
    'The current receipt list could not be confirmed. Receipts may already exist. Select Try again before adding another receipt.',
  );
  const verifiedNoReceipts = page.getByText(
    'No receipts submitted for this event yet.',
    { exact: true },
  );
  await expect(verifiedNoReceipts).toHaveCount(0);
  await receiptLoadAlert.getByRole('button', { name: 'Try again' }).click();
  await expect(receiptLoadAlert).toHaveCount(0);
  await expect(verifiedNoReceipts).toBeVisible();
  await expect(addReceiptButton).toBeEnabled();
  await page.unroute('**/rpc/**', failOrganizerPageDataOnce);

  const scannerEventId = seeded.scenario.events.past.eventId;
  const [scannerRegistrationOption] = await database
    .select()
    .from(eventRegistrationOptions)
    .where(
      and(
        eq(eventRegistrationOptions.eventId, scannerEventId),
        eq(eventRegistrationOptions.isPaid, false),
        eq(eventRegistrationOptions.organizingRegistration, false),
      ),
    )
    .limit(1);
  if (!scannerRegistrationOption) {
    throw new Error(
      'Expected seeded participant option for scanner documentation',
    );
  }
  if (scannerRegistrationOption.stripeTaxRateId !== null) {
    throw new Error(
      'Expected seeded free scanner registration option without a Stripe tax rate',
    );
  }
  const [scannerEventTiming] = await database
    .select({
      end: eventInstances.end,
      start: eventInstances.start,
    })
    .from(eventInstances)
    .where(
      and(
        eq(eventInstances.id, scannerEventId),
        eq(eventInstances.tenantId, seeded.tenant.id),
      ),
    )
    .limit(1);
  if (!scannerEventTiming) {
    throw new Error('Expected seeded event timing for scanner documentation');
  }
  const initialCheckedInSpots = scannerRegistrationOption.checkedInSpots;
  const initialConfirmedSpots = scannerRegistrationOption.confirmedSpots;
  const scannerRegistrationSpotCount = 3;
  const scannerConfirmedSpots =
    initialConfirmedSpots + scannerRegistrationSpotCount;
  if (
    scannerConfirmedSpots + scannerRegistrationOption.reservedSpots >
    scannerRegistrationOption.spots
  ) {
    throw new Error(
      'Expected enough seeded participant capacity for scanner documentation',
    );
  }
  const scannerUser = usersToAuthenticate.find(
    (user) => user.stateFile === emptyStateFile,
  );
  if (!scannerUser) {
    throw new Error('Expected regular user fixture for scanner documentation');
  }
  const scannerRegistrationId = getId();
  const scannerNow = testClock.toJSDate();

  registerDatabaseCleanup(async () => {
    await database
      .update(eventInstances)
      .set(scannerEventTiming)
      .where(
        and(
          eq(eventInstances.id, scannerEventId),
          eq(eventInstances.tenantId, seeded.tenant.id),
        ),
      );
  });
  registerDatabaseCleanup(async () => {
    await database
      .update(eventRegistrationOptions)
      .set({ confirmedSpots: initialConfirmedSpots })
      .where(
        and(
          eq(eventRegistrationOptions.eventId, scannerEventId),
          eq(eventRegistrationOptions.id, scannerRegistrationOption.id),
        ),
      );
  });
  registerDatabaseCleanup(async () => {
    await database
      .update(eventRegistrationOptions)
      .set({ checkedInSpots: initialCheckedInSpots })
      .where(
        and(
          eq(eventRegistrationOptions.eventId, scannerEventId),
          eq(eventRegistrationOptions.id, scannerRegistrationOption.id),
        ),
      );
  });
  registerDatabaseCleanup(async () => {
    await database
      .delete(eventRegistrations)
      .where(eq(eventRegistrations.id, scannerRegistrationId));
  });
  {
    const openedScannerEvents = await database
      .update(eventInstances)
      .set({
        end: new Date(scannerNow.getTime() + 30 * 60 * 1000),
        start: new Date(scannerNow.getTime() - 30 * 60 * 1000),
      })
      .where(
        and(
          eq(eventInstances.id, scannerEventId),
          eq(eventInstances.tenantId, seeded.tenant.id),
        ),
      )
      .returning({ id: eventInstances.id });
    if (openedScannerEvents.length !== 1) {
      throw new Error(
        'Expected to open the seeded event check-in window for scanner documentation',
      );
    }

    await database.transaction(async (transaction) => {
      const updatedOptions = await transaction
        .update(eventRegistrationOptions)
        .set({
          checkedInSpots: initialCheckedInSpots,
          confirmedSpots: scannerConfirmedSpots,
        })
        .where(
          and(
            eq(eventRegistrationOptions.eventId, scannerEventId),
            eq(eventRegistrationOptions.id, scannerRegistrationOption.id),
            eq(eventRegistrationOptions.checkedInSpots, initialCheckedInSpots),
            eq(eventRegistrationOptions.confirmedSpots, initialConfirmedSpots),
          ),
        )
        .returning({ id: eventRegistrationOptions.id });
      if (updatedOptions.length !== 1) {
        throw new Error(
          'Seeded participant counters changed before scanner documentation setup',
        );
      }

      await transaction.insert(eventRegistrations).values({
        appliedDiscountedPrice: null,
        appliedDiscountType: null,
        basePriceAtRegistration: scannerRegistrationOption.price,
        checkedInGuestCount: 0,
        discountAmount: 0,
        eventId: scannerEventId,
        guestCount: 2,
        id: scannerRegistrationId,
        registrationOptionId: scannerRegistrationOption.id,
        status: 'CONFIRMED',
        stripeTaxRateId: null,
        taxRateDisplayName: null,
        taxRateInclusive: null,
        taxRatePercentage: null,
        tenantId: seeded.tenant.id,
        userId: scannerUser.id,
      });
    });

    await page.goto(`/scan/registration/${scannerRegistrationId}`);
    await expect(
      page.getByRole('heading', { name: 'Ticket scanned' }),
    ).toBeVisible();
    await expect(page.getByText('Includes 2 guests.')).toBeVisible();
    await expect(page.getByText('0 checked in, 2 remaining.')).toBeVisible();
    await expect(
      page.getByText('Check-in closed', { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText('Check-in not open', { exact: true }),
    ).toHaveCount(0);
    const confirmScannerCheckIn = await fillScannerGuestCheckInCount(page, {
      guestCount: 2,
      includeAttendee: true,
    });
    await takeScreenshot(
      testInfo,
      page.locator('app-handle-registration'),
      page,
      'Scanned ticket with guest check-in',
    );
    await confirmScannerCheckIn.click();
    await expect(page.getByText('Check-in complete')).toBeVisible();
    await expect
      .poll(async () => {
        const registration = await database.query.eventRegistrations.findFirst({
          columns: {
            checkInTime: true,
            checkedInGuestCount: true,
          },
          where: { id: scannerRegistrationId },
        });
        const option = await database.query.eventRegistrationOptions.findFirst({
          columns: {
            checkedInSpots: true,
            confirmedSpots: true,
          },
          where: { id: scannerRegistrationOption.id },
        });

        return {
          checkedIn: registration?.checkInTime !== null,
          checkedInGuestCount: registration?.checkedInGuestCount,
          checkedInSpots: option?.checkedInSpots,
          confirmedSpots: option?.confirmedSpots,
        };
      })
      .toEqual({
        checkedIn: true,
        checkedInGuestCount: 2,
        checkedInSpots: initialCheckedInSpots + 3,
        confirmedSpots: scannerConfirmedSpots,
      });
    await page.goto(`/events/${scannerEventId}/organize`);
    await expect(page.getByTestId('event-organize-checked-in-stat')).toHaveText(
      String(initialCheckedInSpots + 3),
      { timeout: 15_000 },
    );
  }

  await testInfo.attach('markdown', {
    body: `

## Event Editing

Draft events can be edited from the event details page when your account has access. An event returned by a reviewer is a draft, with the review feedback shown on the details page.
The edit form covers the same event details and sign-up setup used during event creation. Simple and advanced setup changes require confirmation; advanced setups may omit either choice kind with a warning, and add-ons hidden by simple setup remain saved. You can remove extra choices and switch to simple setup in one save after moving their questions and add-ons. Evorto never removes choices automatically when you switch setups.
Pending-review and published events are locked from normal editing.

## Deleting an event

An event that nobody has signed up for can be deleted. This is useful for an event that was created by mistake or never went ahead. Events with sign-ups, including cancelled sign-ups, payments, or receipts cannot be deleted, so that the records people rely on stay intact.

Organizers who created a draft event can delete it. People with **Edit all events** access can delete any event that has no sign-ups, payments, or receipts, including published ones.

Open the event and select **Delete event** in the event management bar. Evorto asks you to confirm and names the event. Deleting removes the event together with its sign-up choices, questions, and add-ons. This can't be undone.
`,
  });

  const draftSource = await database.query.eventInstances.findFirst({
    where: { id: draftEvent.id, tenantId: tenant.id },
  });
  if (!draftSource) {
    throw new Error('Expected the seeded draft event for the deletion docs');
  }
  const deletableEventId = getId();
  const deletableEventTitle = 'Summer hike';
  const deletableStart = new Date(
    draftSource.start.getTime() + 1000 * 60 * 60 * 24,
  );
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(eventInstances)
      .where(eq(eventInstances.id, deletableEventId));
  });
  await database.insert(eventInstances).values({
    creatorId: draftSource.creatorId,
    description: '<p>A relaxed day on the trail.</p>',
    end: new Date(deletableStart.getTime() + 1000 * 60 * 60 * 3),
    icon: draftSource.icon,
    id: deletableEventId,
    start: deletableStart,
    status: 'DRAFT',
    templateId: draftSource.templateId,
    tenantId: tenant.id,
    title: deletableEventTitle,
  });

  await page.goto(`/events/${deletableEventId}`);
  const deleteEventButton = page.getByRole('button', { name: 'Delete event' });
  await expect(deleteEventButton).toBeVisible({ timeout: 20_000 });
  await expect(deleteEventButton).not.toHaveAttribute('jsaction', /click/, {
    timeout: 15_000,
  });
  await expect(deleteEventButton).toBeEnabled();
  await deleteEventButton.click();
  const deleteEventDialog = page.getByRole('dialog', {
    name: `Delete event "${deletableEventTitle}"?`,
  });
  await expect(deleteEventDialog).toBeVisible();
  await takeScreenshot(
    testInfo,
    deleteEventDialog,
    page,
    'Confirm that the event and its sign-up setup should be deleted',
  );
  await testInfo.attach('markdown', {
    body: `
Select **Delete event** to confirm. You return to the event list and the event is gone. If someone has signed up, the dialog stays open and explains why the event can't be deleted.
`,
  });
  await deleteEventDialog.getByRole('button', { name: 'Delete event' }).click();
  await expect(page).toHaveURL(/\/events$/);
  await expect(
    page.getByText(`Event "${deletableEventTitle}" was deleted`),
  ).toBeVisible();
  const deletedEvent = await database.query.eventInstances.findFirst({
    where: { id: deletableEventId },
  });
  expect(deletedEvent).toBeUndefined();

  await testInfo.attach('markdown', {
    body: `
## Current Scope

There is no general event settings tab in the current event UI.
Template categories are managed from the templates area, not from individual events.
Featured images, event tags, custom confirmation messages, notification settings, and external integrations are not part of the current event management surface.
`,
  });
});
