import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  linkedSignal,
} from '@angular/core';
import { form } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { Router, RouterLink } from '@angular/router';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faArrowLeft } from '@fortawesome/duotone-regular-svg-icons';
import {
  injectMutation,
  injectQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';

import { partitionTenantRolePermissions } from '../../../shared/permissions/permissions';
import { AppRpc } from '../../core/effect-rpc-angular-client';
import { getErrorMessage } from '../../core/error-message';
import { NotificationService } from '../../core/notification.service';
import { RoleFormComponent } from '../components/role-form/role-form.component';
import {
  mergeRoleFormOverrides,
  RoleFormData,
  RoleFormModel,
  RoleFormOverrides,
  roleFormSchema,
} from '../components/role-form/role-form.schema';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FontAwesomeModule, MatButtonModule, RouterLink, RoleFormComponent],
  selector: 'app-role-edit',
  templateUrl: './role-edit.component.html',
})
export class RoleEditComponent {
  protected readonly faArrowLeft = faArrowLeft;
  protected readonly roleId = input.required<string>();
  private readonly rpc = AppRpc.injectClient();
  protected readonly roleQuery = injectQuery(() =>
    this.rpc.admin.roles.findOne.queryOptions({
      id: this.roleId(),
    }),
  );
  private readonly roleModel = linkedSignal<
    RoleFormOverrides | undefined,
    RoleFormModel
  >({
    computation: (data, previous) =>
      mergeRoleFormOverrides(data ?? {}, previous?.value),
    source: () => {
      if (!this.roleQuery.isSuccess()) return;
      const { sectionAdminRole, ...role } = this.roleQuery.data();
      // The built-in role is never edited, so it fills no form.
      return sectionAdminRole
        ? undefined
        : {
            ...role,
            permissions: partitionTenantRolePermissions(role.permissions)
              .accepted,
          };
    },
  });
  protected readonly roleForm = form(this.roleModel, roleFormSchema);
  protected readonly updateRoleMutation = injectMutation(() =>
    this.rpc.admin.roles.update.mutationOptions(),
  );
  private readonly notifications = inject(NotificationService);
  private readonly queryClient = inject(QueryClient);
  private readonly router = inject(Router);

  onSubmit(role: RoleFormData) {
    if (this.updateRoleMutation.isPending()) {
      return;
    }

    this.updateRoleMutation.mutate(
      { ...role, id: this.roleId() },
      {
        onError: (error) => {
          this.notifications.showError(
            getErrorMessage(
              error,
              'The role could not be updated. Try again.',
              [
                'RoleNameAlreadyExistsError',
                'RoleWriteValidationError',
                'AdminRoleNotFoundError',
                'RpcBadRequestError',
              ],
            ),
          );
        },
        onSuccess: async () => {
          await this.queryClient.invalidateQueries(
            this.rpc.queryFilter(['admin', 'roles.findOne']),
          );
          await this.queryClient.invalidateQueries(
            this.rpc.queryFilter(['admin', 'roles.findMany']),
          );
          await this.queryClient.invalidateQueries(
            this.rpc.queryFilter(['admin', 'roles.findHubRoles']),
          );
          await this.queryClient.invalidateQueries(
            this.rpc.queryFilter(['roles', 'findMany']),
          );
          const id = this.roleId();
          this.router.navigate(['admin', 'roles', id]);
        },
      },
    );
  }
}
