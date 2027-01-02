import '@angular/compiler';
import { OverlayContainer } from '@angular/cdk/overlay';
import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  MAT_DIALOG_DEFAULT_OPTIONS,
  MatDialog,
  MatDialogRef,
} from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DeleteConfirmationDialogComponent,
  type DeleteConfirmationDialogData,
  deleteConfirmLabel,
  deleteFailureOutcome,
  type DeleteOutcome,
} from './delete-confirmation-dialog.component';

describe('deleteFailureOutcome', () => {
  it('shows the reason of a definitive refusal and does not mark it unconfirmed', () => {
    expect(
      deleteFailureOutcome(
        {
          _tag: 'EventConflictError',
          message:
            "This event can't be deleted because people have signed up for it. Cancelled sign-ups count too.",
        },
        'event',
      ),
    ).toEqual({
      deleted: false,
      message:
        "This event can't be deleted because people have signed up for it. Cancelled sign-ups count too.",
    });
    expect(
      deleteFailureOutcome(
        {
          _tag: 'RpcBadRequestError',
          message: 'This template is used by an event.',
          reason: 'templateInUse',
        },
        'template',
      ),
    ).toEqual({
      deleted: false,
      message: 'This template is used by an event.',
    });
  });

  it('keeps unexpected failures unconfirmed without exposing their message', () => {
    const outcome = deleteFailureOutcome(
      { _tag: 'RpcInternalServerError', message: 'database exploded' },
      'template category',
    );
    expect(outcome).toEqual({
      deleted: false,
      message:
        'The outcome could not be confirmed. Check the category list before trying again.',
      unconfirmed: true,
    });
    expect(deleteFailureOutcome(new Error('offline'), 'event')).toMatchObject({
      unconfirmed: true,
    });
  });

  it('explains a permission denial as final', () => {
    const outcome = deleteFailureOutcome(
      { _tag: 'RpcForbiddenError', message: 'Forbidden' },
      'template',
    );
    expect(outcome.deleted).toBe(false);
    expect(outcome.message).toContain("You can't delete this template");
    expect(outcome).not.toHaveProperty('unconfirmed');
  });

  it('explains a missing sign-in as final', () => {
    const outcome = deleteFailureOutcome(
      { _tag: 'RpcUnauthorizedError', message: 'Unauthorized' },
      'event',
    );
    expect(outcome).toEqual({
      deleted: false,
      message:
        'Nothing was deleted. Sign in with an account of this organization to delete this event.',
    });
  });
});

describe('deleteConfirmLabel', () => {
  it('names what is deleted', () => {
    expect(deleteConfirmLabel('event')).toBe('Delete event');
    expect(deleteConfirmLabel('template')).toBe('Delete template');
    expect(deleteConfirmLabel('template category')).toBe('Delete category');
  });
});

describe('DeleteConfirmationDialogComponent', () => {
  let appRef: ApplicationRef;
  let dialog: MatDialog;
  let overlay: HTMLElement;
  let reference: MatDialogRef<DeleteConfirmationDialogComponent, boolean>;

  const open = (
    remove: () => Promise<DeleteOutcome>,
    overrides: Partial<DeleteConfirmationDialogData> = {},
  ) => {
    reference = dialog.open<
      DeleteConfirmationDialogComponent,
      DeleteConfirmationDialogData,
      boolean
    >(DeleteConfirmationDialogComponent, {
      data: {
        consequence:
          'The event and its sign-up choices, questions and add-ons will be removed.',
        kind: 'event',
        name: 'Summer hike',
        remove,
        ...overrides,
      },
    });
    return reference;
  };
  const buttons = () =>
    [...overlay.querySelectorAll<HTMLButtonElement>('button')].map(
      (element) => ({
        disabled: element.disabled,
        element,
        text: element.textContent?.trim() ?? '',
      }),
    );
  const button = (text: string) => {
    const found = buttons().find((candidate) => candidate.text === text);
    if (!found) throw new Error(`Expected the ${text} button.`);
    return found;
  };
  const settle = async (check: () => void) => {
    await vi.waitFor(() => {
      appRef.tick();
      check();
    });
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MAT_DIALOG_DEFAULT_OPTIONS,
          useValue: {
            enterAnimationDuration: 0,
            exitAnimationDuration: 0,
          },
        },
      ],
    });
    appRef = TestBed.inject(ApplicationRef);
    dialog = TestBed.inject(MatDialog);
    overlay = TestBed.inject(OverlayContainer).getContainerElement();
  });

  afterEach(() => {
    dialog.closeAll();
    TestBed.resetTestingModule();
  });

  it('names the item, says what goes and that it cannot be undone', async () => {
    open(async () => ({ deleted: true }));
    await settle(() =>
      expect(overlay.textContent).toContain('Delete event "Summer hike"?'),
    );
    expect(overlay.textContent).toContain(
      "The event and its sign-up choices, questions and add-ons will be removed. This can't be undone.",
    );
    expect(button('Delete event').disabled).toBe(false);
  });

  it('marks Cancel as the initial focus target', async () => {
    open(async () => ({ deleted: true }));
    await settle(() => expect(button('Cancel')).toBeDefined());
    expect(button('Cancel').element.hasAttribute('cdkfocusinitial')).toBe(true);
    expect(button('Delete event').element.hasAttribute('cdkfocusinitial')).toBe(
      false,
    );
  });

  it('locks the dialog while deleting and closes it on success', async () => {
    const resolvers: ((outcome: DeleteOutcome) => void)[] = [];
    const remove = vi.fn(
      () =>
        new Promise<DeleteOutcome>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const closed = firstValueFrom(open(remove).afterClosed());
    await settle(() => expect(button('Delete event')).toBeDefined());
    button('Delete event').element.click();
    await settle(() => expect(button('Deleting…')).toBeDefined());
    expect(button('Deleting…').disabled).toBe(true);
    expect(button('Cancel').disabled).toBe(true);
    expect(reference.disableClose).toBe(true);
    button('Deleting…').element.click();
    expect(remove).toHaveBeenCalledOnce();

    resolvers[0]?.({ deleted: true });
    expect(await closed).toBe(true);
  });

  it('keeps a definitive refusal open with its reason and no second attempt', async () => {
    const reason =
      "This event can't be deleted because people have signed up for it. Cancelled sign-ups count too.";
    const remove = vi.fn(
      async () => ({ deleted: false, message: reason }) as const,
    );
    open(remove);
    await settle(() => expect(button('Delete event')).toBeDefined());
    button('Delete event').element.click();
    await settle(() =>
      expect(overlay.querySelector('[role="alert"]')?.textContent).toContain(
        reason,
      ),
    );
    expect(
      overlay
        .querySelector('[role="alert"]')
        ?.classList.contains('bg-error-container'),
    ).toBe(true);
    expect(buttons().map((candidate) => candidate.text)).toEqual(['Close']);
    expect(button('Close').disabled).toBe(false);
    expect(reference.disableClose).toBe(false);

    const closed = firstValueFrom(reference.afterClosed());
    button('Close').element.click();
    expect(await closed).toBe(false);
    expect(remove).toHaveBeenCalledOnce();
  });

  it('allows another attempt only after an unconfirmed outcome', async () => {
    const remove = vi
      .fn<() => Promise<DeleteOutcome>>()
      .mockResolvedValueOnce({
        deleted: false,
        message:
          'The outcome could not be confirmed. Check the event list before trying again.',
        unconfirmed: true,
      })
      .mockResolvedValueOnce({ deleted: true });
    const closed = firstValueFrom(open(remove).afterClosed());
    await settle(() => expect(button('Delete event')).toBeDefined());
    button('Delete event').element.click();
    await settle(() =>
      expect(overlay.querySelector('[role="alert"]')?.textContent).toContain(
        'could not be confirmed',
      ),
    );
    expect(button('Close')).toBeDefined();
    expect(button('Delete event').disabled).toBe(false);

    button('Delete event').element.click();
    expect(await closed).toBe(true);
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it('treats a callback that throws as an unconfirmed outcome', async () => {
    open(async () => {
      throw new Error('offline');
    });
    await settle(() => expect(button('Delete event')).toBeDefined());
    button('Delete event').element.click();
    await settle(() =>
      expect(overlay.querySelector('[role="alert"]')?.textContent).toContain(
        'Check the event list before trying again',
      ),
    );
    expect(button('Delete event').disabled).toBe(false);
  });

  it('keeps a deleted item with a follow-up note open without offering another delete', async () => {
    open(
      async () => ({
        deleted: true,
        message: 'The category was deleted, but the list could not be updated.',
      }),
      { kind: 'template category', name: 'Hikes' },
    );
    await settle(() => expect(button('Delete category')).toBeDefined());
    button('Delete category').element.click();
    await settle(() =>
      expect(overlay.querySelector('[role="alert"]')?.textContent).toContain(
        'was deleted, but the list could not be updated',
      ),
    );
    expect(buttons().map((candidate) => candidate.text)).toEqual(['Close']);
    const closed = firstValueFrom(reference.afterClosed());
    button('Close').element.click();
    expect(await closed).toBe(true);
  });
});
