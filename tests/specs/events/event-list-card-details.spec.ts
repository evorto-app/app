import type { Page } from '@playwright/test';

import { DateTime } from 'luxon';
import { eq } from 'drizzle-orm';

import { getId } from '../../../helpers/get-id';
import { organizerStateFile, userStateFile } from '../../../helpers/user-data';
import * as schema from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/parallel-test';
import { seedFreeAddonRegistrationEvent } from '../../support/utils/seed-registration-addons';
import {
  earliestServerOrWallNow,
  futureServerEventWindow,
  serverNowUnixSeconds,
} from '../../support/utils/server-test-clock';

const eventCard = (page: Page, title: string) =>
  page.locator('app-event-list nav a').filter({ hasText: title });

const openEventList = async (page: Page): Promise<void> => {
  await page.goto('/events');
  await expect(
    page.getByRole('heading', { exact: true, level: 1, name: 'Events' }),
  ).toBeVisible({ timeout: 15_000 });
};

test.describe('Event list card sign-up details', () => {
  test.use({
    storageState: userStateFile,
    usePlaywrightClock: true,
    timezoneId: 'Europe/Paris',
  });

  test('refreshes available spots on the visible list', async ({
    database,
    page,
    registerDatabaseCleanup,
    seeded,
    tenant,
  }) => {
    const title = `Capacity card ${getId().slice(0, 8)}`;
    const { eventId, optionId } = await seedFreeAddonRegistrationEvent({
      database,
      registerDatabaseCleanup,
      sourceEventId: seeded.scenario.events.freeOpen.eventId,
      sourceOptionId: seeded.scenario.events.freeOpen.optionId,
      tenantId: tenant.id,
      window: futureServerEventWindow({ startInDays: 1 }),
    });
    await database
      .update(schema.eventInstances)
      .set({ title })
      .where(eq(schema.eventInstances.id, eventId));
    const option = await database.query.eventRegistrationOptions.findFirst({
      where: { eventId, id: optionId },
    });
    if (!option) throw new Error('Expected the cloned registration option');
    await database
      .update(schema.eventRegistrationOptions)
      .set({ confirmedSpots: option.spots })
      .where(eq(schema.eventRegistrationOptions.id, optionId));

    await page.setViewportSize({ width: 390, height: 844 });
    await openEventList(page);
    const card = eventCard(page, title);
    await expect(card.getByText('Full', { exact: true })).toBeVisible();

    await database
      .update(schema.eventRegistrationOptions)
      .set({ confirmedSpots: 0 })
      .where(eq(schema.eventRegistrationOptions.id, optionId));
    await page.clock.fastForward(5 * 60 * 1000 + 1000);
    await expect(card).toContainText('Many free spots');
    await card.click();
    await expect(card).toBeHidden();
    await database
      .update(schema.eventRegistrationOptions)
      .set({ confirmedSpots: option.spots })
      .where(eq(schema.eventRegistrationOptions.id, optionId));
    await page.clock.fastForward(301_000);
    await page.goBack();
    await expect(card.getByText('Full', { exact: true })).toBeVisible();
  });

  test('shows full capacity without member counts and still allows applications', async ({
    database,
    page,
    registerDatabaseCleanup,
    seeded,
    tenant,
  }) => {
    const title = 'Apply at capacity';
    const { eventId, optionId } = await seedFreeAddonRegistrationEvent({
      database,
      registerDatabaseCleanup,
      sourceEventId: seeded.scenario.events.freeOpen.eventId,
      sourceOptionId: seeded.scenario.events.freeOpen.optionId,
      tenantId: tenant.id,
      window: futureServerEventWindow({ startInDays: 1 }),
    });
    await database
      .update(schema.eventInstances)
      .set({ title })
      .where(eq(schema.eventInstances.id, eventId));
    await database
      .update(schema.eventRegistrationOptions)
      .set({
        confirmedSpots: schema.eventRegistrationOptions.spots,
        registrationMode: 'application',
      })
      .where(eq(schema.eventRegistrationOptions.id, optionId));

    await openEventList(page);
    const card = eventCard(page, title);
    await expect(card.getByText('Full', { exact: true })).toBeVisible();
    await expect(card).not.toContainText(/\d+ of \d+/u);
    await expect(card).toContainText('Free');
    await card.click();
    await expect(
      page.getByRole('button', { name: 'Apply', exact: true }),
    ).toBeEnabled();
  });

  test('keeps the price visible when sign-up is closed', async ({
    database,
    page,
    registerDatabaseCleanup,
    seeded,
    tenant,
  }) => {
    const title = `Closed card ${getId().slice(0, 8)}`;
    const earliestNow = DateTime.fromJSDate(earliestServerOrWallNow());
    const { eventId } = await seedFreeAddonRegistrationEvent({
      database,
      registerDatabaseCleanup,
      sourceEventId: seeded.scenario.events.freeOpen.eventId,
      sourceOptionId: seeded.scenario.events.freeOpen.optionId,
      tenantId: tenant.id,
      window: {
        ...futureServerEventWindow({ startInDays: 1 }),
        closeRegistrationTime: earliestNow.minus({ days: 1 }).toJSDate(),
        openRegistrationTime: earliestNow.minus({ days: 2 }).toJSDate(),
      },
    });
    await database
      .update(schema.eventInstances)
      .set({ title })
      .where(eq(schema.eventInstances.id, eventId));

    await openEventList(page);
    const card = eventCard(page, title);
    await expect(card).toContainText('Sign-up closed');
    await expect(card).toContainText('Free');
  });

  test('shows when sign-up opens on its card', async ({
    database,
    page,
    registerDatabaseCleanup,
    seeded,
    tenant,
  }) => {
    const title = `Opening card ${getId().slice(0, 8)}`;
    const window = futureServerEventWindow({
      closeRegistrationInDays: 1,
      startInDays: 1,
    });
    const opening = new Date((serverNowUnixSeconds() + 7200) * 1000);
    const { eventId } = await seedFreeAddonRegistrationEvent({
      database,
      registerDatabaseCleanup,
      sourceEventId: seeded.scenario.events.freeOpen.eventId,
      sourceOptionId: seeded.scenario.events.freeOpen.optionId,
      tenantId: tenant.id,
      window: { ...window, openRegistrationTime: opening },
    });
    await database
      .update(schema.eventInstances)
      .set({ title })
      .where(eq(schema.eventInstances.id, eventId));

    await openEventList(page);
    const card = eventCard(page, title);
    await expect(card).toContainText('Opens in 2 hours');
    await expect(card.locator('time')).toHaveAttribute(
      'title',
      /Europe\/Berlin$/u,
    );
    await expect(card.locator('time')).toHaveAttribute(
      'datetime',
      opening.toISOString(),
    );
  });

  for (const schedule of ['upcoming', 'gap', 'overlap']) {
    test(`changes the scheduled card state without reloading: ${schedule}`, async ({
      database,
      page,
      registerDatabaseCleanup,
      seeded,
      tenant,
    }) => {
      const title = `Timed card ${getId().slice(0, 8)}`;
      const now = serverNowUnixSeconds() * 1000;
      const at = (seconds: number) => new Date(now + seconds * 1000);
      const { eventId } = await seedFreeAddonRegistrationEvent({
        database,
        registerDatabaseCleanup,
        sourceEventId: seeded.scenario.events.freeOpen.eventId,
        sourceOptionId: seeded.scenario.events.freeOpen.optionId,
        tenantId: tenant.id,
        window: {
          ...futureServerEventWindow({ startInDays: 1 }),
          closeRegistrationTime: at(schedule === 'gap' ? -60 : 210),
          openRegistrationTime: at(schedule === 'upcoming' ? 160 : -180),
        },
      });
      await database
        .update(schema.eventInstances)
        .set({ title })
        .where(eq(schema.eventInstances.id, eventId));
      const secondOptionId = getId();
      registerDatabaseCleanup(async (cleanupDatabase) => {
        await cleanupDatabase
          .delete(schema.eventRegistrationOptions)
          .where(eq(schema.eventRegistrationOptions.id, secondOptionId));
      });
      const secondCapacity = schedule === 'overlap' ? 20 : 10;
      await database.insert(schema.eventRegistrationOptions).values({
        closeRegistrationTime: at(270),
        confirmedSpots: secondCapacity,
        eventId,
        id: secondOptionId,
        isPaid: false,
        openRegistrationTime: at(schedule === 'overlap' ? 60 : 240),
        organizingRegistration: false,
        price: 0,
        registrationMode: 'fcfs',
        spots: secondCapacity,
        title: 'Second window',
      });

      const response = await page.goto('/events');
      const opening = at(160).toISOString();
      const card = eventCard(page, title);
      const serverHtml = await response?.text();
      if (schedule === 'overlap') {
        await expect(card).toContainText('Many free spots');
        await page.clock.fastForward(65_000);
        await expect(card).toContainText('Some spots left');
        await page.clock.fastForward(150_000);
        await expect(card.getByText('Full', { exact: true })).toBeVisible();
        return;
      }
      if (schedule === 'gap') {
        await expect(card).toContainText('Opens in 4 minutes');
        await expect(card.locator('time')).toHaveAttribute(
          'datetime',
          at(240).toISOString(),
        );
        await page.clock.fastForward(245_000);
        await expect(card.getByText('Full', { exact: true })).toBeVisible();
        return;
      }
      expect(serverHtml).toContain(`datetime="${opening}"`);
      await expect(card.locator('time')).toHaveAttribute('datetime', opening);
      await expect(card).toContainText('Opens in 3 minutes');
      await page.clock.fastForward(45_000);
      await expect(card).toContainText('Opens in 2 minutes');
      await page.clock.fastForward(60_000);
      await expect(card).toContainText('Opens in 1 minute');
      await page.clock.fastForward(60_000);
      await expect(card).toContainText('Many free spots');
      await page.clock.fastForward(60_000);
      await expect(card).toContainText('Opens in 1 minute');
      await page.clock.fastForward(20_000);
      await expect(card.getByText('Full', { exact: true })).toBeVisible();
      await page.clock.fastForward(30_000);
      await expect(card).toContainText('Sign-up closed');
      await expect(card).toContainText('Free');
    });
  }

  for (const { confirmedSpots, label } of [
    { confirmedSpots: 4, label: 'Many free spots' },
    { confirmedSpots: 12, label: 'Some spots left' },
    { confirmedSpots: 17, label: 'Few spots left' },
  ]) {
    test(`shows only "${label}" to members instead of exact spot counts`, async ({
      database,
      page,
      registerDatabaseCleanup,
      seeded,
      tenant,
    }) => {
      const title = `Fill card ${getId().slice(0, 8)}`;
      const { eventId, optionId } = await seedFreeAddonRegistrationEvent({
        database,
        registerDatabaseCleanup,
        sourceEventId: seeded.scenario.events.freeOpen.eventId,
        sourceOptionId: seeded.scenario.events.freeOpen.optionId,
        tenantId: tenant.id,
        window: futureServerEventWindow({ startInDays: 1 }),
      });
      await database
        .update(schema.eventInstances)
        .set({ title })
        .where(eq(schema.eventInstances.id, eventId));
      // The seeded clone offers 20 spots, so these ratios fall in the buckets.
      await database
        .update(schema.eventRegistrationOptions)
        .set({ confirmedSpots })
        .where(eq(schema.eventRegistrationOptions.id, optionId));

      await openEventList(page);
      const card = eventCard(page, title);
      await expect(card).toContainText(label);
      await expect(card).not.toContainText(/\d+\s+of\s+\d+\s+spots/iu);
      await expect(card).not.toContainText(/\d+\s+spots?\s+left/iu);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ contrast: 'more' });
      await card.click();
      await expect(card).toHaveAttribute('aria-current', 'page');
      await expect(card.getByText(label, { exact: true })).toHaveCSS(
        'color',
        await card.evaluate((element) => getComputedStyle(element).color),
      );
    });
  }

  test('shows the price of a paid event on its card', async ({
    database,
    page,
    seeded,
  }) => {
    const participantOptions =
      await database.query.eventRegistrationOptions.findMany({
        where: {
          eventId: seeded.scenario.events.paidOpen.eventId,
          organizingRegistration: false,
        },
      });
    const paidOption = participantOptions.find(
      (option) => option.id === seeded.scenario.events.paidOpen.optionId,
    );
    if (!paidOption?.isPaid || paidOption.price <= 0) {
      throw new Error('Expected the seeded paid event and option');
    }
    const prices = participantOptions.map((option) => option.price);
    const lowestPrice = Math.min(...prices);
    const whole = Math.floor(lowestPrice / 100);
    const cents = String(lowestPrice % 100).padStart(2, '0');
    const amount = new RegExp(String.raw`\b${whole}[.,]${cents}\b`);

    await openEventList(page);
    const card = page.locator(
      `app-event-list nav a[href="/events/${seeded.scenario.events.paidOpen.eventId}"]`,
    );
    await expect(card).toContainText(amount);
    if (Math.max(...prices) > lowestPrice) {
      await expect(card).toContainText('From');
    }
    await expect(card).not.toContainText('Free');
  });
});

test.describe('Event list card sign-up details for organizers', () => {
  test.use({ storageState: organizerStateFile });

  test('shows the exact spot count to a viewer who may organize the event', async ({
    database,
    page,
    registerDatabaseCleanup,
    seeded,
    tenant,
  }) => {
    const title = `Organizer card ${getId().slice(0, 8)}`;
    const window = futureServerEventWindow({ startInDays: 1 });
    const { eventId, optionId } = await seedFreeAddonRegistrationEvent({
      database,
      registerDatabaseCleanup,
      sourceEventId: seeded.scenario.events.freeOpen.eventId,
      sourceOptionId: seeded.scenario.events.freeOpen.optionId,
      tenantId: tenant.id,
      window,
    });
    await database
      .update(schema.eventInstances)
      .set({ title })
      .where(eq(schema.eventInstances.id, eventId));
    await database
      .update(schema.eventRegistrationOptions)
      .set({ confirmedSpots: 8 })
      .where(eq(schema.eventRegistrationOptions.id, optionId));
    // Copy the seeded organizer option, which accepts the organizer
    // account's default organizer role, so the server sends exact spots.
    const sourceOrganizerOption =
      await database.query.eventRegistrationOptions.findFirst({
        where: {
          eventId: seeded.scenario.events.freeOpen.eventId,
          organizingRegistration: true,
        },
      });
    if (!sourceOrganizerOption) {
      throw new Error('Expected the seeded organizer registration option');
    }
    const organizerOptionId = getId();
    await database.insert(schema.eventRegistrationOptions).values({
      ...sourceOrganizerOption,
      checkedInSpots: 0,
      closeRegistrationTime: window.closeRegistrationTime,
      confirmedSpots: 1,
      eventId,
      id: organizerOptionId,
      openRegistrationTime: window.openRegistrationTime,
      reservedSpots: 0,
      spots: 3,
      waitlistSpots: 0,
    });
    // Cleanups run in reverse, so this option goes before its event.
    registerDatabaseCleanup(async (cleanupDatabase) => {
      await cleanupDatabase
        .delete(schema.eventRegistrationOptions)
        .where(eq(schema.eventRegistrationOptions.id, organizerOptionId));
    });

    await openEventList(page);
    const card = eventCard(page, title);
    await expect(card).toContainText('12 of 20 spots left');
    await expect(card).toContainText('1 of 3 organizers');
    await expect(card).not.toContainText(
      /Many free spots|Some spots left|Few spots left/u,
    );
    await database
      .update(schema.eventRegistrationOptions)
      .set({ confirmedSpots: 20, registrationMode: 'application' })
      .where(eq(schema.eventRegistrationOptions.id, optionId));
    await page.reload();
    await expect(
      card.getByText('0 of 20 spots left', { exact: true }),
    ).toBeVisible();
    await expect(card).toContainText('1 of 3 organizers');
  });
});
