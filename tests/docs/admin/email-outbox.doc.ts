import type { Page } from '@playwright/test';

import { gaStateFile } from '../../../helpers/user-data';
import { expect, test } from '../../support/fixtures/parallel-test';
import { takeScreenshot } from '../../support/reporters/documentation-reporter';
import {
  type EmailOutboxScenarioItem,
  seedEmailOutboxScenario,
} from '../../support/utils/email-outbox-scenario';

test.use({ storageState: gaStateFile });

// Parallel documentation runs can spend most of the default project timeout in
// tenant seeding before Playwright creates this page. Keep the release gate
// deterministic on slower local Docker runtimes.
test.setTimeout(120_000);

const outboxRow = (page: Page, item: EmailOutboxScenarioItem) =>
  page
    .getByRole('heading', { name: 'Delivery details' })
    .locator('..')
    .locator(':scope > div')
    .filter({
      has: page.getByRole('heading', { name: item.subject, exact: true }),
    })
    .filter({ hasText: item.tenantDomain });

test('Review email delivery across organizations @admin @globalAdmin', async ({
  database,
  page,
  registerDatabaseCleanup,
  tenant,
}, testInfo) => {
  const scenario = await seedEmailOutboxScenario({ database, tenant });
  registerDatabaseCleanup(scenario.cleanup);

  await page.goto('/global-admin');

  await testInfo.attach('markdown', {
    body: `
{% callout type="note" title="Who can use this page" %}
Only people who manage Evorto as a whole can use this page. The Section Admin role of one organization does not open it.
{% /callout %}


Open **Email outbox** from **Evorto administration** to review **Email delivery**. This page shows recent messages for every organization. For each message, it tells you whether Evorto is waiting to send it, is sending it, could not send it, sent it, could not confirm delivery, or withheld it because of the environment recipient policy. The page does not show message contents or offer a resend action.
`,
  });

  await expect(
    page.getByRole('heading', {
      level: 1,
      name: 'Evorto administration',
    }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Email outbox' }).click();
  await expect(page).toHaveURL(/\/global-admin\/email-outbox$/);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Email delivery' }),
  ).toBeVisible();

  await expect(
    page.getByText('Waiting to send', { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText('Sending', { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText('Could not send', { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText('Sent', { exact: true }).first()).toBeVisible();
  await expect(
    page.getByText('Delivery not confirmed', { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText('Not sent', { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page
      .getByText('Sent', { exact: true })
      .first()
      .locator('..')
      .locator('.headline-small'),
  ).toHaveText(/^[1-9]\d*$/);

  const unknownRow = outboxRow(page, scenario.unknown);
  const sendingRow = outboxRow(page, scenario.sending);
  const failedRow = outboxRow(page, scenario.failed);
  const sentRow = outboxRow(page, scenario.sent);
  await expect(unknownRow).toContainText('Delivery not confirmed');
  await expect(unknownRow).toContainText(
    'Evorto could not confirm whether this email was delivered, so it will not send it again.',
  );
  await expect(sendingRow).toContainText('Sending');
  await expect(sendingRow).toContainText(
    'Evorto is sending this message. If delivery cannot be confirmed, it will not be sent again.',
  );
  await expect(failedRow).toContainText('Could not send');
  await expect(failedRow).toContainText('This email could not be sent.');
  await expect(
    page.getByRole('heading', { name: 'Some emails need attention' }),
  ).toBeVisible();
  await expect(sentRow).toBeVisible();
  await expect(sentRow.getByText('Sent', { exact: true })).toBeVisible();
  await expect(sentRow).toContainText('Evorto sent this message.');

  await takeScreenshot(
    testInfo,
    page.locator('app-email-outbox'),
    page,
    'Messages needing attention first, with sent history below',
  );

  await testInfo.attach('markdown', {
    body: `
## Read the overview before the delivery details

The six totals at the top count messages that are **Waiting to send**, **Sending**, **Could not send**, **Sent**, **Delivery not confirmed**, or **Not sent**. They cover every organization, not only the one you currently have open. The notice highlights messages that need attention.

The **Delivery details** list shows up to 100 recent messages:

- Messages marked **Could not send** or **Delivery not confirmed**, and messages that have been sending longer than expected, appear first. Each priority group shows the most recently updated messages first.
- Successfully **Sent** messages are included as read-only history. This page cannot send them again.
- When there is nothing to review, the list says **No email delivery details to show.**

Each row identifies the organization, recipient, purpose, and relevant times. Check the organization before following up because this page covers all organizations.

## Understand delivery status

- **Waiting to send** means Evorto has not tried the message yet and will try automatically.
- **Sending** means Evorto is sending the message.
- **Could not send** means sending failed and Evorto will not try again automatically.
- **Sent** means Evorto sent the message.
- **Delivery not confirmed** means Evorto could not confirm delivery and will not send the message again, avoiding a duplicate.
- **Not sent** means the environment recipient policy withheld the message. In staging, only allowlisted recipients can receive email. This does not mean the address is invalid.

There is currently no search or resend action on this page. **Check again** shows the latest information but does not send anything.
`,
  });

  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(outboxRow(page, scenario.unknown)).toContainText(
    'Delivery not confirmed',
  );

  await testInfo.attach('markdown', {
    body: `
## If you cannot open Email delivery

A signed-in member who does not manage Evorto as a whole sees the forbidden page when opening **Email delivery** directly. Being an Admin for one organization does not open this page for all organizations.

For **Could not send**, verify the address with the organization and contact the recipient another way; Evorto will not try again automatically. For **Delivery not confirmed**, do not immediately send a duplicate because the first message may have arrived. For either status, include the organization, recipient, purpose, and time when asking Evorto support for help. For **Sending**, wait briefly and select **Check again** once. If it still has not changed, contact Evorto support with the same details.
`,
  });
});
