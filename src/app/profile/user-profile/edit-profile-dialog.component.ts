import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  signal,
} from '@angular/core';
import {
  disabled,
  form,
  FormField,
  required,
  submit,
  validate,
} from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { isValidIbanInput, normalizeIban } from '@shared/iban';
import {
  isValidEmailAddressInput,
  normalizeEmailAddress,
} from '@shared/notification-email';
import {
  isValidPhoneNumberInput,
  normalizePhoneNumber,
} from '@shared/phone-number';

export interface EditProfileDialogData {
  communicationEmail: string;
  firstName: string;
  iban: null | string;
  lastName: string;
  paypalEmail: null | string;
  phoneNumber: null | string;
  phoneNumberShared: boolean;
  save: (result: EditProfileDialogResult) => Promise<EditProfileSaveOutcome>;
}

export interface EditProfileDialogResult {
  communicationEmail: string;
  firstName: string;
  iban: null | string;
  lastName: string;
  paypalEmail: null | string;
  phoneNumber: null | string;
  sharePhoneNumber: boolean;
}

export type EditProfileSaveOutcome =
  { message: string; saved: false } | { message?: string; saved: true };

export const editProfileDialogResultFromFormValue = (formValue: {
  communicationEmail: string;
  firstName: string;
  iban: string;
  lastName: string;
  paypalEmail: string;
  phoneNumber: string;
  sharePhoneNumber: boolean;
}): EditProfileDialogResult => {
  const phoneNumber = normalizePhoneNumber(formValue.phoneNumber) || null;
  return {
    communicationEmail: normalizeEmailAddress(formValue.communicationEmail),
    firstName: formValue.firstName.trim(),
    iban: normalizeIban(formValue.iban) || null,
    lastName: formValue.lastName.trim(),
    paypalEmail: normalizeEmailAddress(formValue.paypalEmail) || null,
    phoneNumber,
    sharePhoneNumber: phoneNumber !== null && formValue.sharePhoneNumber,
  };
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButtonModule,
    MatCheckboxModule,
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatDialogClose,
    MatFormFieldModule,
    MatInputModule,
    FormField,
  ],
  selector: 'app-edit-profile-dialog',
  styles: ``,
  templateUrl: './edit-profile-dialog.component.html',
})
export class EditProfileDialogComponent {
  protected readonly data = inject<EditProfileDialogData>(MAT_DIALOG_DATA);
  protected readonly profileModel = signal({
    communicationEmail: this.data.communicationEmail,
    firstName: this.data.firstName ?? '',
    iban: this.data.iban ?? '',
    lastName: this.data.lastName ?? '',
    paypalEmail: this.data.paypalEmail ?? '',
    phoneNumber: this.data.phoneNumber ?? '',
    sharePhoneNumber:
      this.data.phoneNumber !== null && this.data.phoneNumberShared,
  });
  protected readonly saveConfirmed = signal(false);
  protected readonly saving = signal(false);
  protected readonly profileForm = form(this.profileModel, (schemaPath) => {
    disabled(schemaPath, () => this.saving() || this.saveConfirmed());
    required(schemaPath.communicationEmail);
    validate(schemaPath.communicationEmail, ({ value }) =>
      isValidEmailAddressInput(value())
        ? undefined
        : {
            kind: 'email',
            message: 'Enter a valid email address for updates.',
          },
    );
    required(schemaPath.firstName);
    validate(schemaPath.iban, ({ value }) =>
      normalizeIban(value()).length === 0 || isValidIbanInput(value())
        ? undefined
        : {
            kind: 'iban',
            message: 'Enter a valid IBAN.',
          },
    );
    required(schemaPath.lastName);
    validate(schemaPath.phoneNumber, ({ value }) =>
      normalizePhoneNumber(value()).length === 0 ||
      isValidPhoneNumberInput(value())
        ? undefined
        : {
            kind: 'phoneNumber',
            message: 'Enter a valid phone number with its country code.',
          },
    );
    disabled(
      schemaPath.sharePhoneNumber,
      ({ valueOf }) =>
        normalizePhoneNumber(valueOf(schemaPath.phoneNumber)).length === 0,
    );
    validate(schemaPath.paypalEmail, ({ value }) =>
      normalizeEmailAddress(value()).length === 0 ||
      isValidEmailAddressInput(value())
        ? undefined
        : {
            kind: 'email',
            message: 'Enter a valid PayPal email address.',
          },
    );
  });
  protected readonly saveMessage = signal<null | string>(null);
  private readonly dialogRef = inject(
    MatDialogRef<EditProfileDialogComponent, EditProfileDialogResult>,
  );

  constructor() {
    // A number that is no longer there cannot stay shared.
    effect(() => {
      const { phoneNumber, sharePhoneNumber } = this.profileModel();
      if (sharePhoneNumber && normalizePhoneNumber(phoneNumber).length === 0) {
        this.profileModel.update((model) => ({
          ...model,
          sharePhoneNumber: false,
        }));
      }
    });
  }

  async onSubmit(event: Event): Promise<void> {
    event.preventDefault();
    if (
      this.saveConfirmed() ||
      this.saving() ||
      this.profileForm().submitting()
    )
      return;
    await submit(this.profileForm, async (formState) => {
      const result = editProfileDialogResultFromFormValue(formState().value());
      this.saveMessage.set(null);
      this.saving.set(true);
      const previousDisableClose = this.dialogRef.disableClose;
      this.dialogRef.disableClose = true;
      try {
        const outcome = await this.data.save(result);
        this.saveConfirmed.set(outcome.saved);
        this.saveMessage.set(outcome.message ?? null);
        if (outcome.saved && !outcome.message) this.dialogRef.close(result);
      } finally {
        this.saving.set(false);
        this.dialogRef.disableClose = previousDisableClose;
      }
    });
  }
}
