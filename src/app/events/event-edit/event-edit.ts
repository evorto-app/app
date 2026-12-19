import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { form, FormField, submit } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTimepickerModule } from '@angular/material/timepicker';
import { Router, RouterLink } from '@angular/router';
import { NumberStepperComponent } from '@app/shared/components/controls/number-stepper/number-stepper.component';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faArrowLeft } from '@fortawesome/duotone-regular-svg-icons';
import { MAX_EVENT_ADDON_TYPES } from '@shared/registration-quantity-limits';
import {
  MAX_REGISTRATION_QUESTION_DESCRIPTION_LENGTH,
  MAX_REGISTRATION_QUESTION_TITLE_LENGTH,
  MAX_REGISTRATION_QUESTIONS,
} from '@shared/registration-question-limits';
import { EventEditIconUsage } from '@shared/rpc-contracts/app-rpcs/icons.rpcs';
import {
  injectMutation,
  injectQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { ConfigService } from '../../core/config.service';
import { injectTimezoneLabel } from '../../core/device-timezone.service';
import { AppRpc } from '../../core/effect-rpc-angular-client';
import { getErrorMessage } from '../../core/error-message';
import {
  resolveTenantRuntimeTimezone,
  tenantCurrencyCode,
} from '../../core/tenant-runtime';
import { EditorComponent } from '../../shared/components/controls/editor/editor.component';
import { IconSelectorFieldComponent } from '../../shared/components/controls/icon-selector/icon-selector-field/icon-selector-field.component';
import { LocationSelectorField } from '../../shared/components/controls/location-selector/location-selector-field/location-selector-field';
import { graphHasPaidConfiguration } from '../../shared/components/forms/payment-configuration';
import { EventAddonEditor } from './event-addon-editor';
import {
  advancedEventGraphWarnings,
  createEmptyEventGraphFormModel,
  createEventGraphAddon,
  createEventGraphQuestion,
  createEventGraphRegistrationOption,
  type EventGraphFormModel,
  eventGraphFormToPayload,
  eventGraphRecordToFormModel,
  simpleEventGraphIssue,
} from './event-graph-form.model';
import { eventGraphFormSchemaWithPaymentAvailability } from './event-graph-form.schema';
import {
  EventRegistrationModeDialog,
  type EventRegistrationModeDialogData,
} from './event-registration-mode-dialog';
import { EventRegistrationOptionEditor } from './event-registration-option-editor';

export const eventEditSubmitDisabled = ({
  discountProvidersReady,
  formInvalid,
  formSubmitting,
  graphReadOnly,
  mutationPending,
  paidGraphBlocked,
  taxRatesReady,
}: {
  discountProvidersReady: boolean;
  formInvalid: boolean;
  formSubmitting: boolean;
  graphReadOnly: boolean;
  mutationPending: boolean;
  paidGraphBlocked: boolean;
  taxRatesReady: boolean;
}): boolean =>
  !discountProvidersReady ||
  !taxRatesReady ||
  formInvalid ||
  formSubmitting ||
  graphReadOnly ||
  mutationPending ||
  paidGraphBlocked;

export const eventOptionRemovalBlockReason = (
  model: Pick<EventGraphFormModel, 'addOns' | 'questions'>,
  optionKey: string,
): null | string => {
  if (
    model.questions.some(
      (question) => question.registrationOptionKey === optionKey,
    )
  ) {
    return 'Move or remove the questions attached to this option first.';
  }
  if (
    model.addOns.some((addOn) =>
      addOn.registrationOptions.some(
        (mapping) => mapping.registrationOptionKey === optionKey,
      ),
    )
  ) {
    return 'Remove this sign-up choice from its add-ons first.';
  }
  return null;
};

export const eventEditQueryErrorMessage = (error: unknown): string =>
  getErrorMessage(error, 'The event could not be loaded. Try again.', [
    'EventConflictError',
    'EventNotFoundError',
  ]);

export const eventEditSaveErrorMessage = (error: unknown): string =>
  getErrorMessage(
    error,
    'The save outcome could not be confirmed. Load the page again to check the current event details before trying again.',
    ['EventConflictError', 'EventNotFoundError', 'RpcBadRequestError'],
  );

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NumberStepperComponent,
    EventAddonEditor,
    EventRegistrationOptionEditor,
    EditorComponent,
    FontAwesomeModule,
    FormField,
    IconSelectorFieldComponent,
    LocationSelectorField,
    MatButtonModule,
    MatCheckboxModule,
    MatDatepickerModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatTimepickerModule,
    RouterLink,
  ],
  selector: 'app-event-edit',
  templateUrl: './event-edit.html',
})
export class EventEdit {
  readonly eventId = input.required<string>();

  private readonly config = inject(ConfigService);
  private readonly tenantTimezone = resolveTenantRuntimeTimezone(
    this.config.tenantSignal()?.timezone,
  );
  protected readonly timezoneLabel = injectTimezoneLabel(this.tenantTimezone);
  protected readonly eventModel = signal<EventGraphFormModel>(
    createEmptyEventGraphFormModel(this.tenantTimezone),
  );
  protected readonly advancedWarnings = computed(() =>
    this.eventModel().simpleModeEnabled
      ? []
      : advancedEventGraphWarnings(this.eventModel().registrationOptions),
  );
  private readonly rpc = AppRpc.injectClient();
  protected readonly taxRatesQuery = injectQuery(() =>
    this.rpc.taxRates.listActive.queryOptions(),
  );
  protected readonly availableTaxRates = computed(() =>
    this.taxRatesQuery.isSuccess() && !this.taxRatesQuery.isFetching()
      ? this.taxRatesQuery.data()
      : undefined,
  );
  protected readonly discountProvidersQuery = injectQuery(() =>
    this.rpc.discounts.getTenantProviders.queryOptions(),
  );
  protected readonly discountProvidersReady = computed(
    () =>
      this.discountProvidersQuery.isSuccess() &&
      !this.discountProvidersQuery.isFetching(),
  );
  protected readonly esnEnabled = computed(() => {
    if (
      !this.discountProvidersQuery.isSuccess() ||
      this.discountProvidersQuery.isFetching()
    ) {
      return false;
    }
    return this.discountProvidersQuery
      .data()
      .some(
        (provider) =>
          provider.type === 'esnCard' && provider.status === 'enabled',
      );
  });

  protected readonly eventEditSubmitDisabled = eventEditSubmitDisabled;
  protected readonly stripeConnected = computed(
    () => this.config.tenantSignal()?.paymentsConfigured === true,
  );
  protected readonly eventForm = form(
    this.eventModel,
    eventGraphFormSchemaWithPaymentAvailability(() => this.stripeConnected()),
  );
  protected readonly eventQuery = injectQuery(() =>
    this.rpc.events.findGraphForEdit.queryOptions({ id: this.eventId() }),
  );
  protected readonly faArrowLeft = faArrowLeft;
  protected readonly graphActionMessage = signal<null | string>(null);
  protected readonly iconUsage = computed(() =>
    EventEditIconUsage.make({ eventId: this.eventId() }),
  );
  protected readonly initializedEventId = signal<null | string>(null);
  protected readonly loadBlock = signal<null | string>(null);
  protected readonly maxEventAddonTypes = MAX_EVENT_ADDON_TYPES;
  protected readonly maxRegistrationQuestionDescriptionLength =
    MAX_REGISTRATION_QUESTION_DESCRIPTION_LENGTH;
  protected readonly maxRegistrationQuestions = MAX_REGISTRATION_QUESTIONS;
  protected readonly maxRegistrationQuestionTitleLength =
    MAX_REGISTRATION_QUESTION_TITLE_LENGTH;
  protected readonly modeControlsInteractive = signal(false);
  protected readonly optionChoices = computed(() =>
    this.eventModel().registrationOptions.map((option) => ({
      key: option.key,
      title: option.title,
    })),
  );
  protected readonly stripeConnectionKnown = computed(
    () => this.config.tenantSignal() !== null,
  );
  protected readonly paidControlsUnavailable = computed(
    () => this.stripeConnectionKnown() && !this.stripeConnected(),
  );
  protected readonly paidGraphBlocked = computed(
    () =>
      this.paidControlsUnavailable() &&
      graphHasPaidConfiguration(this.eventModel()),
  );
  protected readonly saveError = signal<null | string>(null);
  protected readonly simpleModeIssue = computed(() =>
    simpleEventGraphIssue(this.eventModel().registrationOptions),
  );
  protected readonly taxRatesReady = computed(
    () => this.availableTaxRates() !== undefined,
  );
  protected readonly taxRateState = computed(() =>
    this.taxRatesQuery.isError()
      ? ('error' as const)
      : this.availableTaxRates() === undefined
        ? ('loading' as const)
        : ('ready' as const),
  );
  protected readonly tenantCurrency = computed(() =>
    tenantCurrencyCode(this.config),
  );

  protected readonly updateEventMutation = injectMutation(() =>
    this.rpc.events.updateGraph.mutationOptions(),
  );
  private readonly dialog = inject(MatDialog);
  private readonly queryClient = inject(QueryClient);
  private readonly router = inject(Router);
  constructor() {
    afterNextRender(() => this.modeControlsInteractive.set(true));

    effect(() => {
      if (!this.eventQuery.isSuccess()) return;
      const event = this.eventQuery.data();
      if (this.initializedEventId() === event.id) return;
      const loadResult = eventGraphRecordToFormModel(
        event,
        this.tenantTimezone,
      );
      untracked(() => {
        if ('error' in loadResult) {
          this.loadBlock.set(loadResult.error);
          this.initializedEventId.set(event.id);
          return;
        }
        this.eventModel.set(loadResult.model);
        this.eventForm().reset();
        this.loadBlock.set(null);
        this.initializedEventId.set(event.id);
      });
    });
  }

  protected addAddOn(): void {
    if (
      this.eventModel().simpleModeEnabled ||
      this.eventModel().addOns.length >= MAX_EVENT_ADDON_TYPES
    ) {
      return;
    }
    const optionKey = this.eventModel().registrationOptions[0]?.key;
    this.eventModel.update((model) => ({
      ...model,
      addOns: [...model.addOns, createEventGraphAddon(optionKey)],
    }));
  }

  protected addAddOnMapping(addOnIndex: number): void {
    this.eventModel.update((model) => {
      const addOn = model.addOns[addOnIndex];
      if (!addOn) return model;
      const mappedKeys = new Set(
        addOn.registrationOptions.map(
          (mapping) => mapping.registrationOptionKey,
        ),
      );
      const optionKey = model.registrationOptions.find(
        (option) => !mappedKeys.has(option.key),
      )?.key;
      if (!optionKey) return model;
      return {
        ...model,
        addOns: model.addOns.map((candidate, index) =>
          index === addOnIndex
            ? {
                ...candidate,
                registrationOptions: [
                  ...candidate.registrationOptions,
                  {
                    includedQuantity: 0,
                    optionalPurchaseQuantity: 1,
                    registrationOptionKey: optionKey,
                  },
                ],
              }
            : candidate,
        ),
      };
    });
  }

  protected addQuestion(): void {
    const optionKey = this.eventModel().registrationOptions[0]?.key;
    if (
      !optionKey ||
      this.eventModel().questions.length >= MAX_REGISTRATION_QUESTIONS
    ) {
      return;
    }
    this.eventModel.update((model) => ({
      ...model,
      questions: [
        ...model.questions,
        createEventGraphQuestion(optionKey, model.questions.length),
      ],
    }));
  }

  protected addRegistrationOption(): void {
    if (this.eventModel().simpleModeEnabled) return;
    this.graphActionMessage.set(null);
    this.eventModel.update((model) => ({
      ...model,
      registrationOptions: [
        ...model.registrationOptions,
        createEventGraphRegistrationOption(model),
      ],
    }));
  }

  protected duplicateQuestion(questionIndex: number): void {
    this.eventModel.update((model) => {
      const source = model.questions[questionIndex];
      if (!source || model.questions.length >= MAX_REGISTRATION_QUESTIONS) {
        return model;
      }
      return {
        ...model,
        questions: [
          ...model.questions,
          {
            ...source,
            id: '',
            key: globalThis.crypto.randomUUID(),
            sortOrder: model.questions.length,
          },
        ],
      };
    });
  }

  protected queryErrorMessage(): string {
    return eventEditQueryErrorMessage(this.eventQuery.error());
  }

  protected removeAddOn(addOnIndex: number): void {
    this.eventModel.update((model) => ({
      ...model,
      addOns: model.addOns.filter((_, index) => index !== addOnIndex),
    }));
  }

  protected removeAddOnMapping(addOnIndex: number, mappingIndex: number): void {
    this.eventModel.update((model) => ({
      ...model,
      addOns: model.addOns.map((addOn, index) =>
        index === addOnIndex
          ? {
              ...addOn,
              registrationOptions: addOn.registrationOptions.filter(
                (_, candidate) => candidate !== mappingIndex,
              ),
            }
          : addOn,
      ),
    }));
  }

  protected removeQuestion(questionIndex: number): void {
    this.eventModel.update((model) => ({
      ...model,
      questions: model.questions.filter((_, index) => index !== questionIndex),
    }));
  }

  protected removeRegistrationOption(optionKey: string): void {
    if (this.eventModel().simpleModeEnabled) return;
    const model = this.eventModel();
    const blockReason = eventOptionRemovalBlockReason(model, optionKey);
    if (blockReason) {
      this.graphActionMessage.set(blockReason);
      return;
    }
    this.graphActionMessage.set(null);
    this.eventModel.update((current) => ({
      ...current,
      registrationOptions: current.registrationOptions.filter(
        (option) => option.key !== optionKey,
      ),
    }));
  }

  protected async requestModeChange(simpleModeEnabled: boolean): Promise<void> {
    const model = this.eventModel();
    if (
      !this.modeControlsInteractive() ||
      model.simpleModeEnabled === simpleModeEnabled ||
      this.loadBlock()
    ) {
      return;
    }
    this.graphActionMessage.set(null);
    if (simpleModeEnabled) {
      const issue = simpleEventGraphIssue(model.registrationOptions);
      if (issue) {
        this.graphActionMessage.set(issue);
        return;
      }
    }

    const dialogReference = this.dialog.open<
      EventRegistrationModeDialog,
      EventRegistrationModeDialogData,
      boolean
    >(EventRegistrationModeDialog, {
      data: {
        from: model.simpleModeEnabled ? 'simple' : 'advanced',
        to: simpleModeEnabled ? 'simple' : 'advanced',
      },
      maxWidth: '36rem',
    });
    const confirmed = await firstValueFrom(dialogReference.afterClosed());
    if (!confirmed) return;
    this.eventModel.update((current) => ({
      ...current,
      simpleModeEnabled,
    }));
  }

  protected async saveEvent(event: Event): Promise<void> {
    event.preventDefault();
    this.saveError.set(null);
    if (
      eventEditSubmitDisabled({
        discountProvidersReady: this.discountProvidersReady(),
        formInvalid: this.eventForm().invalid(),
        formSubmitting: this.eventForm().submitting(),
        graphReadOnly: this.loadBlock() !== null,
        mutationPending: this.updateEventMutation.isPending(),
        paidGraphBlocked: this.paidGraphBlocked(),
        taxRatesReady: this.taxRatesReady(),
      })
    ) {
      return;
    }

    await submit(this.eventForm, async (formState) => {
      if (
        !this.discountProvidersReady() ||
        !this.taxRatesReady() ||
        this.paidGraphBlocked()
      )
        return;
      const formValue = formState().value();
      const payloadResult = eventGraphFormToPayload(
        formValue,
        this.esnEnabled(),
      );
      if ('error' in payloadResult) {
        this.saveError.set(payloadResult.error);
        return;
      }
      let savedEventId: string;
      try {
        const result = await this.updateEventMutation.mutateAsync({
          eventId: this.eventId(),
          ...payloadResult.payload,
        });
        savedEventId = result.id;
      } catch (error) {
        this.saveError.set(eventEditSaveErrorMessage(error));
        return;
      }

      try {
        const filter = this.rpc.queryFilter(['events']);
        const invalidation = this.queryClient.invalidateQueries(filter, {
          throwOnError: true,
        });
        // Invalidation can reject before another active event read settles.
        const siblingReads = this.queryClient
          .getQueryCache()
          .findAll({ ...filter, type: 'active' })
          .filter(
            (query) =>
              !query.isDisabled() &&
              !query.isStatic() &&
              query.state.fetchStatus === 'fetching',
          )
          .map((query) => query.promise);
        const results = await Promise.allSettled([
          invalidation,
          ...siblingReads,
        ]);
        const failures: unknown[] = [];
        for (const result of results) {
          if (result.status === 'rejected') failures.push(result.reason);
        }
        if (failures.length > 0) {
          throw new AggregateError(failures, 'Event follow-up reads failed');
        }
        // The destination may be inactive while editing. Replace any older read
        // and load its canonical cache entry before returning to the detail page.
        const detailQuery = this.rpc.events.findOne.queryOptions({
          id: savedEventId,
        });
        await this.queryClient.cancelQueries({
          exact: true,
          queryKey: detailQuery.queryKey,
        });
        await this.queryClient.fetchQuery(detailQuery);
      } catch {
        this.saveError.set(
          'The event was saved, but its latest details could not be loaded. Load the page again to see the saved event.',
        );
        return;
      }

      const navigationFailureMessage =
        'The event was saved, but its page could not be opened. Open it from the event list.';
      try {
        const opened = await this.router.navigate(['/events', savedEventId]);
        if (!opened) this.saveError.set(navigationFailureMessage);
      } catch {
        this.saveError.set(navigationFailureMessage);
      }
    });
  }
}
