import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { AppRpc } from '../../core/effect-rpc-angular-client';
import { EventMoneySummaryComponent } from '../event-money-summary/event-money-summary.component';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EventMoneySummaryComponent, MatButtonModule, RouterLink],
  selector: 'app-event-finance-summary',
  templateUrl: './event-finance-summary.component.html',
})
export class EventFinanceSummaryComponent {
  /** Bound from the `:eventId` route parameter. */
  readonly eventId = input.required<string>();

  private readonly rpc = AppRpc.injectClient();
  protected readonly eventQuery = injectQuery(() =>
    this.rpc.events.findOne.queryOptions({ id: this.eventId() }),
  );
}
