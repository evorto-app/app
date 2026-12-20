import type { TemplateFindOneRecord } from '@shared/rpc-contracts/app-rpcs/templates.rpcs';

import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  input,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatChipsModule } from '@angular/material/chips';
import { MatMenuModule } from '@angular/material/menu';
import { RouterLink, RouterModule } from '@angular/router';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import {
  faArrowLeft,
  faClock,
  faClockFour,
  faEllipsisVertical,
  faPlus,
} from '@fortawesome/duotone-regular-svg-icons';
import { registrationModeLabel } from '@shared/registration-modes';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { AppRpc } from '../../core/effect-rpc-angular-client';
import { holdServerRenderWhile } from '../../core/server-render-pending';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { PriceWithTaxComponent } from '../../shared/components/inclusive-price-label/price-with-tax.component';
import { IfAnyPermissionDirective } from '../../shared/directives/if-any-permission.directive';
import { IfPermissionDirective } from '../../shared/directives/if-permission.directive';
import { RegistrationStartOffsetPipe } from '../../shared/pipes/registration-start-offset.pipe';
import { DeleteTemplateComponent } from '../delete-template/delete-template.component';

export const templateAddonPurchaseTiming = (
  addOn: TemplateFindOneRecord['addOns'][number],
): string => {
  return addOn.allowPurchaseDuringRegistration
    ? 'During registration'
    : 'Unavailable';
};

export const templateRegistrationOptionTitle = (
  template: TemplateFindOneRecord,
  registrationOptionId: string,
): string =>
  template.registrationOptions.find(
    (option) => option.id === registrationOptionId,
  )?.title ?? 'Sign-up choice unavailable';

export const templateDetailsErrorMessage = (error: unknown): string => {
  if (
    typeof error === 'object' &&
    error !== null &&
    Reflect.get(error, '_tag') === 'RpcBadRequestError' &&
    Reflect.get(error, 'reason') === 'templateNotFound'
  ) {
    return 'This template could not be found. Return to Templates and choose an existing template.';
  }
  return 'The template could not be loaded. Try again.';
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    RouterModule,
    MatButtonModule,
    RouterLink,
    FontAwesomeModule,
    MatMenuModule,
    IconComponent,
    MatChipsModule,
    IfPermissionDirective,
    IfAnyPermissionDirective,
    DeleteTemplateComponent,
    RegistrationStartOffsetPipe,
    PriceWithTaxComponent,
  ],
  selector: 'app-template-details',
  styles: ``,
  templateUrl: './template-details.component.html',
})
export class TemplateDetailsComponent {
  protected readonly actionsButton =
    viewChild<ElementRef<HTMLButtonElement>>('actionsButton');
  protected readonly deleteTemplate = viewChild(DeleteTemplateComponent);
  protected readonly faArrowLeft = faArrowLeft;
  protected readonly faClock = faClock;
  protected readonly faClockFour = faClockFour;
  protected readonly faEllipsisVertical = faEllipsisVertical;
  protected readonly faPlus = faPlus;
  protected readonly registrationModeLabel = registrationModeLabel;

  protected readonly registrationOptionTitle = templateRegistrationOptionTitle;
  private readonly rpc = AppRpc.injectClient();
  protected readonly taxRatesQuery = injectQuery(() =>
    this.rpc.taxRates.listActive.queryOptions(),
  );
  protected readonly taxRateById = computed(() => {
    const rates = this.taxRatesQuery.isSuccess()
      ? this.taxRatesQuery.data()
      : [];
    return Object.fromEntries(rates.map((r) => [r.stripeTaxRateId, r]));
  });
  protected readonly templateAddonPurchaseTiming = templateAddonPurchaseTiming;

  protected readonly templateId = input.required<string>();

  protected readonly templateQuery = injectQuery(() =>
    this.rpc.templates.findOne.queryOptions({ id: this.templateId() }),
  );

  constructor() {
    holdServerRenderWhile(
      () => this.templateQuery.isPending() || this.taxRatesQuery.isPending(),
    );
  }

  protected errorMessage(error: unknown): string {
    return templateDetailsErrorMessage(error);
  }

  protected findRateByStripeId(id: null | string | undefined) {
    const map = this.taxRateById();
    return id ? map[id] : undefined;
  }
}
