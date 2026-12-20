import { NgTemplateOutlet } from '@angular/common';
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
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatPaginatorModule, PageEvent } from '@angular/material/paginator';
import { MatSelectModule } from '@angular/material/select';
import { MatTableModule } from '@angular/material/table';
import { RouterLink } from '@angular/router';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faArrowLeft } from '@fortawesome/duotone-regular-svg-icons';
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
import {
  MemberOnboardingAnswersDialogComponent,
  type MemberOnboardingAnswersDialogData,
} from './member-onboarding-answers-dialog.component';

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
    NgTemplateOutlet,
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
  protected readonly canAssignRoles =
    this.permissions.hasPermission('users:assignRoles');

  protected readonly columnsToDisplay = signal<string[]>([
    'name',
    'email',
    'role',
    'onboarding',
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

  private readonly dialog = inject(MatDialog);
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

  protected openOnboardingAnswers(member: {
    readonly firstName: string;
    readonly id: string;
    readonly lastName: string;
  }): void {
    this.dialog.open<
      MemberOnboardingAnswersDialogComponent,
      MemberOnboardingAnswersDialogData
    >(MemberOnboardingAnswersDialogComponent, {
      data: {
        memberName: `${member.firstName} ${member.lastName}`,
        userId: member.id,
      },
      width: 'min(32rem, calc(100vw - 2rem))',
    });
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
    userId: string,
    roleIds: readonly string[],
  ): Promise<void> {
    try {
      await this.assignRolesMutation.mutateAsync({
        roleIds: [...roleIds],
        userId,
      });
      await this.queryClient.invalidateQueries(this.operations.usersFilter());
      this.notifications.showSuccess('Member roles updated');
    } catch (error) {
      this.notifications.showError(
        getErrorMessage(
          error,
          'The member roles could not be updated. Try again.',
          ['UserRoleAssignmentNotFoundError', 'UserSelfRoleRemovalError'],
        ),
      );
    }
  }
}
