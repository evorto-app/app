import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import {
  injectParticipantTime,
  TenantDatePipe,
} from '../core/tenant-date.pipe';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wrap-anywhere' },
  imports: [TenantDatePipe],
  selector: 'app-event-detail-time',
  template: `
    @for (display of participantTime().details; track display.zone) {
      @if (!$first) {
        ·
      }
      {{ instant() | date: 'medium' : display.zone }}{{ display.suffix }}
    }
  `,
})
export class EventDetailTimeComponent {
  readonly instant = input.required<string>();
  protected readonly participantTime = injectParticipantTime();
}
