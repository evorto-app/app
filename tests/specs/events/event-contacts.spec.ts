import { eq, inArray } from 'drizzle-orm';

import { getId } from '../../../helpers/get-id';
import {
  organizerStateFile,
  userStateFile,
  usersToAuthenticate,
} from '../../../helpers/user-data';
import * as schema from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/axe-test';
import { closeApplicationContext } from '../../support/utils/application-page-cleanup';
import { openAuthenticatedTestPage } from '../../support/utils/authenticated-test-page';
import { waitForRegistrationPage } from '../../support/utils/event-registration-page';
import { selectLocalTestTenant } from '../../support/utils/local-tenant-cookie';
import { seedOrganizerSignupScenario } from '../../support/utils/organizer-signup-scenario';

test.use({ storageState: userStateFile });

// Ofcom reserves +44 7700 900000 to 900999 for fiction.
const organizerPhoneNumber = '+447700900201';
const attendeePhoneNumber = '+447700900202';
const unsharedPhoneNumber = '+447700900203';

test('shows shared phone numbers only between confirmed attendees and organizers, including in SSR payloads', async ({
  browser,
  database,
  makeAxeBuilder,
  page,
  registerDatabaseCleanup,
  seeded,
  tenant,
  testClock,
}) => {
  const participant = usersToAuthenticate.find(({ roles }) => roles === 'user');
  const signedInOrganizer = usersToAuthenticate.find(
    ({ roles }) => roles === 'organizer',
  );
  if (!participant || !signedInOrganizer) {
    throw new Error('Expected the regular participant and organizer');
  }

  // Own users keep the shared accounts untouched for tests running in parallel.
  const createContact = (
    firstName: string,
    lastName: string,
    phoneNumber: string,
    phoneNumberSharedAt: Date | null,
  ) => {
    const id = getId();
    const email = `contact-${id}@example.test`;
    return {
      auth0Id: `test|contact-${id}`,
      communicationEmail: email,
      email,
      firstName,
      id,
      lastName,
      phoneNumber,
      phoneNumberSharedAt,
    };
  };
  const sharedAt = new Date();
  const organizer = createContact(
    'Orla',
    'Meadow',
    organizerPhoneNumber,
    sharedAt,
  );
  const privateOrganizer = createContact(
    'Piet',
    'Quill',
    unsharedPhoneNumber,
    null,
  );
  const attendee = createContact(
    'Ada',
    'Harbour',
    attendeePhoneNumber,
    sharedAt,
  );
  const contacts = [organizer, privateOrganizer, attendee];
  const contactIds = contacts.map(({ id }) => id);
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(schema.usersToTenants)
      .where(inArray(schema.usersToTenants.userId, contactIds));
    await cleanupDatabase
      .delete(schema.users)
      .where(inArray(schema.users.id, contactIds));
  });
  await database.insert(schema.users).values(contacts);
  await database
    .insert(schema.usersToTenants)
    .values(contactIds.map((userId) => ({ tenantId: tenant.id, userId })));

  const scenario = await seedOrganizerSignupScenario({
    database,
    mode: 'simple',
    seeded,
  });
  registerDatabaseCleanup(() => scenario.cleanup());
  const registration = (
    userId: string,
    option: { id: string },
    status: 'CONFIRMED' | 'WAITLIST' = 'CONFIRMED',
  ) => ({
    basePriceAtRegistration: 0,
    discountAmount: 0,
    eventId: scenario.event.id,
    id: getId(),
    registrationOptionId: option.id,
    status,
    tenantId: tenant.id,
    userId,
  });
  const participantRegistration = registration(
    participant.id,
    scenario.participantOption,
    'WAITLIST',
  );
  await database
    .insert(schema.eventRegistrations)
    .values([
      registration(organizer.id, scenario.organizerOption),
      registration(privateOrganizer.id, scenario.organizerOption),
      registration(signedInOrganizer.id, scenario.organizerOption),
      registration(attendee.id, scenario.participantOption),
      participantRegistration,
    ]);

  const url = `/events/${scenario.event.id}`;
  const organizers = page.getByRole('region', {
    exact: true,
    name: 'Organizers',
  });
  const everyNumber = [
    organizerPhoneNumber,
    attendeePhoneNumber,
    unsharedPhoneNumber,
  ].map((phoneNumber) => phoneNumber.slice(1));
  const expectNoNumber = (html: string | undefined) => {
    expect(html).toBeDefined();
    for (const digits of everyNumber) expect(html).not.toContain(digits);
  };

  await page.goto(url);
  for (const status of [
    'WAITLIST',
    'PENDING',
    'CANCELLED',
    'CONFIRMED',
  ] as const) {
    await database
      .update(schema.eventRegistrationOptions)
      .set({ registrationMode: status === 'PENDING' ? 'application' : 'fcfs' })
      .where(
        eq(schema.eventRegistrationOptions.id, scenario.participantOption.id),
      );
    await database
      .update(schema.eventRegistrations)
      .set({ status })
      .where(eq(schema.eventRegistrations.id, participantRegistration.id));
    const response = await page.reload();
    const html = await response?.text();
    await waitForRegistrationPage(page);
    if (status !== 'CONFIRMED') {
      expectNoNumber(html);
      await expect(organizers).toHaveCount(0);
    }
  }

  await expect(organizers).toBeVisible();
  await expect(organizers).toContainText('Piet Quill');
  await expect(
    organizers.getByRole('link', { name: 'Message Orla Meadow on WhatsApp' }),
  ).toHaveAttribute('href', `https://wa.me/${organizerPhoneNumber.slice(1)}`);
  await expect(
    organizers.getByRole('link', {
      name: `Call Orla Meadow at ${organizerPhoneNumber}`,
    }),
  ).toHaveAttribute('href', `tel:${organizerPhoneNumber}`);
  await expect(
    organizers.getByRole('link', { name: /Piet Quill/u }),
  ).toHaveCount(0);
  const participantHtml = await page.content();
  expect(participantHtml).not.toContain(unsharedPhoneNumber.slice(1));
  expect(participantHtml).not.toContain(attendeePhoneNumber.slice(1));
  const accessibility = await makeAxeBuilder()
    .include('app-event-organizer-contacts')
    .analyze();
  expect(accessibility.violations).toEqual([]);

  const baseUrl = new URL(page.url()).origin;
  const organizerSession = await openAuthenticatedTestPage({
    baseUrl,
    browser,
    storageState: organizerStateFile,
    tenantDomain: tenant.domain,
    testClock,
  });
  try {
    const organizePage = organizerSession.page;
    await organizePage.goto(`${url}/organize`);
    const attendeeRow = organizePage
      .getByTestId('event-organize-registration')
      .filter({ hasText: 'Ada Harbour' });
    await expect(
      attendeeRow.getByRole('link', { name: 'Email Ada Harbour' }),
    ).toHaveAttribute('href', `mailto:${attendee.communicationEmail}`);
    await expect(
      attendeeRow.getByRole('link', {
        name: 'Message Ada Harbour on WhatsApp',
      }),
    ).toHaveAttribute('href', `https://wa.me/${attendeePhoneNumber.slice(1)}`);
    const privateRow = organizePage
      .getByTestId('event-organize-registration')
      .filter({ hasText: 'Piet Quill' });
    await expect(privateRow.getByRole('link')).toHaveCount(1);
    await expect(
      privateRow.getByRole('link', { name: 'Email Piet Quill' }),
    ).toBeVisible();
    expect(await organizePage.content()).not.toContain(
      unsharedPhoneNumber.slice(1),
    );
  } finally {
    await organizerSession.close();
  }

  // Withdrawing the opt-in hides the number on the next load, not the name.
  await database
    .update(schema.users)
    .set({ phoneNumberSharedAt: null })
    .where(eq(schema.users.id, organizer.id));
  const withdrawn = await page.reload();
  expectNoNumber(await withdrawn?.text());
  await expect(organizers).toContainText('Orla Meadow');
  await expect(
    organizers.getByRole('link', { name: /Orla Meadow/u }),
  ).toHaveCount(0);
  await database
    .update(schema.users)
    .set({ phoneNumberSharedAt: sharedAt })
    .where(eq(schema.users.id, organizer.id));

  const visitor = await browser.newContext({
    baseURL: baseUrl,
    javaScriptEnabled: false,
    storageState: { cookies: [], origins: [] },
  });
  try {
    await selectLocalTestTenant({
      baseUrl,
      context: visitor,
      tenantDomain: tenant.domain,
    });
    const visitorPage = await visitor.newPage();
    for (const publicUrl of [url, '/events', '/sitemap.xml']) {
      const response = await visitorPage.goto(publicUrl);
      expect(response?.ok()).toBe(true);
      expectNoNumber(await response?.text());
    }
  } finally {
    await closeApplicationContext(visitor);
  }
});
