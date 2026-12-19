import { Clipboard } from '@angular/cdk/clipboard';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  inject,
  input,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faShareNodes } from '@fortawesome/duotone-regular-svg-icons';

import { NotificationService } from '../../core/notification.service';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mt-2 -ml-3 block' },
  imports: [FontAwesomeModule, MatButtonModule],
  selector: 'app-event-share-button',
  template: `
    <button
      mat-button
      type="button"
      [disabled]="!interactive() || sharing()"
      [disabledInteractive]="interactive()"
      (click)="share()"
    >
      <fa-duotone-icon matButtonIcon class="mat-icon" [icon]="faShareNodes" />
      Share
    </button>
  `,
})
export class EventShareButtonComponent {
  readonly event = input.required<{ id: string; title: string }>();
  protected readonly faShareNodes = faShareNodes;
  protected readonly interactive = signal(false);
  protected readonly sharing = signal(false);
  private readonly clipboard = inject(Clipboard);
  private readonly document = inject(DOCUMENT);
  private readonly notifications = inject(NotificationService);

  constructor() {
    afterNextRender(() => this.interactive.set(true));
  }

  protected async share(): Promise<void> {
    if (!this.interactive() || this.sharing()) return;

    const { id, title } = this.event();
    const url = new URL(
      `/events/${encodeURIComponent(id)}`,
      this.document.baseURI,
    ).toString();
    const navigator = this.document.defaultView?.navigator;
    if (!navigator || !('share' in navigator)) {
      this.copyLink(url);
      return;
    }

    this.sharing.set(true);
    try {
      await navigator.share({ title, url });
    } catch (error) {
      // Closing the share sheet is a decision, not a failure.
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        this.copyLink(url);
      }
    } finally {
      this.sharing.set(false);
    }
  }

  private copyLink(url: string): void {
    if (this.clipboard.copy(url)) {
      this.notifications.showSuccess('Link copied');
    } else {
      this.notifications.showError(
        'The link could not be copied. Copy it from the address bar.',
      );
    }
  }
}
