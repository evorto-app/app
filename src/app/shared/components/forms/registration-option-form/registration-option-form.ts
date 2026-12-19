import type { TaxRatesListActiveRecord } from '@shared/rpc-contracts/app-rpcs/tax-rates.rpcs';

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { FieldTree, FormField } from '@angular/forms/signals';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTimepickerModule } from '@angular/material/timepicker';
import { NumberStepperComponent } from '@app/shared/components/controls/number-stepper/number-stepper.component';
import {
  type RegistrationMode,
  registrationModeLabel,
} from '@shared/registration-modes';

import { ConfigService } from '../../../../core/config.service';
import { tenantCurrencyCode } from '../../../../core/tenant-runtime';
import { CurrencyAmountInputComponent } from '../../controls/currency-amount-input/currency-amount-input.component';
import { RoleSelectComponent } from '../../controls/role-select/role-select.component';
import { RegistrationOptionDetailsForm } from '../registration-option-details-form/registration-option-details-form';
import { RegistrationOptionFormModel } from './registration-option-form.schema';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: '@container min-w-0' },
  imports: [
    NumberStepperComponent,
    CurrencyAmountInputComponent,
    FormField,
    MatCheckboxModule,
    MatSelectModule,
    MatDatepickerModule,
    MatTimepickerModule,
    MatFormFieldModule,
    MatInputModule,
    RegistrationOptionDetailsForm,
    RoleSelectComponent,
  ],
  selector: 'app-registration-option-form',
  templateUrl: './registration-option-form.html',
})
export class RegistrationOptionForm {
  public esnEnabled = input.required<boolean>();
  public registrationModes = input.required<readonly RegistrationMode[]>();
  public registrationOptionForm =
    input.required<FieldTree<RegistrationOptionFormModel>>();
  public taxRates = input.required<
    readonly TaxRatesListActiveRecord[] | undefined
  >();
  public taxRateState = input.required<'error' | 'loading' | 'ready'>();
  protected readonly registrationModeLabel = registrationModeLabel;
  private readonly config = inject(ConfigService);
  protected readonly tenantCurrency = computed(() =>
    tenantCurrencyCode(this.config),
  );
}
