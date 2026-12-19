import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatTooltipModule } from '@angular/material/tooltip';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import {
  faEnvelope,
  faMessageDots,
  faPhone,
} from '@fortawesome/duotone-regular-svg-icons';
import { phoneCallUrl, whatsAppUrl } from '@shared/phone-number';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FontAwesomeModule, MatButtonModule, MatTooltipModule],
  selector: 'app-contact-links',
  templateUrl: './contact-links.component.html',
})
export class ContactLinksComponent {
  readonly compact = input(false);
  readonly email = input<null | string>(null);
  readonly name = input.required<string>();
  readonly phoneNumber = input<null | string>(null);

  protected readonly emailUrl = computed(() => {
    const address = this.email();
    return address
      ? `mailto:${encodeURIComponent(address).replaceAll('%40', '@')}`
      : null;
  });
  protected readonly faEnvelope = faEnvelope;
  protected readonly faMessageDots = faMessageDots;
  protected readonly faPhone = faPhone;
  protected readonly phoneCallUrl = phoneCallUrl;
  protected readonly whatsAppUrl = whatsAppUrl;
}
