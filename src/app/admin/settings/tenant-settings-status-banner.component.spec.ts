import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';

import type { TenantSettingsSaveOutcome } from './settings-form';
import type { TenantSettingsPhase } from './tenant-settings-controller';

import { TenantSettingsStatusBannerComponent } from './tenant-settings-status-banner.component';

const renderBanner = async ({
  phase,
  saveOutcome,
}: {
  phase: TenantSettingsPhase;
  saveOutcome: null | TenantSettingsSaveOutcome;
}) => {
  await TestBed.configureTestingModule({
    imports: [TenantSettingsStatusBannerComponent],
  }).compileComponents();

  const fixture = TestBed.createComponent(TenantSettingsStatusBannerComponent);
  fixture.componentRef.setInput('phase', phase);
  fixture.componentRef.setInput('saveOutcome', saveOutcome);
  const reloadRequested = vi.fn();
  fixture.componentInstance.reloadRequested.subscribe(reloadRequested);
  fixture.detectChanges();

  const root: unknown = fixture.nativeElement;
  if (!(root instanceof HTMLElement)) {
    throw new TypeError('Expected status banner host element');
  }
  return { fixture, reloadRequested, root };
};

describe('TenantSettingsStatusBannerComponent', () => {
  it.each([null, 'saving'] as const)(
    'renders no status or alert while idle or %s without a terminal outcome',
    async (phase) => {
      const { root } = await renderBanner({ phase, saveOutcome: null });
      expect(root.querySelector('[role="status"]')).toBeNull();
      expect(root.querySelector('[role="alert"]')).toBeNull();
    },
  );

  it('announces the post-save readback status while reading current settings', async () => {
    const { root } = await renderBanner({
      phase: 'reading',
      saveOutcome: null,
    });
    const status = root.querySelector('[role="status"]');
    expect(status?.textContent?.trim()).toBe(
      'Your settings were saved. Loading current settings…',
    );
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it.each([
    {
      actionLabel: 'Load latest settings',
      guidance:
        'Copy any changes you want to keep before loading the latest settings. Reloading replaces these entries.',
      headline:
        'These settings changed while you were editing. Your changes were not saved.',
      outcome: 'stale' as const,
    },
    {
      actionLabel: 'Load saved settings',
      guidance:
        'Load the saved settings before making another change. This replaces these entries with the saved values.',
      headline: 'We could not confirm whether your settings were saved.',
      outcome: 'unknown' as const,
    },
    {
      actionLabel: 'Load saved settings',
      guidance:
        'Load the saved settings before making another change. This replaces these entries with the saved values.',
      headline:
        'Your settings were saved, but loading the current settings is paused.',
      outcome: 'saved-read-paused' as const,
    },
    {
      actionLabel: 'Load saved settings',
      guidance:
        'Load the saved settings before making another change. This replaces these entries with the saved values.',
      headline:
        'Your settings were saved, but the current settings could not be loaded.',
      outcome: 'saved-read-failed' as const,
    },
  ])(
    'renders the $outcome alert and emits reloadRequested on click',
    async ({ actionLabel, guidance, headline, outcome }) => {
      const { reloadRequested, root } = await renderBanner({
        phase: null,
        saveOutcome: outcome,
      });

      const alert = root.querySelector('[role="alert"]');
      expect(alert).not.toBeNull();
      const text = alert?.textContent?.replaceAll(/\s+/g, ' ').trim();
      expect(text).toContain(headline);
      expect(text).toContain(guidance);

      const button = alert?.querySelector('button');
      expect(button?.textContent?.trim()).toBe(actionLabel);
      button?.click();
      expect(reloadRequested).toHaveBeenCalledOnce();
    },
  );
});
