import '@angular/compiler';
import { OverlayContainer } from '@angular/cdk/overlay';
import { TestBed } from '@angular/core/testing';
import {
  MAT_DIALOG_DEFAULT_OPTIONS,
  MatDialog,
} from '@angular/material/dialog';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TENANT_DATE_PIPE_TIMEZONE } from '../../core/tenant-date.pipe';
import {
  MemberOnboardingAnswersDialogComponent,
  type MemberOnboardingAnswersDialogData,
  MemberOnboardingAnswersOperations,
} from './member-onboarding-answers-dialog.component';

const data: MemberOnboardingAnswersDialogData = {
  memberName: 'Alex Morgan',
  userId: 'user-1',
};

describe('MemberOnboardingAnswersDialogComponent', () => {
  const loadAnswers = vi.fn();
  let queryClient: QueryClient;

  beforeEach(async () => {
    loadAnswers.mockReset();
    queryClient = new QueryClient({
      defaultOptions: { queries: { gcTime: 0, retry: false } },
    });
    await TestBed.configureTestingModule({
      providers: [
        provideTanStackQuery(queryClient),
        { provide: TENANT_DATE_PIPE_TIMEZONE, useValue: 'Europe/Berlin' },
        {
          provide: MAT_DIALOG_DEFAULT_OPTIONS,
          useValue: {
            autoFocus: false,
            enterAnimationDuration: 0,
            exitAnimationDuration: 0,
            restoreFocus: false,
          },
        },
        {
          provide: MemberOnboardingAnswersOperations,
          useValue: {
            findAnswers: (userId: string) => ({
              queryFn: () => loadAnswers(userId),
              queryKey: ['onboarding-answers', userId],
            }),
          },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    TestBed.inject(MatDialog).closeAll();
    TestBed.resetTestingModule();
    queryClient.clear();
    vi.restoreAllMocks();
  });

  const openDialog = async () => {
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    TestBed.inject(MatDialog).open(MemberOnboardingAnswersDialogComponent, {
      data,
    });
    const settle = async (assertion: () => void) => {
      await vi.waitFor(() => {
        TestBed.tick();
        assertion();
      });
    };
    await settle(() => {
      expect(overlay.textContent).toContain('Onboarding answers');
    });
    const text = () => (overlay.textContent ?? '').replaceAll(/\s+/g, ' ');
    return { overlay, settle, text };
  };

  it('shows a loading status with the member name while the answers load', async () => {
    loadAnswers.mockReturnValue(
      new Promise<never>(() => {
        // Never settles: the dialog stays in its loading state.
      }),
    );
    const { overlay, text } = await openDialog();

    expect(text()).toContain('Alex Morgan');
    expect(overlay.querySelector('[role="status"]')?.textContent).toContain(
      'Loading answers',
    );
    expect(loadAnswers).toHaveBeenCalledWith('user-1');
  });

  it('lists answers, unanswered questions and retired questions', async () => {
    loadAnswers.mockResolvedValue({
      questions: [
        {
          answer: 'Line one\nLine two',
          answeredAt: '2026-12-01T10:00:00.000Z',
          id: 'question-1',
          prompt: 'How did you hear about us?',
          retired: false,
        },
        {
          answer: null,
          answeredAt: null,
          id: 'question-2',
          prompt: 'Which university?',
          retired: false,
        },
        {
          answer: 'Old answer',
          answeredAt: '2026-11-01T10:00:00.000Z',
          id: 'question-3',
          prompt: 'Old question',
          retired: true,
        },
      ],
    });
    const { overlay, settle, text } = await openDialog();

    await settle(() => {
      expect(text()).toContain('How did you hear about us?');
    });
    const terms = [...overlay.querySelectorAll('dt')];
    const definitions = [...overlay.querySelectorAll('dd')];
    expect(terms).toHaveLength(3);
    expect(terms[0]?.textContent).not.toContain('Retired');
    expect(terms[2]?.textContent).toContain('Old question');
    expect(terms[2]?.textContent).toContain('Retired');
    expect(definitions[0]?.textContent).toContain('Line one\nLine two');
    expect(definitions[0]?.textContent).toContain('Answered');
    expect(definitions[0]?.textContent).toContain('Dec 1, 2026');
    expect(definitions[1]?.textContent).toContain('Not answered yet');
    expect(definitions[1]?.textContent).not.toContain('Answered ');
    expect(definitions[2]?.textContent).toContain('Old answer');
  });

  it('says so when the organization has no onboarding questions', async () => {
    loadAnswers.mockResolvedValue({ questions: [] });
    const { overlay, settle, text } = await openDialog();

    await settle(() => {
      expect(text()).toContain(
        'This organization has no onboarding questions.',
      );
    });
    expect(overlay.querySelector('dl')).toBeNull();
  });

  it('announces a failed load and retries', async () => {
    loadAnswers
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue({
        questions: [
          {
            answer: 'TUM',
            answeredAt: '2026-12-01T10:00:00.000Z',
            id: 'question-1',
            prompt: 'Which university?',
            retired: false,
          },
        ],
      });
    const { overlay, settle, text } = await openDialog();

    await settle(() => {
      expect(overlay.querySelector('[role="alert"]')).not.toBeNull();
    });
    expect(text()).toContain('The answers could not be loaded');
    const retry = [...overlay.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Try again',
    );
    expect(retry).toBeDefined();
    retry?.click();

    await settle(() => {
      expect(text()).toContain('TUM');
    });
    expect(overlay.querySelector('[role="alert"]')).toBeNull();
    expect(loadAnswers).toHaveBeenCalledTimes(2);
  });

  it('closes with the Close button', async () => {
    loadAnswers.mockResolvedValue({ questions: [] });
    const { overlay, settle } = await openDialog();
    const close = [...overlay.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Close',
    );
    expect(close).toBeDefined();
    close?.click();

    await settle(() => {
      expect(overlay.textContent).not.toContain('Onboarding answers');
    });
  });
});
