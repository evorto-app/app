import { Buffer } from 'node:buffer';

import { adminStateFile } from '../../../helpers/user-data';
import { expect, test } from '../../support/fixtures/parallel-test';
import { takeScreenshot } from '../../support/reporters/documentation-reporter';
import { closeApplicationContext } from '../../support/utils/application-page-cleanup';
import { selectLocalTestTenant } from '../../support/utils/local-tenant-cookie';

test.use({ storageState: adminStateFile });

const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

test('Manage organization settings @admin', async ({
  database,
  page,
  tenant,
}, testInfo) => {
  const tenantRecord = await database.query.tenants.findFirst({
    where: { id: tenant.id },
  });
  if (!tenantRecord) {
    throw new Error('Expected generated general-settings docs tenant');
  }
  expect(tenantRecord.domain).toBe(tenant.domain);
  const documentedStripeAccountId = tenantRecord.stripeAccountId;
  if (!documentedStripeAccountId) {
    throw new Error(
      'Expected generated settings docs tenant to have payments ready',
    );
  }
  const readPrivacyPolicies = () =>
    database.query.tenantPrivacyPolicyVersions.findMany({
      orderBy: { version: 'asc' },
      where: { tenantId: tenant.id },
    });
  const originalPrivacyPolicies = await readPrivacyPolicies();
  expect(originalPrivacyPolicies.length).toBeGreaterThan(0);
  const documentedEmailSenderName = 'North River Events';
  const documentedEmailSenderEmail = 'events@north-river.example.org';
  const documentedRegistrationLimit = 4;
  const documentedTransferDeadlineHours = 24;
  const documentedCancellationDeadlineHours = 96;
  const documentedSeoTitle = 'North River Community Events';
  const documentedSeoDescription =
    'Organization events, trips, and member activities.';
  const documentedBuyEsnCardUrl =
    'https://north-river.example.org/membership-card';
  const documentedLogoUrl =
    'https://north-river.example.org/images/organization-logo.png';
  const documentedFaviconUrl =
    'https://north-river.example.org/images/organization-tab-icon.png';

  await page.goto('.');
  await testInfo.attach('markdown', {
    body: `
{% callout type="note" title="Who can do this" %}
Sign in with **Change organization settings** for organization, sign-up, appearance, and legal pages. Separate **Manage payments** access is required to see whether paid sign-ups are ready and to manage currency, receipts, refunds, and discount cards.
{% /callout %}


Select **Admin Tools**. Settings are divided into five pages:

- **Organization settings** for the organization name, reply email address, default location, and time zone.
- **Sign-up rules** for how many current event sign-ups a member may hold, plus transfer and cancellation deadlines. Joining a waitlist does not count toward this limit. Evorto checks the limit when the member later tries to take an available place.
- **Appearance** for an optional external home page, theme, logo, tab icon, footer icon links, and the title and description shown in search results.
- **Legal pages** for the imprint and terms. Privacy policy changes remain on **New member setup** because members must accept a changed policy again.
- **Payments** for seeing whether paid sign-ups are ready and managing currency, refunds, receipt countries, and discount cards.

Each page has its own **Save** action. Saving one page does not change settings on another page.

Changes apply to the organization currently shown in Evorto. They do not change another organization's settings. Your organization name and website address cannot be edited here; contact Evorto support when those details need changing.
`,
  });

  await page.getByRole('link', { name: 'Admin Tools' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Admin settings' }),
  ).toBeVisible();
  for (const linkName of [
    'Organization settings',
    'Sign-up rules',
    'Appearance',
    'Legal pages',
    'Payments',
  ]) {
    await expect(page.getByRole('link', { name: linkName })).toBeVisible();
  }

  await test.step('Save organization settings', async () => {
    await page.getByRole('link', { name: 'Organization settings' }).click();
    await expect(page).toHaveURL(/\/admin\/settings$/u);
    const settings = page.locator('app-organization-settings');
    await expect(settings).not.toHaveAttribute('ngh', /.*/);
    await expect(
      settings.getByText('Organization name', { exact: true }),
    ).toBeVisible();
    await expect(
      settings.getByText('Website address', { exact: true }),
    ).toBeVisible();
    await expect(
      settings.getByText(tenantRecord.name, { exact: true }),
    ).toBeVisible();
    await expect(
      settings.getByText(tenantRecord.domain, { exact: true }),
    ).toBeVisible();
    await expect(
      settings.getByRole('textbox', { name: 'Organization name', exact: true }),
    ).toHaveCount(0);
    await expect(
      settings.getByRole('textbox', { name: 'Website address', exact: true }),
    ).toHaveCount(0);
    await expect(
      settings.getByRole('combobox', { name: 'Time zone' }),
    ).toContainText('Berlin time');
    await settings
      .getByPlaceholder('Example Section')
      .fill(` ${documentedEmailSenderName} `);
    await settings
      .getByPlaceholder('events@section.example.org')
      .fill(` ${documentedEmailSenderEmail} `);
    await takeScreenshot(
      testInfo,
      settings,
      page,
      'Organization name, reply email, location, and time zone',
    );
    await settings
      .getByRole('button', { name: 'Save organization settings' })
      .click();
    await expect(page.getByText('Organization settings updated')).toBeVisible();
    await expect(settings.getByPlaceholder('Example Section')).toHaveValue(
      documentedEmailSenderName,
    );
    await expect(
      settings.getByPlaceholder('events@section.example.org'),
    ).toHaveValue(documentedEmailSenderEmail);
    await expect(
      settings.getByRole('button', { name: 'Save organization settings' }),
    ).toBeEnabled();
  });

  await test.step('Save sign-up rules', async () => {
    await page.getByRole('link', { name: 'Sign-up rules' }).click();
    await expect(page).toHaveURL(/\/admin\/settings\/registration$/u);
    const settings = page.locator('app-registration-settings');
    await expect(
      settings.getByText(
        'Joining a waitlist does not count toward this limit.',
      ),
    ).toBeVisible();
    await settings
      .getByRole('spinbutton', { name: 'Active sign-up limit' })
      .fill(String(documentedRegistrationLimit));
    await settings
      .getByRole('spinbutton', {
        name: 'Transfer deadline before event (hours)',
      })
      .fill(String(documentedTransferDeadlineHours));
    await settings
      .getByRole('spinbutton', {
        name: 'Cancellation deadline before event (hours)',
      })
      .fill(String(documentedCancellationDeadlineHours));
    await takeScreenshot(
      testInfo,
      settings,
      page,
      'Active sign-up limit and transfer and cancellation deadlines',
    );
    await settings.getByRole('button', { name: 'Save sign-up rules' }).click();
    // Success follows the persisted settings readback, which can outlive 5s.
    await expect(page.getByText('Sign-up rules updated')).toBeVisible({
      timeout: 20_000,
    });
  });

  await test.step('Upload and save appearance', async () => {
    await page.getByRole('link', { name: 'Appearance' }).click();
    await expect(page).toHaveURL(/\/admin\/settings\/appearance$/u);
    const settings = page.locator('app-appearance-settings');
    await testInfo.attach('markdown', {
      body: `
## Upload or link your logo and tab icon

Choose **Upload logo** or **Upload tab icon** and select a supported file. Wait for the upload confirmation, then choose **Save appearance settings** to publish the change. Uploading a file alone does not change the saved logo or tab icon. You can also paste the complete web address of an image on another website into **Logo web address** or **Tab icon web address**, then save.

Logos accept PNG, JPEG, WebP, or GIF files up to 5 MB. Tab icons also accept ICO files. If the upload is rejected, choose a supported, non-empty file within the size limit and try again.
`,
    });
    const themeSelect = settings.getByRole('combobox', { name: 'Site theme' });
    await themeSelect.click();
    await expect(
      page.getByRole('option', { name: 'Default theme' }),
    ).toBeVisible();
    await expect(
      page.getByRole('option', { name: 'Classic Evorto theme' }),
    ).toBeVisible();
    await expect(page.getByRole('option', { name: 'ESN theme' })).toBeVisible();
    await page.keyboard.press('Escape');

    await testInfo.attach('markdown', {
      body: '\n### Home page\n\nChoose **No home page** to omit Home from navigation, or **External link** and enter a complete HTTP/HTTPS address. Save appearance settings to publish the Home link for visitors and members. It opens in a new tab. Evorto does not host home page content.\n',
    });
    await settings
      .getByRole('combobox', { name: 'Home page', exact: true })
      .click();
    await page
      .getByRole('option', { name: 'External link', exact: true })
      .click();
    await settings
      .getByRole('textbox', { name: 'Home page web address' })
      .fill('https://section.example.org/');
    await takeScreenshot(
      testInfo,
      settings.getByRole('combobox', { name: 'Home page', exact: true }),
      page,
      'Home page configured as an external link',
    );

    const logoUrlInput = settings.getByRole('textbox', {
      name: 'Logo web address',
    });
    await settings.getByLabel('Upload organization logo file').setInputFiles({
      buffer: onePixelPng,
      mimeType: 'image/png',
      name: 'organization-logo.png',
    });
    await expect(logoUrlInput).toHaveValue(
      new RegExp(`/tenant-assets/${tenant.id}/logo/.+\\.png`, 'u'),
      { timeout: 15_000 },
    );
    await expect(
      page.getByText('Logo uploaded. Save appearance settings to publish it.'),
    ).toBeVisible();
    const uploadedLogoUrl = await logoUrlInput.inputValue();
    const uploadedLogoResponse = await page.request.get(uploadedLogoUrl);
    expect(uploadedLogoResponse.status()).toBe(200);
    expect(uploadedLogoResponse.headers()['content-type']).toBe('image/png');
    expect(await uploadedLogoResponse.body()).toEqual(onePixelPng);

    const faviconUrlInput = settings.getByRole('textbox', {
      name: 'Tab icon web address',
    });
    await settings
      .getByLabel('Upload organization tab icon file')
      .setInputFiles({
        buffer: onePixelPng,
        mimeType: 'image/png',
        name: 'organization-tab-icon.png',
      });
    await expect(faviconUrlInput).toHaveValue(
      new RegExp(`/tenant-assets/${tenant.id}/favicon/.+\\.png`, 'u'),
      { timeout: 15_000 },
    );
    await expect(
      page.getByText(
        'Tab icon uploaded. Save appearance settings to publish it.',
      ),
    ).toBeVisible();
    const uploadedFaviconUrl = await faviconUrlInput.inputValue();
    const uploadedFaviconResponse = await page.request.get(uploadedFaviconUrl);
    expect(uploadedFaviconResponse.status()).toBe(200);
    expect(uploadedFaviconResponse.headers()['content-type']).toBe('image/png');
    expect(await uploadedFaviconResponse.body()).toEqual(onePixelPng);
    expect(
      await database.query.tenants.findFirst({
        columns: { faviconUrl: true, logoUrl: true },
        where: { id: tenant.id },
      }),
    ).toEqual({
      faviconUrl: tenantRecord.faviconUrl,
      logoUrl: tenantRecord.logoUrl,
    });
    await logoUrlInput.fill(documentedLogoUrl);
    await faviconUrlInput.fill(documentedFaviconUrl);
    await settings
      .getByPlaceholder('Organization name or public site title')
      .fill(documentedSeoTitle);
    await settings
      .getByPlaceholder('Short description for search results and previews')
      .fill(documentedSeoDescription);
    await settings
      .getByRole('button', { name: 'Add footer link', exact: true })
      .click();
    await settings
      .getByRole('textbox', { name: 'Label', exact: true })
      .fill('Website');
    await settings
      .getByRole('textbox', { name: 'Web or email address', exact: true })
      .fill('https://section.example.org/');
    await testInfo.attach('markdown', {
      body: '\n### Footer links\n\nChoose **Add footer link**, enter the label and a complete web address (or a `mailto:` address), and choose an icon. The label identifies the link to assistive technology and appears on hover. Save appearance settings to publish your links. Use **Remove** to omit a link. Imprint and privacy remain available in the footer; terms appear when configured.\n',
    });
    await takeScreenshot(
      testInfo,
      settings,
      page,
      'Appearance settings, including footer links',
    );
    await settings
      .getByRole('button', { name: 'Save appearance settings' })
      .click();
    await expect(page.getByText('Appearance settings updated')).toBeVisible();
  });

  await test.step('Review legal page ownership', async () => {
    await page.getByRole('link', { name: 'Legal pages' }).click();
    await expect(page).toHaveURL(/\/admin\/settings\/legal$/u);
    const settings = page.locator('app-legal-settings');
    await expect(
      settings.getByRole('link', { name: 'New member setup' }),
    ).toBeVisible();
    await expect(
      settings.getByRole('button', { name: 'Save legal pages' }),
    ).toBeEnabled();
    await expect(
      settings.getByRole('textbox', { name: 'Privacy policy web address' }),
    ).toHaveCount(0);
    await expect(
      settings.getByRole('textbox', { name: 'Privacy policy text' }),
    ).toHaveCount(0);
    await takeScreenshot(
      testInfo,
      settings,
      page,
      'Imprint and terms settings with a link to privacy setup',
    );
  });

  await test.step('Save payment settings', async () => {
    await page.getByRole('link', { name: 'Payments' }).click();
    await expect(page).toHaveURL(/\/admin\/settings\/payments$/u);
    const settings = page.locator('app-payment-provider-settings');
    await expect(settings.getByText('Paid sign-ups are ready.')).toBeVisible();
    await expect(settings.getByLabel('Stripe account ID')).toHaveCount(0);
    await expect(settings.getByPlaceholder('acct_...')).toHaveCount(0);
    await expect(
      settings.getByText(documentedStripeAccountId, { exact: true }),
    ).toHaveCount(0);
    const currencySelect = settings.getByRole('combobox', {
      name: 'Currency',
    });
    await expect(currencySelect).toBeVisible();
    await currencySelect.click();
    await expect(page.getByRole('option', { name: 'EUR' })).toBeVisible();
    await expect(page.getByRole('option', { name: 'CZK' })).toBeVisible();
    await expect(page.getByRole('option', { name: 'AUD' })).toBeVisible();
    await page.keyboard.press('Escape');

    const refundFeesToggle = settings
      .locator('mat-slide-toggle')
      .filter({ hasText: 'Refund fees on cancellation' })
      .getByRole('switch');
    if (await refundFeesToggle.isChecked()) {
      await refundFeesToggle.click();
    }
    const esnCardToggle = settings
      .locator('mat-slide-toggle')
      .filter({ hasText: 'ESNcard discounts' })
      .getByRole('switch');
    if (!(await esnCardToggle.isChecked())) {
      await esnCardToggle.click();
    }
    await settings
      .getByPlaceholder('https://esncard.org/')
      .fill(documentedBuyEsnCardUrl);
    await takeScreenshot(
      testInfo,
      settings,
      page,
      'Payment readiness, currency, refunds, receipts, and discounts',
    );
    await settings
      .getByRole('button', { name: 'Save payment settings' })
      .click();
    await expect(page.getByText('Payment settings updated')).toBeVisible();
  });

  await expect
    .poll(async () => {
      const persisted = await database.query.tenants.findFirst({
        where: { id: tenant.id },
      });
      return persisted
        ? {
            cancellationDeadlineHoursBeforeStart:
              persisted.cancellationDeadlineHoursBeforeStart,
            discountProviders: persisted.discountProviders,
            emailSenderEmail: persisted.emailSenderEmail,
            emailSenderName: persisted.emailSenderName,
            faviconUrl: persisted.faviconUrl,
            logoUrl: persisted.logoUrl,
            maxActiveRegistrationsPerUser:
              persisted.maxActiveRegistrationsPerUser,
            refundFeesOnCancellation: persisted.refundFeesOnCancellation,
            seoDescription: persisted.seoDescription,
            seoTitle: persisted.seoTitle,
            transferDeadlineHoursBeforeStart:
              persisted.transferDeadlineHoursBeforeStart,
          }
        : null;
    })
    .toEqual({
      cancellationDeadlineHoursBeforeStart: documentedCancellationDeadlineHours,
      discountProviders: {
        esnCard: {
          config: { buyEsnCardUrl: documentedBuyEsnCardUrl },
          status: 'enabled',
        },
      },
      emailSenderEmail: documentedEmailSenderEmail,
      emailSenderName: documentedEmailSenderName,
      faviconUrl: documentedFaviconUrl,
      logoUrl: documentedLogoUrl,
      maxActiveRegistrationsPerUser: documentedRegistrationLimit,
      refundFeesOnCancellation: false,
      seoDescription: documentedSeoDescription,
      seoTitle: documentedSeoTitle,
      transferDeadlineHoursBeforeStart: documentedTransferDeadlineHours,
    });

  await expect
    .poll(async () =>
      database.query.tenants.findFirst({
        columns: { domain: true, name: true, stripeAccountId: true },
        where: { id: tenant.id },
      }),
    )
    .toEqual({
      domain: tenantRecord.domain,
      name: tenantRecord.name,
      stripeAccountId: documentedStripeAccountId,
    });
  expect(await readPrivacyPolicies()).toEqual(originalPrivacyPolicies);

  await test.step('Read saved values after reopening each settings page', async () => {
    await page.getByRole('link', { name: 'Organization settings' }).click();
    await expect(page).toHaveURL(/\/admin\/settings$/u);
    await page.reload();
    const organizationSettings = page.locator('app-organization-settings');
    await expect(
      organizationSettings.getByText(tenantRecord.name, { exact: true }),
    ).toBeVisible();
    await expect(
      organizationSettings.getByText(tenantRecord.domain, { exact: true }),
    ).toBeVisible();
    await expect(
      organizationSettings.getByPlaceholder('Example Section'),
    ).toHaveValue(documentedEmailSenderName);
    await expect(
      organizationSettings.getByPlaceholder('events@section.example.org'),
    ).toHaveValue(documentedEmailSenderEmail);
    await expect(
      organizationSettings.getByRole('combobox', { name: 'Time zone' }),
    ).toContainText('Berlin time');

    await page.getByRole('link', { name: 'Sign-up rules' }).click();
    const registrationSettings = page.locator('app-registration-settings');
    await expect(
      registrationSettings.getByRole('spinbutton', {
        name: 'Active sign-up limit',
      }),
    ).toHaveValue(String(documentedRegistrationLimit));
    await expect(
      registrationSettings.getByRole('spinbutton', {
        name: 'Transfer deadline before event (hours)',
      }),
    ).toHaveValue(String(documentedTransferDeadlineHours));
    await expect(
      registrationSettings.getByRole('spinbutton', {
        name: 'Cancellation deadline before event (hours)',
      }),
    ).toHaveValue(String(documentedCancellationDeadlineHours));

    await page.getByRole('link', { name: 'Payments' }).click();
    const paymentSettings = page.locator('app-payment-provider-settings');
    await expect(paymentSettings.getByLabel('Stripe account ID')).toHaveCount(
      0,
    );
    await expect(paymentSettings.getByPlaceholder('acct_...')).toHaveCount(0);
    await expect(
      paymentSettings.getByText(documentedStripeAccountId, { exact: true }),
    ).toHaveCount(0);
    await expect(
      paymentSettings.getByText('Paid sign-ups are ready.', { exact: true }),
    ).toBeVisible();
    await expect(
      paymentSettings
        .locator('mat-slide-toggle')
        .filter({ hasText: 'Refund fees on cancellation' })
        .getByRole('switch'),
    ).not.toBeChecked();
    await expect(
      paymentSettings
        .locator('mat-slide-toggle')
        .filter({ hasText: 'ESNcard discounts' })
        .getByRole('switch'),
    ).toBeChecked();
    await expect(
      paymentSettings.getByPlaceholder('https://esncard.org/'),
    ).toHaveValue(documentedBuyEsnCardUrl);

    await page.getByRole('link', { name: 'Appearance' }).click();
    const appearanceSettings = page.locator('app-appearance-settings');
    await expect(
      appearanceSettings.getByRole('textbox', { name: 'Logo web address' }),
    ).toHaveValue(documentedLogoUrl);
    await expect(
      appearanceSettings.getByRole('textbox', { name: 'Tab icon web address' }),
    ).toHaveValue(documentedFaviconUrl);
    await expect(
      appearanceSettings.getByPlaceholder(
        'Organization name or public site title',
      ),
    ).toHaveValue(documentedSeoTitle);
    await expect(
      appearanceSettings.getByPlaceholder(
        'Short description for search results and previews',
      ),
    ).toHaveValue(documentedSeoDescription);

    await page.getByRole('link', { name: 'Legal pages' }).click();
    const legalSettings = page.locator('app-legal-settings');
    await expect(
      legalSettings.getByRole('link', { name: 'New member setup' }),
    ).toBeVisible();
    await expect(
      legalSettings.getByRole('button', { name: 'Save legal pages' }),
    ).toBeEnabled();
    for (const field of [
      {
        label: 'Imprint / legal notice web address',
        value: tenantRecord.legalNoticeUrl,
      },
      {
        label: 'Imprint / legal notice text published by Evorto',
        value: tenantRecord.legalNoticeText,
      },
      { label: 'Terms web address', value: tenantRecord.termsUrl },
      {
        label: 'Terms text published by Evorto',
        value: tenantRecord.termsText,
      },
    ]) {
      await expect(
        legalSettings.getByRole('textbox', { name: field.label, exact: true }),
      ).toHaveValue(field.value ?? '');
    }
    await expect(
      legalSettings.getByRole('textbox', {
        name: 'Privacy policy web address',
      }),
    ).toHaveCount(0);
    await expect(
      legalSettings.getByRole('textbox', { name: 'Privacy policy text' }),
    ).toHaveCount(0);
  });

  await testInfo.attach('markdown', {
    body: `
## After saving

Each page confirms when its settings have been saved and the current settings have been loaded. If **Save** is unavailable, correct the highlighted fields or wait for the current save to finish. If Evorto cannot confirm whether a save completed, check the saved settings before making another change. If the settings were saved but the current values could not be loaded, Evorto says so and keeps your entries. **Load saved settings** replaces those retained entries with the saved values. If you still cannot check the saved settings, contact Evorto support and include the settings page and exact message shown. Evorto does not replace your choice with another value.

After you save a new time zone or currency, Evorto returns you to the updated page. Currency remains unavailable after templates, events, receipts, or payments exist. If paid sign-ups are not ready, contact Evorto support before adding prices.

Tax rates remain on the separate **Tax rates** page.
`,
  });
});

test('Publish legal pages @admin', async ({
  browser,
  database,
  page,
  registerDatabaseCleanup,
  tenant,
}, testInfo) => {
  const legalNoticeText = `Imprint for ${tenant.name}: contact the organization board for legal notices.`;
  const privacyPolicyText = `Privacy policy for ${tenant.name}: event sign-up details are used to run this organization's events.`;
  const termsText = `Terms for ${tenant.name}: follow the event rules shown before signing up.`;

  await page.goto('/admin/settings/legal');
  const legalSettings = page.locator('app-legal-settings');
  await expect(legalSettings).not.toHaveAttribute('ngh', /.*/);

  await testInfo.attach('markdown', {
    body: `

Use **Admin Tools** → **Legal pages** for the imprint and terms. Enter approved text when Evorto should publish the page, or provide the full web address of a page on another website. When both are present, your public pages link to the page on the other website.

The privacy policy stays on **New member setup** with required member questions. Members must accept a changed privacy policy before continuing.
`,
  });

  await legalSettings
    .getByRole('textbox', { name: 'Imprint / legal notice web address' })
    .fill('');
  await legalSettings
    .getByRole('textbox', {
      name: 'Imprint / legal notice text published by Evorto',
    })
    .fill(legalNoticeText);
  await legalSettings
    .getByRole('textbox', { name: 'Terms web address' })
    .fill('');
  await legalSettings
    .getByRole('textbox', { name: 'Terms text published by Evorto' })
    .fill(termsText);
  await takeScreenshot(
    testInfo,
    legalSettings,
    page,
    'Imprint and terms ready to publish',
  );
  await legalSettings.getByRole('button', { name: 'Save legal pages' }).click();
  await expect(page.getByText('Legal settings updated')).toBeVisible();

  await legalSettings.getByRole('link', { name: 'New member setup' }).click();
  await expect(page).toHaveURL(/\/admin\/onboarding$/u);
  const onboardingSettings = page.locator('app-onboarding-settings');
  await onboardingSettings
    .getByRole('textbox', { name: 'Privacy policy web address' })
    .fill('');
  await onboardingSettings
    .getByRole('textbox', { name: 'Privacy policy text' })
    .fill(privacyPolicyText);
  await expect(
    onboardingSettings.getByText(
      /every member, including you, must\s+accept it before continuing/u,
    ),
  ).toBeVisible();
  await takeScreenshot(
    testInfo,
    onboardingSettings,
    page,
    'Hosted privacy policy ready to publish',
  );
  await onboardingSettings
    .getByRole('button', { name: 'Publish changes' })
    .click();
  await expect(page).toHaveURL(
    /\/create-account\?redirectUrl=%2Fadmin%2Fonboarding$/,
  );

  await expect
    .poll(async () => {
      const persistedTenant = await database.query.tenants.findFirst({
        columns: {
          legalNoticeText: true,
          legalNoticeUrl: true,
          termsText: true,
          termsUrl: true,
        },
        where: { id: tenant.id },
        with: {
          privacyPolicyVersions: {
            columns: {
              privacyPolicyText: true,
              privacyPolicyUrl: true,
            },
            limit: 1,
            orderBy: { version: 'desc' },
          },
        },
      });
      const currentPrivacyPolicy = persistedTenant?.privacyPolicyVersions[0];
      return persistedTenant && currentPrivacyPolicy
        ? {
            legalNoticeText: persistedTenant.legalNoticeText,
            legalNoticeUrl: persistedTenant.legalNoticeUrl,
            privacyPolicyText: currentPrivacyPolicy.privacyPolicyText,
            privacyPolicyUrl: currentPrivacyPolicy.privacyPolicyUrl,
            termsText: persistedTenant.termsText,
            termsUrl: persistedTenant.termsUrl,
          }
        : null;
    })
    .toEqual({
      legalNoticeText,
      legalNoticeUrl: null,
      privacyPolicyText,
      privacyPolicyUrl: null,
      termsText,
      termsUrl: null,
    });

  const tenantUrl = new URL(page.url());
  const publicContext = await browser.newContext({
    storageState: { cookies: [], origins: [] },
  });
  registerDatabaseCleanup(async () => closeApplicationContext(publicContext));
  await selectLocalTestTenant({
    baseUrl: tenantUrl.origin,
    context: publicContext,
    tenantDomain: tenant.domain,
  });
  const publicPage = await publicContext.newPage();
  await publicPage.goto(`${tenantUrl.origin}/events`);
  await expect(
    publicPage.getByRole('link', { name: 'Sign in', exact: true }),
  ).toBeVisible();
  const publicFooter = publicPage.getByRole('contentinfo');

  await expect(
    publicFooter.getByRole('link', { name: 'Imprint', exact: true }),
  ).toBeVisible();
  await publicFooter
    .getByRole('link', { name: 'Imprint', exact: true })
    .click();
  await expect(
    publicPage.getByRole('heading', { level: 1, name: 'Imprint' }),
  ).toBeVisible();
  await expect(
    publicPage.getByText(legalNoticeText, { exact: true }),
  ).toBeVisible();

  await expect(
    publicPage.getByRole('link', { name: 'Back to events' }),
  ).not.toHaveAttribute('jsaction', /click/);
  await publicPage.getByRole('link', { name: 'Back to events' }).click();
  await expect(publicPage).toHaveURL(/\/events$/u);
  await expect(
    publicPage.getByRole('heading', { level: 1, name: 'Events', exact: true }),
  ).toBeVisible();
  await publicFooter
    .getByRole('link', { name: 'Privacy', exact: true })
    .click();
  await expect(publicPage).toHaveURL(/\/legal\/privacy$/u);
  await expect(
    publicPage.getByRole('heading', { level: 1, name: 'Privacy policy' }),
  ).toBeVisible();
  await expect(
    publicPage.getByText(privacyPolicyText, { exact: true }),
  ).toBeVisible();

  await expect(
    publicPage.getByRole('link', { name: 'Back to events' }),
  ).not.toHaveAttribute('jsaction', /click/);
  await publicPage.getByRole('link', { name: 'Back to events' }).click();
  await expect(publicPage).toHaveURL(/\/events$/u);
  await expect(
    publicPage.getByRole('heading', { level: 1, name: 'Events', exact: true }),
  ).toBeVisible();
  await publicFooter.getByRole('link', { name: 'Terms', exact: true }).click();
  await expect(publicPage).toHaveURL(/\/legal\/terms$/u);
  await expect(
    publicPage.getByRole('heading', { level: 1, name: 'Terms' }),
  ).toBeVisible();
  await expect(publicPage.getByText(termsText, { exact: true })).toBeVisible();
  await takeScreenshot(
    testInfo,
    publicPage.locator('main'),
    publicPage,
    'Published terms page for signed-out visitors',
  );

  await testInfo.attach('markdown', {
    body: `
## After saving

**Legal settings updated** confirms the save. Sign out and open each footer link to confirm that visitors can read the published content.

If Evorto reports an invalid web address, copy the complete secure address from your website, or clear it and publish the text in Evorto. If an imprint or terms link is missing, return to **Legal pages**. If the privacy link is missing, return to **New member setup**. After a privacy-policy change is published, members must accept it before continuing.
`,
  });
});
