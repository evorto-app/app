import '@angular/compiler';
import { OverlayContainer } from '@angular/cdk/overlay';
import { ApplicationRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  MAT_DIALOG_DEFAULT_OPTIONS,
  MatDialog,
} from '@angular/material/dialog';
import { provideRouter, Router } from '@angular/router';
import { createRpcQueryFilter } from '@heddendorp/effect-angular-query';
import {
  provideTanStackQuery,
  QueryClient,
} from '@tanstack/angular-query-experimental';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';

import { APP_RPC_CLIENT } from '../../core/effect-rpc-angular-client';
import { NotificationService } from '../../core/notification.service';
import { DeleteEventComponent } from './delete-event.component';

describe('DeleteEventComponent', () => {
  const deleteEvent = vi.fn<(payload: { eventId: string }) => Promise<void>>();
  const showSuccess = vi.fn<(message: string) => void>();
  const keys = {
    canOrganize: ['events', 'canOrganize', 'event-1'],
    findGraphForEdit: ['events', 'findGraphForEdit', 'event-1'],
    findOne: ['events', 'findOne', 'event-1'],
    registrationStatus: ['events', 'getRegistrationStatus', 'event-1'],
  } as const;
  let appRef: ApplicationRef;
  let fixture: ComponentFixture<DeleteEventComponent>;
  let navigate: MockInstance<Router['navigate']>;
  let overlay: HTMLElement;
  let queryClient: QueryClient;
  let root: HTMLElement;

  const buttons = (container: HTMLElement) => [
    ...container.querySelectorAll<HTMLButtonElement>('button'),
  ];
  const button = (container: HTMLElement, text: string) => {
    const found = buttons(container).find(
      (element) => element.textContent?.trim() === text,
    );
    if (!found) throw new Error(`Expected the ${text} button.`);
    return found;
  };
  const settle = async (check: () => void) => {
    await vi.waitFor(() => {
      appRef.tick();
      fixture.detectChanges();
      check();
    });
  };
  const closed = () =>
    settle(() => expect(TestBed.inject(MatDialog).openDialogs).toHaveLength(0));
  const confirm = async () => {
    button(root, 'Delete event').click();
    await settle(() => expect(button(overlay, 'Delete event')).toBeDefined());
    button(overlay, 'Delete event').click();
  };
  const seedCache = () => {
    for (const key of Object.values(keys)) {
      queryClient.setQueryData(key, { cached: true });
    }
  };

  beforeEach(async () => {
    deleteEvent.mockReset().mockResolvedValue(undefined);
    showSuccess.mockReset();
    queryClient = new QueryClient({
      defaultOptions: {
        mutations: { gcTime: 0, retry: false },
        queries: { gcTime: Infinity, retry: false, staleTime: Infinity },
      },
    });
    await TestBed.configureTestingModule({
      imports: [DeleteEventComponent],
      providers: [
        provideRouter([]),
        provideTanStackQuery(queryClient),
        {
          provide: MAT_DIALOG_DEFAULT_OPTIONS,
          useValue: { enterAnimationDuration: 0, exitAnimationDuration: 0 },
        },
        { provide: NotificationService, useValue: { showSuccess } },
        {
          provide: APP_RPC_CLIENT,
          useValue: {
            events: {
              canOrganize: { queryKey: () => keys.canOrganize },
              delete: { mutationOptions: () => ({ mutationFn: deleteEvent }) },
              findGraphForEdit: { queryKey: () => keys.findGraphForEdit },
              findOne: { queryKey: () => keys.findOne },
              getRegistrationStatus: {
                queryKey: () => keys.registrationStatus,
              },
            },
            queryFilter: createRpcQueryFilter,
          },
        },
      ],
    }).compileComponents();
    appRef = TestBed.inject(ApplicationRef);
    overlay = TestBed.inject(OverlayContainer).getContainerElement();
    navigate = vi
      .spyOn(TestBed.inject(Router), 'navigate')
      .mockResolvedValue(true);
    fixture = TestBed.createComponent(DeleteEventComponent);
    fixture.componentRef.setInput('eventId', 'event-1');
    fixture.componentRef.setInput('eventTitle', 'Summer hike');
    fixture.detectChanges();
    const element: unknown = fixture.nativeElement;
    if (!(element instanceof HTMLElement))
      throw new Error('Expected the component root.');
    root = element;
  });

  afterEach(() => {
    TestBed.inject(MatDialog).closeAll();
    queryClient.clear();
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('offers a labelled low-emphasis delete button', () => {
    const control = button(root, 'Delete event');
    expect(control.disabled).toBe(false);
    expect(control.classList.contains('mat-mdc-button')).toBe(true);
    expect(control.classList.contains('mat-mdc-unelevated-button')).toBe(false);
  });

  it('is unavailable while another action on the page is running', () => {
    fixture.componentRef.setInput('disabled', true);
    fixture.detectChanges();
    expect(button(root, 'Delete event').disabled).toBe(true);
  });

  it('asks first and deletes nothing until confirmed', async () => {
    button(root, 'Delete event').click();
    await settle(() =>
      expect(overlay.textContent).toContain('Delete event "Summer hike"?'),
    );
    expect(overlay.textContent).toContain(
      "The event and its sign-up choices, questions and add-ons will be removed. This can't be undone.",
    );
    expect(deleteEvent).not.toHaveBeenCalled();
    button(overlay, 'Cancel').click();
    await closed();
    expect(deleteEvent).not.toHaveBeenCalled();
  });

  it('leaves for the event list before dropping the event and refreshing lists', async () => {
    seedCache();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    let cachedDuringNavigation: string[] = [];
    navigate.mockImplementation(async () => {
      cachedDuringNavigation = Object.entries(keys)
        .filter(([, key]) => queryClient.getQueryData(key) !== undefined)
        .map(([name]) => name);
      return true;
    });

    await confirm();
    await closed();

    expect(deleteEvent.mock.calls[0]?.[0]).toEqual({ eventId: 'event-1' });
    expect(navigate).toHaveBeenCalledWith(['/events']);
    expect(cachedDuringNavigation).toHaveLength(4);
    for (const key of Object.values(keys)) {
      expect(queryClient.getQueryData(key)).toBeUndefined();
    }
    expect(showSuccess).toHaveBeenCalledWith('Event "Summer hike" was deleted');
    const filters = invalidate.mock.calls.map(([filter]) => filter);
    expect(filters).toEqual([
      createRpcQueryFilter(['events', 'eventList']),
      createRpcQueryFilter(['events', 'getPendingReviews']),
    ]);
  });

  it('never reads the missing event again', async () => {
    const read = vi.fn(async () => ({ cached: true }));
    await queryClient.fetchQuery({ queryFn: read, queryKey: keys.findOne });
    expect(read).toHaveBeenCalledOnce();

    await confirm();
    await closed();

    expect(read).toHaveBeenCalledOnce();
    expect(queryClient.getQueryCache().find({ queryKey: keys.findOne })).toBe(
      undefined,
    );
  });

  it('still reports success when only the list refresh fails', async () => {
    seedCache();
    vi.spyOn(queryClient, 'invalidateQueries').mockRejectedValue(
      new Error('list read failed'),
    );

    await confirm();
    await closed();

    expect(navigate).toHaveBeenCalledWith(['/events']);
    expect(showSuccess).toHaveBeenCalledOnce();
    expect(queryClient.getQueryData(keys.findOne)).toBeUndefined();
  });

  it('keeps the dialog open with the reason when the server refuses', async () => {
    seedCache();
    const reason =
      "This event can't be deleted because people have signed up for it. Cancelled sign-ups count too.";
    deleteEvent.mockRejectedValue({
      _tag: 'EventConflictError',
      message: reason,
    });

    await confirm();
    await settle(() =>
      expect(overlay.querySelector('[role="alert"]')?.textContent).toContain(
        reason,
      ),
    );

    expect(navigate).not.toHaveBeenCalled();
    expect(showSuccess).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(keys.findOne)).toEqual({ cached: true });
    expect(
      buttons(overlay).map((element) => element.textContent?.trim()),
    ).toEqual(['Close']);
  });

  it('says the outcome is unknown after an unexpected failure', async () => {
    deleteEvent.mockRejectedValue(new Error('connection lost'));

    await confirm();
    await settle(() =>
      expect(overlay.querySelector('[role="alert"]')?.textContent).toContain(
        'The outcome could not be confirmed. Check the event list before trying again.',
      ),
    );

    expect(navigate).not.toHaveBeenCalled();
    expect(button(overlay, 'Delete event').disabled).toBe(false);
  });
});
