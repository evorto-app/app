import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { Schema } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { UsersUpdateProfileInput } from '../../../shared/rpc-contracts/app-rpcs/users.rpcs';
import {
  EditProfileDialogComponent,
  type EditProfileDialogData,
  type EditProfileDialogResult,
  editProfileDialogResultFromFormValue,
} from './edit-profile-dialog.component';

describe('editProfileDialogResultFromFormValue', () => {
  it('trims required profile fields and clears blank reimbursement details', () => {
    expect(
      editProfileDialogResultFromFormValue({
        communicationEmail: ' Events@Example.COM ',
        firstName: ' Alice ',
        iban: ' '.repeat(3),
        lastName: ' Updated ',
        paypalEmail: '',
        phoneNumber: '',
        sharePhoneNumber: false,
      }),
    ).toEqual({
      communicationEmail: 'events@example.com',
      firstName: 'Alice',
      iban: null,
      lastName: 'Updated',
      paypalEmail: null,
      phoneNumber: null,
      sharePhoneNumber: false,
    });
  });

  it('preserves non-empty global reimbursement details for profile persistence', () => {
    expect(
      editProfileDialogResultFromFormValue({
        communicationEmail: 'finance@example.com',
        firstName: 'Alice',
        iban: ' nl91 abna 0417 1643 00 ',
        lastName: 'One',
        paypalEmail: ' PayPal@Example.COM ',
        phoneNumber: '',
        sharePhoneNumber: false,
      }),
    ).toEqual({
      communicationEmail: 'finance@example.com',
      firstName: 'Alice',
      iban: 'NL91ABNA0417164300',
      lastName: 'One',
      paypalEmail: 'paypal@example.com',
      phoneNumber: null,
      sharePhoneNumber: false,
    });
  });
});

describe('profile payout serialization', () => {
  it('normalizes payout and notification email details', () => {
    const result = editProfileDialogResultFromFormValue({
      communicationEmail: ' Events@Example.COM ',
      firstName: ' Alice ',
      iban: ' nl91 abna 0417 1643 00 ',
      lastName: ' Updated ',
      paypalEmail: ' PayPal@Example.COM ',
      phoneNumber: '',
      sharePhoneNumber: false,
    });
    expect(result).toEqual({
      communicationEmail: 'events@example.com',
      firstName: 'Alice',
      iban: 'NL91ABNA0417164300',
      lastName: 'Updated',
      paypalEmail: 'paypal@example.com',
      phoneNumber: null,
      sharePhoneNumber: false,
    });
    expect(
      Schema.encodeSync(UsersUpdateProfileInput)(
        UsersUpdateProfileInput.make(result),
      ),
    ).toEqual(result);
  });
});

const withPayoutDialog = async (
  check: (context: {
    close: ReturnType<typeof vi.fn<(value?: EditProfileDialogResult) => void>>;
    field: (label: string) => HTMLInputElement;
    fill: (label: string, value: string) => HTMLInputElement;
    fixture: ComponentFixture<EditProfileDialogComponent>;
    root: HTMLElement;
    saveProfile: ReturnType<typeof vi.fn<EditProfileDialogData['save']>>;
  }) => Promise<void>,
  dataOverrides: Partial<EditProfileDialogData> = {},
): Promise<void> => {
  let fixture: ComponentFixture<EditProfileDialogComponent> | undefined;
  const failures: unknown[] = [];
  try {
    const saveProfile = vi
      .fn<EditProfileDialogData['save']>()
      .mockResolvedValue({ saved: true });
    const data: EditProfileDialogData = {
      communicationEmail: 'Events@Example.COM',
      firstName: 'Alice',
      iban: null,
      lastName: 'Doe',
      paypalEmail: null,
      phoneNumber: null,
      phoneNumberShared: false,
      save: saveProfile,
      ...dataOverrides,
    };
    const close = vi.fn<(value?: EditProfileDialogResult) => void>();
    await TestBed.configureTestingModule({
      imports: [EditProfileDialogComponent],
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: data },
        {
          provide: MatDialogRef,
          useValue: { close } satisfies Pick<
            MatDialogRef<EditProfileDialogComponent, EditProfileDialogResult>,
            'close'
          >,
        },
      ],
    }).compileComponents();
    const createdFixture = TestBed.createComponent(EditProfileDialogComponent);
    fixture = createdFixture;
    createdFixture.detectChanges();
    await createdFixture.whenStable();
    createdFixture.detectChanges();
    const root: unknown = createdFixture.nativeElement;
    if (!(root instanceof HTMLElement))
      throw new Error('Expected profile dialog DOM');
    const field = (label: string): HTMLInputElement => {
      const input = [...root.querySelectorAll('mat-form-field')]
        .find(
          (element) =>
            element.querySelector('mat-label')?.textContent?.trim() === label,
        )
        ?.querySelector('input');
      if (!(input instanceof HTMLInputElement))
        throw new Error(`Missing profile input: ${label}`);
      return input;
    };
    const fill = (label: string, value: string): HTMLInputElement => {
      const input = field(label);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('blur', { bubbles: true }));
      createdFixture.detectChanges();
      return input;
    };
    await check({
      close,
      field,
      fill,
      fixture: createdFixture,
      root,
      saveProfile,
    });
  } catch (error) {
    failures.push(error);
  }
  for (const cleanup of [
    () => fixture?.destroy(),
    () => TestBed.resetTestingModule(),
  ]) {
    try {
      cleanup();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(
      failures,
      'Profile payout assertions and cleanup failed',
    );
};

describe('profile payout form validation', () => {
  it('retains invalid entries until corrected and closes with encoder-compatible payout values', async () => {
    await withPayoutDialog(
      async ({ close, field, fill, fixture, root, saveProfile }) => {
        const iban = fill(
          'IBAN (for reimbursements)',
          'DE88370400440532013000',
        );
        const paypal = fill('PayPal email (for reimbursements)', 'payout');
        const save = root.querySelector('button[type="submit"]');
        if (!(save instanceof HTMLButtonElement))
          throw new Error('Expected profile Save button');
        expect(save.disabled).toBe(true);
        await fixture.componentInstance.onSubmit(new Event('submit'));
        fixture.detectChanges();
        expect(close).not.toHaveBeenCalled();
        expect(saveProfile).not.toHaveBeenCalled();
        expect(iban.value).toBe('DE88370400440532013000');
        expect(paypal.value).toBe('payout');
        expect(root.textContent).toContain(
          'Enter a valid IBAN, including its country code and check digits.',
        );
        expect(root.textContent).toContain(
          'Enter a valid PayPal email address.',
        );
        fill('IBAN (for reimbursements)', ' nl91 abna 0417 1643 00 ');
        expect(save.disabled).toBe(true);
        fill('PayPal email (for reimbursements)', ' PayPal@Example.COM ');
        expect(save.disabled).toBe(false);
        expect(field('Email for updates').value).toBe('Events@Example.COM');
        await fixture.componentInstance.onSubmit(new Event('submit'));
        expect(close).toHaveBeenCalledExactlyOnceWith({
          communicationEmail: 'events@example.com',
          firstName: 'Alice',
          iban: 'NL91ABNA0417164300',
          lastName: 'Doe',
          paypalEmail: 'paypal@example.com',
          phoneNumber: null,
          sharePhoneNumber: false,
        });
        expect(saveProfile).toHaveBeenCalledExactlyOnceWith({
          communicationEmail: 'events@example.com',
          firstName: 'Alice',
          iban: 'NL91ABNA0417164300',
          lastName: 'Doe',
          paypalEmail: 'paypal@example.com',
          phoneNumber: null,
          sharePhoneNumber: false,
        });
        const saved = close.mock.calls[0]?.[0];
        if (!saved) throw new Error('Expected saved profile payload');
        expect(
          Schema.encodeSync(UsersUpdateProfileInput)(
            UsersUpdateProfileInput.make(saved),
          ),
        ).toEqual(saved);
      },
    );
  });

  it('keeps blank payout fields optional and preserves current required fields', async () => {
    await withPayoutDialog(async ({ close, fill, fixture, saveProfile }) => {
      fill('IBAN (for reimbursements)', ' '.repeat(3));
      fill('PayPal email (for reimbursements)', ' '.repeat(3));
      fill('First name', '');
      await fixture.componentInstance.onSubmit(new Event('submit'));
      expect(close).not.toHaveBeenCalled();
      expect(saveProfile).not.toHaveBeenCalled();
      fill('First name', 'Alice');
      fill('Email for updates', 'invalid');
      await fixture.componentInstance.onSubmit(new Event('submit'));
      expect(close).not.toHaveBeenCalled();
      expect(saveProfile).not.toHaveBeenCalled();
      fill('Email for updates', 'Events@Example.COM');
      await fixture.componentInstance.onSubmit(new Event('submit'));
      expect(close).toHaveBeenCalledExactlyOnceWith({
        communicationEmail: 'events@example.com',
        firstName: 'Alice',
        iban: null,
        lastName: 'Doe',
        paypalEmail: null,
        phoneNumber: null,
        sharePhoneNumber: false,
      });
      expect(saveProfile).toHaveBeenCalledExactlyOnceWith({
        communicationEmail: 'events@example.com',
        firstName: 'Alice',
        iban: null,
        lastName: 'Doe',
        paypalEmail: null,
        phoneNumber: null,
        sharePhoneNumber: false,
      });
    });
  });
});

describe('profile phone number', () => {
  const ukNumber = '+447700900123';
  const shareCheckbox = (root: HTMLElement): HTMLInputElement => {
    const input = root.querySelector(':scope mat-checkbox input');
    if (!(input instanceof HTMLInputElement))
      throw new Error('Expected the share checkbox');
    return input;
  };
  const submit = async (
    fixture: ComponentFixture<EditProfileDialogComponent>,
  ) => {
    await fixture.componentInstance.onSubmit(new Event('submit'));
    fixture.detectChanges();
  };

  it('blocks saving an invalid number and explains how to fix it', async () => {
    await withPayoutDialog(
      async ({ close, fill, fixture, root, saveProfile }) => {
        fill('Phone number (optional)', '0151 2345678');
        expect(root.textContent).toContain(
          'Enter the number with its country code, for example starting with +49.',
        );
        await submit(fixture);
        expect(saveProfile).not.toHaveBeenCalled();
        expect(close).not.toHaveBeenCalled();
      },
    );
  });

  it('describes the field for phone keyboards and autofill', async () => {
    await withPayoutDialog(({ field, root }) => {
      const phone = field('Phone number (optional)');
      expect(phone.type).toBe('tel');
      expect(phone.getAttribute('autocomplete')).toBe('tel');
      expect(phone.getAttribute('inputmode')).toBe('tel');
      expect(root.textContent).toContain(
        'Include the country code, for example +49 for Germany.',
      );
      return Promise.resolve();
    });
  });

  it('saves the normalised number and keeps sharing off by default', async () => {
    await withPayoutDialog(
      async ({ close, fill, fixture, root, saveProfile }) => {
        expect(shareCheckbox(root).disabled).toBe(true);
        fill('Phone number (optional)', '0044 (0)7700 900 123');
        expect(shareCheckbox(root).disabled).toBe(false);
        expect(shareCheckbox(root).checked).toBe(false);
        await submit(fixture);
        const expected = expect.objectContaining({
          phoneNumber: ukNumber,
          sharePhoneNumber: false,
        });
        expect(saveProfile).toHaveBeenCalledExactlyOnceWith(expected);
        expect(close).toHaveBeenCalledExactlyOnceWith(expected);
      },
    );
  });

  it('shares the number only after an explicit opt-in', async () => {
    await withPayoutDialog(async ({ fill, fixture, root, saveProfile }) => {
      fill('Phone number (optional)', ukNumber);
      shareCheckbox(root).click();
      fixture.detectChanges();
      expect(shareCheckbox(root).checked).toBe(true);
      expect(shareCheckbox(root).getAttribute('aria-describedby')).toBe(
        'share-phone-number-help',
      );
      expect(
        root.querySelector('#share-phone-number-help')?.textContent,
      ).toContain('You can turn this off at any time.');
      await submit(fixture);
      expect(saveProfile).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          phoneNumber: ukNumber,
          sharePhoneNumber: true,
        }),
      );
    });
  });

  it('starts from the saved number and sharing choice', async () => {
    await withPayoutDialog(
      ({ field, root }) => {
        expect(field('Phone number (optional)').value).toBe(ukNumber);
        expect(shareCheckbox(root).checked).toBe(true);
        return Promise.resolve();
      },
      { phoneNumber: ukNumber, phoneNumberShared: true },
    );
  });

  it('stops sharing when the number is removed', async () => {
    await withPayoutDialog(
      async ({ fill, fixture, root, saveProfile }) => {
        fill('Phone number (optional)', '');
        fixture.detectChanges();
        expect(shareCheckbox(root).checked).toBe(false);
        expect(shareCheckbox(root).disabled).toBe(true);
        await submit(fixture);
        expect(saveProfile).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            phoneNumber: null,
            sharePhoneNumber: false,
          }),
        );
      },
      { phoneNumber: ukNumber, phoneNumberShared: true },
    );
  });
});
