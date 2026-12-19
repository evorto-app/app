import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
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

const logger = consola.withTag('app/events/delete');

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule],
  selector: 'app-delete-event',
  template: `
    <button
      matButton
      type="button"
      class="enabled:text-error!"
      [disabled]="disabled() || dialogOpen()"
      (click)="confirmDelete()"
    >
      Delete event
    </button>
  `,
})
export class DeleteEventComponent {
  /** True while another action on the event page is running. */
  public readonly disabled = input(false);
  public readonly eventId = input.required<string>();
  public readonly eventTitle = input.required<string>();
  protected readonly dialogOpen = signal(false);
  private readonly deleteMutation = injectMutation(() =>
    this.rpc.events.delete.mutationOptions(),
  );
  private readonly dialog = inject(MatDialog);
  private readonly notifications = inject(NotificationService);
  private readonly queryClient = inject(QueryClient);
  private readonly router = inject(Router);
  private readonly rpc = AppRpc.injectClient();

  protected async confirmDelete(): Promise<void> {
    if (this.disabled() || this.dialogOpen()) return;
    const eventId = this.eventId();
    const title = this.eventTitle();
    this.dialogOpen.set(true);
    try {
      const dialogReference = this.dialog.open<
        DeleteConfirmationDialogComponent,
        DeleteConfirmationDialogData,
        boolean
      >(DeleteConfirmationDialogComponent, {
        data: {
          consequence:
            'The event and its sign-up choices, questions and add-ons will be removed.',
          kind: 'event',
          name: title,
          remove: () => this.deleteEvent(eventId, title),
        },
      });
      await firstValueFrom(dialogReference.afterClosed());
    } finally {
      this.dialogOpen.set(false);
    }
  }

  private async deleteEvent(
    eventId: string,
    title: string,
  ): Promise<DeleteOutcome> {
    try {
      await this.deleteMutation.mutateAsync({ eventId });
    } catch (error) {
      logger.error('Deleting the event failed', error);
      return deleteFailureOutcome(error, 'event');
    }

    // The event is gone. Leave first so the page never reads the missing
    // event again, then drop what was cached for it.
    try {
      await this.router.navigate(['/events']);
    } catch (error) {
      logger.error('Leaving the deleted event failed', error);
    }
    this.notifications.showSuccess(`Event "${title}" was deleted`);
    this.dropEventQueries(eventId);
    try {
      await Promise.all([
        this.queryClient.invalidateQueries(
          this.rpc.queryFilter(['events', 'eventList']),
          { throwOnError: true },
        ),
        this.queryClient.invalidateQueries(
          this.rpc.queryFilter(['events', 'getPendingReviews']),
          { throwOnError: true },
        ),
      ]);
    } catch (error) {
      // The event is deleted either way; the lists catch up on their next read.
      logger.error('Refreshing event lists after delete failed', error);
    }
    return { deleted: true };
  }

  private dropEventQueries(eventId: string): void {
    for (const queryKey of [
      this.rpc.events.findOne.queryKey({ id: eventId }),
      this.rpc.events.canOrganize.queryKey({ eventId }),
      this.rpc.events.getRegistrationStatus.queryKey({ eventId }),
      this.rpc.events.findGraphForEdit.queryKey({ id: eventId }),
    ]) {
      this.queryClient.removeQueries({ queryKey });
    }
  }
}
