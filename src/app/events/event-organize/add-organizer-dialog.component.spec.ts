import '@angular/compiler';
import { OverlayContainer } from '@angular/cdk/overlay';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  MAT_DIALOG_DEFAULT_OPTIONS,
  MatDialog,
} from '@angular/material/dialog';
import {
  EventRegistrationConflictError,
  EventRegistrationInternalError,
  EventRegistrationNotFoundError,
} from '@shared/rpc-contracts/app-rpcs/events.errors';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import { firstValueFrom, Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_RPC_CLIENT } from '../../core/effect-rpc-angular-client';
import {
  AddOrganizerDialogComponent,
  type AddOrganizerDialogData,
  type AddOrganizerDialogResult,
} from './add-organizer-dialog.component';

interface CandidateSearch {
  readonly eventId: string;
  readonly registrationOptionId: string;
  readonly search: string;
}

const helper = {
  availableSpots: 3,
  registrationOptionId: 'helper',
  title: 'Helper',
};
const lead = {
  availableSpots: 1,
  registrationOptionId: 'lead',
  title: 'Lead',
};
const full = {
  availableSpots: 0,
  registrationOptionId: 'full',
  title: 'Crew',
};

const alex = {
  alreadySignedUp: false,
  email: 'alex@example.test',
  firstName: 'Alex',
  id: 'user-alex',
  lastName: 'Able',
};
const alexis = {
  alreadySignedUp: true,
  email: 'alexis@example.test',
  firstName: 'Alexis',
  id: 'user-alexis',
  lastName: 'Taken',
};

describe('AddOrganizerDialogComponent', () => {
  const ended = signal(false);
  const addOrganizer = vi.fn();
  const findCandidates = vi.fn();
  const refresh = vi.fn();
  const refreshing = signal(false);
  let queryClient: QueryClient;

  beforeEach(async () => {
    ended.set(false);
    refresh.mockReset();
    refreshing.set(false);
    addOrganizer.mockReset().mockResolvedValue(undefined);
    findCandidates.mockReset().mockImplementation(async () => [alex, alexis]);
    queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { gcTime: 0, retry: false },
      },
    });
    await TestBed.configureTestingModule({
      providers: [
        provideTanStackQuery(queryClient),
        {
          provide: MAT_DIALOG_DEFAULT_OPTIONS,
          useValue: {
            autoFocus: false,
            disableClose: false,
            enterAnimationDuration: 0,
            exitAnimationDuration: 0,
            restoreFocus: false,
          },
        },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            events: {
              addOrganizer: {
                mutationOptions: () => ({ mutationFn: addOrganizer }),
              },
              findOrganizerCandidates: {
                queryOptions: (input: CandidateSearch) => ({
                  queryFn: () => findCandidates(input),
                  queryKey: ['candidates', input],
                }),
              },
              getOrganizeOverview: {
                queryKey: (input: { eventId: string }) => ['overview', input],
              },
            },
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

  const openDialog = async (
    options: ReturnType<AddOrganizerDialogData['options']> = [helper],
    liveOptions = signal(options),
  ) => {
    const overlay = TestBed.inject(OverlayContainer).getContainerElement();
    const closedResults: (AddOrganizerDialogResult | undefined)[] = [];
    const dialogRef = TestBed.inject(MatDialog).open<
      AddOrganizerDialogComponent,
      AddOrganizerDialogData,
      AddOrganizerDialogResult
    >(AddOrganizerDialogComponent, {
      data: {
        eventId: 'event-1',
        hasEnded: ended,
        options: liveOptions,
        refresh,
        refreshFailed: () => false,
        refreshing,
      },
    });
    dialogRef.afterClosed().subscribe((result) => {
      closedResults.push(result);
    });
    const settle = (assertion: () => void) =>
      vi.waitFor(() => {
        TestBed.tick();
        assertion();
      });
    await settle(() => {
      expect(overlay.textContent).toContain('Add organizer');
    });
    const text = () => overlay.textContent ?? '';
    const button = (label: string): HTMLButtonElement => {
      const result = [
        ...overlay.querySelectorAll<HTMLButtonElement>('button'),
      ].find((candidate) => candidate.textContent?.trim() === label);
      if (!result) throw new Error(`Expected the ${label} button.`);
      return result;
    };
    const input = (): HTMLInputElement => {
      const result = overlay.querySelector<HTMLInputElement>('input');
      if (!result) throw new Error('Expected the member input.');
      return result;
    };
    const type = (value: string) => {
      const field = input();
      field.focus();
      field.value = value;
      field.dispatchEvent(new Event('input'));
      TestBed.tick();
    };
    const resultOptions = () => [
      ...overlay.querySelectorAll<HTMLElement>('mat-option'),
    ];
    const pickResult = async (name: string) => {
      await settle(() => {
        expect(resultOptions().some((o) => o.textContent?.includes(name))).toBe(
          true,
        );
      });
      resultOptions()
        .find((o) => o.textContent?.includes(name))
        ?.click();
      await settle(() => {
        expect(button('Add organizer').disabled).toBe(false);
      });
    };
    return {
      button,
      closedResults,
      dialogRef,
      input,
      overlay,
      pickResult,
      resultOptions,
      settle,
      text,
      type,
    };
  };

  const submitButton = (overlay: HTMLElement) =>
    [
      ...overlay.querySelectorAll<HTMLButtonElement>(
        ':scope mat-dialog-actions button',
      ),
    ].find(
      (candidate) =>
        candidate.textContent?.includes('Add organizer') ||
        candidate.textContent?.includes('Adding'),
    );

  it('shows a single organizer choice as text, preselected, without a select', async () => {
    const { overlay, text } = await openDialog([helper]);

    expect(overlay.querySelector('mat-select')).toBeNull();
    expect(text()).toContain('Organizer choice');
    expect(text()).toContain('Helper · 3 places left');
    expect(text()).toContain('Any member of this organization can be added.');
    expect(text()).toContain('The person is confirmed right away');
    expect(text()).not.toContain('sign-up questions');
  });

  it('preselects the first choice with places and disables full choices', async () => {
    const { overlay, settle } = await openDialog([full, lead, helper]);

    const select = overlay.querySelector('mat-select');
    await settle(() => {
      expect(select?.textContent).toContain('Lead · 1 place left');
    });

    select?.querySelector<HTMLElement>('.mat-mdc-select-trigger')?.click();
    await settle(() => {
      expect(overlay.querySelectorAll('mat-option')).toHaveLength(3);
    });
    const choices = [...overlay.querySelectorAll<HTMLElement>('mat-option')];
    expect(choices[0]?.textContent).toContain('Crew · Full');
    expect(choices[0]?.getAttribute('aria-disabled')).toBe('true');
    expect(choices[1]?.getAttribute('aria-disabled')).toBe('false');
  });

  it('searches only from the minimum length, trimmed', async () => {
    const { settle, type } = await openDialog();

    type('a');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(findCandidates).not.toHaveBeenCalled();

    type('  al ');
    await settle(() => {
      expect(findCandidates).toHaveBeenCalledExactlyOnceWith({
        eventId: 'event-1',
        registrationOptionId: 'helper',
        search: 'al',
      });
    });
  });

  it('lists name and email, and shows people who already signed up as disabled', async () => {
    const { resultOptions, settle, type } = await openDialog();

    type('alex');
    await settle(() => {
      expect(resultOptions()).toHaveLength(2);
    });
    const [free, taken] = resultOptions();
    expect(free?.textContent).toContain('Alex Able');
    expect(free?.textContent).toContain('alex@example.test');
    expect(free?.getAttribute('aria-disabled')).toBe('false');
    expect(taken?.textContent).toContain('Alexis Taken');
    expect(taken?.textContent).toContain('Already signed up for this event');
    expect(taken?.getAttribute('aria-disabled')).toBe('true');
  });

  it('enables submit only once a member is picked from the list', async () => {
    const { input, overlay, pickResult, type } = await openDialog();
    expect(submitButton(overlay)?.disabled).toBe(true);

    type('alex');
    expect(submitButton(overlay)?.disabled).toBe(true);

    await pickResult('Alex Able');
    expect(submitButton(overlay)?.disabled).toBe(false);
    expect(input().value).toBe('Alex Able');
  });

  it('requires a fresh pick even after retyping the same name', async () => {
    const { overlay, pickResult, resultOptions, settle, type } =
      await openDialog();
    type('alex');
    await pickResult('Alex Able');
    await settle(() => expect(resultOptions()).toHaveLength(0));

    type('Alex Abl');
    type('Alex Able');

    await settle(() => {
      expect(submitButton(overlay)?.disabled).toBe(true);
    });
    expect(addOrganizer).not.toHaveBeenCalled();
    await pickResult('Alex Able');
  });

  it('clears the picked member when another choice is selected', async () => {
    const { overlay, pickResult, settle, type } = await openDialog([
      helper,
      lead,
    ]);
    type('alex');
    await pickResult('Alex Able');

    overlay.querySelector<HTMLElement>('.mat-mdc-select-trigger')?.click();
    await settle(() => {
      expect(
        overlay.querySelectorAll(':scope .mat-mdc-select-panel mat-option')
          .length,
      ).toBeGreaterThan(0);
    });
    [...overlay.querySelectorAll<HTMLElement>('mat-option')]
      .find((o) => o.textContent?.includes('Lead'))
      ?.click();

    await settle(() => {
      expect(submitButton(overlay)?.disabled).toBe(true);
      expect(overlay.querySelector('input')?.value).toBe('');
    });
  });

  it('says when nobody matches', async () => {
    findCandidates.mockResolvedValue([]);
    const { settle, text, type } = await openDialog();

    type('nobody');

    await settle(() => {
      expect(text()).toContain('No other member matches “nobody”.');
    });
  });

  it('reports a failed search and retries it', async () => {
    findCandidates.mockRejectedValueOnce(new Error('Private transport detail'));
    const { button, resultOptions, settle, text, type } = await openDialog();

    type('alex');
    await settle(() => {
      expect(text()).toContain('Members could not be loaded.');
    });
    expect(text()).not.toContain('Private transport detail');

    button('Try again').click();

    await settle(() => {
      expect(resultOptions()).toHaveLength(2);
    });
  });

  it('does not look up a debounced search after the event ends', async () => {
    const { overlay, type } = await openDialog();
    vi.useFakeTimers();
    try {
      type('alex');
      ended.set(true);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(500);
      TestBed.tick();
      expect(overlay.querySelector('input')).toBeNull();
      expect(findCandidates).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops visible results at event end and leaves only Close', async () => {
    const { button, closedResults, overlay, resultOptions, settle, type } =
      await openDialog();
    type('alex');
    await settle(() => expect(resultOptions()).toHaveLength(2));
    ended.set(true);
    await settle(() => {
      expect(resultOptions()).toHaveLength(0);
      expect(overlay.querySelector('input')).toBeNull();
      expect(submitButton(overlay)).toBeUndefined();
    });
    button('Close').click();
    await settle(() => expect(closedResults).toEqual([undefined]));
    expect(addOrganizer).not.toHaveBeenCalled();
  });

  it('lets an addition pending at event end finish and closes with the name', async () => {
    const gate = new Subject<undefined>();
    addOrganizer.mockReturnValue(firstValueFrom(gate));
    const { closedResults, dialogRef, overlay, pickResult, settle, type } =
      await openDialog([helper, lead]);
    type('alex');
    await pickResult('Alex Able');

    submitButton(overlay)?.click();

    await settle(() => {
      expect(submitButton(overlay)?.textContent?.trim()).toBe('Adding…');
    });
    expect(submitButton(overlay)?.disabled).toBe(true);
    expect(dialogRef.disableClose).toBe(true);
    expect(overlay.querySelector('input')?.disabled).toBe(true);
    expect(addOrganizer).toHaveBeenCalledExactlyOnceWith(
      {
        eventId: 'event-1',
        registrationOptionId: 'helper',
        userId: 'user-alex',
      },
      expect.anything(),
    );

    ended.set(true);
    await settle(() => {
      expect(overlay.querySelector('input')).toBeNull();
      expect(submitButton(overlay)?.disabled).toBe(true);
      expect(dialogRef.disableClose).toBe(true);
    });
    gate.next(undefined);

    await settle(() => {
      expect(closedResults).toEqual([{ name: 'Alex Able' }]);
    });
  });

  it.each([
    {
      error: new EventRegistrationConflictError({
        message: 'This choice has no free place left.',
      }),
      expected: 'This choice has no free place left.',
    },
    {
      error: new EventRegistrationNotFoundError({
        message: 'This member is not part of this organization.',
      }),
      expected: 'This member is not part of this organization.',
    },
    {
      error: new EventRegistrationInternalError({
        message: 'Private database detail',
      }),
      expected:
        'The result could not be confirmed. Check the organizer list before trying again.',
    },
    {
      error: new Error('Private transport detail'),
      expected:
        'The result could not be confirmed. Check the organizer list before trying again.',
    },
  ])(
    'shows $expected inline, keeps the dialog open and refreshes the list behind it',
    async ({ error, expected }) => {
      addOrganizer.mockRejectedValue(error);
      const overviewKey = ['overview', { eventId: 'event-1' }];
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      const { closedResults, dialogRef, overlay, pickResult, settle, type } =
        await openDialog();
      type('alex');
      await pickResult('Alex Able');

      submitButton(overlay)?.click();

      await settle(() => {
        const alert = overlay.querySelector('[role="alert"]');
        expect(alert?.textContent?.trim()).toBe(expected);
      });
      expect(overlay.textContent).not.toContain('Private');
      expect(dialogRef.disableClose).toBe(false);
      expect(closedResults).toEqual([]);
      expect(submitButton(overlay)?.disabled).toBe(false);
      expect(invalidate).toHaveBeenCalledWith({
        exact: true,
        queryKey: overviewKey,
      });
    },
  );

  it('does not offer a search for a choice that is full', async () => {
    const { input, overlay, text } = await openDialog([full]);

    expect(text()).toContain('Crew · Full');
    expect(text()).not.toContain('confirmed right away');
    expect(input().disabled).toBe(true);
    expect(submitButton(overlay)?.disabled).toBe(true);
  });

  it('uses the only remaining choice once the chosen one disappears', async () => {
    const liveOptions = signal([helper, lead]);
    const { input, overlay, pickResult, settle, text, type } = await openDialog(
      [helper, lead],
      liveOptions,
    );

    liveOptions.set([lead]);

    await settle(() => {
      expect(text()).toContain('Lead · 1 place left');
    });
    expect(input().disabled).toBe(false);
    type('Ale');
    await pickResult('Alex Able');
    expect(submitButton(overlay)?.disabled).toBe(false);
    submitButton(overlay)?.click();
    await settle(() => {
      expect(addOrganizer.mock.calls[0]?.[0]).toMatchObject({
        registrationOptionId: 'lead',
        userId: alex.id,
      });
    });
  });

  it('refreshes on open and lets a manager use a released place without submitting', async () => {
    const liveOptions = signal([full]);
    const { button, input, pickResult, settle, text, type } = await openDialog(
      [full],
      liveOptions,
    );
    expect(refresh).toHaveBeenCalledOnce();
    expect(input().disabled).toBe(true);
    refresh.mockImplementationOnce(() => {
      refreshing.set(true);
    });
    button('Refresh').click();
    await settle(() => expect(button('Refreshing…').disabled).toBe(true));
    button('Refreshing…').click();
    expect(refresh).toHaveBeenCalledTimes(2);

    liveOptions.set([{ ...full, availableSpots: 1 }]);
    refreshing.set(false);
    await settle(() => expect(text()).toContain('Crew · 1 place left'));
    expect(input().disabled).toBe(false);
    type('Ale');
    await pickResult('Alex Able');
    refresh.mockImplementationOnce(() => liveOptions.set([full]));
    button('Refresh').click();
    await settle(() => expect(button('Add organizer').disabled).toBe(true));
    expect(text()).toContain('Crew · Full');
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(addOrganizer).not.toHaveBeenCalled();
  });

  it('shows a choice that filled while the dialog was open', async () => {
    const liveOptions = signal([helper]);
    const { input, overlay, settle, text } = await openDialog(
      [helper],
      liveOptions,
    );
    expect(input().disabled).toBe(false);

    liveOptions.set([{ ...helper, availableSpots: 0 }]);

    await settle(() => {
      expect(text()).toContain('Helper · Full');
    });
    expect(text()).toContain('This choice is full, so nobody can be added');
    expect(input().disabled).toBe(true);
    expect(submitButton(overlay)?.disabled).toBe(true);
  });
});
