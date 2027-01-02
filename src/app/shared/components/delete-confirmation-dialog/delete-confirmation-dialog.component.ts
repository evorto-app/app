import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';

import { getErrorMessage } from '../../../core/error-message';

export interface DeleteConfirmationDialogData {
  /** What disappears with the item, in plain language. */
  consequence: string;
  kind: DeleteKind;
  name: string;
  remove: () => Promise<DeleteOutcome>;
}

export type DeleteKind = 'event' | 'template' | 'template category';

export type DeleteOutcome =
  | { deleted: false; message: string; unconfirmed?: boolean }
  | { deleted: true; message?: string };

const definitiveRefusalTags = [
  'EventConflictError',
  'EventNotFoundError',
  'RpcBadRequestError',
  'TemplateCategoryNotFoundError',
] as const;

const listName: Record<DeleteKind, string> = {
  event: 'event list',
  template: 'template list',
  'template category': 'category list',
};

export const deleteConfirmLabel = (kind: DeleteKind): string =>
  kind === 'template category' ? 'Delete category' : `Delete ${kind}`;

/**
 * Turns a failed delete call into something the dialog can show. A refusal
 * from the server is final; anything else leaves the outcome unknown.
 */
export const deleteFailureOutcome = (
  error: unknown,
  kind: DeleteKind,
): DeleteOutcome & { deleted: false } => {
  const tag =
    typeof error === 'object' && error !== null
      ? Reflect.get(error, '_tag')
      : undefined;
  if (tag === 'RpcForbiddenError') {
    return {
      deleted: false,
      message: `You can't delete this ${kind}. Nothing was deleted. Ask an administrator if you need this access.`,
    };
  }
  if (tag === 'RpcUnauthorizedError') {
    return {
      deleted: false,
      message: `Nothing was deleted. Sign in with an account of this organization to delete this ${kind}.`,
    };
  }
  const fallback = `The outcome could not be confirmed. Check the ${listName[kind]} before trying again.`;
  const message = getErrorMessage(error, fallback, definitiveRefusalTags);
  return message === fallback
    ? { deleted: false, message, unconfirmed: true }
    : { deleted: false, message };
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButtonModule,
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatDialogClose,
  ],
  selector: 'app-delete-confirmation-dialog',
  template: `
    <h2 mat-dialog-title>Delete {{ data.kind }} "{{ data.name }}"?</h2>
    <mat-dialog-content>
      @if (!removed()) {
        <p class="body-medium">{{ data.consequence }} This can't be undone.</p>
      }
      @if (message()) {
        <p
          role="alert"
          class="bg-error-container text-on-error-container body-medium mt-4 rounded-lg p-3"
        >
          {{ message() }}
        </p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end" class="gap-2">
      <button
        #closeButton
        matButton
        type="button"
        cdkFocusInitial
        [disabled]="pending()"
        [mat-dialog-close]="removed()"
      >
        {{ closeLabel() }}
      </button>
      @if (canConfirm()) {
        <button
          matButton="filled"
          type="button"
          class="bg-error! text-on-error!"
          [disabled]="pending()"
          (click)="confirm()"
        >
          {{ pending() ? 'Deleting…' : confirmLabel }}
        </button>
      }
    </mat-dialog-actions>
  `,
})
export class DeleteConfirmationDialogComponent {
  protected readonly confirmLabel: string;
  protected readonly data =
    inject<DeleteConfirmationDialogData>(MAT_DIALOG_DATA);
  protected readonly message = signal('');
  protected readonly pending = signal(false);
  protected readonly removed = signal(false);
  /** A definitive refusal or a finished delete must not invite another try. */
  private readonly settled = signal(false);
  protected readonly canConfirm = computed(() => !this.settled());
  protected readonly closeLabel = computed(() =>
    this.settled() || this.message() ? 'Close' : 'Cancel',
  );
  private readonly closeButton = viewChild.required('closeButton', {
    read: ElementRef<HTMLButtonElement>,
  });
  private readonly dialogRef =
    inject<MatDialogRef<DeleteConfirmationDialogComponent, boolean>>(
      MatDialogRef,
    );

  constructor() {
    this.confirmLabel = deleteConfirmLabel(this.data.kind);
    afterRenderEffect(() => {
      if (this.settled() && !this.pending()) {
        this.closeButton().nativeElement.focus();
      }
    });
  }

  protected async confirm(): Promise<void> {
    if (this.pending() || this.settled()) return;
    this.message.set('');
    this.pending.set(true);
    this.dialogRef.disableClose = true;
    try {
      const outcome = await this.data
        .remove()
        .catch((error: unknown) => deleteFailureOutcome(error, this.data.kind));
      if (outcome.deleted) {
        this.removed.set(true);
        if (outcome.message) {
          this.settled.set(true);
          this.message.set(outcome.message);
        } else {
          this.dialogRef.disableClose = false;
          this.dialogRef.close(true);
        }
      } else {
        this.message.set(outcome.message);
        this.settled.set(outcome.unconfirmed !== true);
      }
    } finally {
      this.pending.set(false);
      this.dialogRef.disableClose = false;
    }
  }
}
