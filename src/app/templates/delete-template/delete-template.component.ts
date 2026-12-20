import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatMenuTrigger } from '@angular/material/menu';
import { Router } from '@angular/router';
import {
  injectMutation,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import consola from 'consola/browser';
import { firstValueFrom } from 'rxjs';

import { AppRpc } from '../../core/effect-rpc-angular-client';
import { NotificationService } from '../../core/notification.service';
import {
  DeleteConfirmationDialogComponent,
  type DeleteConfirmationDialogData,
  deleteFailureOutcome,
  type DeleteOutcome,
} from '../../shared/components/delete-confirmation-dialog/delete-confirmation-dialog.component';
import { IfPermissionDirective } from '../../shared/directives/if-permission.directive';

const logger = consola.withTag('app/templates/delete');

/**
 * The desktop delete button for a template. The mobile actions menu calls
 * `open()` on the same component so both entry points share one flow.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'hidden lg:block' },
  imports: [MatButtonModule, IfPermissionDirective],
  selector: 'app-delete-template',
  template: `
    <button
      *appIfPermission="'templates:delete'"
      matButton
      type="button"
      class="enabled:text-error!"
      [disabled]="!templateTitle()"
      (click)="open()"
    >
      Delete template
    </button>
  `,
})
export class DeleteTemplateComponent {
  public readonly templateId = input.required<string>();
  /** Unset while the template is still loading. */
  public readonly templateTitle = input<string | undefined>();
  protected readonly dialogOpen = signal(false);
  private readonly deleteMutation = injectMutation(() =>
    this.rpc.templates.delete.mutationOptions(),
  );
  private readonly dialog = inject(MatDialog);
  private readonly notifications = inject(NotificationService);
  private readonly queryClient = inject(QueryClient);
  private readonly router = inject(Router);
  private readonly rpc = AppRpc.injectClient();

  public async open(menuTrigger?: MatMenuTrigger): Promise<void> {
    const title = this.templateTitle();
    if (title === undefined || this.dialogOpen()) return;
    const templateId = this.templateId();
    this.dialogOpen.set(true);
    try {
      const dialogReference = this.dialog.open<
        DeleteConfirmationDialogComponent,
        DeleteConfirmationDialogData,
        boolean
      >(DeleteConfirmationDialogComponent, {
        data: {
          consequence:
            'The template and its sign-up choices, questions and add-ons will be removed.',
          kind: 'template',
          name: title,
          remove: () => this.deleteTemplate(templateId, title),
        },
        // The mobile menu item disappears as the dialog opens.
        restoreFocus: !menuTrigger,
      });
      const deleted = await firstValueFrom(dialogReference.afterClosed());
      if (!deleted) menuTrigger?.focus();
    } finally {
      this.dialogOpen.set(false);
    }
  }

  private async deleteTemplate(
    templateId: string,
    title: string,
  ): Promise<DeleteOutcome> {
    try {
      await this.deleteMutation.mutateAsync({ id: templateId });
    } catch (error) {
      logger.error('Deleting the template failed', error);
      return deleteFailureOutcome(error, 'template');
    }

    try {
      await this.router.navigate(['/templates']);
    } catch (error) {
      logger.error('Leaving the deleted template failed', error);
    }
    this.notifications.showSuccess(`Template "${title}" was deleted`);
    this.queryClient.removeQueries({
      queryKey: this.rpc.templates.findOne.queryKey({ id: templateId }),
    });
    try {
      await this.queryClient.invalidateQueries(
        this.rpc.queryFilter(['templates', 'groupedByCategory']),
        { throwOnError: true },
      );
    } catch (error) {
      // The template is deleted either way; the list catches up on its next read.
      logger.error('Refreshing templates after delete failed', error);
    }
    return { deleted: true };
  }
}
