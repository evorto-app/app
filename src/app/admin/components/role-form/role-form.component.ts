import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  output,
} from '@angular/core';
import { FieldTree, FormField, submit } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatInputModule } from '@angular/material/input';
import { MatTooltipModule } from '@angular/material/tooltip';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';

import {
  PERMISSION_DEPENDENCIES,
  permissionLabel,
  ROLE_GRANTABLE_PERMISSION_GROUPS,
  ROLE_GRANTABLE_PERMISSIONS,
  TenantRolePermission,
} from '../../../../shared/permissions/permissions';
import {
  DEPENDENT_PERMISSION_PARENTS,
  RoleFormData,
  RoleFormModel,
  roleFormPermissionsToSubmit,
} from './role-form.schema';

export const roleFormSubmitDisabled = ({
  formInvalid,
  formSubmitting,
  mutationPending,
}: {
  formInvalid: boolean;
  formSubmitting: boolean;
  mutationPending: boolean;
}): boolean => formInvalid || formSubmitting || mutationPending;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FontAwesomeModule,
    MatCheckboxModule,
    MatButtonModule,
    MatInputModule,
    MatTooltipModule,
    FormField,
  ],
  selector: 'app-role-form',
  templateUrl: './role-form.component.html',
})
export class RoleFormComponent {
  public readonly isSubmitting = input(false);
  public readonly roleForm = input.required<FieldTree<RoleFormModel>>();
  public readonly submitLabel = input('Save role');
  protected formSubmit = output<RoleFormData>();
  protected readonly permissionGroups = ROLE_GRANTABLE_PERMISSION_GROUPS;

  protected readonly groupStates = computed(() => {
    const form = this.roleForm();
    return this.permissionGroups.map((group) => {
      const groupPermissions = group.permissions.map((p) => p.key);
      const selectedCount = groupPermissions.filter((permission) =>
        form.permissions[permission]().value(),
      ).length;

      return {
        ...group,
        checked: selectedCount === groupPermissions.length,
        indeterminate:
          selectedCount > 0 && selectedCount < groupPermissions.length,
      };
    });
  });

  protected readonly roleFormSubmitDisabled = roleFormSubmitDisabled;

  private readonly syncDependentPermissions = effect(() => {
    const form = this.roleForm();
    for (const permission of ROLE_GRANTABLE_PERMISSIONS) {
      const parents = DEPENDENT_PERMISSION_PARENTS[permission];
      if (parents.length === 0) continue;
      const hasParent = parents.some((perm) =>
        form.permissions[perm]().value(),
      );
      const field = form.permissions[permission]();
      if (!hasParent || field.value()) continue;
      field.reset(true);
    }
  });

  async onSubmit(event: Event): Promise<void> {
    event.preventDefault();
    const form = this.roleForm();
    if (
      roleFormSubmitDisabled({
        formInvalid: form().invalid(),
        formSubmitting: form().submitting(),
        mutationPending: this.isSubmitting(),
      })
    ) {
      return;
    }

    await submit(this.roleForm(), async (formState) => {
      const { originalPermissions, permissions, ...roleFields } =
        formState().value();
      this.formSubmit.emit({
        ...roleFields,
        description: roleFields.description || null,
        permissions: roleFormPermissionsToSubmit({
          originalPermissions,
          permissions,
        }),
      });
    });
  }

  toggleGroup(
    group: { permissions: { key: TenantRolePermission }[] },
    checked: boolean,
  ): void {
    if (!checked) {
      this.setGroupPermissions(group, checked);
    }
    this.setGroupPermissions(group, checked);
  }

  protected getDependentPermissionLabels(
    permission: TenantRolePermission,
  ): string {
    return this.getDependentPermissions(permission)
      .map((dependentPermission) => permissionLabel(dependentPermission))
      .join(', ');
  }

  protected getDependentPermissions(
    permission: TenantRolePermission,
  ): TenantRolePermission[] {
    return PERMISSION_DEPENDENCIES[permission] || [];
  }

  protected getPermissionTooltip(permission: TenantRolePermission): string {
    const form = this.roleForm();
    const parents = DEPENDENT_PERMISSION_PARENTS[permission];
    if (parents.length === 0) return '';
    const activeParents = parents.filter((perm) =>
      form.permissions[perm]().value(),
    );
    if (activeParents.length === 0) return '';
    if (activeParents.length === 1) {
      return `Automatically granted by ${permissionLabel(activeParents[0])}`;
    }
    return `Automatically granted by ${activeParents
      .map((permission) => permissionLabel(permission))
      .join(', ')}`;
  }

  private setGroupPermissions(
    group: { permissions: { key: TenantRolePermission }[] },
    checked: boolean,
  ): void {
    const form = this.roleForm();
    for (const permission of group.permissions) {
      const field = form.permissions[permission.key]();
      if (field.readonly()) continue;
      field.value.set(checked);
      field.markAsDirty();
    }
  }
}
