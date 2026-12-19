import { eq, inArray } from 'drizzle-orm';

import { getId } from '../../../helpers/get-id';
import * as schema from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/parallel-test';
import { closeApplicationContext } from '../../support/utils/application-page-cleanup';
import { selectLocalTestTenant } from '../../support/utils/local-tenant-cookie';
import { futureServerEventWindow } from '../../support/utils/server-test-clock';

test.use({ storageState: { cookies: [], origins: [] } });

test('link previews describe only events that visitors can find without signing in', async ({
  baseURL,
  browser,
  database,
  registerDatabaseCleanup,
  roles,
  seeded,
  tenant,
}) => {
  if (!baseURL) throw new Error('Expected the application address');
  const sourceEvent = await database.query.eventInstances.findFirst({
    where: { id: seeded.scenario.events.freeOpen.eventId, tenantId: tenant.id },
  });
  const memberRole = roles.find((role) => role.defaultUserRole);
  const restrictedRole = roles.find(
    (role) => role.defaultOrganizerRole && !role.defaultUserRole,
  );
  if (!sourceEvent || !memberRole || !restrictedRole)
    throw new Error('Expected a seeded event, member role and organizer role');

  const sectionDescription = 'Events of our section';
  const logoPath = `/tenant-assets/${tenant.id}/logo/section.png`;
  await database
    .update(schema.tenants)
    .set({ logoUrl: logoPath, seoDescription: sectionDescription })
    .where(eq(schema.tenants.id, tenant.id));

  const window = futureServerEventWindow();
  const event = (title: string, roleIds: null | string[]) => ({
    id: getId(),
    roleIds,
    status: 'APPROVED' as 'APPROVED' | 'DRAFT',
    title,
  });
  const listed = event('Lakeside "picnic" & swim', [memberRole.id]);
  const draft = {
    ...event('Unpublished harbour tour', [memberRole.id]),
    status: 'DRAFT' as const,
  };
  const restricted = event('Organizer harbour briefing', [restrictedRole.id]);
  const linkOnly = event('Link-only harbour notice', null);
  const events = [listed, draft, restricted, linkOnly];
  const eventIds = events.map(({ id }) => id);
  const text = 'Bring swimwear and a towel.';
  const address = 'Private Court 17';

  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(schema.eventRegistrationOptions)
      .where(inArray(schema.eventRegistrationOptions.eventId, eventIds));
    await cleanupDatabase
      .delete(schema.eventInstances)
      .where(inArray(schema.eventInstances.id, eventIds));
  });
  await database.insert(schema.eventInstances).values(
    events.map(({ id, status, title }) => ({
      creatorId: sourceEvent.creatorId,
      description: `<p>${text}</p>`,
      end: window.end,
      icon: sourceEvent.icon,
      id,
      location: {
        address,
        coordinates: { lat: 48, lng: 11 },
        name: 'Ticket holders entrance',
        type: 'coordinate' as const,
      },
      ...(status === 'APPROVED' && {
        reviewedAt: sourceEvent.reviewedAt,
        reviewedBy: sourceEvent.reviewedBy,
      }),
      start: window.start,
      status,
      templateId: sourceEvent.templateId,
      tenantId: tenant.id,
      title,
    })),
  );
  await database.insert(schema.eventRegistrationOptions).values(
    events.flatMap(({ id, roleIds }) =>
      roleIds
        ? [
            {
              closeRegistrationTime: window.closeRegistrationTime,
              eventId: id,
              id: getId(),
              isPaid: false,
              openRegistrationTime: window.openRegistrationTime,
              organizingRegistration: false,
              price: 0,
              registrationMode: 'fcfs' as const,
              roleIds,
              spots: 20,
              title: 'Attendee sign-up',
            },
          ]
        : [],
    ),
  );

  // Preview services load the page without a session and without JavaScript.
  const visitor = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
    storageState: { cookies: [], origins: [] },
  });
  try {
    await selectLocalTestTenant({
      baseUrl: baseURL,
      context: visitor,
      tenantDomain: tenant.domain,
    });
    const page = await visitor.newPage();
    const property = (name: string) =>
      page.locator(`head meta[property="${name}"]`);

    await page.goto(`/events/${listed.id}`);
    await expect(page).toHaveTitle(`${listed.title} | ${tenant.name}`);
    await expect(property('og:title')).toHaveAttribute('content', listed.title);
    await expect(property('og:description')).toHaveAttribute(
      'content',
      new RegExp(
        String.raw`^\d{2}\.\d{2}\.\d{4} · \d{2}:\d{2} – ${text}$`,
        'u',
      ),
    );
    await expect(property('og:url')).toHaveAttribute(
      'content',
      new URL(`/events/${listed.id}`, baseURL).toString(),
    );
    await expect(property('og:image')).toHaveAttribute(
      'content',
      new URL(logoPath, baseURL).toString(),
    );
    await expect(property('og:site_name')).toHaveAttribute(
      'content',
      tenant.name,
    );
    expect(await page.content()).not.toContain(address);

    for (const { hidden, title } of [
      { hidden: draft, title: 'Event not found' },
      { hidden: restricted, title: 'Event' },
      { hidden: linkOnly, title: 'Event' },
    ]) {
      await page.goto(`/events/${hidden.id}`);
      await expect(page).toHaveTitle(`${title} | ${tenant.name}`);
      await expect(page.locator('head meta[property^="og:"]')).toHaveCount(0);
      await expect(
        page.locator('head meta[name="description"]'),
      ).toHaveAttribute('content', sectionDescription);
      const head = await page.locator('head').innerHTML();
      expect(head).not.toContain(hidden.title);
      expect(head).not.toContain(text);
      expect(head).not.toContain(logoPath);
      expect(await page.content()).not.toContain(address);
    }
    await page.goto(`/events/${draft.id}`);
    expect(await page.content()).not.toContain(draft.title);
  } finally {
    await closeApplicationContext(visitor);
  }
});

test('shares the event link through the device menu or copies it', async ({
  context,
  page,
  seeded,
}) => {
  const { eventId } = seeded.scenario.events.freeOpen;
  const event = seeded.events.find(({ id }) => id === eventId);
  if (!event) throw new Error('Expected the seeded public event');
  const share = page.getByRole('button', { exact: true, name: 'Share' });

  await page.addInitScript(() => {
    Reflect.deleteProperty(Navigator.prototype, 'share');
  });
  await page.goto(`/events/${eventId}`);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
    origin: new URL(page.url()).origin,
  });
  await expect(page).toHaveTitle(new RegExp(`^${event.title} \\|`, 'u'));
  await share.click();
  await expect(page.getByText('Link copied', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    page.url(),
  );

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data: ShareData) => {
        document.documentElement.dataset['shared'] = JSON.stringify(data);
      },
    });
  });
  await share.click();
  await expect(page.locator('html')).toHaveAttribute(
    'data-shared',
    JSON.stringify({ title: event.title, url: page.url() }),
  );
});
