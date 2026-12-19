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
