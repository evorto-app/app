import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';

import type {
  TenantSettingsPhase,
  TenantSettingsSaveOutcome,
} from './settings-form';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule],
  selector: 'app-tenant-settings-status-banner',
  templateUrl: './tenant-settings-status-banner.component.html',
})
export class TenantSettingsStatusBannerComponent {
  public readonly phase = input.required<TenantSettingsPhase>();
  public readonly reloadRequested = output();
  public readonly saveOutcome =
    input.required<null | TenantSettingsSaveOutcome>();
}
