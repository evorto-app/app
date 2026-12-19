import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { FieldTree } from '@angular/forms/signals';
import { AppRpc } from '@app/core/effect-rpc-angular-client';
import { registrationOptionMatchesRoles } from '@shared/event-discovery';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { EditorComponent } from '../../controls/editor/editor.component';

export interface RegistrationOptionDetailsFormModel {
  description: string;
  organizingRegistration: boolean;
  registeredDescription: string;
  roleIds: string[];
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

  private readonly rpc = AppRpc.injectClient();
  // The role picker's filtered results are capped. Use the full tenant list.
  private readonly rolesQuery = injectQuery(() =>
    this.rpc.roles.findMany.queryOptions({}),
  );
  protected readonly visitorHint = computed(() => {
    // Refetches can retain either old data or a previous error.
    const status = this.rolesQuery.fetchStatus();
    if (status === 'fetching') return null;
    if (
      status === 'paused' ||
      !this.rolesQuery.isSuccess() ||
      this.rolesQuery.isPlaceholderData()
    ) {
      return 'Visitor access could not be checked.';
    }
    const defaultRoles = this.rolesQuery
      .data()
      .filter((role) => role.defaultUserRole);
    return registrationOptionMatchesRoles({
      roleIds: this.details().roleIds().value(),
      signedIn: false,
      viewerRoleIds: new Set(defaultRoles.map((role) => role.id)),
    })
      ? 'Visitors can read this too.'
      : null;
  });

  protected readonly forOrganizers = computed(() =>
    this.details().organizingRegistration().value(),
  );
}
