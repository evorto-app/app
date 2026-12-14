import { TestBed } from '@angular/core/testing';
import {
  createRpcQueryFilter,
  createRpcQueryOptions,
} from '@heddendorp/effect-angular-query';
import { MAX_REGISTRATION_GUESTS } from '@shared/registration-quantity-limits';
import { MAX_REGISTRATION_ANSWER_LENGTH } from '@shared/registration-question-limits';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_RPC_CLIENT, AppRpc } from '../../core/effect-rpc-angular-client';
import { TENANT_DATE_PIPE_TIMEZONE } from '../../core/tenant-date.pipe';
import {
  EventRegistrationOptionComponent,
  type EventRegistrationOptionView,
  registrationAddonIsSoldOut,
  registrationAddonMaxSelectableQuantity,
  registrationAddonPurchasePayload,
  registrationAddonSelectedTotalPrice,
  registrationAddonSoldOutLabel,
  registrationOptionActionCopy,
  registrationOptionAvailability,
  registrationOptionAvailableSpots,
  registrationOptionCanJoinWaitlist,
  registrationOptionIsFull,
  registrationOptionSelectedTotalPrice,
  registrationOptionWriteActionDisabled,
  registrationQuestionAnswerPayload,
  registrationQuestionsMissingRequired,
  registrationWriteErrorMessage,
} from './event-registration-option.component';

describe('registration write errors', () => {
  it('shows the safe reason when registration conditions changed', () => {
    expect(
      registrationWriteErrorMessage({
        _tag: 'EventRegistrationConflictError',
        message: 'This sign-up choice is now full.',
      }),
    ).toBe('This sign-up choice is now full.');
  });

  it('keeps unexpected server details private', () => {
    expect(
      registrationWriteErrorMessage({
        _tag: 'EventRegistrationInternalError',
        message: 'database constraint event_registrations_tenant_id_fkey',
      }),
    ).toBe("We couldn't complete this request. Try again.");
  });
});

describe('registrationOptionActionCopy', () => {
  it('offers direct sign-up without approval guidance', () => {
    expect(registrationOptionActionCopy({ registrationMode: 'fcfs' })).toEqual({
      actionSuffix: 'sign up',
      helperText: null,
      primaryAction: 'Sign up',
    });
  });

  it('explains approval and payment timing only for applications', () => {
    expect(
      registrationOptionActionCopy({ registrationMode: 'application' }),
    ).toEqual({
      actionSuffix: 'apply',
      helperText: 'Approval required. Any payment follows approval.',
      primaryAction: 'Apply',
    });
  });
});

describe('registrationOptionIsFull', () => {
  it('treats confirmed plus reserved spots as unavailable capacity', () => {
    expect(
      registrationOptionIsFull({
        confirmedSpots: 8,
        reservedSpots: 2,
        spots: 10,
      }),
    ).toBe(true);
  });

  it('keeps registration available when any spot remains', () => {
    expect(
      registrationOptionIsFull({
        confirmedSpots: 7,
        reservedSpots: 2,
        spots: 10,
      }),
    ).toBe(false);
  });
});

describe('registrationOptionCanJoinWaitlist', () => {
  it('allows waitlist joining for full participant first-come options', () => {
    expect(
      registrationOptionCanJoinWaitlist({
        confirmedSpots: 8,
        organizingRegistration: false,
        registrationMode: 'fcfs',
        reservedSpots: 2,
        spots: 10,
      }),
    ).toBe(true);
  });

  it('does not offer waitlists for organizer/helper options', () => {
    expect(
      registrationOptionCanJoinWaitlist({
        confirmedSpots: 8,
        organizingRegistration: true,
        registrationMode: 'fcfs',
        reservedSpots: 2,
        spots: 10,
      }),
    ).toBe(false);
  });

  it('does not offer waitlists for manual-approval participant options', () => {
    expect(
      registrationOptionCanJoinWaitlist({
        confirmedSpots: 8,
        organizingRegistration: false,
        registrationMode: 'application',
        reservedSpots: 2,
        spots: 10,
      }),
    ).toBe(false);
  });

  it('keeps normal registration primary while spots remain', () => {
    expect(
      registrationOptionCanJoinWaitlist({
        confirmedSpots: 7,
        organizingRegistration: false,
        registrationMode: 'fcfs',
        reservedSpots: 2,
        spots: 10,
      }),
    ).toBe(false);
  });
});

describe('registrationOptionAvailableSpots', () => {
  it('subtracts confirmed and reserved spots from total capacity', () => {
    expect(
      registrationOptionAvailableSpots({
        confirmedSpots: 3,
        reservedSpots: 2,
        spots: 10,
      }),
    ).toBe(5);
  });

  it('never returns negative available capacity', () => {
    expect(
      registrationOptionAvailableSpots({
        confirmedSpots: 10,
        reservedSpots: 2,
        spots: 10,
      }),
    ).toBe(0);
  });
});

describe('registrationOptionAvailability', () => {
  const currentTime = new Date('2026-09-15T12:00:00.000Z');

  it('blocks direct registration before the option opens', () => {
    expect(
      registrationOptionAvailability(
        {
          closeRegistrationTime: '2026-09-20T12:00:00.000Z',
          openRegistrationTime: '2026-09-16T12:00:00.000Z',
        },
        currentTime,
      ),
    ).toBe('tooEarly');
  });

  it('blocks direct registration after the option closes', () => {
    expect(
      registrationOptionAvailability(
        {
          closeRegistrationTime: '2026-09-14T12:00:00.000Z',
          openRegistrationTime: '2026-09-10T12:00:00.000Z',
        },
        currentTime,
      ),
    ).toBe('tooLate');
  });

  it('keeps direct registration open inside the registration window', () => {
    expect(
      registrationOptionAvailability(
        {
          closeRegistrationTime: '2026-09-20T12:00:00.000Z',
          openRegistrationTime: '2026-09-10T12:00:00.000Z',
        },
        currentTime,
      ),
    ).toBe('open');
  });
});

describe('registrationOptionSelectedTotalPrice', () => {
  it('uses discounted buyer price for the signed-in user and full price for guests', () => {
    expect(
      registrationOptionSelectedTotalPrice(
        {
          effectivePrice: 1500,
          price: 2000,
        },
        2,
      ),
    ).toBe(5500);
  });

  it('falls back to the option price when no discount is active', () => {
    expect(
      registrationOptionSelectedTotalPrice(
        {
          price: 2000,
        },
        2,
      ),
    ).toBe(6000);
  });

  it('does not let negative guest counts reduce the total', () => {
    expect(
      registrationOptionSelectedTotalPrice(
        {
          effectivePrice: 1500,
          price: 2000,
        },
        -1,
      ),
    ).toBe(1500);
  });
});

describe('registration add-on selections', () => {
  const addOns = [
    {
      allowPurchaseDuringRegistration: true,
      id: 'addon-1',
      price: 500,
      registrationOptions: [
        {
          includedQuantity: 0,
          optionalPurchaseQuantity: 2,
          registrationOptionId: 'option-1',
        },
      ],
    },
    {
      allowPurchaseDuringRegistration: true,
      id: 'addon-2',
      price: 0,
      registrationOptions: [
        {
          includedQuantity: 0,
          optionalPurchaseQuantity: 4,
          registrationOptionId: 'option-1',
        },
      ],
    },
  ] as const;

  it('normalizes selected add-ons for the registration mutation payload', () => {
    expect(
      registrationAddonPurchasePayload(
        addOns,
        {
          'addon-1': 2,
          'addon-2': 0,
        },
        'option-1',
      ),
    ).toEqual([
      {
        addOnId: 'addon-1',
        quantity: 2,
      },
    ]);
  });

  it('adds selected paid add-ons to the checkout total', () => {
    expect(
      registrationAddonSelectedTotalPrice(
        addOns,
        {
          'addon-1': 2,
          'addon-2': 4,
        },
        'option-1',
      ),
    ).toBe(1000);
  });

  it('caps selectable add-ons by attached quantity and remaining stock', () => {
    expect(
      registrationAddonMaxSelectableQuantity(
        {
          allowPurchaseDuringRegistration: true,
          maxQuantityPerUser: 5,
          registrationOptions: [
            {
              includedQuantity: 1,
              optionalPurchaseQuantity: 4,
              registrationOptionId: 'option-1',
            },
          ],
          totalAvailableQuantity: 3,
        },
        'option-1',
      ),
    ).toBe(2);
  });

  it('does not count included add-ons against the optional per-user limit', () => {
    expect(
      registrationAddonMaxSelectableQuantity(
        {
          allowPurchaseDuringRegistration: true,
          maxQuantityPerUser: 3,
          registrationOptions: [
            {
              includedQuantity: 2,
              optionalPurchaseQuantity: 3,
              registrationOptionId: 'option-1',
            },
          ],
          totalAvailableQuantity: 10,
        },
        'option-1',
      ),
    ).toBe(3);
  });

  it('marks a configured optional add-on as sold out when no stock remains', () => {
    const soldOutAddOn = {
      allowPurchaseDuringRegistration: true,
      maxQuantityPerUser: 3,
      registrationOptions: [
        {
          includedQuantity: 0,
          optionalPurchaseQuantity: 3,
          registrationOptionId: 'option-1',
        },
      ],
      totalAvailableQuantity: 0,
    } as const;

    expect(
      registrationAddonMaxSelectableQuantity(soldOutAddOn, 'option-1'),
    ).toBe(0);
    expect(registrationAddonIsSoldOut(soldOutAddOn, 'option-1')).toBe(true);
  });

  it('clarifies whether the whole add-on or only extra items are sold out', () => {
    expect(registrationAddonSoldOutLabel(0)).toBe('Sold out');
    expect(registrationAddonSoldOutLabel(2)).toBe('Extra items sold out');
  });

  it('shows included add-ons without allowing optional selection outside the registration purchase window', () => {
    const includedOnlyAddOn = {
      allowPurchaseDuringRegistration: false,
      id: 'included-only',
      maxQuantityPerUser: 3,
      price: 500,
      registrationOptions: [
        {
          includedQuantity: 2,
          optionalPurchaseQuantity: 3,
          registrationOptionId: 'option-1',
        },
      ],
      totalAvailableQuantity: 10,
    } as const;

    expect(
      registrationAddonMaxSelectableQuantity(includedOnlyAddOn, 'option-1'),
    ).toBe(0);
    expect(
      registrationAddonPurchasePayload(
        [includedOnlyAddOn],
        { 'included-only': 3 },
        'option-1',
      ),
    ).toEqual([]);
    expect(
      registrationAddonSelectedTotalPrice(
        [includedOnlyAddOn],
        { 'included-only': 3 },
        'option-1',
      ),
    ).toBe(0);
    expect(registrationAddonIsSoldOut(includedOnlyAddOn, 'option-1')).toBe(
      false,
    );
  });
});

describe('registrationOptionWriteActionDisabled', () => {
  it('disables registration writes while register or waitlist mutations are pending', () => {
    expect(
      registrationOptionWriteActionDisabled({
        answersTooLong: false,
        controlsInteractive: true,
        mutationPending: true,
      }),
    ).toBe(true);
  });

  it('disables registration writes before the client controls are interactive', () => {
    expect(
      registrationOptionWriteActionDisabled({
        answersTooLong: false,
        controlsInteractive: false,
        mutationPending: false,
      }),
    ).toBe(true);
  });

  it('allows registration writes while no register or waitlist mutation is pending', () => {
    expect(
      registrationOptionWriteActionDisabled({
        answersTooLong: false,
        controlsInteractive: true,
        mutationPending: false,
      }),
    ).toBe(false);
  });

  it('disables registration writes while required answers are missing', () => {
    expect(
      registrationOptionWriteActionDisabled({
        answersTooLong: false,
        controlsInteractive: true,
        missingRequiredAnswers: true,
        mutationPending: false,
      }),
    ).toBe(true);
  });
});

describe('registration question answers', () => {
  const option = {
    questions: [
      {
        description: null,
        id: 'question-1',
        required: true,
        sortOrder: 0,
        title: 'Emergency contact',
      },
      {
        description: null,
        id: 'question-2',
        required: false,
        sortOrder: 1,
        title: 'Dietary notes',
      },
    ],
  } as const;

  it('normalizes non-empty answers for the registration mutation payload', () => {
    expect(
      registrationQuestionAnswerPayload(option, {
        'question-1': '  Alice  ',
        'question-2': ' '.repeat(3),
      }),
    ).toEqual([
      {
        answer: 'Alice',
        questionId: 'question-1',
      },
    ]);
  });

  it('detects missing required answers', () => {
    expect(
      registrationQuestionsMissingRequired(option, {
        'question-1': ' '.repeat(3),
      }),
    ).toBe(true);
    expect(
      registrationQuestionsMissingRequired(option, {
        'question-1': 'Alice',
      }),
    ).toBe(false);
  });
});

type AuthenticationOptions = ReturnType<
  RegistrationClient['config']['isAuthenticated']['queryOptions']
>;
type RegisterOptions = ReturnType<
  RegistrationClient['events']['registerForEvent']['mutationOptions']
>;
type RegistrationClient = ReturnType<typeof AppRpc.injectClient>;
type WaitlistOptions = ReturnType<
  RegistrationClient['events']['joinWaitlist']['mutationOptions']
>;
const submitRegistration = vi.fn<NonNullable<RegisterOptions['mutationFn']>>();
const submitWaitlist = vi.fn<NonNullable<WaitlistOptions['mutationFn']>>();
const checkAuthentication = vi.fn<() => Promise<boolean>>();
const registrationOptions = (): RegisterOptions => ({
  mutationFn: submitRegistration,
  mutationKey: ['register'],
});
const waitlistOptions = (): WaitlistOptions => ({
  mutationFn: submitWaitlist,
  mutationKey: ['waitlist'],
});
const authenticationOptions = (): AuthenticationOptions =>
  createRpcQueryOptions({
    pathSegments: ['config', 'isAuthenticated'],
    queryFn: checkAuthentication,
    type: 'query',
  });

const boundedRegistrationOption = (
  overrides: Partial<EventRegistrationOptionView> = {},
): EventRegistrationOptionView => ({
  closeRegistrationTime: new Date(Date.now() + 60_000).toISOString(),
  confirmedSpots: 0,
  description: null,
  eventId: 'bounded-event',
  id: 'bounded-option',
  isPaid: false,
  openRegistrationTime: new Date(Date.now() - 60_000).toISOString(),
  organizingRegistration: false,
  price: 0,
  questions: [
    {
      description: null,
      id: 'bounded-question',
      required: true,
      sortOrder: 0,
      title: 'Your answer',
    },
  ],
  registrationMode: 'fcfs',
  reservedSpots: 0,
  spots: 50,
  title: 'Participant',
  ...overrides,
});

describe('EventRegistrationOptionComponent input limits', () => {
  const findButton = (element: HTMLElement, label: string) =>
    [...element.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === label,
    );

  let queryClient: QueryClient;

  beforeEach(async () => {
    checkAuthentication.mockReset().mockResolvedValue(true);
    submitRegistration.mockReset().mockResolvedValue(undefined);
    submitWaitlist.mockReset().mockResolvedValue(undefined);
    queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { gcTime: 0, retry: false },
      },
    });
    await TestBed.configureTestingModule({
      imports: [EventRegistrationOptionComponent],
      providers: [
        provideTanStackQuery(queryClient),
        { provide: TENANT_DATE_PIPE_TIMEZONE, useValue: 'Europe/Berlin' },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            config: {
              isAuthenticated: { queryOptions: authenticationOptions },
            },
            events: {
              canOrganize: {
                queryKey: ({ eventId }: { eventId: string }) => [
                  'organize',
                  eventId,
                ],
              },
              findOne: { queryKey: ({ id }: { id: string }) => ['event', id] },
              getRegistrationStatus: {
                queryKey: ({ eventId }: { eventId: string }) => [
                  'registration-status',
                  eventId,
                ],
              },
              joinWaitlist: { mutationOptions: waitlistOptions },
              registerForEvent: { mutationOptions: registrationOptions },
            },
            queryFilter: createRpcQueryFilter,
            users: {
              canUseScanner: { queryKey: () => ['scanner'] },
              events: { queryKey: () => ['user-events'] },
            },
          },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    queryClient.clear();
  });

  const render = async (option: EventRegistrationOptionView) => {
    const fixture = TestBed.createComponent(EventRegistrationOptionComponent);
    fixture.componentRef.setInput('registrationOption', option);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element: unknown = fixture.nativeElement;
    if (!(element instanceof HTMLElement))
      throw new Error('Expected an HTML registration root');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('button, time')).not.toBeNull();
    });
    return { element, fixture };
  };

  it.each([true, false])(
    'hides the entire form before opening (signed in: %s)',
    async (authenticated) => {
      checkAuthentication.mockResolvedValue(authenticated);
      const opening = new Date(Date.now() + 2 * 86_400_000).toISOString();
      const { element } = await render(
        boundedRegistrationOption({ openRegistrationTime: opening }),
      );
      expect(element.textContent).toContain('Sign-up opens in 2 days');
      expect(element.querySelector('time')?.getAttribute('title')).toBe(
        'Europe/Berlin',
      );
      expect(element.querySelector('time')?.getAttribute('datetime')).toBe(
        opening,
      );
      expect(element.querySelector('input, textarea, button, a')).toBeNull();
    },
  );

  it('reveals the form automatically when sign-up opens', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const { element, fixture } = await render(
        boundedRegistrationOption({
          openRegistrationTime: new Date(Date.now() + 1000).toISOString(),
        }),
      );
      expect(element.querySelector('textarea')).toBeNull();
      await vi.advanceTimersByTimeAsync(1001);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(element.querySelector('textarea')).not.toBeNull();
      expect(element.textContent).not.toContain('Sign-up opens');
    } finally {
      vi.useRealTimers();
    }
  });

  it('focuses failed submission feedback above the form and preserves answers', async () => {
    submitRegistration.mockRejectedValueOnce({
      _tag: 'EventRegistrationConflictError',
      message: 'This sign-up choice is now full.',
    });
    const { element, fixture } = await render(boundedRegistrationOption());
    const answer = element.querySelector('textarea');
    if (!(answer instanceof HTMLTextAreaElement))
      throw new Error('Expected answer');
    answer.value = 'Keep my answer';
    answer.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    const signUp = findButton(element, 'Sign up');
    expect(signUp).toBeDefined();
    signUp?.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('[role="alert"]')?.textContent).toContain(
        'This sign-up choice is now full.',
      );
    });
    await fixture.whenStable();
    expect(document.activeElement).toBe(
      element.querySelector('[role="alert"]'),
    );
    expect(answer.value).toBe('Keep my answer');
  });

  it('keeps answers and guests while checking sign-in again without submitting', async () => {
    const { element, fixture } = await render(boundedRegistrationOption());
    const answer = element.querySelector('textarea');
    const guests = element.querySelector('input[type="number"]');
    if (!(answer instanceof HTMLTextAreaElement))
      throw new Error('Expected an answer textarea');
    if (!(guests instanceof HTMLInputElement))
      throw new Error('Expected a guest quantity input');
    answer.value = 'Keep this answer';
    answer.dispatchEvent(new Event('input', { bubbles: true }));
    guests.value = '2';
    guests.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();

    checkAuthentication.mockRejectedValueOnce(
      new Error('Sign-in check unavailable'),
    );
    await queryClient.refetchQueries({
      exact: true,
      queryKey: authenticationOptions().queryKey,
    });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.textContent?.replaceAll(/\s+/g, ' ')).toContain(
        'Your sign-up was not sent.',
      );
    });
    const checkAgain = findButton(element, 'Check again');
    if (!(checkAgain instanceof HTMLButtonElement))
      throw new Error('Expected a sign-in check button');
    expect(checkAgain.textContent?.trim()).toBe('Check again');
    expect(checkAuthentication).toHaveBeenCalledTimes(2);
    expect(submitRegistration).not.toHaveBeenCalled();
    expect(submitWaitlist).not.toHaveBeenCalled();

    checkAgain.click();
    await fixture.whenStable();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(findButton(element, 'Sign up')).toBeDefined();
    });
    const restoredAnswer = element.querySelector('textarea');
    const restoredGuests = element.querySelector('input[type="number"]');
    if (!(restoredAnswer instanceof HTMLTextAreaElement))
      throw new Error('Expected the preserved answer textarea');
    if (!(restoredGuests instanceof HTMLInputElement))
      throw new Error('Expected the preserved guest quantity input');
    expect(restoredAnswer.value).toBe('Keep this answer');
    expect(restoredGuests.value).toBe('2');
    expect(checkAuthentication).toHaveBeenCalledTimes(3);
    expect(submitRegistration).not.toHaveBeenCalled();
    expect(submitWaitlist).not.toHaveBeenCalled();
  });

  it('caps guests at the shared maximum and remaining capacity before submitting', async () => {
    const option = boundedRegistrationOption({ questions: [] });
    const { element, fixture } = await render(option);
    const guests = element.querySelector('input[type="number"]');
    if (!(guests instanceof HTMLInputElement))
      throw new Error('Expected a guest quantity input');
    expect(guests.max).toBe(String(MAX_REGISTRATION_GUESTS));
    guests.value = String(MAX_REGISTRATION_GUESTS + 5);
    guests.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    expect(guests.value).toBe(String(MAX_REGISTRATION_GUESTS));
    guests.value = String(MAX_REGISTRATION_GUESTS + 1);
    guests.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    expect(guests.value).toBe(String(MAX_REGISTRATION_GUESTS));
    fixture.componentRef.setInput('registrationOption', {
      ...option,
      spots: 4,
    });
    fixture.detectChanges();
    expect(guests.max).toBe('3');
    const registerButton = findButton(element, 'Sign up');
    if (!(registerButton instanceof HTMLButtonElement))
      throw new Error('Expected a registration button');
    registerButton.click();
    await fixture.whenStable();
    expect(submitRegistration).toHaveBeenCalledOnce();
    expect(submitRegistration.mock.calls[0]?.[0]).toMatchObject({
      guestCount: 3,
    });
  });

  it.each([
    { description: null, waitlist: false },
    { description: 'Share any food allergies.', waitlist: false },
    { description: null, waitlist: true },
    { description: 'Share any food allergies.', waitlist: true },
  ])(
    'explains the answer limit and preserves validation for $waitlist with $description',
    async ({ description, waitlist }) => {
      const option = boundedRegistrationOption({
        confirmedSpots: waitlist ? 50 : 0,
      });
      option.questions = option.questions.map((question) => ({
        ...question,
        description,
      }));
      const { element, fixture } = await render(option);
      const answer = element.querySelector('textarea');
      if (!(answer instanceof HTMLTextAreaElement))
        throw new Error('Expected an answer textarea');
      expect(answer.maxLength).toBe(MAX_REGISTRATION_ANSWER_LENGTH);
      const limitHint = [...element.querySelectorAll('mat-hint')].find(
        (hint) =>
          hint.textContent?.trim() ===
          `${MAX_REGISTRATION_ANSWER_LENGTH} characters maximum`,
      );
      if (!(limitHint instanceof HTMLElement))
        throw new Error('Expected a persistent answer limit hint');
      const expectLimitHint = () => {
        expect(limitHint.textContent?.trim()).toBe(
          `${MAX_REGISTRATION_ANSWER_LENGTH} characters maximum`,
        );
        expect(answer.getAttribute('aria-describedby')?.split(' ')).toContain(
          limitHint.id,
        );
      };
      expect(answer.value).toBe('');
      expectLimitHint();
      if (description) {
        const descriptionHint = [...element.querySelectorAll('mat-hint')].find(
          (hint) => hint.textContent?.trim() === description,
        );
        expect(descriptionHint).toBeDefined();
        expect(answer.getAttribute('aria-describedby')?.split(' ')).toContain(
          descriptionHint?.id,
        );
      }
      answer.value = 'A short answer';
      answer.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
      expectLimitHint();
      answer.value = 'a'.repeat(MAX_REGISTRATION_ANSWER_LENGTH + 1);
      answer.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
      expect(element.textContent?.replaceAll(/\s+/g, ' ')).toContain(
        `Each answer must be ${MAX_REGISTRATION_ANSWER_LENGTH} characters or fewer.`,
      );
      expect(answer.getAttribute('aria-describedby')?.split(' ')).toContain(
        option.id + '-answer-length-error',
      );
      expectLimitHint();
      const button = findButton(
        element,
        waitlist ? 'Join waitlist' : 'Sign up',
      );
      if (!(button instanceof HTMLButtonElement))
        throw new Error('Expected a sign-up button');
      expect(button.disabled).toBe(true);
      if (waitlist) fixture.componentInstance.joinWaitlist(option);
      else fixture.componentInstance.register(option);
      expect(submitRegistration).not.toHaveBeenCalled();
      expect(submitWaitlist).not.toHaveBeenCalled();
      answer.value = 'a'.repeat(MAX_REGISTRATION_ANSWER_LENGTH);
      answer.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
      expectLimitHint();
      expect(button.disabled).toBe(false);
      button.click();
      await fixture.whenStable();
      const mutation = waitlist ? submitWaitlist : submitRegistration;
      expect(mutation).toHaveBeenCalledOnce();
      expect(mutation.mock.calls[0]?.[0]).toMatchObject({
        answers: [
          {
            answer: 'a'.repeat(MAX_REGISTRATION_ANSWER_LENGTH),
            questionId: 'bounded-question',
          },
        ],
      });
    },
  );
});
