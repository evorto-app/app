import { and, eq } from 'drizzle-orm';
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
      seeded,
      tenant,
    }) => {
      const eventId = seeded.scenario.events.freeOpen.eventId;
      const start = new Date(instant);
      await database
        .update(schema.eventInstances)
        .set({
          start,
          end: new Date(start.getTime() + 25 * 60_000),
        })
        .where(
          and(
            eq(schema.eventInstances.id, eventId),
            eq(schema.eventInstances.tenantId, tenant.id),
          ),
        );
      await page.goto(`/events/${eventId}`);
      await expect(
        page.getByText('Times shown in Europe/Berlin.'),
      ).toBeVisible();
      await expect(page.locator('header time').first()).toHaveText(expected);
    });
  });
}
