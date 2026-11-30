import { CurrencyPipe } from '@angular/common';
import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { NumberStepperComponent } from '@app/shared/components/controls/number-stepper/number-stepper.component';
import { MAX_REGISTRATION_GUESTS } from '@shared/registration-quantity-limits';
import { MAX_REGISTRATION_ANSWER_LENGTH } from '@shared/registration-question-limits';
import {
  injectMutation,
  injectQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { interval, map } from 'rxjs';

import { AppRpc } from '../../core/effect-rpc-angular-client';
import { getErrorMessage } from '../../core/error-message';
import {
  TENANT_DATE_PIPE_TIMEZONE,
  TenantDatePipe,
} from '../../core/tenant-date.pipe';
import { PriceWithTaxComponent } from '../../shared/components/inclusive-price-label/price-with-tax.component';

export interface EventRegistrationAddonView {
  allowPurchaseDuringRegistration: boolean;
  id: string;
  isPaid: boolean;
  maxQuantityPerUser: number;
  price: number;
  registrationOptions: readonly {
    includedQuantity: number;
    optionalPurchaseQuantity: number;
    registrationOptionId: string;
  }[];
  taxRateDisplayName?: null | string;
  taxRatePercentage?: null | string;
  title: string;
  totalAvailableQuantity: number;
}

export interface EventRegistrationOptionView {
  appliedDiscountType?: 'esnCard' | null;
  closeRegistrationTime: string;
  confirmedSpots: number;
  description: null | string;
  discountApplied?: boolean;
  effectivePrice?: number;
  esnCardDiscountedPrice?: null | number;
  eventId: string;
  id: string;
  isPaid: boolean;
  openRegistrationTime: string;
  organizingRegistration: boolean;
  price: number;
  questions: readonly {
    description: null | string;
    id: string;
    required: boolean;
    sortOrder: number;
    title: string;
  }[];
  registrationMode: 'application' | 'fcfs';
  reservedSpots: number;
  spots: number;
  taxRateDisplayName?: null | string;
  taxRatePercentage?: null | string;
  title: string;
}

export type RegistrationAvailability = 'open' | 'tooEarly' | 'tooLate';

export const registrationOptionActionCopy = (
  option: Pick<EventRegistrationOptionView, 'registrationMode'>,
) =>
  option.registrationMode === 'application'
    ? {
        actionSuffix: 'apply',
        helperText: 'Approval required. Any payment follows approval.',
        primaryAction: 'Apply',
      }
    : {
        actionSuffix: 'sign up',
        helperText: null,
        primaryAction: 'Sign up',
      };

export const registrationOptionIsFull = (
  option: Pick<
    EventRegistrationOptionView,
    'confirmedSpots' | 'reservedSpots' | 'spots'
  >,
): boolean => option.confirmedSpots + option.reservedSpots >= option.spots;

export const registrationOptionCanJoinWaitlist = (
  option: Pick<
    EventRegistrationOptionView,
    | 'confirmedSpots'
    | 'organizingRegistration'
    | 'registrationMode'
    | 'reservedSpots'
    | 'spots'
  >,
): boolean =>
  !option.organizingRegistration &&
  option.registrationMode === 'fcfs' &&
  registrationOptionIsFull(option);

export const registrationOptionAvailableSpots = (
  option: Pick<
    EventRegistrationOptionView,
    'confirmedSpots' | 'reservedSpots' | 'spots'
  >,
): number =>
  Math.max(0, option.spots - option.confirmedSpots - option.reservedSpots);

export const registrationOptionSelectedTotalPrice = (
  option: Pick<EventRegistrationOptionView, 'effectivePrice' | 'price'>,
  guestCount: number,
): number => {
  const buyerPrice = option.effectivePrice ?? option.price;
  return buyerPrice + option.price * Math.max(0, guestCount);
};

export const registrationAddonPurchasePayload = (
  addOns: readonly Pick<
    EventRegistrationAddonView,
    'allowPurchaseDuringRegistration' | 'id' | 'registrationOptions'
  >[],
  selections: Readonly<Record<string, number>>,
  registrationOptionId: string,
): { addOnId: string; quantity: number }[] =>
  addOns
    .filter(
      (addOn) =>
        addOn.allowPurchaseDuringRegistration &&
        addOn.registrationOptions.some(
          (option) =>
            option.registrationOptionId === registrationOptionId &&
            option.optionalPurchaseQuantity > 0,
        ),
    )
    .map((addOn) => ({
      addOnId: addOn.id,
      quantity: Math.max(0, Math.trunc(selections[addOn.id] ?? 0)),
    }))
    .filter((addOn) => addOn.quantity > 0);

export const registrationAddonMaxSelectableQuantity = (
  addOn: Pick<
    EventRegistrationAddonView,
    | 'allowPurchaseDuringRegistration'
    | 'maxQuantityPerUser'
    | 'registrationOptions'
    | 'totalAvailableQuantity'
  >,
  registrationOptionId: string,
): number => {
  const attachment = addOn.registrationOptions.find(
    (option) => option.registrationOptionId === registrationOptionId,
  );

  if (
    !addOn.allowPurchaseDuringRegistration ||
    !attachment ||
    attachment.optionalPurchaseQuantity <= 0
  ) {
    return 0;
  }

  return Math.min(
    attachment.optionalPurchaseQuantity,
    Math.max(0, addOn.maxQuantityPerUser),
    Math.max(0, addOn.totalAvailableQuantity - attachment.includedQuantity),
  );
};

export const registrationAddonIsSoldOut = (
  addOn: Pick<
    EventRegistrationAddonView,
    | 'allowPurchaseDuringRegistration'
    | 'maxQuantityPerUser'
    | 'registrationOptions'
    | 'totalAvailableQuantity'
  >,
  registrationOptionId: string,
): boolean => {
  const attachment = addOn.registrationOptions.find(
    (option) => option.registrationOptionId === registrationOptionId,
  );

  return (
    addOn.allowPurchaseDuringRegistration &&
    attachment !== undefined &&
    attachment.optionalPurchaseQuantity > 0 &&
    registrationAddonMaxSelectableQuantity(addOn, registrationOptionId) === 0
  );
};

export const registrationAddonSoldOutLabel = (
  includedQuantity: number,
): 'Extra items sold out' | 'Sold out' =>
  includedQuantity > 0 ? 'Extra items sold out' : 'Sold out';

export const registrationAddonSelectedTotalPrice = (
  addOns: readonly Pick<
    EventRegistrationAddonView,
    'allowPurchaseDuringRegistration' | 'id' | 'price' | 'registrationOptions'
  >[],
  selections: Readonly<Record<string, number>>,
  registrationOptionId: string,
): number => {
  let total = 0;

  for (const addOn of addOns) {
    if (!addOn.allowPurchaseDuringRegistration) continue;
    const attachment = addOn.registrationOptions.find(
      (option) => option.registrationOptionId === registrationOptionId,
    );
    if (!attachment || attachment.optionalPurchaseQuantity <= 0) continue;
    total += addOn.price * Math.max(0, Math.trunc(selections[addOn.id] ?? 0));
  }

  return total;
};

export const registrationQuestionAnswerPayload = (
  option: Pick<EventRegistrationOptionView, 'questions'>,
  answers: Readonly<Record<string, string>>,
): { answer: string; questionId: string }[] =>
  option.questions
    .map((question) => ({
      answer: (answers[question.id] ?? '').trim(),
      questionId: question.id,
    }))
    .filter((answer) => answer.answer.length > 0);

export const registrationWriteErrorMessage = (error: unknown): string =>
  getErrorMessage(error, "We couldn't complete this request. Try again.", [
    'EventRegistrationConflictError',
    'EventRegistrationNotFoundError',
  ]);

export const registrationQuestionsMissingRequired = (
  option: Pick<EventRegistrationOptionView, 'questions'>,
  answers: Readonly<Record<string, string>>,
): boolean =>
  option.questions.some(
    (question) => question.required && !(answers[question.id] ?? '').trim(),
  );

export const registrationQuestionsHaveOverlongAnswers = (
  option: Pick<EventRegistrationOptionView, 'questions'>,
  answers: Readonly<Record<string, string>>,
): boolean =>
  option.questions.some(
    (question) =>
      (answers[question.id] ?? '').length > MAX_REGISTRATION_ANSWER_LENGTH,
  );

export const registrationOptionWriteActionDisabled = (input: {
  answersTooLong: boolean;
  controlsInteractive: boolean;
  missingRequiredAnswers?: boolean;
  mutationPending: boolean;
}): boolean =>
  input.answersTooLong === true ||
  !input.controlsInteractive ||
  input.mutationPending ||
  input.missingRequiredAnswers === true;

export const registrationOptionAvailability = (
  option: Pick<
    EventRegistrationOptionView,
    'closeRegistrationTime' | 'openRegistrationTime'
  >,
  currentTime: Date,
): RegistrationAvailability => {
  if (new Date(option.openRegistrationTime) > currentTime) {
    return 'tooEarly';
  }
  if (new Date(option.closeRegistrationTime) < currentTime) {
    return 'tooLate';
  }
  return 'open';
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.aria-busy]': '!controlsInteractive() || mutationPending()',
  },
  imports: [
    NumberStepperComponent,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    CurrencyPipe,
    TenantDatePipe,
    PriceWithTaxComponent,
  ],
  selector: 'app-event-registration-option',
  styles: ``,
  templateUrl: './event-registration-option.component.html',
})
export class EventRegistrationOptionComponent {
  public readonly addOns = input<readonly EventRegistrationAddonView[]>([]);
  public readonly registrationOption =
    input.required<EventRegistrationOptionView>();
  protected readonly addonSoldOutLabel = registrationAddonSoldOutLabel;
  protected readonly actionCopy = computed(() =>
    registrationOptionActionCopy(this.registrationOption()),
  );
  private readonly rpc = AppRpc.injectClient();
  protected readonly authenticationQuery = injectQuery(() =>
    this.rpc.config.isAuthenticated.queryOptions(),
  );
  protected readonly availableSpots = computed(() =>
    registrationOptionAvailableSpots(this.registrationOption()),
  );
  protected readonly controlsInteractive = signal(false);
  protected readonly full = computed(() => {
    const option = this.registrationOption();
    return (
      option.registrationMode !== 'application' &&
      registrationOptionIsFull(option)
    );
  });
  protected readonly guestCount = signal(0);
  protected readonly maxGuestCount = computed(() =>
    this.registrationOption().organizingRegistration
      ? 0
      : Math.min(
          MAX_REGISTRATION_GUESTS,
          Math.max(0, this.availableSpots() - 1),
        ),
  );
  protected readonly maxRegistrationAnswerLength =
    MAX_REGISTRATION_ANSWER_LENGTH;
  protected readonly registrationMutation = injectMutation(() =>
    this.rpc.events.registerForEvent.mutationOptions(),
  );
  protected readonly waitlistMutation = injectMutation(() =>
    this.rpc.events.joinWaitlist.mutationOptions(),
  );
  protected readonly mutationPending = computed(
    () =>
      this.registrationMutation.isPending() ||
      this.waitlistMutation.isPending(),
  );
  private readonly addonSelections = signal<Record<string, number>>({});
  protected readonly selectedAddonTotalPrice = computed(() =>
    registrationAddonSelectedTotalPrice(
      this.addOns(),
      this.addonSelections(),
      this.registrationOption().id,
    ),
  );
  protected readonly selectedGuestCount = computed(() =>
    Math.min(this.guestCount(), this.maxGuestCount()),
  );
  protected readonly selectedTotalPrice = computed(() => {
    return (
      registrationOptionSelectedTotalPrice(
        this.registrationOption(),
        this.selectedGuestCount(),
      ) + this.selectedAddonTotalPrice()
    );
  });
  protected readonly paymentDueDuringRegistration = computed(
    () =>
      this.registrationOption().registrationMode !== 'application' &&
      this.selectedTotalPrice() > 0,
  );
  private currentTime = toSignal(interval(1000).pipe(map(() => new Date())), {
    initialValue: new Date(),
  });
  protected registrationOpen = computed(() => {
    return registrationOptionAvailability(
      this.registrationOption(),
      this.currentTime(),
    );
  });
  protected readonly registrationOptionWriteActionDisabled =
    registrationOptionWriteActionDisabled;
  private readonly registrationQuestionAnswers = signal<Record<string, string>>(
    {},
  );
  protected readonly registrationQuestionAnswersMissingRequired = computed(() =>
    registrationQuestionsMissingRequired(
      this.registrationOption(),
      this.registrationQuestionAnswers(),
    ),
  );
  protected readonly registrationQuestionAnswersTooLong = computed(() =>
    registrationQuestionsHaveOverlongAnswers(
      this.registrationOption(),
      this.registrationQuestionAnswers(),
    ),
  );
  protected readonly selectedSpotCount = computed(
    () => this.selectedGuestCount() + 1,
  );
  protected readonly taxRateInfo = computed(() => {
    const option = this.registrationOption();
    return {
      displayName: option.taxRateDisplayName ?? null,
      percentage: option.taxRatePercentage ?? null,
    };
  });

  protected readonly waitlistAvailable = computed(() => {
    return registrationOptionCanJoinWaitlist(this.registrationOption());
  });

  protected readonly timezone = inject(TENANT_DATE_PIPE_TIMEZONE);
  protected readonly openingCountdown = computed(() => {
    const seconds = Math.max(
      0,
      (new Date(this.registrationOption().openRegistrationTime).getTime() -
        this.currentTime().getTime()) /
        1000,
    );
    const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'always' });
    if (seconds >= 86_400)
      return formatter.format(Math.round(seconds / 86_400), 'day');
    if (seconds >= 3600)
      return formatter.format(Math.round(seconds / 3600), 'hour');
    return formatter.format(Math.max(1, Math.ceil(seconds / 60)), 'minute');
  });
  private readonly writeFeedback =
    viewChild<ElementRef<HTMLElement>>('writeFeedback');
  private queryClient = inject(QueryClient);

  constructor() {
    afterNextRender(() => this.controlsInteractive.set(true));
    afterRenderEffect(() => {
      const feedback = this.writeFeedback();
      if (!feedback) return;
      feedback.nativeElement.focus({ preventScroll: true });
      feedback.nativeElement.scrollIntoView({ block: 'nearest' });
    });
  }

  addonIncludedQuantity(addOn: EventRegistrationAddonView): number {
    return (
      addOn.registrationOptions.find(
        (option) =>
          option.registrationOptionId === this.registrationOption().id,
      )?.includedQuantity ?? 0
    );
  }

  addonMaxQuantity(addOn: EventRegistrationAddonView): number {
    return registrationAddonMaxSelectableQuantity(
      addOn,
      this.registrationOption().id,
    );
  }

  addonQuantity(addOnId: string): number {
    return this.addonSelections()[addOnId] ?? 0;
  }

  addonSoldOut(addOn: EventRegistrationAddonView): boolean {
    return registrationAddonIsSoldOut(addOn, this.registrationOption().id);
  }

  addonTaxRate(addOn: {
    taxRateDisplayName?: null | string;
    taxRatePercentage?: null | string;
  }) {
    return addOn.taxRateDisplayName && addOn.taxRatePercentage
      ? {
          displayName: addOn.taxRateDisplayName,
          percentage: addOn.taxRatePercentage,
        }
      : undefined;
  }

  joinWaitlist(registrationOption: { eventId: string; id: string }) {
    if (
      this.registrationOpen() !== 'open' ||
      registrationOptionWriteActionDisabled({
        answersTooLong: this.registrationQuestionAnswersTooLong(),
        controlsInteractive: this.controlsInteractive(),
        missingRequiredAnswers:
          this.registrationQuestionAnswersMissingRequired(),
        mutationPending: this.mutationPending(),
      })
    ) {
      return;
    }

    this.waitlistMutation.mutate(
      {
        answers: registrationQuestionAnswerPayload(
          this.registrationOption(),
          this.registrationQuestionAnswers(),
        ),
        eventId: registrationOption.eventId,
        registrationOptionId: registrationOption.id,
      },
      {
        onSuccess: async () => {
          await this.refreshRegistrationState(registrationOption.eventId);
        },
      },
    );
  }

  register(registrationOption: { eventId: string; id: string }) {
    if (
      this.registrationOpen() !== 'open' ||
      registrationOptionWriteActionDisabled({
        answersTooLong: this.registrationQuestionAnswersTooLong(),
        controlsInteractive: this.controlsInteractive(),
        missingRequiredAnswers:
          this.registrationQuestionAnswersMissingRequired(),
        mutationPending: this.mutationPending(),
      })
    ) {
      return;
    }

    this.registrationMutation.mutate(
      {
        addOns: registrationAddonPurchasePayload(
          this.addOns(),
          this.addonSelections(),
          registrationOption.id,
        ),
        answers: registrationQuestionAnswerPayload(
          this.registrationOption(),
          this.registrationQuestionAnswers(),
        ),
        eventId: registrationOption.eventId,
        guestCount: this.selectedGuestCount(),
        registrationOptionId: registrationOption.id,
      },
      {
        onSuccess: async () => {
          await this.refreshRegistrationState(registrationOption.eventId);
        },
      },
    );
  }

  registrationQuestionAnswer(questionId: string): string {
    return this.registrationQuestionAnswers()[questionId] ?? '';
  }

  updateAddonQuantity(addOn: EventRegistrationAddonView, event: Event) {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) {
      return;
    }
    const parsed = Number.parseInt(input.value, 10);
    const nextQuantity = Math.max(
      0,
      Math.min(Number.isNaN(parsed) ? 0 : parsed, this.addonMaxQuantity(addOn)),
    );
    this.addonSelections.update((selections) => ({
      ...selections,
      [addOn.id]: nextQuantity,
    }));
  }

  updateGuestCount(event: Event) {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) {
      return;
    }
    const nextGuestCount = Number.parseInt(input.value, 10);
    const boundedGuestCount = Math.max(
      0,
      Math.min(
        Number.isNaN(nextGuestCount) ? 0 : nextGuestCount,
        this.maxGuestCount(),
      ),
    );
    this.guestCount.set(boundedGuestCount);
    input.value = String(boundedGuestCount);
  }

  updateRegistrationQuestionAnswer(questionId: string, event: Event) {
    const input = event.target;
    if (
      !(input instanceof HTMLInputElement) &&
      !(input instanceof HTMLTextAreaElement)
    ) {
      return;
    }
    this.registrationQuestionAnswers.update((answers) => ({
      ...answers,
      [questionId]: input.value,
    }));
  }

  protected errorMessage(error: unknown): string {
    return registrationWriteErrorMessage(error);
  }

  private async refreshRegistrationState(eventId: string): Promise<void> {
    await Promise.all([
      this.queryClient.invalidateQueries(
        this.rpc.queryFilter(['events', 'eventList']),
      ),
      this.queryClient.invalidateQueries({
        queryKey: this.rpc.events.getRegistrationStatus.queryKey({ eventId }),
      }),
      this.queryClient.invalidateQueries({
        queryKey: this.rpc.events.findOne.queryKey({ id: eventId }),
      }),
      this.queryClient.invalidateQueries({
        queryKey: this.rpc.events.canOrganize.queryKey({ eventId }),
      }),
      this.queryClient.invalidateQueries({
        queryKey: this.rpc.users.canUseScanner.queryKey(),
      }),
      this.queryClient.invalidateQueries({
        queryKey: this.rpc.users.events.queryKey(),
      }),
    ]);
  }
}
