import '@angular/compiler';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { createTestRpcQueryOptions } from '@app/testing/rpc-query-test-options';
import {
  onlineManager,
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_RPC_CLIENT, AppRpc } from '../../core/effect-rpc-angular-client';
import {
  answerGroupingKey,
  EventRegistrationAnswersComponent,
  listAnswersByAttendee,
  type RegistrationAnswersData,
  showsOptionTitles,
  summarizeAnswersByQuestion,
} from './event-registration-answers.component';

const sampleData = {
  questions: [
    {
      id: 'q-diet',
      registrationOptionId: 'option-1',
      registrationOptionTitle: 'Participant',
      required: true,
      title: 'Dietary needs',
    },
    {
      id: 'q-shirt',
      registrationOptionId: 'option-2',
      registrationOptionTitle: 'Helper',
      required: false,
      title: 'Shirt size',
    },
  ],
  registrations: [
    {
      answers: [{ answer: 'Vegan', questionId: 'q-diet' }],
      firstName: 'Alice',
      lastName: 'Able',
      registrationId: 'r-1',
      registrationOptionId: 'option-1',
      status: 'CONFIRMED',
    },
    {
      answers: [{ answer: '  vegan ', questionId: 'q-diet' }],
      firstName: 'Ben',
      lastName: 'Baker',
      registrationId: 'r-2',
      registrationOptionId: 'option-1',
      status: 'CONFIRMED',
    },
    {
      answers: [{ answer: 'Nuts\nand more', questionId: 'q-diet' }],
      firstName: 'Cara',
      lastName: 'Cole',
      registrationId: 'r-3',
      registrationOptionId: 'option-1',
      status: 'PENDING',
    },
    {
      answers: [],
      firstName: 'Dan',
      lastName: 'Dole',
      registrationId: 'r-4',
      registrationOptionId: 'option-1',
      status: 'CONFIRMED',
    },
    {
      answers: [{ answer: ' '.repeat(3), questionId: 'q-shirt' }],
      firstName: 'Eve',
      lastName: 'East',
      registrationId: 'r-5',
      registrationOptionId: 'option-2',
      status: 'CONFIRMED',
    },
  ],
} satisfies RegistrationAnswersData;

describe('registration answer grouping', () => {
  it('folds case and surrounding whitespace', () => {
    expect(answerGroupingKey('  VeGan ')).toBe('vegan');
  });

  it('combines equivalent accents but preserves the first spelling and individual answers', () => {
    const answers = ['  Cafe\u{301} ', 'CAFÉ', 'Cafe'];
    const data = {
      ...sampleData,
      registrations: sampleData.registrations
        .slice(0, 3)
        .map((registration, index) => ({
          ...registration,
          answers: [{ answer: answers[index], questionId: 'q-diet' }],
        })),
    };

    const [diet] = summarizeAnswersByQuestion(data);

    expect(answerGroupingKey('Cafe\u{301}')).toBe('café');
    expect(diet).toMatchObject({ answeredCount: 3, registeredCount: 3 });
    expect(diet?.groups).toEqual([
      { answer: 'Cafe\u{301}', count: 2, names: ['Alice Able', 'Ben Baker'] },
      { answer: 'Cafe', count: 1, names: ['Cara Cole'] },
    ]);
    expect(
      listAnswersByAttendee(data).map(({ rows }) => rows[0]?.answer),
    ).toEqual(answers);
  });

  it('keeps distinct spellings and compatibility characters separate', () => {
    expect(answerGroupingKey('Straße')).not.toBe(answerGroupingKey('STRASSE'));
    expect(answerGroupingKey('ﬀ')).not.toBe(answerGroupingKey('ff'));
  });

  it('groups equal answers, shows the first spelling and sorts by frequency', () => {
    const [diet] = summarizeAnswersByQuestion(sampleData);

    expect(diet).toMatchObject({ answeredCount: 3, registeredCount: 4 });
    expect(diet?.groups).toEqual([
      { answer: 'Vegan', count: 2, names: ['Alice Able', 'Ben Baker'] },
      { answer: 'Nuts\nand more', count: 1, names: ['Cara Cole'] },
    ]);
  });

  it('counts blank answers as unanswered', () => {
    const [, shirt] = summarizeAnswersByQuestion(sampleData);

    expect(shirt).toMatchObject({ answeredCount: 0, registeredCount: 1 });
    expect(shirt?.groups).toEqual([]);
  });

  it('lists each attendee with the questions of their own option', () => {
    const attendees = listAnswersByAttendee(sampleData);

    expect(attendees.map((attendee) => attendee.name)).toEqual([
      'Alice Able',
      'Ben Baker',
      'Cara Cole',
      'Dan Dole',
      'Eve East',
    ]);
    expect(attendees[0]?.rows).toEqual([
      { answer: 'Vegan', questionId: 'q-diet', title: 'Dietary needs' },
    ]);
    expect(attendees[2]?.pending).toBe(true);
    expect(attendees[3]?.rows[0]?.answer).toBeNull();
    expect(attendees[4]?.rows).toEqual([
      { answer: null, questionId: 'q-shirt', title: 'Shirt size' },
    ]);
  });

  it('shows option titles only when several options ask questions', () => {
    expect(showsOptionTitles(sampleData)).toBe(true);
    expect(
      showsOptionTitles({
        questions: sampleData.questions.slice(0, 1),
        registrations: [],
      }),
    ).toBe(false);
  });
});

describe('EventRegistrationAnswersComponent', () => {
  type Client = ReturnType<typeof AppRpc.injectClient>;
  type AnswersOptions = ReturnType<
    Client['events']['getRegistrationAnswers']['queryOptions']
  >;

  let queryClient: QueryClient;
  let fixture: ComponentFixture<EventRegistrationAnswersComponent>;
  const fetchAnswers = vi.fn<() => Promise<RegistrationAnswersData>>();

  const render = async () => {
    await TestBed.configureTestingModule({
      imports: [EventRegistrationAnswersComponent],
      providers: [
        provideTanStackQuery(queryClient),
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            events: {
              getRegistrationAnswers: {
                queryOptions: (input: { eventId: string }): AnswersOptions =>
                  createTestRpcQueryOptions({
                    input,
                    keyPrefix: 'rpc',
                    pathSegments: ['events', 'getRegistrationAnswers'],
                    queryFn: fetchAnswers,
                  }),
              },
            },
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(EventRegistrationAnswersComponent);
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.detectChanges();
  };
  const root = (): HTMLElement => fixture.nativeElement;
  const settle = async (expectation: () => void) =>
    vi.waitFor(() => {
      fixture.detectChanges();
      expectation();
    });
  const text = () => root().textContent?.replaceAll(/\s+/g, ' ') ?? '';

  const selectAttendees = () => {
    const attendeeToggle = [
      ...root().querySelectorAll<HTMLButtonElement>(
        ':scope mat-button-toggle button',
      ),
    ].find((button) => button.textContent?.includes('By attendee'));
    attendeeToggle?.click();
  };

  beforeEach(() => {
    onlineManager.setOnline(true);
    fetchAnswers.mockReset();
    queryClient = new QueryClient({
      defaultOptions: { queries: { gcTime: 0, retry: false } },
    });
  });
  afterEach(() => {
    queryClient.clear();
    TestBed.resetTestingModule();
  });

  it('renders nothing while the answers are on their way', async () => {
    fetchAnswers.mockReturnValue(
      new Promise<never>(() => {
        /* Keep the query pending. */
      }),
    );
    await render();

    expect(root().querySelector('[role="status"]')).toBeNull();
    expect(text()).toBe('');
  });

  it('offers to try again after an error', async () => {
    fetchAnswers.mockRejectedValueOnce(new Error('offline'));
    await render();
    await settle(() => {
      expect(root().querySelector('[role="alert"]')).not.toBeNull();
    });
    fetchAnswers.mockResolvedValue(sampleData);

    const retry = [...root().querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Try again'),
    );
    retry?.click();

    await settle(() => {
      expect(root().querySelector('[role="alert"]')).toBeNull();
      expect(text()).toContain('Registration answers');
    });
  });

  it('renders nothing when the event asks no questions', async () => {
    fetchAnswers.mockResolvedValue({ questions: [], registrations: [] });
    await render();

    await settle(() => {
      expect(root().querySelector('[role="status"]')).toBeNull();
    });
    expect(text()).toBe('');
  });

  it.each([
    { count: '0 of 0 answered', mixed: false },
    { count: '3 of 4 answered', mixed: true },
  ])(
    'includes attendees whose choice asks no questions (mixed: $mixed)',
    async ({ count, mixed }) => {
      const visitor = {
        answers: [],
        firstName: 'Walt',
        lastName: 'Walker',
        registrationId: 'r-6',
        registrationOptionId: 'visit',
        status: 'CONFIRMED',
      } as const;
      fetchAnswers.mockResolvedValue({
        questions: sampleData.questions.slice(0, 1),
        registrations: mixed
          ? [...sampleData.registrations.slice(0, 4), visitor]
          : [visitor],
      });
      await render();
      await settle(() => expect(text()).toContain(count));
      selectAttendees();
      await settle(() => expect(text()).toContain('Walt Walker'));
      expect(text()).toContain('No questions for this sign-up choice');
      expect(text()).not.toContain('No sign-ups yet.');
      expect(root().querySelectorAll('h3')).toHaveLength(mixed ? 5 : 1);
      expect(text().includes('Not answered')).toBe(mixed);
    },
  );

  it('summarizes answers by question first, then lists attendees', async () => {
    fetchAnswers.mockResolvedValue(sampleData);
    await render();
    await settle(() => {
      expect(text()).toContain('Dietary needs');
    });

    expect(root().querySelector('h2')?.textContent).toContain(
      'Registration answers',
    );
    expect(text()).toContain('3 of 4 answered');
    expect(text()).toContain('0 of 1 answered');
    expect(text()).toContain('Participant');
    expect(text()).toContain('2 people: Alice Able, Ben Baker');

    selectAttendees();

    await settle(() => {
      expect(text()).toContain('Pending');
    });
    expect(text()).not.toContain('Awaiting approval');
    expect(text()).toContain('Not answered');
    expect(root().querySelectorAll('dl')).toHaveLength(5);
    expect(root().querySelector('h3')?.textContent).toContain('Alice Able');
    expect(
      root().querySelector('dd.whitespace-pre-line')?.textContent,
    ).toContain('Vegan');
  });
});
