import { DOCUMENT } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { RpcUnauthorizedError } from '@shared/errors/rpc-errors';
import {
  TenantOnboardingIdentityChangedError,
  TenantOnboardingRequirementsChangedError,
} from '@shared/rpc-contracts/app-rpcs/onboarding.errors';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_RPC_CLIENT } from '../effect-rpc-angular-client';
import {
  CreateAccountComponent,
  CreateAccountOperations,
} from './create-account.component';

const loadAuthData = vi.fn();
const loadRequirements = vi.fn();
const completeOnboarding = vi.fn();
const navigateAfterOnboarding = vi.fn();

const onboardingRequirements = (
  questions: readonly {
    answer: null | string;
    id: string;
    options: readonly string[];
    prompt: string;
    type: 'selection' | 'shortText';
  }[] = [],
) => ({
  complete: false,
  hasMembership: false,
  policy: {
    id: 'policy-1',
    privacyPolicyText: 'Current policy',
    privacyPolicyUrl: null,
    version: 1,
  },
  profile: null,
  questions,
  subject: 'account-a',
  tenantId: 'tenant-1',
  tenantName: 'Example Section',
});

const normalizeText = (fixture: ComponentFixture<CreateAccountComponent>) =>
  fixture.nativeElement.textContent.replaceAll(/\s+/g, ' ').trim();

describe('CreateAccountOperations completion navigation', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('loads the profile through the injected document after onboarding', () => {
    const assign = vi.fn<Location['assign']>();
    TestBed.configureTestingModule({
      providers: [
        CreateAccountOperations,
        { provide: APP_RPC_CLIENT, useValue: {} },
        { provide: DOCUMENT, useValue: { location: { assign } } },
      ],
    });

    TestBed.inject(CreateAccountOperations).navigateAfterCompletion('/profile');

    expect(assign).toHaveBeenCalledExactlyOnceWith('/profile');
  });
});

describe('CreateAccountComponent load recovery', () => {
  let queryClient: QueryClient;

  beforeEach(async () => {
    queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          gcTime: 0,
          retry: false,
        },
      },
    });

    await TestBed.configureTestingModule({
      imports: [CreateAccountComponent],
      providers: [
        provideTanStackQuery(queryClient),
        {
          provide: CreateAccountOperations,
          useValue: {
            authData: () => ({
              queryFn: loadAuthData,
              queryKey: ['auth-data'],
            }),
            completeOnboarding: () => ({
              mutationFn: completeOnboarding,
              mutationKey: ['complete-onboarding'],
            }),
            navigateAfterCompletion: navigateAfterOnboarding,
            onboardingRequirements: () => ({
              queryFn: loadRequirements,
              queryKey: ['onboarding-requirements'],
            }),
          },
        },
        {
          provide: Router,
          useValue: { navigateByUrl: vi.fn() },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    queryClient.clear();
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it.each([null, 'https://example.org/privacy'])(
    'links the acceptance policy without leaving setup: %s',
    async (privacyPolicyUrl) => {
      const requirements = onboardingRequirements();
      loadRequirements.mockResolvedValue({
        ...requirements,
        policy: { ...requirements.policy, privacyPolicyUrl },
      });
      loadAuthData.mockResolvedValue({
        email: 'alex@example.org',
        email_verified: true,
        family_name: 'Morgan',
        given_name: 'Alex',
        sub: 'account-a',
      });
      const fixture = TestBed.createComponent(CreateAccountComponent);
      fixture.detectChanges();
      await vi.waitFor(() => {
        fixture.detectChanges();
        const link: HTMLAnchorElement | null =
          fixture.nativeElement.querySelector(':scope mat-checkbox a');
        expect(link?.getAttribute('href')).toBe(
          privacyPolicyUrl || '/legal/privacy',
        );
        expect(link?.target).toBe('_blank');
        expect(link?.rel).toBe('noopener noreferrer');
      });
    },
  );

  it('announces a failed login-details load and retries before showing the form', async () => {
    loadRequirements.mockResolvedValue(onboardingRequirements());
    loadAuthData
      .mockRejectedValueOnce(new Error('Auth profile unavailable'))
      .mockResolvedValue({
        email: 'alex@example.org',
        email_verified: true,
        family_name: 'Morgan',
        given_name: 'Alex',
        sub: 'account-a',
      });

    const fixture = TestBed.createComponent(CreateAccountComponent);
    fixture.detectChanges();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain(
        "We couldn't load your account setup",
      );
    });

    const alert: HTMLElement | null =
      fixture.nativeElement.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(
      "We couldn't load your sign-in details or what this organization asks from new members.",
    );
    expect(alert?.textContent).toContain(
      'contact Evorto support and say that account setup could not be loaded',
    );
    expect(alert?.textContent).not.toContain('sign out and sign in again');

    const retryButton: HTMLButtonElement | null =
      fixture.nativeElement.querySelector('button');
    expect(retryButton?.textContent?.trim()).toBe('Try again');
    retryButton?.click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('Email for updates');
    });
    expect(loadAuthData).toHaveBeenCalledTimes(2);
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
  });

  it('lets the user check again after verifying their login email', async () => {
    loadRequirements.mockResolvedValue(onboardingRequirements());
    loadAuthData
      .mockResolvedValueOnce({
        email: 'alex@example.org',
        email_verified: false,
        family_name: 'Morgan',
        given_name: 'Alex',
        sub: 'account-a',
      })
      .mockResolvedValue({
        email: 'alex@example.org',
        email_verified: true,
        family_name: 'Morgan',
        given_name: 'Alex',
        sub: 'account-a',
      });

    const fixture = TestBed.createComponent(CreateAccountComponent);
    fixture.detectChanges();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('Verify your email');
    });

    const retryButton = [
      ...fixture.nativeElement.querySelectorAll('button'),
    ].find((button) => button.textContent.trim() === 'Check again');
    expect(retryButton).toBeDefined();
    retryButton?.click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('Email for updates');
    });
    expect(loadAuthData).toHaveBeenCalledTimes(2);
  });

  it('shows inline errors for a malformed communication email and an unanswered required question', async () => {
    loadRequirements.mockResolvedValue(
      onboardingRequirements([
        {
          answer: null,
          id: 'question-1',
          options: [],
          prompt: 'Why are you joining?',
          type: 'shortText',
        },
      ]),
    );
    loadAuthData.mockResolvedValue({
      email: 'alex@example.org',
      email_verified: true,
      family_name: 'Morgan',
      given_name: 'Alex',
      sub: 'account-a',
    });

    const fixture = TestBed.createComponent(CreateAccountComponent);
    fixture.detectChanges();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        fixture.nativeElement.querySelector('[data-question-id="question-1"]'),
      ).not.toBeNull();
    });

    const emailInput: HTMLInputElement | null =
      fixture.nativeElement.querySelector(
        '[data-testid="communication-email"]',
      );
    const answerInput: HTMLInputElement | null =
      fixture.nativeElement.querySelector('[data-question-id="question-1"]');
    expect(emailInput).not.toBeNull();
    expect(answerInput).not.toBeNull();

    if (!emailInput || !answerInput) return;
    emailInput.value = 'not-an-email';
    emailInput.dispatchEvent(new Event('input', { bubbles: true }));
    emailInput.dispatchEvent(new Event('blur'));
    answerInput.dispatchEvent(new Event('input', { bubbles: true }));
    answerInput.dispatchEvent(new Event('blur'));

    await vi.waitFor(() => {
      fixture.detectChanges();
      const text = normalizeText(fixture);
      expect(text).toContain('Enter a valid email address.');
      expect(text).toContain('Answer this required question.');
    });
  });

  it('preserves entered answers and does not reload requirements after a transient submission failure', async () => {
    loadRequirements.mockResolvedValue(
      onboardingRequirements([
        {
          answer: null,
          id: 'question-1',
          options: [],
          prompt: 'Why are you joining?',
          type: 'shortText',
        },
      ]),
    );
    loadAuthData.mockResolvedValue({
      email: 'alex@example.org',
      email_verified: true,
      family_name: 'Morgan',
      given_name: 'Alex',
      sub: 'account-a',
    });
    completeOnboarding.mockRejectedValue(
      new Error('Temporary connection problem'),
    );

    const fixture = TestBed.createComponent(CreateAccountComponent);
    fixture.detectChanges();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        fixture.nativeElement.querySelector('[data-question-id="question-1"]'),
      ).not.toBeNull();
    });

    const answerInput: HTMLInputElement | null =
      fixture.nativeElement.querySelector('[data-question-id="question-1"]');
    const privacyCheckbox: HTMLInputElement | null =
      fixture.nativeElement.querySelector('input[type="checkbox"]');
    const form: HTMLFormElement | null =
      fixture.nativeElement.querySelector('form');
    expect(answerInput).not.toBeNull();
    expect(privacyCheckbox).not.toBeNull();
    expect(form).not.toBeNull();

    if (!answerInput || !privacyCheckbox || !form) return;
    answerInput.value = 'Keep my answer';
    answerInput.dispatchEvent(new Event('input', { bubbles: true }));
    answerInput.dispatchEvent(new Event('blur'));
    privacyCheckbox.click();
    fixture.detectChanges();
    form.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(completeOnboarding).toHaveBeenCalledOnce();
      expect(normalizeText(fixture)).toContain(
        "We couldn't finish setting up your account. Try again.",
      );
    });

    const retainedAnswer: HTMLInputElement | null =
      fixture.nativeElement.querySelector('[data-question-id="question-1"]');
    expect(retainedAnswer?.value).toBe('Keep my answer');
    expect(loadRequirements).toHaveBeenCalledOnce();
  });

  it.each([
    { expectedPath: '/profile', redirectUrl: undefined },
    { expectedPath: '/admin/onboarding', redirectUrl: '/admin/onboarding' },
    { expectedPath: '/profile', redirectUrl: 'https://example.org' },
  ])(
    'refreshes server-derived permissions and returns to $expectedPath after completion',
    async ({ expectedPath, redirectUrl }) => {
      loadRequirements.mockResolvedValue(onboardingRequirements());
      loadAuthData.mockResolvedValue({
        email: 'alex@example.org',
        email_verified: true,
        family_name: 'Morgan',
        given_name: 'Alex',
        sub: 'account-a',
      });
      completeOnboarding.mockResolvedValue(undefined);

      const fixture = TestBed.createComponent(CreateAccountComponent);
      fixture.componentRef.setInput('redirectUrl', redirectUrl);
      fixture.detectChanges();

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(
          fixture.nativeElement.querySelector(
            '[data-testid="communication-email"]',
          ),
        ).not.toBeNull();
      });

      const privacyCheckbox: HTMLInputElement | null =
        fixture.nativeElement.querySelector('input[type="checkbox"]');
      const form: HTMLFormElement | null =
        fixture.nativeElement.querySelector('form');
      expect(privacyCheckbox).not.toBeNull();
      expect(form).not.toBeNull();

      if (!privacyCheckbox || !form) return;
      privacyCheckbox.click();
      fixture.detectChanges();
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );

      await vi.waitFor(() => {
        expect(completeOnboarding).toHaveBeenCalledOnce();
        expect(completeOnboarding.mock.calls[0][0]).toMatchObject({
          expectedSubject: 'account-a',
          expectedTenantId: 'tenant-1',
        });
        expect(navigateAfterOnboarding).toHaveBeenCalledOnce();
        expect(navigateAfterOnboarding).toHaveBeenCalledWith(expectedPath);
      });
    },
  );

  it('displays saved answers for identical prompts and submits them without re-entry', async () => {
    const saved = [
      { answer: 'Berlin', id: 'second' },
      { answer: 'Paris', id: 'first' },
    ];
    loadRequirements.mockResolvedValue({
      ...onboardingRequirements(
        [...saved, { answer: null, id: 'added' }].map((question) => ({
          ...question,
          options: [],
          prompt: 'City?',
          type: 'shortText',
        })),
      ),
      hasMembership: true,
    });
    loadAuthData.mockResolvedValue({
      email: 'alex@example.org',
      email_verified: true,
      family_name: 'Morgan',
      given_name: 'Alex',
      sub: 'account-a',
    });
    completeOnboarding.mockResolvedValue(undefined);
    const fixture = TestBed.createComponent(CreateAccountComponent);
    const root: HTMLElement = fixture.nativeElement;
    const answer = (id: string) =>
      root.querySelector<HTMLInputElement>(
        `[data-question-id="${CSS.escape(id)}"]`,
      );
    await vi.waitFor(() => {
      fixture.detectChanges();
      for (const row of saved) expect(answer(row.id)?.value).toBe(row.answer);
      expect(answer('added')?.value).toBe('');
    });
    const added = answer('added');
    if (!added) throw new Error('Missing added question');
    added.value = 'London';
    added.dispatchEvent(new Event('input', { bubbles: true }));
    root.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
    fixture.detectChanges();
    root
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(completeOnboarding).toHaveBeenCalledOnce());
    expect(completeOnboarding.mock.calls[0][0].answers).toEqual([
      { questionId: 'second', value: 'Berlin' },
      { questionId: 'first', value: 'Paris' },
      { questionId: 'added', value: 'London' },
    ]);
  });

  it('keeps a returning member’s edits until explicit save when removal makes saved answers complete', async () => {
    const saved = {
      answer: 'Berlin',
      id: 'kept',
      options: [],
      prompt: 'City?',
      type: 'shortText' as const,
    };
    loadRequirements
      .mockResolvedValueOnce({
        ...onboardingRequirements([
          saved,
          { ...saved, answer: null, id: 'removed' },
        ]),
        hasMembership: true,
      })
      .mockResolvedValue({
        ...onboardingRequirements([saved]),
        complete: true,
        hasMembership: true,
      });
    loadAuthData.mockResolvedValue({
      email: 'alex@example.org',
      email_verified: true,
      family_name: 'Morgan',
      given_name: 'Alex',
      sub: 'account-a',
    });
    completeOnboarding
      .mockRejectedValueOnce(
        new TenantOnboardingRequirementsChangedError({
          message: 'Questions changed',
        }),
      )
      .mockResolvedValue(undefined);
    const fixture = TestBed.createComponent(CreateAccountComponent);
    const root: HTMLElement = fixture.nativeElement;
    const input = (selector: string) => {
      const control = root.querySelector<HTMLInputElement>(selector);
      if (!control) throw new Error(`Missing ${selector}`);
      return control;
    };
    const submit = () =>
      root
        .querySelector('form')
        ?.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(input('[data-question-id="kept"]').value).toBe('Berlin');
    });
    for (const [selector, value] of [
      ['[autocomplete="given-name"]', 'Alexandra'],
      ['[data-question-id="kept"]', 'Paris'],
      ['[data-question-id="removed"]', 'London'],
    ]) {
      const control = input(selector);
      control.value = value;
      control.dispatchEvent(new Event('input', { bubbles: true }));
      control.dispatchEvent(new Event('blur'));
    }
    input('input[type="checkbox"]').click();
    fixture.detectChanges();
    submit();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('[data-question-id="removed"]')).toBeNull();
    });
    expect(TestBed.inject(Router).navigateByUrl).not.toHaveBeenCalled();
    expect(navigateAfterOnboarding).not.toHaveBeenCalled();
    expect(completeOnboarding).toHaveBeenCalledOnce();
    expect(input('[autocomplete="given-name"]').value).toBe('Alexandra');
    expect(input('[data-question-id="kept"]').value).toBe('Paris');
    submit();
    await vi.waitFor(() =>
      expect(navigateAfterOnboarding).toHaveBeenCalledOnce(),
    );
    expect(completeOnboarding).toHaveBeenCalledTimes(2);
    expect(completeOnboarding).toHaveBeenLastCalledWith(
      expect.objectContaining({
        acceptedPrivacyPolicy: true,
        answers: [{ questionId: 'kept', value: 'Paris' }],
        firstName: 'Alexandra',
      }),
      expect.anything(),
    );
  });

  it.each([
    ['member refresh', true, 'refresh'],
    ['pre-member refresh', false, 'refresh'],
    ['member sign-out before submit', true, 'signed-out'],
    ['pre-member sign-out before submit', false, 'signed-out'],
    ['sign-out during requirements refresh', true, 'requirements-error'],
    ['sign-out during auth refresh', false, 'empty-auth'],
    ['member direct submit', true, 'submit'],
    ['pre-member direct submit', false, 'submit'],
    ['tenant change', true, 'tenant'],
    ['login change before requirements refresh', false, 'auth'],
  ] as const)(
    'discards answers and consent on %s',
    async (_, member, change) => {
      const original = {
        ...onboardingRequirements([
          {
            answer: null,
            id: 'q',
            options: [],
            prompt: 'City?',
            type: 'shortText',
          },
        ]),
        hasMembership: member,
        ...(member && { userId: 'member-a' }),
      };
      const auth = {
        email: 'alex@example.org',
        email_verified: true,
        family_name: 'Morgan',
        given_name: 'Alex',
        sub: 'account-a',
      };
      loadRequirements.mockResolvedValue(original);
      loadAuthData.mockResolvedValue(auth);
      const fixture = TestBed.createComponent(CreateAccountComponent);
      const root: HTMLElement = fixture.nativeElement;
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(root.querySelector('[data-question-id="q"]')).not.toBeNull();
      });
      const answer = root.querySelector<HTMLInputElement>(
        '[data-question-id="q"]',
      );
      if (!answer) throw new Error('Missing answer');
      answer.value = 'Paris';
      answer.dispatchEvent(new Event('input', { bubbles: true }));
      answer.dispatchEvent(new Event('blur'));
      root.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
      fixture.detectChanges();
      const signedOut = new RpcUnauthorizedError({ message: 'Sign in' });
      const submitted = change === 'submit' || change === 'signed-out';
      if (submitted) {
        completeOnboarding.mockRejectedValueOnce(
          change === 'signed-out'
            ? signedOut
            : new TenantOnboardingIdentityChangedError(),
        );
        await fixture.componentInstance.onSubmit(new Event('submit'));
        expect(completeOnboarding.mock.calls[0][0]).toMatchObject({
          acceptedPrivacyPolicy: true,
          answers: [{ questionId: 'q', value: 'Paris' }],
          expectedSubject: 'account-a',
          expectedTenantId: 'tenant-1',
        });
      } else if (change === 'requirements-error') {
        loadRequirements.mockRejectedValueOnce(signedOut);
        await queryClient.invalidateQueries({
          queryKey: ['onboarding-requirements'],
        });
      } else if (change === 'auth' || change === 'empty-auth') {
        queryClient.setQueryData(
          ['auth-data'],
          change === 'empty-auth' ? {} : { ...auth, sub: 'account-b' },
        );
      } else {
        queryClient.setQueryData(['onboarding-requirements'], {
          ...original,
          ...(change === 'tenant'
            ? { tenantId: 'tenant-2' }
            : {
                complete: member,
                subject: 'account-b',
                ...(member && { userId: 'member-b' }),
              }),
        });
      }
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(root.textContent).toContain('Reload setup');
        expect(root.querySelector('form')).toBeNull();
      });
      expect(fixture.componentInstance['accountForm']().value()).toMatchObject({
        acceptedPrivacyPolicy: false,
        answers: [],
        communicationEmail: '',
        firstName: '',
      });
      await fixture.componentInstance.onSubmit(new Event('submit'));
      expect(completeOnboarding).toHaveBeenCalledTimes(submitted ? 1 : 0);
      expect(navigateAfterOnboarding).not.toHaveBeenCalled();
      expect(TestBed.inject(Router).navigateByUrl).not.toHaveBeenCalled();
    },
  );

  it('does not combine login details and requirements read under different accounts', async () => {
    loadAuthData.mockResolvedValue({
      email: 'other@example.org',
      email_verified: true,
      sub: 'account-b',
    });
    loadRequirements.mockResolvedValue(onboardingRequirements());
    const fixture = TestBed.createComponent(CreateAccountComponent);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('Reload setup');
      expect(fixture.nativeElement.querySelector('form')).toBeNull();
    });
    expect(completeOnboarding).not.toHaveBeenCalled();
  });

  it('returns to the originating settings page when the member is already complete', async () => {
    loadRequirements.mockResolvedValue({
      ...onboardingRequirements(),
      complete: true,
    });
    loadAuthData.mockResolvedValue({
      email: 'alex@example.org',
      email_verified: true,
      sub: 'account-a',
    });
    const fixture = TestBed.createComponent(CreateAccountComponent);
    fixture.componentRef.setInput('redirectUrl', '/admin/onboarding');
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(TestBed.inject(Router).navigateByUrl).toHaveBeenCalledWith(
        '/admin/onboarding',
      );
    });
    expect(completeOnboarding).not.toHaveBeenCalled();
  });

  it('submits an empty answer list and shows the first question added during setup', async () => {
    loadRequirements
      .mockResolvedValueOnce(onboardingRequirements())
      .mockResolvedValue(
        onboardingRequirements([
          {
            answer: null,
            id: 'first',
            options: [],
            prompt: 'City?',
            type: 'shortText',
          },
        ]),
      );
    loadAuthData.mockResolvedValue({
      email: 'alex@example.org',
      email_verified: true,
      family_name: 'Morgan',
      given_name: 'Alex',
      sub: 'account-a',
    });
    completeOnboarding.mockRejectedValueOnce(
      new TenantOnboardingRequirementsChangedError({
        message: 'Review the new question.',
      }),
    );
    const fixture = TestBed.createComponent(CreateAccountComponent);
    const root: HTMLElement = fixture.nativeElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('input[type="checkbox"]')).not.toBeNull();
    });
    root.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
    fixture.detectChanges();
    root
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        root.querySelector<HTMLInputElement>('[data-question-id="first"]')
          ?.value,
      ).toBe('');
    });
    expect(completeOnboarding.mock.calls[0][0].answers).toEqual([]);
    expect(loadRequirements).toHaveBeenCalledTimes(2);
    expect(navigateAfterOnboarding).not.toHaveBeenCalled();
  });

  it('reloads changed requirements and merges matching answers by question id', async () => {
    loadRequirements
      .mockResolvedValueOnce(
        onboardingRequirements([
          {
            answer: null,
            id: 'question-1',
            options: [],
            prompt: 'Why are you joining?',
            type: 'shortText',
          },
        ]),
      )
      .mockResolvedValue(
        onboardingRequirements([
          {
            answer: null,
            id: 'question-1',
            options: [],
            prompt: 'Why are you joining?',
            type: 'shortText',
          },
          {
            answer: null,
            id: 'question-2',
            options: [],
            prompt: 'What would you like to help with?',
            type: 'shortText',
          },
        ]),
      );
    loadAuthData.mockResolvedValue({
      email: 'alex@example.org',
      email_verified: true,
      family_name: 'Morgan',
      given_name: 'Alex',
      sub: 'account-a',
    });
    completeOnboarding.mockRejectedValue(
      new TenantOnboardingRequirementsChangedError({
        message: 'The questions changed. Review them and submit again.',
      }),
    );

    const fixture = TestBed.createComponent(CreateAccountComponent);
    fixture.detectChanges();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        fixture.nativeElement.querySelector('[data-question-id="question-1"]'),
      ).not.toBeNull();
    });

    const answerInput: HTMLInputElement | null =
      fixture.nativeElement.querySelector('[data-question-id="question-1"]');
    const privacyCheckbox: HTMLInputElement | null =
      fixture.nativeElement.querySelector('input[type="checkbox"]');
    const form: HTMLFormElement | null =
      fixture.nativeElement.querySelector('form');
    expect(answerInput).not.toBeNull();
    expect(privacyCheckbox).not.toBeNull();
    expect(form).not.toBeNull();

    if (!answerInput || !privacyCheckbox || !form) return;
    answerInput.value = 'Keep this matched answer';
    answerInput.dispatchEvent(new Event('input', { bubbles: true }));
    answerInput.dispatchEvent(new Event('blur'));
    privacyCheckbox.click();
    fixture.detectChanges();
    form.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        fixture.nativeElement.querySelector('[data-question-id="question-2"]'),
      ).not.toBeNull();
    });

    const retainedAnswer: HTMLInputElement | null =
      fixture.nativeElement.querySelector('[data-question-id="question-1"]');
    expect(completeOnboarding.mock.calls[0][0].answers).toEqual([
      { questionId: 'question-1', value: 'Keep this matched answer' },
    ]);
    expect(retainedAnswer?.value).toBe('Keep this matched answer');
    expect(loadRequirements).toHaveBeenCalledTimes(2);
    expect(normalizeText(fixture)).toContain(
      'This organization changed its questions or privacy policy. Review the latest details and try again.',
    );
  });

  it('merges a background requirements refresh by id after the form is touched', async () => {
    loadRequirements
      .mockResolvedValueOnce(
        onboardingRequirements([
          {
            answer: null,
            id: 'question-1',
            options: [],
            prompt: 'First question',
            type: 'shortText',
          },
          {
            answer: null,
            id: 'question-2',
            options: [],
            prompt: 'Second question',
            type: 'shortText',
          },
        ]),
      )
      .mockResolvedValue({
        ...onboardingRequirements([
          {
            answer: null,
            id: 'question-2',
            options: [],
            prompt: 'Second question, revised',
            type: 'shortText',
          },
          {
            answer: null,
            id: 'question-1',
            options: [],
            prompt: 'First question, revised',
            type: 'shortText',
          },
          {
            answer: 'Previously saved answer',
            id: 'question-3',
            options: [],
            prompt: 'New question',
            type: 'shortText',
          },
        ]),
        policy: {
          id: 'policy-2',
          privacyPolicyText: 'Revised policy',
          privacyPolicyUrl: null,
          version: 2,
        },
      });
    loadAuthData.mockResolvedValue({
      email: 'alex@example.org',
      email_verified: true,
      family_name: 'Morgan',
      given_name: 'Alex',
      sub: 'account-a',
    });

    const fixture = TestBed.createComponent(CreateAccountComponent);
    fixture.detectChanges();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        fixture.nativeElement.querySelector('[data-question-id="question-2"]'),
      ).not.toBeNull();
    });

    const firstAnswer: HTMLInputElement | null =
      fixture.nativeElement.querySelector('[data-question-id="question-1"]');
    const secondAnswer: HTMLInputElement | null =
      fixture.nativeElement.querySelector('[data-question-id="question-2"]');
    const privacyCheckbox: HTMLInputElement | null =
      fixture.nativeElement.querySelector('input[type="checkbox"]');
    expect(firstAnswer).not.toBeNull();
    expect(secondAnswer).not.toBeNull();
    expect(privacyCheckbox).not.toBeNull();
    if (!firstAnswer || !secondAnswer || !privacyCheckbox) return;

    firstAnswer.value = 'Answer for question one';
    firstAnswer.dispatchEvent(new Event('input', { bubbles: true }));
    firstAnswer.dispatchEvent(new Event('blur'));
    secondAnswer.value = 'Answer for question two';
    secondAnswer.dispatchEvent(new Event('input', { bubbles: true }));
    secondAnswer.dispatchEvent(new Event('blur'));
    privacyCheckbox.click();
    fixture.detectChanges();
    expect(privacyCheckbox.checked).toBe(true);

    await queryClient.refetchQueries({
      queryKey: ['onboarding-requirements'],
    });

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(normalizeText(fixture)).toContain('Current privacy policy');
      expect(
        fixture.nativeElement.querySelector('[data-question-id="question-3"]'),
      ).not.toBeNull();
    });

    const retainedFirstAnswer: HTMLInputElement | null =
      fixture.nativeElement.querySelector('[data-question-id="question-1"]');
    const retainedSecondAnswer: HTMLInputElement | null =
      fixture.nativeElement.querySelector('[data-question-id="question-2"]');
    const addedAnswer: HTMLInputElement | null =
      fixture.nativeElement.querySelector('[data-question-id="question-3"]');
    const refreshedPrivacyCheckbox: HTMLInputElement | null =
      fixture.nativeElement.querySelector('input[type="checkbox"]');
    expect(retainedFirstAnswer?.value).toBe('Answer for question one');
    expect(retainedSecondAnswer?.value).toBe('Answer for question two');
    expect(addedAnswer?.value).toBe('Previously saved answer');
    expect(refreshedPrivacyCheckbox?.checked).toBe(false);
    expect(loadRequirements).toHaveBeenCalledTimes(2);
  });
});
