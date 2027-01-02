import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DOCUMENT,
  effect,
  inject,
  Injectable,
  signal,
} from '@angular/core';
import {
  apply,
  applyEach,
  disabled,
  form,
  FormField,
  maxLength,
  readonly,
  required,
  schema,
  submit,
  validate,
} from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { FontAwesomeModule } from '@fortawesome/angular-fontawesome';
import { faPlus, faTrashCan } from '@fortawesome/duotone-regular-svg-icons';
import { TenantOnboardingIdentityChangedError } from '@shared/rpc-contracts/app-rpcs/onboarding.errors';
import {
  injectMutation,
  injectQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { consola } from 'consola/browser';

import {
  RpcForbiddenError,
  RpcUnauthorizedError,
} from '../../../shared/errors/rpc-errors';
import { tenantOnboardingSettingsSnapshot } from '../../../shared/rpc-contracts/app-rpcs/onboarding.rpcs';
import { AppRpc } from '../../core/effect-rpc-angular-client';
import { getErrorMessage } from '../../core/error-message';
import { NotificationService } from '../../core/notification.service';
import {
  isTenantSettingsConflict,
  readTenantSettings,
} from '../settings/settings-form';

interface OnboardingQuestionFormModel {
  id: null | string;
  optionsText: string;
  prompt: string;
  type: 'selection' | 'shortText';
}

interface OnboardingSettingsFormModel {
  privacyPolicyText: string;
  privacyPolicyUrl: string;
  questions: OnboardingQuestionFormModel[];
}

export const onboardingOptionsFromText = (optionsText: string): string[] => [
  ...new Set(
    optionsText
      .split('\n')
      .map((option) => option.trim())
      .filter(Boolean),
  ),
];

export const onboardingOptionsValidationMessage = (
  optionsText: string,
): string | undefined => {
  const options = onboardingOptionsFromText(optionsText);
  if (options.some((option) => option.length > 80)) {
    return 'Each choice must be 80 characters or fewer.';
  }
  if (options.length < 2 || options.length > 20) {
    return 'Add between 2 and 20 choices.';
  }
  return;
};

const questionSchema = schema<OnboardingQuestionFormModel>((question) => {
  required(question.prompt, { message: 'Enter a question.' });
  maxLength(question.prompt, 200, {
    message: 'Use 200 characters or fewer.',
  });
  validate(question.optionsText, ({ value, valueOf }) => {
    if (valueOf(question.type) === 'shortText') return;
    const message = onboardingOptionsValidationMessage(value());
    return message ? { kind: 'selectionOptions', message } : undefined;
  });
});

const settingsSchema = schema<OnboardingSettingsFormModel>((settings) => {
  applyEach(settings.questions, questionSchema);
  validate(settings.privacyPolicyText, ({ value, valueOf }) =>
    value().trim() || valueOf(settings.privacyPolicyUrl).trim()
      ? undefined
      : {
          kind: 'required',
          message: 'Add privacy policy text or a privacy policy web address.',
        },
  );
});

export const onboardingPublishNotice = (result: {
  affectedUsers: number;
  policyChanged: boolean;
  policyVersion: number;
  questionsChanged: boolean;
}): string => {
  if (result.policyChanged) {
    return `Privacy policy updated. ${result.affectedUsers} members must accept the new policy before continuing.`;
  }
  if (result.questionsChanged) {
    return 'Questions updated. Members who have not answered them will be asked before continuing.';
  }
  return 'No changes to publish';
};

@Injectable({ providedIn: 'root' })
export class OnboardingSettingsOperations {
  private readonly document = inject(DOCUMENT);
  private readonly rpc = AppRpc.injectClient();

  continueOnboarding() {
    this.document.location.assign(
      '/create-account?redirectUrl=%2Fadmin%2Fonboarding',
    );
  }

  publishSettings() {
    return this.rpc.onboarding.publishSettings.mutationOptions();
  }

  requirements() {
    return this.rpc.onboarding.requirements.call();
  }

  settings() {
    return this.rpc.onboarding.adminSettings.queryOptions();
  }

  settingsFilter() {
    return this.rpc.queryFilter(['onboarding', 'adminSettings']);
  }
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FontAwesomeModule,
    FormField,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
  ],
  selector: 'app-onboarding-settings',
  templateUrl: './onboarding-settings.component.html',
})
export class OnboardingSettingsComponent {
  protected readonly continuationRequired = signal(false);
  protected readonly faPlus = faPlus;
  protected readonly faTrashCan = faTrashCan;
  protected readonly initialized = signal(false);
  protected readonly publicationFeedback = signal<null | string>(null);
  protected readonly publicationLock = signal<
    'copy' | 'denied' | 'published' | 'publishing' | 'reload' | null
  >(null);
  protected readonly publicationLocked = computed(
    () => this.publicationLock() !== null,
  );
  private readonly operations = inject(OnboardingSettingsOperations);
  protected readonly publishMutation = injectMutation(() =>
    this.operations.publishSettings(),
  );
  private readonly model = signal<OnboardingSettingsFormModel>({
    privacyPolicyText: '',
    privacyPolicyUrl: '',
    questions: [],
  });
  protected readonly settingsForm = form(this.model, (settings) => {
    apply(settings, settingsSchema);
    disabled(settings, {
      when: () => this.publicationLocked() && this.publicationLock() !== 'copy',
    });
    readonly(settings, { when: () => this.publicationLock() === 'copy' });
    applyEach(settings.questions, (question) => {
      disabled(question.type, { when: () => this.publicationLocked() });
    });
  });
  protected readonly settingsQuery = injectQuery(() =>
    this.operations.settings(),
  );
  private handledReadErrors = 0;
  private accessCheck = 0;
  private recovery: 'checking' | 'copy' | 'denied' = 'denied';
  protected readonly accessHidden = signal(false);
  private editor: undefined | { tenantId: string; userId: null | string };
  private expectedSettings: null | ReturnType<
    typeof tenantOnboardingSettingsSnapshot
  > = null;
  private readonly logger = consola.withTag('app/onboarding-settings');
  private readonly notifications = inject(NotificationService);
  private readonly queryClient = inject(QueryClient);

  constructor() {
    effect(() => {
      const loaded = this.settingsQuery.data();
      if (
        loaded &&
        this.editor &&
        (loaded.userId !== this.editor.userId ||
          loaded.tenantId !== this.editor.tenantId)
      ) {
        this.discardDraft();
        return;
      }
      // A failed background read can retain the last successful settings.
      const errors = this.settingsQuery.errorUpdateCount();
      if (this.editor && errors !== this.handledReadErrors) {
        this.handledReadErrors = errors;
        const error = this.settingsQuery.error();
        if (error instanceof RpcUnauthorizedError) {
          this.discardDraft();
          return;
        }
        if (error instanceof RpcForbiddenError) {
          const lock = this.publicationLock();
          void this.handleForbidden(
            lock === 'publishing' || lock === 'published',
          );
          return;
        }
      }
      if (this.publicationLocked() || this.initialized()) return;
      if (!this.settingsQuery.isSuccess()) return;
      const settings = this.settingsQuery.data();
      this.editor = { tenantId: settings.tenantId, userId: settings.userId };
      this.expectedSettings = tenantOnboardingSettingsSnapshot(settings);
      this.model.set({
        privacyPolicyText: settings.policy?.privacyPolicyText ?? '',
        privacyPolicyUrl: settings.policy?.privacyPolicyUrl ?? '',
        questions: settings.questions.map((question) => ({
          id: question.id,
          optionsText: question.options.join('\n'),
          prompt: question.prompt,
          type: question.type,
        })),
      });
      if (!settings.userId) {
        this.publicationLock.set('copy');
        this.publicationFeedback.set(
          'Sign in with an organization account to publish changes to this setup.',
        );
      }
      this.initialized.set(true);
    });
  }

  private discardDraft() {
    this.editor = undefined;
    this.expectedSettings = null;
    this.initialized.set(false);
    this.model.set({
      privacyPolicyText: '',
      privacyPolicyUrl: '',
      questions: [],
    });
    this.publicationLock.set('denied');
    this.continuationRequired.set(false);
    this.publicationFeedback.set(
      'Your account or organization changed. We discarded your draft. Load the saved setup to continue.',
    );
  }

  private async handleForbidden(preservePublication = false) {
    const check = ++this.accessCheck;
    this.recovery = 'checking';
    this.accessHidden.set(true);
    if (!preservePublication) {
      this.publicationLock.set('denied');
      this.continuationRequired.set(false);
      this.publicationFeedback.set(null);
    }
    const current = await this.operations
      .requirements()
      .catch((error: unknown) => {
        if (error instanceof RpcUnauthorizedError) return error;
        this.logger.warn('Could not verify current onboarding requirements');
        return null;
      });
    if (!this.editor || check !== this.accessCheck) return;
    if (current instanceof RpcUnauthorizedError) {
      this.discardDraft();
      return;
    }
    if (
      current &&
      (current.tenantId !== this.editor.tenantId ||
        current.userId !== this.editor.userId)
    ) {
      this.discardDraft();
      return;
    }
    this.recovery =
      this.editor.userId && current?.hasMembership && current.complete === false
        ? 'copy'
        : 'denied';
    this.applyRecovery();
  }

  // A definite no-write outcome and the ownership check can settle in either order.
  private reconcileHiddenDraft() {
    if (!this.editor) return true;
    if (!this.accessHidden()) return false;
    this.publicationLock.set('denied');
    this.applyRecovery();
    return true;
  }

  private applyRecovery() {
    if (this.publicationLock() !== 'denied' || this.recovery === 'checking')
      return;
    if (this.recovery === 'copy') {
      this.accessHidden.set(false);
      this.publicationLock.set('copy');
      this.continuationRequired.set(true);
      this.publicationFeedback.set(
        'Finish your account setup before returning here. Copy any edits you want to keep. Leaving this page discards them.',
      );
      return;
    }
    this.publicationFeedback.set(
      'Your account does not have access to publish these settings. Ask an administrator to check your access.',
    );
  }

  protected addQuestion(): void {
    if (this.publicationLocked() || this.settingsForm().submitting()) return;
    this.model.update((model) => ({
      ...model,
      questions: [
        ...model.questions,
        { id: null, optionsText: '', prompt: '', type: 'shortText' },
      ],
    }));
  }

  protected continuePublishedOnboarding(): void {
    if (!this.continuationRequired()) return;
    try {
      this.operations.continueOnboarding();
    } catch (error) {
      this.publicationFeedback.set(
        this.publicationLock() === 'copy'
          ? 'Could not open account setup. Copy any edits you want to keep. Leaving this page discards them.'
          : 'The changes were published, but new member setup could not be opened. Continue to new member setup before making more changes.',
      );
      this.logger.error('Setup continuation failed', error);
    }
  }

  protected removeQuestion(index: number): void {
    if (this.publicationLocked() || this.settingsForm().submitting()) return;
    this.model.update((model) => ({
      ...model,
      questions: model.questions.filter(
        (_, questionIndex) => questionIndex !== index,
      ),
    }));
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    const expectedSettings = this.expectedSettings;
    const expectedUserId = this.editor?.userId;
    const expectedTenantId = this.editor?.tenantId;
    if (
      this.accessHidden() ||
      !expectedSettings ||
      !expectedUserId ||
      !expectedTenantId ||
      !this.initialized() ||
      this.publicationLocked() ||
      !this.settingsQuery.isSuccess() ||
      this.settingsForm().invalid() ||
      this.settingsForm().submitting() ||
      this.publishMutation.isPending()
    ) {
      return;
    }

    await submit(this.settingsForm, async (formState) => {
      const value = formState().value();
      this.publicationLock.set('publishing');
      this.publicationFeedback.set(null);
      let result: Parameters<typeof onboardingPublishNotice>[0];
      try {
        result = await this.publishMutation.mutateAsync({
          expectedSettings,
          expectedTenantId,
          expectedUserId,
          privacyPolicyText: value.privacyPolicyText,
          privacyPolicyUrl: value.privacyPolicyUrl,
          questions: value.questions.map((question) => ({
            id: question.id,
            options:
              question.type === 'selection'
                ? onboardingOptionsFromText(question.optionsText)
                : [],
            prompt: question.prompt,
            type: question.type,
          })),
        });
      } catch (error) {
        if (!this.editor) return;
        if (
          error instanceof TenantOnboardingIdentityChangedError ||
          error instanceof RpcUnauthorizedError
        ) {
          this.discardDraft();
          return;
        }
        const denial = getErrorMessage(error, '', [
          'TenantOnboardingConfigurationError',
          'TenantOnboardingValidationError',
        ]);
        const conflict = isTenantSettingsConflict(error);
        if ((conflict || denial) && this.reconcileHiddenDraft()) return;
        if (conflict) {
          this.publicationLock.set('copy');
          this.publicationFeedback.set(
            'The saved setup changed while you were editing. Your changes were not published. Copy any edits you want to keep, then load the saved setup and apply them again. This replaces these entries with the saved values.',
          );
          return;
        }
        if (error instanceof RpcForbiddenError) {
          await this.handleForbidden();
          return;
        }
        if (denial) {
          this.publicationLock.set(null);
          this.notifications.showError(denial);
        } else {
          this.publicationFeedback.set(
            'The publication outcome could not be confirmed. Your entries are still here. Load saved setup to check what was published before trying again. This replaces these entries with the saved values.',
          );
          this.logger.error(
            'Setup publication outcome could not be confirmed',
            error,
          );
        }
        return;
      }

      if (!this.editor) return;
      if (result.policyChanged || result.questionsChanged) {
        this.publicationLock.set('published');
        this.continuationRequired.set(true);
        this.publicationFeedback.set(
          'The changes were published. Continue to new member setup before making more changes.',
        );
        this.continuePublishedOnboarding();
        return;
      }

      let read: 'failed' | 'fresh' | 'paused';
      try {
        read = await readTenantSettings(this.queryClient, [
          this.operations.settingsFilter(),
        ]);
      } catch (error) {
        read = 'failed';
        this.logger.error('Confirmed setup could not be loaded', error);
      }
      if (read !== 'fresh') {
        if (this.reconcileHiddenDraft()) return;
        this.publicationLock.set('reload');
        this.publicationFeedback.set(
          read === 'paused'
            ? 'Evorto confirmed there were no changes to publish, but the saved setup could not be checked while the connection is paused. Your entries are still here. Load saved setup when connected. This replaces these entries with the saved values.'
            : 'Evorto confirmed there were no changes to publish, but the saved setup could not be loaded. Your entries are still here. Load saved setup before making more changes. This replaces these entries with the saved values.',
        );
        return;
      }
      if (!this.editor) return;
      const fresh = this.queryClient.getQueryData(
        this.operations.settings().queryKey,
      );
      if (
        !fresh ||
        fresh.userId !== this.editor.userId ||
        fresh.tenantId !== this.editor.tenantId
      ) {
        this.discardDraft();
        return;
      }
      // The authorized settings read supersedes any earlier forbidden-read check.
      this.accessCheck++;
      this.accessHidden.set(false);
      this.initialized.set(false);
      this.publicationLock.set(null);
      this.notifications.showSuccess(onboardingPublishNotice(result));
    });
  }
}
