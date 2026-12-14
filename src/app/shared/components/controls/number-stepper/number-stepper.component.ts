import {
  afterEveryRender,
  ChangeDetectionStrategy,
  Component,
  input,
  signal,
  ViewEncapsulation,
} from '@angular/core';
import { MatIconButton } from '@angular/material/button';
import { FaDuotoneIconComponent } from '@fortawesome/angular-fontawesome';
import { faMinus, faPlus } from '@fortawesome/duotone-regular-svg-icons';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: { '(click)': '$event.stopPropagation()', class: 'inline-flex' },
  imports: [FaDuotoneIconComponent, MatIconButton],
  selector: 'app-number-stepper',
  styles: `
    app-number-stepper button {
      --mat-icon-button-state-layer-size: 44px;
      --mat-icon-button-touch-target-size: 44px;
    }

    .app-number-stepper-input {
      appearance: textfield;
    }

    .app-number-stepper-input::-webkit-inner-spin-button,
    .app-number-stepper-input::-webkit-outer-spin-button {
      appearance: none;
      margin: 0;
    }
  `,
  template: `
    <button
      mat-icon-button
      type="button"
      [attr.aria-label]="'Decrease ' + fieldLabel()"
      [disabled]="locked() || atMin()"
      [disabledInteractive]="!locked()"
      (click)="step(-1)"
    >
      <fa-duotone-icon [icon]="minus" />
    </button>
    <button
      mat-icon-button
      type="button"
      [attr.aria-label]="'Increase ' + fieldLabel()"
      [disabled]="locked() || atMax()"
      [disabledInteractive]="!locked()"
      (click)="step(1)"
    >
      <fa-duotone-icon [icon]="plus" />
    </button>
  `,
})
export class NumberStepperComponent {
  readonly control = input.required<HTMLInputElement>();

  protected readonly atMax = signal(false);
  protected readonly atMin = signal(false);
  protected readonly fieldLabel = signal('value');
  protected readonly locked = signal(true);
  protected readonly minus = faMinus;
  protected readonly plus = faPlus;

  constructor() {
    // Forms can set native values and constraints during rendering without firing input events.
    afterEveryRender({
      read: () => {
        const control = this.control();
        this.locked.set(control.matches(':disabled') || control.readOnly);
        this.atMin.set(this.atBound(control, -1));
        this.atMax.set(this.atBound(control, 1));
        this.fieldLabel.set(
          control.getAttribute('aria-label') ||
            control.labels?.[0]?.textContent?.trim() ||
            'value',
        );
      },
    });
  }

  protected step(direction: -1 | 1): void {
    const control = this.control();
    if (
      control.matches(':disabled') ||
      control.readOnly ||
      this.atBound(control, direction)
    ) {
      return;
    }

    const previousValue = control.value;
    if (direction === 1) {
      control.stepUp();
    } else {
      control.stepDown();
    }

    if (control.value !== previousValue) {
      control.dispatchEvent(new Event('input', { bubbles: true }));
      // A step-button edit completes without the input itself receiving or losing focus.
      control.dispatchEvent(new Event('blur'));
    }
  }

  private atBound(control: HTMLInputElement, direction: -1 | 1): boolean {
    const bound = direction === 1 ? control.max : control.min;
    return (
      bound !== '' &&
      direction * control.valueAsNumber >= direction * Number(bound)
    );
  }
}
