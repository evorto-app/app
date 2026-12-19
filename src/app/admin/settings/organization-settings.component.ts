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
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { RouterLink } from '@angular/router';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faArrowLeft } from '@fortawesome/duotone-regular-svg-icons';
import {
  type AdminTenantOrganizationSettingsSnapshot,
  adminTenantOrganizationSettingsSnapshot,
} from '@shared/tenant-settings-snapshot';
import { injectMutation } from '@tanstack/angular-query-experimental';

import type { SupportedTenantTimezone } from '../../../types/custom/tenant';
import type { GoogleLocationType } from '../../../types/location';

import { isIanaTimezone } from '../../../types/custom/tenant';
import { AppRpc } from '../../core/effect-rpc-angular-client';
import {
  tenantTimezoneLabel,
  tenantTimezoneOptions,
} from '../../core/geography-labels';
import { LocationSelectorField } from '../../shared/components/controls/location-selector/location-selector-field/location-selector-field';
import { tenantIdentityRows as buildTenantIdentityRows } from './organization-settings.identity';
import { optionalTrimmed } from './settings-form';
import { createTenantSettingsController } from './tenant-settings-controller';
import { TenantSettingsStatusBannerComponent } from './tenant-settings-status-banner.component';

export interface OrganizationSettingsModel {
  defaultLocation: GoogleLocationType | null;
  emailSenderEmail: string;
  emailSenderName: string;
  timezone: SupportedTenantTimezone;
}

export const tenantTimezoneValidationError = (timezone: string) =>
  isIanaTimezone(timezone)
    ? undefined
    : {
        kind: 'ianaTimezone',
        message: 'Enter a recognized city or region time zone.',
      };

export const organizationSettingsFormSchema = schema<OrganizationSettingsModel>(
  (settings) => {
    validate(settings.timezone, ({ value }) =>
      tenantTimezoneValidationError(value()),
    );
  },
);

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FontAwesomeModule,
    FormField,
    LocationSelectorField,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    RouterLink,
    TenantSettingsStatusBannerComponent,
  ],
  selector: 'app-organization-settings',
  templateUrl: './organization-settings.component.html',
})
export class OrganizationSettingsComponent {
  protected readonly faArrowLeft = faArrowLeft;
  protected readonly settings =
    createTenantSettingsController<AdminTenantOrganizationSettingsSnapshot>();
  private readonly model = signal<OrganizationSettingsModel>({
    defaultLocation: null,
    emailSenderEmail: '',
    emailSenderName: '',
    timezone: 'Europe/Berlin',
  });
  protected readonly settingsForm = form(this.model, (settings) => {
    apply(settings, organizationSettingsFormSchema);
    disabled(settings, () => this.settings.locked());
  });
  protected readonly tenantIdentityRows = computed(() =>
    buildTenantIdentityRows(this.settings.currentTenant()),
  );
  protected readonly timezoneOptions = computed(() => {
    const timezone = this.model().timezone;
    return tenantTimezoneOptions.some((option) => option.value === timezone)
      ? tenantTimezoneOptions
      : [
          ...tenantTimezoneOptions,
          { label: tenantTimezoneLabel(timezone), value: timezone },
        ];
  });
  private readonly rpc = AppRpc.injectClient();
  protected readonly updateMutation = injectMutation(() =>
    this.rpc.admin.tenant.updateOrganizationSettings.mutationOptions(),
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
      readFilters: [this.rpc.queryFilter(['config', 'tenant'])],
      reloadOnSuccess:
        this.settings.currentTenant().timezone !== this.model().timezone,
      successMessage: 'Organization settings updated',
      write: (settings, expectedSettings) =>
        this.updateMutation.mutateAsync({
          defaultLocation: settings.defaultLocation,
          emailSenderEmail: optionalTrimmed(settings.emailSenderEmail),
          emailSenderName: optionalTrimmed(settings.emailSenderName),
          expectedSettings,
          timezone: settings.timezone,
        }),
    });
  }

  private hydrateFromTenant(tenant: ClientTenantConfig): void {
    if (!this.settings.canHydrate(this.settingsForm)) {
      return;
    }
    untracked(() => {
      this.model.set({
        defaultLocation: tenant.defaultLocation ?? null,
        emailSenderEmail: tenant.emailSenderEmail ?? '',
        emailSenderName: tenant.emailSenderName ?? '',
        timezone: tenant.timezone,
      });
      this.settings.markHydrated(
        this.settingsForm,
        adminTenantOrganizationSettingsSnapshot(tenant),
      );
    });
  }
}
