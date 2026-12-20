import type { AdminTenantUpdatePaymentProviderSettingsInput } from '@shared/rpc-contracts/app-rpcs/admin.rpcs';
import type { ClientTenantConfig } from '@shared/rpc-contracts/app-rpcs/config.rpcs';

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  signal,
  untracked,
} from '@angular/core';
import {
  apply,
  disabled,
  form,
  FormField,
  schema,
  validate,
} from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { RouterLink } from '@angular/router';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faArrowLeft } from '@fortawesome/duotone-regular-svg-icons';
import {
  DEFAULT_RECEIPT_COUNTRIES,
  isCanonicalReceiptCountryCode,
  RECEIPT_COUNTRY_OPTIONS,
  resolveReceiptCountrySettings,
} from '@shared/finance/receipt-countries';
import {
  type AdminTenantPaymentProviderSettingsSnapshot,
  adminTenantPaymentProviderSettingsSnapshot,
} from '@shared/tenant-settings-snapshot';
import { injectMutation } from '@tanstack/angular-query-experimental';

import { supportedTenantCurrencies } from '../../../types/custom/tenant';
import { AppRpc } from '../../core/effect-rpc-angular-client';
import { optionalTrimmed } from './settings-form';
import { createTenantSettingsController } from './tenant-settings-controller';
import { TenantSettingsStatusBannerComponent } from './tenant-settings-status-banner.component';

interface PaymentProviderSettingsModel {
  allowOther: boolean;
  buyEsnCardUrl: string;
  currency: AdminTenantUpdatePaymentProviderSettingsInput['currency'];
  esnCardEnabled: boolean;
  receiptCountries: string[];
  refundFeesOnCancellation: boolean;
}

export const paymentProviderSettingsFormSchema =
  schema<PaymentProviderSettingsModel>((settings) => {
    validate(settings.receiptCountries, ({ value }) => {
      const countries = value();
      if (countries.length === 0) {
        return {
          kind: 'required',
          message: 'Choose at least one receipt country.',
        };
      }
      return countries.every(isCanonicalReceiptCountryCode) &&
        new Set(countries).size === countries.length
        ? undefined
        : {
            kind: 'receiptCountries',
            message:
              'Select at least one supported receipt country without duplicates.',
          };
    });
  });

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FontAwesomeModule,
    FormField,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatSlideToggleModule,
    RouterLink,
    TenantSettingsStatusBannerComponent,
  ],
  selector: 'app-payment-provider-settings',
  templateUrl: './payment-provider-settings.component.html',
})
export class PaymentProviderSettingsComponent {
  protected readonly currencyOptions = supportedTenantCurrencies;
  protected readonly faArrowLeft = faArrowLeft;
  protected readonly settings =
    createTenantSettingsController<AdminTenantPaymentProviderSettingsSnapshot>();
  protected readonly paymentsConfigured = computed(
    () => this.settings.currentTenant().paymentsConfigured,
  );
  protected readonly receiptCountryOptions = RECEIPT_COUNTRY_OPTIONS;
  private readonly model = signal<PaymentProviderSettingsModel>({
    allowOther: false,
    buyEsnCardUrl: '',
    currency: 'EUR',
    esnCardEnabled: false,
    receiptCountries: [...DEFAULT_RECEIPT_COUNTRIES],
    refundFeesOnCancellation: true,
  });
  protected readonly settingsForm = form(this.model, (settings) => {
    apply(settings, paymentProviderSettingsFormSchema);
    disabled(settings, () => this.settings.locked());
  });
  private readonly rpc = AppRpc.injectClient();
  protected readonly updateMutation = injectMutation(() =>
    this.rpc.admin.tenant.updatePaymentProviderSettings.mutationOptions(),
  );

  constructor() {
    effect(() => {
      this.hydrateFromTenant(this.settings.currentTenant());
    });
  }

  public hasUnsavedSettingsChanges(): boolean {
    return this.settings.hasUnsavedChanges(this.settingsForm);
  }

  protected async save(event: Event): Promise<void> {
    await this.settings.save({
      event,
      form: this.settingsForm,
      mutationPending: this.updateMutation.isPending(),
      readFilters: [
        this.rpc.queryFilter(['config', 'tenant']),
        this.rpc.queryFilter(['discounts', 'getTenantProviders']),
      ],
      reloadOnSuccess:
        this.settings.currentTenant().currency !== this.model().currency,
      successMessage: 'Payment settings updated',
      write: (settings, expectedSettings) =>
        this.updateMutation.mutateAsync({
          allowOther: settings.allowOther,
          buyEsnCardUrl: optionalTrimmed(settings.buyEsnCardUrl),
          currency: settings.currency,
          esnCardEnabled: settings.esnCardEnabled,
          expectedSettings,
          receiptCountries: settings.receiptCountries,
          refundFeesOnCancellation: settings.refundFeesOnCancellation,
        }),
    });
  }

  private hydrateFromTenant(tenant: ClientTenantConfig): void {
    if (!this.settings.canHydrate(this.settingsForm)) {
      return;
    }
    untracked(() => {
      const receiptSettings = resolveReceiptCountrySettings(
        tenant.receiptSettings,
      );
      this.model.set({
        allowOther: receiptSettings.allowOther,
        buyEsnCardUrl:
          tenant.discountProviders.esnCard.config.buyEsnCardUrl ?? '',
        currency: tenant.currency,
        esnCardEnabled: tenant.discountProviders.esnCard.status === 'enabled',
        receiptCountries: [...receiptSettings.receiptCountries],
        refundFeesOnCancellation: tenant.refundFeesOnCancellation,
      });
      this.settings.markHydrated(
        this.settingsForm,
        adminTenantPaymentProviderSettingsSnapshot(tenant),
      );
    });
  }
}
