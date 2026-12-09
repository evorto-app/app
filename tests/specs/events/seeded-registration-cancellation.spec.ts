import { writeFile } from 'node:fs/promises';

import { adminStateFile } from '../../../helpers/user-data';
import { expect, test } from '../../support/fixtures/parallel-test';

test.use({ demoSeed: true, storageState: adminStateFile });

test('organizer cancels a confirmed attendee from the ordinary demo seed @events', async ({
  database,
  events,
  page,
  registrations,
  seedDate,
  tenant,
}, testInfo) => {
  // The demo tenant also contains walkthrough events. Only the ordinary
  // background registrations are returned by the seed fixture.
  const target = events
    .filter((event) => event.status === 'APPROVED' && event.start > seedDate)
    .flatMap((event) =>
      event.registrationOptions
        .filter((option) => !option.isPaid && !option.organizingRegistration)
        .map((option) => ({ event, option })),
    )
    .find(
      ({ option }) => option.confirmedSpots > 0 && option.waitlistSpots === 0,
    );
  if (!target)
    throw new Error(
      'Expected an upcoming free demo sign-up without a waitlist',
    );
  const { event, option } = target;
  const seededRegistration = registrations.find(
    (registration) =>
      registration.registrationOptionId === option.id &&
      registration.status === 'CONFIRMED',
  );
  if (!seededRegistration)
    throw new Error('Expected an ordinary seeded attendee');

  const registrationFilter = { id: seededRegistration.id, tenantId: tenant.id };
  const registration = await database.query.eventRegistrations.findFirst({
    where: registrationFilter,
    with: { user: true },
  });
  if (!registration) throw new Error('Missing seeded registration');
  expect(registration.status).toBe('CONFIRMED');
  expect(registration.checkInTime).toBeNull();

  const acquisition = await database.query.registrationAcquisitions.findFirst({
    orderBy: { ordinal: 'desc' },
    where: { registrationId: registration.id, tenantId: tenant.id },
  });
  const releasedSpots = registration.guestCount + 1;
  expect(acquisition).toMatchObject({
    eventId: event.id,
    operationKey: `seed:${registration.id}`,
    ownerUserId: registration.userId,
    spotCount: releasedSpots,
  });

  await page.goto(`/events/${event.id}`);
  await page
    .getByRole('link', { exact: true, name: 'Organize this event' })
    .click();
  await expect(page).toHaveURL(`/events/${event.id}/organize`);

  const attendeeName = `${registration.user.firstName} ${registration.user.lastName}`;
  const attendees = page.getByRole('region', { name: 'Attendee sign-ups' });
  const attendee = attendees.getByText(attendeeName, { exact: true });
  const cancel = attendees
    .locator('div.border-b')
    .filter({ has: page.getByText(attendeeName, { exact: true }) })
    .getByRole('button', { exact: true, name: 'Cancel ticket' });
  const signedUp = page.getByTestId('event-organize-registered-stat');
  const confirmed = event.registrationOptions.reduce(
    (total, choice) => total + choice.confirmedSpots,
    0,
  );
  const capacity = event.registrationOptions.reduce(
    (total, choice) => total + choice.spots,
    0,
  );
  await expect(signedUp).toHaveText(`${confirmed}/${capacity}`);
  await expect(attendee).toBeVisible();
  await expect(cancel).toBeEnabled();
  await expect(cancel).not.toHaveAttribute('jsaction', /click/, {
    timeout: 20_000,
  });
  await cancel.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading')).toHaveText(
    `Cancel ${attendeeName}'s ticket?`,
  );
  await dialog
    .getByRole('button', { exact: true, name: 'Cancel ticket' })
    .click();
  await expect(
    page.getByText('Ticket cancelled', { exact: true }),
  ).toBeVisible();
  await expect(attendee).toHaveCount(0);
  await expect(signedUp).toHaveText(`${confirmed - releasedSpots}/${capacity}`);

  const cancelled = await database.query.eventRegistrations.findFirst({
    where: registrationFilter,
  });
  const optionAfter = await database.query.eventRegistrationOptions.findFirst({
    where: { id: option.id, eventId: event.id },
  });
  const refunds = await database.query.transactions.findMany({
    where: {
      eventRegistrationId: registration.id,
      tenantId: tenant.id,
      type: 'refund',
    },
  });
  expect(cancelled?.status).toBe('CANCELLED');
  expect(optionAfter?.confirmedSpots).toBe(
    option.confirmedSpots - releasedSpots,
  );
  expect(refunds).toEqual([]);
  const receiptPath = testInfo.outputPath('seeded-ticket-cancellation.json');
  await writeFile(
    receiptPath,
    JSON.stringify(
      {
        event: event.title,
        registrationStatus: [registration.status, cancelled?.status],
        acquisitionOwnerMatches:
          acquisition?.ownerUserId === registration.userId,
        optionConfirmedSpots: [
          option.confirmedSpots,
          optionAfter?.confirmedSpots,
        ],
        organizerSignedUp: [
          `${confirmed}/${capacity}`,
          `${confirmed - releasedSpots}/${capacity}`,
        ],
        releasedSpots,
        refundCount: refunds.length,
      },
      null,
      2,
    ),
  );
  await testInfo.attach('seeded ticket cancellation', {
    contentType: 'application/json',
    path: receiptPath,
  });
});
