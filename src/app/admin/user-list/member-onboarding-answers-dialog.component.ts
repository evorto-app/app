import {
  ChangeDetectionStrategy,
  Component,
  inject,
  Injectable,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogTitle,
} from '@angular/material/dialog';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { AppRpc } from '../../core/effect-rpc-angular-client';
import {
  injectTimezoneSuffix,
  TenantDatePipe,
} from '../../core/tenant-date.pipe';

export interface MemberOnboardingAnswersDialogData {
  readonly memberName: string;
  readonly userId: string;
}

@Injectable({ providedIn: 'root' })
export class MemberOnboardingAnswersOperations {
  private readonly rpc = AppRpc.injectClient();

  findAnswers(userId: string) {
    return this.rpc.users.getOnboardingAnswers.queryOptions({ userId });
  }
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButtonModule,
    MatDialogActions,
    MatDialogClose,
    MatDialogContent,
    MatDialogTitle,
    TenantDatePipe,
  ],
  selector: 'app-member-onboarding-answers-dialog',
  templateUrl: './member-onboarding-answers-dialog.component.html',
})
export class MemberOnboardingAnswersDialogComponent {
  protected readonly data =
    inject<MemberOnboardingAnswersDialogData>(MAT_DIALOG_DATA);
  protected readonly timezoneSuffix = injectTimezoneSuffix();
  private readonly operations = inject(MemberOnboardingAnswersOperations);
  protected readonly answersQuery = injectQuery(() =>
    this.operations.findAnswers(this.data.userId),
  );
}
