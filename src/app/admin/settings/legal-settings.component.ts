import type { ClientTenantConfig } from '@shared/rpc-contracts/app-rpcs/config.rpcs';

import {
  ChangeDetectionStrategy,
  Component,
  effect,
  signal,
  untracked,
} from '@angular/core';
import { disabled, form, FormField } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { RouterLink } from '@angular/router';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faArrowLeft } from '@fortawesome/duotone-regular-svg-icons';
import {
  type AdminTenantLegalSettingsSnapshot,
  adminTenantLegalSettingsSnapshot,
} from '@shared/tenant-settings-snapshot';
import { injectMutation } from '@tanstack/angular-query-experimental';

import { AppRpc } from '../../core/effect-rpc-angular-client';
import { optionalTrimmed } from './settings-form';
import { createTenantSettingsController } from './tenant-settings-controller';
import { TenantSettingsStatusBannerComponent } from './tenant-settings-status-banner.component';

interface LegalSettingsModel {
  legalNoticeText: string;
  legalNoticeUrl: string;
  termsText: string;
  termsUrl: string;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FontAwesomeModule,
    FormField,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    RouterLink,
    TenantSettingsStatusBannerComponent,
  ],
  selector: 'app-legal-settings',
  templateUrl: './legal-settings.component.html',
})
export class LegalSettingsComponent {
  protected readonly faArrowLeft = faArrowLeft;
  protected readonly settings =
    createTenantSettingsController<AdminTenantLegalSettingsSnapshot>();
  private readonly model = signal<LegalSettingsModel>({
    legalNoticeText: '',
    legalNoticeUrl: '',
    termsText: '',
    termsUrl: '',
  });
  protected readonly settingsForm = form(this.model, (settings) => {
    disabled(settings, () => this.settings.locked());
  });
  private readonly rpc = AppRpc.injectClient();
  protected readonly updateMutation = injectMutation(() =>
    this.rpc.admin.tenant.updateLegalSettings.mutationOptions(),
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
      successMessage: 'Legal settings updated',
      write: (settings, expectedSettings) =>
        this.updateMutation.mutateAsync({
          expectedSettings,
          legalNoticeText: optionalTrimmed(settings.legalNoticeText),
          legalNoticeUrl: optionalTrimmed(settings.legalNoticeUrl),
          termsText: optionalTrimmed(settings.termsText),
          termsUrl: optionalTrimmed(settings.termsUrl),
        }),
    });
  }

  private hydrateFromTenant(tenant: ClientTenantConfig): void {
    if (!this.settings.canHydrate(this.settingsForm)) {
      return;
    }
    untracked(() => {
      this.model.set({
        legalNoticeText: tenant.legalNoticeText ?? '',
        legalNoticeUrl: tenant.legalNoticeUrl ?? '',
        termsText: tenant.termsText ?? '',
        termsUrl: tenant.termsUrl ?? '',
      });
      this.settings.markHydrated(
        this.settingsForm,
        adminTenantLegalSettingsSnapshot(tenant),
      );
    });
  }
}
