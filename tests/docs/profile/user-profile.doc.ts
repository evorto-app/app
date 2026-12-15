import { eq } from 'drizzle-orm';
import type { Locator } from '@playwright/test';

import { addConsumedFinanceReceiptUpload } from '../../../helpers/add-finance-receipt-upload';
import { getId } from '../../../helpers/get-id';
import {
  defaultStateFile,
  usersToAuthenticate,
} from '../../../helpers/user-data';
import * as schema from '../../../src/db/schema';
import { expect, test } from '../../support/fixtures/parallel-test';
import { takeScreenshot } from '../../support/reporters/documentation-reporter';
import { seedProfileEventCards } from '../../support/utils/profile-event-cards';

const fillControlledTextField = async (field: Locator, value: string) => {
  await expect(field).not.toHaveClass(/mat-input-server/);
  await field.fill(value);
  await field.blur();
  await expect(field).toHaveValue(value);
};

test.use({ storageState: defaultStateFile });

test('Manage your profile', async ({
  database,
  registerDatabaseCleanup,
  page,
  seedDate,
  seeded,
}, testInfo) => {
  const profileUser = usersToAuthenticate.find(
    (user) => user.stateFile === defaultStateFile,
  );
  if (!profileUser) {
    throw new Error('Expected dedicated profile user fixture');
  }
  const originalUser = await database.query.users.findFirst({
    where: { id: profileUser.id },
  });
  if (!originalUser) {
    throw new Error('Expected dedicated profile user to exist');
  }
  const documentedNotificationEmail = `profile-docs-${seedDate.getTime()}@evorto.app`;
  const documentedIban = 'DE89370400440532013000';
  // Ofcom reserves +44 7700 900000 to 900999 for fiction.
  const documentedPhoneNumber = '+447700900123';
  const documentedPaypalEmail = `profile-docs-paypal-${seedDate.getTime()}@evorto.app`;
  const profileReceiptId = getId();
  const profileReceiptFileName = `profile-docs-receipt-${seedDate.getTime()}.pdf`;
  const profileReceiptUploadId = getId();
  const profileEventId = seeded.scenario.events.freeOpen.eventId;
  const profileEvent = seeded.events.find(
    (event) => event.id === profileEventId,
  );
  if (!profileEvent) {
    throw new Error('Expected seeded free profile event');
  }
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(schema.financeReceiptUploads)
      .where(eq(schema.financeReceiptUploads.id, profileReceiptUploadId));
  });
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .delete(schema.financeReceipts)
      .where(eq(schema.financeReceipts.id, profileReceiptId));
  });
  registerDatabaseCleanup(async (cleanupDatabase) => {
    await cleanupDatabase
      .update(schema.users)
      .set({
        communicationEmail: originalUser.communicationEmail,
        firstName: originalUser.firstName,
        iban: originalUser.iban,
        lastName: originalUser.lastName,
        paypalEmail: originalUser.paypalEmail,
        phoneNumber: originalUser.phoneNumber,
        phoneNumberSharedAt: originalUser.phoneNumberSharedAt,
      })
      .where(eq(schema.users.id, profileUser.id));
  });
  {
    const profileEventCards = await seedProfileEventCards({
      database,
      registerDatabaseCleanup,
      seedDate,
      seeded,
      userId: profileUser.id,
    });
    await addConsumedFinanceReceiptUpload(database, {
      uploadId: profileReceiptUploadId,
      eventId: profileEventId,
      fileName: profileReceiptFileName,
      mimeType: 'application/pdf',
      sizeBytes: 2048,
      tenantId: seeded.tenant.id,
      uploadedByUserId: profileUser.id,
    });
    await database.insert(schema.financeReceipts).values({
      alcoholAmount: 0,
      attachmentFileName: profileReceiptFileName,
      attachmentUploadId: profileReceiptUploadId,
      currency: seeded.tenant.currency,
      depositAmount: 0,
      eventId: profileEventId,
      hasAlcohol: false,
      hasDeposit: false,
      id: profileReceiptId,
      purchaseCountry: 'DE',
      receiptDate: seedDate.toISOString().slice(0, 10),
      status: 'submitted',
      submittedByUserId: profileUser.id,
      taxAmount: 300,
      tenantId: seeded.tenant.id,
      totalAmount: 1875,
    });

    await page.goto('.');
    await testInfo.attach('markdown', {
      body: `

Your profile contains your personal information and a quick overview of your recent activity. You can view and edit it at any time.

## Open your profile

To access your profile, select **Profile** in the navigation bar at the bottom of the screen (or on the left side on larger screens).
`,
    });

    // Click on the Profile link in the navigation bar
    await page.getByRole('link', { name: 'Profile', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Account details' }),
    ).toBeVisible();
    const editProfileButton = page.getByRole('button', {
      name: 'Edit profile',
    });
    await expect(editProfileButton).toBeVisible();
    // SSR exposes the button before Angular attaches its live click listener.
    // Event replay removes `jsaction` once the hydrated action is interactive.
    await expect(editProfileButton).not.toHaveAttribute('jsaction', /click/);
    await expect(editProfileButton).toBeEnabled();

    await takeScreenshot(
      testInfo,
      page.locator('.navigation'),
      page,
      'Navigation bar with Profile link',
    );
    await takeScreenshot(
      testInfo,
      page.locator('app-user-profile'),
      page,
      'Profile contact details and available actions',
    );

    await testInfo.attach('markdown', {
      body: `
## Profile information

The profile page displays your personal information, including:

- Name
- Sign-in email address and email for updates
- Phone number, if you added one, and whether you share it for events
- IBAN or PayPal details used when finance teams reimburse receipts

IBAN and PayPal details are optional reimbursement details shared across your organizations.

From here you can open the edit dialog to update your profile details.

## Use a private transfer code

If another attendee sends you a transfer code, select **Use transfer code** under **Ticket transfers**. Paste the complete code, including its hyphens, and review the event, questions you need to answer, price, guests, add-ons, check-ins, and handed-out items before accepting it. The code is not included in the transfer page's web address.

Review the complete fixed ticket and add-on bundle before accepting it. The bundle includes guests, add-ons, and existing attendee and guest check-in and fulfillment history.
`,
    });

    const useTransferCode = page.getByRole('link', {
      exact: true,
      name: 'Use transfer code',
    });
    await expect(useTransferCode).toBeVisible();
    const ticketTransfers = page.locator('section').filter({
      has: useTransferCode,
    });
    await expect(
      ticketTransfers.getByRole('heading', { name: 'Ticket transfers' }),
    ).toBeVisible();
    await takeScreenshot(
      testInfo,
      ticketTransfers,
      page,
      'Private transfer code guidance and Use transfer code action',
    );

    await testInfo.attach('markdown', {
      body: `
## Edit your profile

Select **Edit profile** to open the profile dialog.
Messages beside each field explain what needs to be corrected, and **Save** becomes available after **First name**, **Last name**, and **Email for updates** are valid. IBAN and PayPal details are optional reimbursement details shared across your organizations. The profile summary updates immediately after saving.
`,
    });

    await editProfileButton.click();
    const editDialog = page.getByRole('dialog', { name: 'Edit profile' });
    await expect(editDialog).toBeVisible();
    const firstNameInput = editDialog.getByRole('textbox', {
      exact: true,
      name: 'First name',
    });
    const notificationEmailInput = editDialog.getByRole('textbox', {
      exact: true,
      name: 'Email for updates',
    });
    const ibanInput = editDialog.getByRole('textbox', {
      exact: true,
      name: 'IBAN (for reimbursements)',
    });
    const phoneNumberInput = editDialog.getByRole('textbox', {
      exact: true,
      name: 'Phone number (optional)',
    });
    const sharePhoneNumber = editDialog.getByRole('checkbox', {
      exact: true,
      name: 'Share my number for events',
    });
    const paypalEmailInput = editDialog.getByRole('textbox', {
      exact: true,
      name: 'PayPal email (for reimbursements)',
    });
    const saveButton = editDialog.getByRole('button', {
      exact: true,
      name: 'Save',
    });
    await expect(editDialog.locator('form')).not.toHaveAttribute(
      'jsaction',
      /submit/,
    );
    await expect(firstNameInput).toHaveValue(originalUser.firstName);
    await expect(notificationEmailInput).toHaveValue(
      originalUser.communicationEmail ?? originalUser.email,
    );
    await expect(ibanInput).toHaveValue(originalUser.iban ?? '');
    await expect(paypalEmailInput).toHaveValue(originalUser.paypalEmail ?? '');
    await expect(saveButton).toBeEnabled();
    await takeScreenshot(testInfo, editDialog, page, 'Edit profile dialog');

    await fillControlledTextField(firstNameInput, '');
    await expect(saveButton).toBeDisabled();
    await takeScreenshot(
      testInfo,
      editDialog,
      page,
      'Profile fields that need attention',
    );
    await fillControlledTextField(firstNameInput, originalUser.firstName);
    await expect(saveButton).toBeEnabled();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(editDialog).toHaveCount(0);

    await testInfo.attach('markdown', {
      body: `
## Change your email for updates

You can use a different address for updates than for signing in. Optional IBAN and PayPal fields tell finance teams where to send reimbursements. After saving, the profile summary displays the updated email for updates while the sign-in email remains unchanged.
`,
    });

    await editProfileButton.click();
    await expect(editDialog).toBeVisible();
    await expect(firstNameInput).toHaveValue(originalUser.firstName);
    await expect(notificationEmailInput).toHaveValue(
      originalUser.communicationEmail ?? originalUser.email,
    );
    await fillControlledTextField(
      notificationEmailInput,
      documentedNotificationEmail,
    );
    await fillControlledTextField(ibanInput, ` ${documentedIban} `);
    // Email inputs trim surrounding whitespace before Angular receives it.
    await paypalEmailInput.fill(` ${documentedPaypalEmail} `);
    await paypalEmailInput.blur();
    await expect(firstNameInput).toHaveValue(originalUser.firstName);
    await expect(notificationEmailInput).toHaveValue(
      documentedNotificationEmail,
    );
    await expect(ibanInput).toHaveValue(` ${documentedIban} `);
    await expect(paypalEmailInput).toHaveValue(documentedPaypalEmail);
    await expect(sharePhoneNumber).toBeDisabled();
    await fillControlledTextField(phoneNumberInput, '07700 900123');
    await expect(saveButton).toBeDisabled();
    await fillControlledTextField(phoneNumberInput, '+44 (0) 7700 900123');
    await expect(sharePhoneNumber).not.toBeChecked();
    await sharePhoneNumber.check();
    await expect(saveButton).toBeEnabled();
    await saveButton.click();
    await expect(editDialog).toHaveCount(0);
    await expect(
      page.getByText(documentedNotificationEmail, { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(originalUser.email, { exact: true }),
    ).toBeVisible();
    const updatedProfileUser = await database.query.users.findFirst({
      where: { id: profileUser.id },
    });
    if (!updatedProfileUser) {
      throw new Error('Expected generated profile docs user after update');
    }
    expect(updatedProfileUser.communicationEmail).toBe(
      documentedNotificationEmail,
    );
    expect(updatedProfileUser.iban).toBe(documentedIban);
    expect(updatedProfileUser.paypalEmail).toBe(documentedPaypalEmail);
    expect(updatedProfileUser.phoneNumber).toBe(documentedPhoneNumber);
    expect(updatedProfileUser.phoneNumberSharedAt).not.toBeNull();
    await expect(page.locator('app-user-profile')).toContainText(
      documentedPhoneNumber,
    );
    await takeScreenshot(
      testInfo,
      page.locator('app-user-profile'),
      page,
      'Saved email for updates',
    );

    await testInfo.attach('markdown', {
      body: `
## Share your phone number for events

A phone number is optional, and nobody else sees it unless you choose to share it. To share it:

1. Select **Edit profile**.
2. Enter your **Phone number** with its country code, for example starting with +49.
3. Select **Share my number for events**, then **Save**.

When you have a confirmed place at an event, its organizers and people who can organize all events then see your number. When you organize an event, confirmed attendees see it too. They can call you or write to you on WhatsApp.

Clear **Share my number for events** at any time to hide the number again. The choice applies to all your organizations.

## Profile pages

- **Overview** shows contact details and whether reimbursement details are ready, without displaying full bank details.
- **Events** links each ticket to its event and shows the sign-up choice, guests, add-ons, payment, and check-in details.
- From an event card, you can continue a payment or open the event to view its ticket, cancellation, transfer, or waitlist details.
- **Discounts** appears when your organization enables it. **Receipts** appears once you have submitted a receipt.
`,
    });

    await page
      .getByRole('navigation', { name: 'Profile sections' })
      .getByRole('link', { name: 'Events' })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Your events' }),
    ).toBeVisible();
    const documentedEventCard = page
      .locator('article')
      .filter({ hasText: profileEventCards.confirmed.addOnTitle });
    await expect(documentedEventCard).toBeVisible();
    await expect(documentedEventCard).toContainText('1 included, 2 added');
    await expect(
      documentedEventCard.getByText(profileEventCards.confirmed.eventTitle),
    ).toBeVisible();
    await expect(
      documentedEventCard.getByText('Confirmed', { exact: true }),
    ).toBeVisible();
    await expect(
      documentedEventCard.getByText('Includes 1 guest'),
    ).toBeVisible();
    await expect(
      documentedEventCard.getByText(
        `3 x ${profileEventCards.confirmed.addOnTitle}`,
      ),
    ).toBeVisible();
    await expect(
      documentedEventCard.getByText('No payment required'),
    ).toBeVisible();
    await expect(
      documentedEventCard.getByText('Available on the event page.'),
    ).toBeVisible();
    await expect(
      documentedEventCard.getByRole('link', { name: 'Open event page' }),
    ).toHaveAttribute('href', `/events/${profileEventCards.confirmed.eventId}`);
    await expect(
      documentedEventCard.getByRole('link', { name: 'Continue payment' }),
    ).toHaveCount(0);
    const pendingCheckoutCard = page
      .locator('article')
      .filter({ hasText: profileEventCards.pendingCheckout.title });
    await expect(pendingCheckoutCard).toBeVisible();
    await expect(
      pendingCheckoutCard.getByText('Waiting for confirmation', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      pendingCheckoutCard.getByText('Payment not finished', { exact: true }),
    ).toBeVisible();
    await expect(
      pendingCheckoutCard.getByText('Finish payment to confirm your place.'),
    ).toBeVisible();
    await expect(
      pendingCheckoutCard.getByText(
        'Finish payment here, or open the event page for your sign-up details.',
      ),
    ).toBeVisible();
    await expect(
      pendingCheckoutCard.getByRole('link', { name: 'Continue payment' }),
    ).toHaveAttribute('href', profileEventCards.pendingCheckout.checkoutUrl);
    await expect(
      pendingCheckoutCard.getByRole('link', { name: 'Open event page' }),
    ).toHaveAttribute(
      'href',
      `/events/${profileEventCards.pendingCheckout.eventId}`,
    );
    const waitlistCard = page
      .locator('article')
      .filter({ hasText: profileEventCards.waitlist.title });
    await expect(waitlistCard).toBeVisible();
    await expect(
      waitlistCard.getByText('On waitlist', { exact: true }),
    ).toBeVisible();
    await expect(waitlistCard.getByText('No payment required')).toBeVisible();
    await expect(
      waitlistCard.getByText(
        'Open the event page for waitlist details and whether you can leave it.',
      ),
    ).toBeVisible();
    await expect(
      waitlistCard.getByRole('link', { name: 'Open event page' }),
    ).toHaveAttribute('href', `/events/${profileEventCards.waitlist.eventId}`);
    await expect(
      waitlistCard.getByRole('link', { name: 'Continue payment' }),
    ).toHaveCount(0);
    const checkedInEventCard = page
      .locator('article')
      .filter({ hasText: profileEventCards.checkedIn.addOnTitle });
    await expect(checkedInEventCard).toBeVisible();
    await expect(
      checkedInEventCard.getByText(profileEventCards.checkedIn.eventTitle),
    ).toBeVisible();
    await expect(
      checkedInEventCard.getByText('Confirmed', { exact: true }),
    ).toBeVisible();
    await expect(checkedInEventCard.getByText('Checked in:')).toBeVisible();
    await expect(
      checkedInEventCard.getByText(
        `1 x ${profileEventCards.checkedIn.addOnTitle}`,
      ),
    ).toBeVisible();
    await expect(
      checkedInEventCard.getByText(
        'You are checked in. Open the event page for ticket details. You can no longer cancel, but you can still transfer the ticket and its existing check-ins.',
      ),
    ).toBeVisible();
    await expect(checkedInEventCard).not.toContainText(
      'transfer is no longer available after check-in',
    );
    await expect(
      checkedInEventCard.getByText('Available on the event page.'),
    ).toHaveCount(0);
    await expect(
      checkedInEventCard.getByRole('link', { name: 'Open event page' }),
    ).toHaveAttribute('href', `/events/${profileEventCards.checkedIn.eventId}`);
    await expect(
      checkedInEventCard.getByRole('link', { name: 'Continue payment' }),
    ).toHaveCount(0);

    const confirmedRegistration =
      await database.query.eventRegistrations.findFirst({
        where: {
          id: profileEventCards.confirmed.registrationId,
          status: 'CONFIRMED',
          userId: profileUser.id,
        },
      });
    expect(confirmedRegistration).toEqual(
      expect.objectContaining({
        eventId: profileEventCards.confirmed.eventId,
        guestCount: 1,
      }),
    );
    const confirmedAddonPurchase =
      await database.query.eventRegistrationAddonPurchases.findFirst({
        where: {
          id: profileEventCards.confirmed.addOnPurchaseId,
          registrationId: profileEventCards.confirmed.registrationId,
        },
      });
    expect(confirmedAddonPurchase).toEqual(
      expect.objectContaining({
        addonId: profileEventCards.confirmed.addonId,
        quantity: 3,
      }),
    );

    const pendingCheckoutTransaction =
      await database.query.transactions.findFirst({
        where: {
          eventRegistrationId: profileEventCards.pendingCheckout.registrationId,
          id: profileEventCards.pendingCheckout.transactionId,
          status: 'pending',
        },
      });
    expect(pendingCheckoutTransaction).toEqual(
      expect.objectContaining({
        stripeCheckoutUrl: profileEventCards.pendingCheckout.checkoutUrl,
        type: 'registration',
      }),
    );
    const pendingCheckoutRegistration =
      await database.query.eventRegistrations.findFirst({
        where: {
          id: profileEventCards.pendingCheckout.registrationId,
          status: 'PENDING',
          userId: profileUser.id,
        },
      });
    expect(pendingCheckoutRegistration).toEqual(
      expect.objectContaining({
        eventId: profileEventCards.pendingCheckout.eventId,
        registrationOptionId: profileEventCards.pendingCheckout.optionId,
      }),
    );

    const waitlistRegistration =
      await database.query.eventRegistrations.findFirst({
        where: {
          id: profileEventCards.waitlist.registrationId,
          status: 'WAITLIST',
          userId: profileUser.id,
        },
      });
    expect(waitlistRegistration).toEqual(
      expect.objectContaining({
        eventId: profileEventCards.waitlist.eventId,
        registrationOptionId: profileEventCards.waitlist.optionId,
      }),
    );

    const checkedInRegistration =
      await database.query.eventRegistrations.findFirst({
        where: {
          id: profileEventCards.checkedIn.registrationId,
          status: 'CONFIRMED',
          userId: profileUser.id,
        },
      });
    expect(checkedInRegistration).toEqual(
      expect.objectContaining({
        checkInTime: seedDate,
        eventId: profileEventCards.checkedIn.eventId,
      }),
    );
    const checkedInAddonPurchase =
      await database.query.eventRegistrationAddonPurchases.findFirst({
        where: {
          id: profileEventCards.checkedIn.addOnPurchaseId,
          registrationId: profileEventCards.checkedIn.registrationId,
        },
      });
    expect(checkedInAddonPurchase).toEqual(
      expect.objectContaining({
        addonId: profileEventCards.checkedIn.addonId,
        quantity: 1,
      }),
    );
    await takeScreenshot(
      testInfo,
      page.locator('app-profile-events'),
      page,
      'Profile events page',
    );

    await page
      .getByRole('navigation', { name: 'Profile sections' })
      .getByRole('link', { name: 'Receipts' })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Your receipts' }),
    ).toBeVisible();
    const profileReceiptCard = page
      .locator('article')
      .filter({ hasText: profileReceiptFileName });
    await expect(profileReceiptCard).toBeVisible();
    await expect(profileReceiptCard.getByText('Submitted')).toBeVisible();
    await expect(
      profileReceiptCard.getByText(profileEvent.title),
    ).toBeVisible();
    await expect(profileReceiptCard.getByText('18,75 €')).toBeVisible();
    const profileReceipt = await database.query.financeReceipts.findFirst({
      where: {
        id: profileReceiptId,
        submittedByUserId: profileUser.id,
        tenantId: seeded.tenant.id,
      },
    });
    if (!profileReceipt) {
      throw new Error('Expected generated profile docs receipt after read');
    }
    expect(profileReceipt).toEqual(
      expect.objectContaining({
        attachmentFileName: profileReceiptFileName,
        status: 'submitted',
        totalAmount: 1875,
      }),
    );
    await takeScreenshot(
      testInfo,
      page.locator('app-profile-receipts'),
      page,
      'Profile receipts page',
    );
  }
});
