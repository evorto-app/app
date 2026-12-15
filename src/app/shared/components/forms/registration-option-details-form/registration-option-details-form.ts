import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { FieldTree } from '@angular/forms/signals';

import { EditorComponent } from '../../controls/editor/editor.component';

export interface RegistrationOptionDetailsFormModel {
  description: string;
  organizingRegistration: boolean;
  registeredDescription: string;
}

/**
 * The two texts of one sign-up choice and who can read them. Template, event
 * creation and draft editors compose this section, so the audience hints match
 * what `events.findOne` and `events.getRegistrationStatus` return.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'grid min-w-0 gap-4' },
  imports: [EditorComponent],
  selector: 'app-registration-option-details-form',
  templateUrl: './registration-option-details-form.html',
})
export class RegistrationOptionDetailsForm {
  readonly details =
    input.required<
      Pick<
        FieldTree<RegistrationOptionDetailsFormModel>,
        keyof RegistrationOptionDetailsFormModel
      >
    >();

  protected readonly forOrganizers = computed(() =>
    this.details().organizingRegistration().value(),
  );
}
