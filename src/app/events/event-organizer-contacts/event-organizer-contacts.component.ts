import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { AppRpc } from '../../core/effect-rpc-angular-client';
import { ContactLinksComponent } from '../contact-links/contact-links.component';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ContactLinksComponent, MatButtonModule],
  selector: 'app-event-organizer-contacts',
  templateUrl: './event-organizer-contacts.component.html',
})
export class EventOrganizerContactsComponent {
  readonly eventId = input.required<string>();

  private readonly rpc = AppRpc.injectClient();
  protected readonly organizersQuery = injectQuery(() => ({
    ...this.rpc.eventContacts.organizers.queryOptions({
      eventId: this.eventId(),
    }),
    // Shared numbers must not stay cached once the page is left.
    gcTime: 0,
  }));
}
