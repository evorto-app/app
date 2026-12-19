import { and, eq } from 'drizzle-orm';
import { adminStateFile } from '../../../helpers/user-data';
import * as schema from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/parallel-test';

for (const timezoneId of [
  'Europe/Berlin',
  'Europe/Paris',
  'America/New_York',
]) {
  test.describe(`Device timezone ${timezoneId}`, () => {
    test.use({ timezoneId });

    test('keeps section time and labels only a confirmed mismatch', async ({
      page,
      seeded,
    }) => {
      const response = await page.goto(
        `/events/${seeded.scenario.events.freeOpen.eventId}`,
      );
      const label = 'Times shown in Europe/Berlin.';
      const html = await response?.text();
      expect(html).toContain('<time');
      expect(html).not.toContain(label);
      await page
        .locator(
          'app-event-list router-outlet + ng-component:not([aria-busy="true"])',
        )
        .waitFor({ state: 'attached' });
      const schedule = page.locator('header time');
      await expect(schedule).toHaveCount(2);
      const start = await schedule.first().getAttribute('datetime');
      if (!start) throw new Error('Missing event start');
      const time = new Intl.DateTimeFormat('de-DE', {
        timeZone: 'Europe/Berlin',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(start));
      await expect(schedule.first()).toContainText(time);
      await expect(page.getByText(label, { exact: true })).toHaveCount(
        timezoneId === 'Europe/Berlin' ? 0 : 1,
      );
    });
  });
}

for (const [timezoneId, instant, expected] of [
  ['America/New_York', '2026-03-08T01:30:00Z', '08.03.2026 · 02:30'],
  ['America/Nuuk', '2026-03-28T22:30:00Z', '28.03.2026 · 23:30'],
  ['America/Nuuk', '2027-03-27T22:30:00Z', '27.03.2027 · 23:30'],
] as const) {
  test.describe(`Device DST gap in ${timezoneId} at ${instant}`, () => {
    test.use({ timezoneId });

    test('keeps the Berlin date after hydration', async ({
      database,
      page,
      registerDatabaseCleanup,
      seeded,
      tenant,
    }) => {
      const eventId = seeded.scenario.events.freeOpen.eventId;
      const event = schema.eventInstances;
      const scope = and(eq(event.id, eventId), eq(event.tenantId, tenant.id));
      const [dates] = await database
        .select({ start: event.start, end: event.end })
        .from(event)
        .where(scope);
      if (!dates) throw new Error('Missing seeded event');
      registerDatabaseCleanup(async (db) => {
        const restored = await db
          .update(event)
          .set(dates)
          .where(scope)
          .returning({ id: event.id });
        expect(restored).toHaveLength(1);
      });

      const start = new Date(instant);
      await database
        .update(event)
        .set({ start, end: new Date(start.getTime() + 25 * 60_000) })
        .where(scope);
      await page.goto(`/events/${eventId}`);
      await expect(
        page.getByText('Times shown in Europe/Berlin.'),
      ).toBeVisible();
      await expect(page.locator('header time').first()).toHaveText(expected);
    });
  });
}

for (const section of ['Australia/Brisbane', 'Europe/Berlin']) {
  for (const timezoneId of [section, 'America/New_York']) {
    test.describe(`Organizer in ${timezoneId} for ${section}`, () => {
      test.use({ storageState: adminStateFile, timezoneId });

      test('keeps the title, section time and actions usable at every width', async ({
        database,
        events,
        page,
        registerDatabaseCleanup,
        seeded,
        tenant,
      }) => {
        const event = events.find(
          ({ id }) => id === seeded.scenario.events.freeOpen.eventId,
        );
        if (!event) throw new Error('Missing seeded event');
        const scope = eq(schema.tenants.id, tenant.id);
        const [original] = await database
          .select({ timezone: schema.tenants.timezone })
          .from(schema.tenants)
          .where(scope);
        if (!original) throw new Error('Missing seeded tenant');
        if (original.timezone !== section) {
          registerDatabaseCleanup(async (db) => {
            const restored = await db
              .update(schema.tenants)
              .set(original)
              .where(scope)
              .returning({ id: schema.tenants.id });
            expect(restored).toHaveLength(1);
          });
          await database
            .update(schema.tenants)
            .set({ timezone: section })
            .where(scope);
        }

        await page.goto(`/events/${event.id}/organize`);
        const back = page.getByRole('link', { name: 'Back to event' });
        const header = page.locator('header').filter({ has: back });
        const title = header.getByRole('heading', { level: 1 });
        const actions = header.getByRole('button', {
          name: 'Open event actions',
        });
        const date = new Intl.DateTimeFormat('de-DE', {
          timeZone: section,
          dateStyle: 'short',
        }).format(event.start);
        const time = new Intl.DateTimeFormat('de-DE', {
          timeZone: section,
          timeStyle: 'short',
        }).format(event.start);
        const suffix = timezoneId === section ? '' : ` ${section}`;
        await expect(header.locator('time')).toHaveText(
          `${date} • ${time}${suffix}`,
        );
        await expect(title).toHaveText(event.title);
        await expect(actions).toBeVisible();
        await page.evaluate(() => document.fonts.ready);

        for (const width of [320, 390, 1440]) {
          await test.step(`${width}px`, async () => {
            await page.setViewportSize({ width, height: 900 });
            await expect(actions).toBeInViewport({ ratio: 1 });
            expect(
              await actions.evaluate(
                (button) => button.getBoundingClientRect().width,
              ),
            ).toBeGreaterThanOrEqual(40);
            const bounds = await title.evaluate((element) => {
              const rect = element.getBoundingClientRect();
              return {
                width: rect.width,
                bottom: rect.bottom,
                overflow:
                  document.documentElement.scrollWidth - window.innerWidth,
              };
            });
            expect(bounds.width).toBeGreaterThanOrEqual(160);
            expect(bounds.overflow).toBeLessThanOrEqual(0);
            const stampTop = await header
              .locator('time')
              .evaluate((element) => element.getBoundingClientRect().top);
            expect(stampTop >= bounds.bottom).toBe(width < 1440);

            await back.focus();
            await page.keyboard.press('Tab');
            await expect(actions).toBeFocused();
            await page.keyboard.press('Enter');
            const roster = page.getByRole('menuitem', {
              name: 'Download roster',
              exact: true,
            });
            await expect(roster).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(roster).toBeHidden();
            await expect(actions).toBeFocused();
          });
        }
      });
    });
  }
}
