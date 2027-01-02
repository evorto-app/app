import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  Injectable,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatChipsModule } from '@angular/material/chips';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatPaginatorModule, PageEvent } from '@angular/material/paginator';
import { MatSelect, MatSelectModule } from '@angular/material/select';
import { MatTableModule } from '@angular/material/table';
import { RouterLink } from '@angular/router';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faArrowLeft } from '@fortawesome/duotone-regular-svg-icons';
import { RpcForbiddenError } from '@shared/errors/rpc-errors';
import {
  injectMutation,
  injectQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import consola from 'consola/browser';

import { AppRpc } from '../../core/effect-rpc-angular-client';
import { getErrorMessage } from '../../core/error-message';
import { NotificationService } from '../../core/notification.service';
import { PermissionsService } from '../../core/permissions.service';

interface UserListFilter {
  readonly limit?: number;
  readonly offset?: number;
  readonly search?: string;
}

@Injectable({ providedIn: 'root' })
export class UserListOperations {
  private readonly rpc = AppRpc.injectClient();

  assignRoles() {
    return this.rpc.users.assignRoles.mutationOptions();
  }

  findRoles() {
    return this.rpc.roles.findMany.queryOptions({});
  }

  findUsers(filter: UserListFilter) {
    return this.rpc.users.findMany.queryOptions(filter);
  }

  maybeSelf() {
    return this.rpc.users.maybeSelf.queryOptions();
  }

  usersFilter() {
    return this.rpc.queryFilter(['users', 'findMany']);
  }
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FontAwesomeModule,
    MatButtonModule,
    MatChipsModule,
    MatFormFieldModule,
    MatInputModule,
    MatPaginatorModule,
    MatSelectModule,
    MatTableModule,
    RouterLink,
  ],
  selector: 'app-user-list',
  styles: ``,
  templateUrl: './user-list.component.html',
})
export class UserListComponent {
  private readonly operations = inject(UserListOperations);
  protected readonly assignRolesMutation = injectMutation(() =>
    this.operations.assignRoles(),
  );
  private readonly permissions = inject(PermissionsService);
  private readonly document = inject(DOCUMENT);
  private readonly assignmentAccessStale = signal(false);
  private readonly hasAssignmentPermission =
    this.permissions.hasPermission('users:assignRoles');
  protected readonly canAssignRoles = computed(
    () => this.hasAssignmentPermission() && !this.assignmentAccessStale(),
  );
  private readonly currentUser = injectQuery(() => ({
    ...this.operations.maybeSelf(),
    enabled: this.canAssignRoles(),
  }));

  protected readonly columnsToDisplay = signal<string[]>([
    'name',
    'email',
    'role',
  ]);
  protected readonly faArrowLeft = faArrowLeft;
  protected readonly pageIndex = signal(0);
  protected readonly roleOptionsQuery = injectQuery(() =>
    this.operations.findRoles(),
  );
  private readonly filterInput = signal<UserListFilter>({});
  protected readonly pageSize = computed(() => this.filterInput().limit ?? 100);
  protected readonly usersQuery = injectQuery(() =>
    this.operations.findUsers(this.filterInput()),
  );

  private readonly notifications = inject(NotificationService);
  private readonly queryClient = inject(QueryClient);

  handlePageChange(event: PageEvent) {
    this.pageIndex.set(event.pageIndex);
    this.filterInput.update((old) => ({
      ...old,
      limit: event.pageSize,
      offset: event.pageIndex * event.pageSize,
    }));
    consola.info('Page event', event);
  }

  protected handleSearchChange(value: string) {
    const search = value.trim();
    this.pageIndex.set(0);
    this.filterInput.update((old) => {
      const { search: _search, ...rest } = old;
      return search ? { ...rest, offset: 0, search } : { ...rest, offset: 0 };
    });
  }

  protected async updateUserRoles(
    user: { id: string; roleIds: readonly string[] },
    roleIds: readonly string[],
    select: MatSelect,
  ): Promise<void> {
    try {
      await this.assignRolesMutation.mutateAsync({
        roleIds: [...roleIds],
        userId: user.id,
      });
    } catch (error) {
      select.value = [...user.roleIds];
      if (
        error instanceof RpcForbiddenError &&
        error.permission === 'users:assignRoles'
      ) {
        this.assignmentAccessStale.set(true);
        this.notifications.showError(
          'You can no longer assign roles. Nothing was saved. Reload the page to refresh your access.',
        );
        return;
      }
      this.notifications.showError(
        getErrorMessage(
          error,
          'The member roles could not be updated. Try again.',
          [
            'UserLastSectionAdminError',
            'UserRoleAssignmentNotFoundError',
            'UserSelfRoleRemovalError',
          ],
        ),
      );
      return;
    }

    // Re-run permission initialization and route guards unless we know this was another member.
    const actor = this.currentUser.isSuccess() ? this.currentUser.data() : null;
    if (!actor || actor.id === user.id) {
      this.assignmentAccessStale.set(true);
      this.document.defaultView?.location.reload();
      return;
    }
    await this.queryClient.invalidateQueries(this.operations.usersFilter());
    this.notifications.showSuccess('Member roles updated');
  }
}
