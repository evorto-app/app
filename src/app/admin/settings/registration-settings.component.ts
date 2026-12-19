import type { ClientTenantConfig } from '@shared/rpc-contracts/app-rpcs/config.rpcs';

import {
  ChangeDetectionStrategy,
  Component,
  effect,
  signal,
  untracked,
} from '@angular/core';
import {
  apply,
  disabled,
  form,
  FormField,
  required,
  schema,
  validate,
} from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { RouterLink } from '@angular/router';
import { numberFieldBounds } from '@app/shared/components/controls/number-stepper/number-field-bounds';
import { NumberStepperComponent } from '@app/shared/components/controls/number-stepper/number-stepper.component';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faArrowLeft } from '@fortawesome/duotone-regular-svg-icons';
import { maximumPostgresInteger } from '@shared/schema-utilities';
import {
  type AdminTenantRegistrationSettingsSnapshot,
  adminTenantRegistrationSettingsSnapshot,
} from '@shared/tenant-settings-snapshot';
import { injectMutation } from '@tanstack/angular-query-experimental';

import { AppRpc } from '../../core/effect-rpc-angular-client';
import { createTenantSettingsController } from './tenant-settings-controller';
import { TenantSettingsStatusBannerComponent } from './tenant-settings-status-banner.component';

export interface RegistrationSettingsModel {
  cancellationDeadlineHoursBeforeStart: number;
  maxActiveRegistrationsPerUser: number;
  transferDeadlineHoursBeforeStart: number;
}

export const nonNegativeIntegerValidationError = (value: number) => {
  if (!Number.isInteger(value)) {
    return {
      kind: 'integer',
      message: 'Enter a whole number.',
    };
  }
  if (value < 0) {
    return {
      kind: 'nonNegative',
      message: 'Enter zero or more.',
    };
  }
  if (value > maximumPostgresInteger) {
    return {
      kind: 'maximum',
      message: 'Enter a value no greater than 2,147,483,647.',
    };
  }
  return;
};

export const registrationSettingsFormSchema = schema<RegistrationSettingsModel>(
  (settings) => {
    required(settings.maxActiveRegistrationsPerUser, {
      message: 'Enter an active sign-up limit.',
    });
    numberFieldBounds(
      settings.maxActiveRegistrationsPerUser,
      0,
      maximumPostgresInteger,
    );
    validate(settings.maxActiveRegistrationsPerUser, ({ value }) =>
      nonNegativeIntegerValidationError(value()),
    );
    required(settings.cancellationDeadlineHoursBeforeStart, {
      message: 'Enter a cancellation deadline.',
    });
    numberFieldBounds(
      settings.cancellationDeadlineHoursBeforeStart,
      0,
      maximumPostgresInteger,
    );
    validate(settings.cancellationDeadlineHoursBeforeStart, ({ value }) =>
      nonNegativeIntegerValidationError(value()),
    );
    required(settings.transferDeadlineHoursBeforeStart, {
      message: 'Enter a transfer deadline.',
    });
    numberFieldBounds(
      settings.transferDeadlineHoursBeforeStart,
      0,
      maximumPostgresInteger,
    );
    validate(settings.transferDeadlineHoursBeforeStart, ({ value }) =>
      nonNegativeIntegerValidationError(value()),
    );
  },
);

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NumberStepperComponent,
    FontAwesomeModule,
    FormField,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    RouterLink,
    TenantSettingsStatusBannerComponent,
  ],
  selector: 'app-registration-settings',
  templateUrl: './registration-settings.component.html',
})
export class RegistrationSettingsComponent {
  protected readonly faArrowLeft = faArrowLeft;
  protected readonly settings =
    createTenantSettingsController<AdminTenantRegistrationSettingsSnapshot>();
  private readonly model = signal<RegistrationSettingsModel>({
    cancellationDeadlineHoursBeforeStart: 120,
    maxActiveRegistrationsPerUser: 0,
    transferDeadlineHoursBeforeStart: 0,
  });
  protected readonly settingsForm = form(this.model, (settings) => {
    apply(settings, registrationSettingsFormSchema);
    disabled(settings, () => this.settings.locked());
  });
  private readonly rpc = AppRpc.injectClient();
  protected readonly updateMutation = injectMutation(() =>
    this.rpc.admin.tenant.updateRegistrationSettings.mutationOptions(),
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
      successMessage: 'Sign-up rules updated',
      write: (settings, expectedSettings) =>
        this.updateMutation.mutateAsync({
          ...settings,
          expectedSettings,
        }),
    });
  }

  private hydrateFromTenant(tenant: ClientTenantConfig): void {
    if (!this.settings.canHydrate(this.settingsForm)) {
      return;
    }
    untracked(() => {
      this.model.set({
        cancellationDeadlineHoursBeforeStart:
          tenant.cancellationDeadlineHoursBeforeStart,
        maxActiveRegistrationsPerUser: tenant.maxActiveRegistrationsPerUser,
        transferDeadlineHoursBeforeStart:
          tenant.transferDeadlineHoursBeforeStart,
      });
      this.settings.markHydrated(
        this.settingsForm,
        adminTenantRegistrationSettingsSnapshot(tenant),
      );
    });
  }
}
