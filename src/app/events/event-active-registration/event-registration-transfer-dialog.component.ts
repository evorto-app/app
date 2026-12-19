import { Clipboard } from '@angular/cdk/clipboard';
import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';

import {
  injectTimezoneSuffix,
  TenantDatePipe,
} from '../../core/tenant-date.pipe';

export interface EventRegistrationTransferDialogData {
  readonly claimCode: string;
  readonly claimPageUrl: string;
  readonly expiresAt: string;
  readonly status: 'open';
}

type CopiedTransferValue = 'code' | 'page';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TenantDatePipe,
    MatButtonModule,
    MatDialogActions,
    MatDialogClose,
    MatDialogContent,
    MatDialogTitle,
    MatFormFieldModule,
    MatInputModule,
  ],
  selector: 'app-event-registration-transfer-dialog',
  templateUrl: './event-registration-transfer-dialog.component.html',
})
export class EventRegistrationTransferDialogComponent {
  protected readonly timezoneSuffix = injectTimezoneSuffix();
  protected readonly copied = signal<CopiedTransferValue | null>(null);
  protected readonly copyError = signal(false);
  protected readonly data =
    inject<EventRegistrationTransferDialogData>(MAT_DIALOG_DATA);
  private readonly clipboard = inject(Clipboard);

  protected copy(value: string, copiedValue: CopiedTransferValue): void {
    this.copyError.set(false);
    if (!this.clipboard.copy(value)) {
      this.copied.set(null);
      this.copyError.set(true);
      return;
    }
    this.copied.set(copiedValue);
  }
}
