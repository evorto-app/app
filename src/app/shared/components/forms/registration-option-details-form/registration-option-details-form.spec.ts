import '@angular/compiler';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { form } from '@angular/forms/signals';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  RegistrationOptionDetailsForm,
  type RegistrationOptionDetailsFormModel,
} from './registration-option-details-form';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RegistrationOptionDetailsForm],
  selector: 'app-registration-option-details-test-host',
  template: `<app-registration-option-details-form [details]="details" />`,
})
class DetailsTestHost {
  readonly model = signal<RegistrationOptionDetailsFormModel>({
    description: '<p>Bring a picnic blanket.</p>',
    organizingRegistration: false,
    registeredDescription: '<p>Meet at the north gate.</p>',
  });
  readonly details = form(this.model);
}

describe('RegistrationOptionDetailsForm', () => {
  let fixture: ComponentFixture<DetailsTestHost>;

  const textField = (name: string): string => {
    const element: HTMLElement = fixture.nativeElement;
    const field = [...element.querySelectorAll('fieldset')].find(
      (candidate) =>
        candidate.querySelector('legend')?.textContent?.trim() === name,
    );
    if (!field) throw new Error(`Expected the "${name}" field`);
    return (field.textContent ?? '').replaceAll(/\s+/g, ' ');
  };

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [DetailsTestHost] });
    fixture = TestBed.createComponent(DetailsTestHost);
    fixture.detectChanges();
  });

  it('shows each text next to who can read it', () => {
    const before = textField('Details shown before sign-up');
    expect(before).toContain('Bring a picnic blanket.');
    expect(before).toContain(
      'Visible to people who can use this sign-up choice.',
    );
    expect(before).not.toContain('Meet at the north gate.');

    const after = textField('Details shown after sign-up');
    expect(after).toContain('Meet at the north gate.');
    expect(after).toContain(
      'Visible only to people whose sign-up for this choice is confirmed.',
    );
  });

  it('follows the choice when it becomes an organizer choice', () => {
    fixture.componentInstance.details.organizingRegistration().value.set(true);
    fixture.detectChanges();

    expect(textField('Details shown before sign-up')).toContain(
      'Visible to people who can use this organizer choice.',
    );
  });
});
