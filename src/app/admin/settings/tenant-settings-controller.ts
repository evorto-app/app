import type { FieldTree } from '@angular/forms/signals';
import type { QueryFilters } from '@tanstack/angular-query-experimental';

import { DOCUMENT } from '@angular/common';
import { computed, inject, signal } from '@angular/core';
import { submit } from '@angular/forms/signals';
import { QueryClient } from '@tanstack/angular-query-experimental';

import { ConfigService } from '../../core/config.service';
import { NotificationService } from '../../core/notification.service';
import {
  initializedTenant,
  isTenantSettingsConflict,
  readTenantSettings,
  tenantSettingsInteractionReady,
  tenantSettingsSaveDenial,
  tenantSettingsSaveDisabled,
  type TenantSettingsSaveOutcome,
  tenantSettingsShouldHydrate,
} from './settings-form';

export type TenantSettingsPhase = 'reading' | 'saving' | null;

export const createTenantSettingsController = <TSnapshot>() => {
  const configService = inject(ConfigService);
  const document = inject(DOCUMENT);
  const notifications = inject(NotificationService);
  const queryClient = inject(QueryClient);

  const currentTenant = computed(() => initializedTenant(configService));
  const interactionReady = tenantSettingsInteractionReady();
  const phase = signal<TenantSettingsPhase>(null);
  const saveOutcome = signal<null | TenantSettingsSaveOutcome>(null);
  const locked = computed(() => phase() !== null || saveOutcome() !== null);
  // Signal Forms excludes disabled fields from its dirty state.
  const retainedDirty = signal(false);
  let expectedSettings: null | TSnapshot = null;

  const hasUnsavedChanges = <TModel>(
    settingsForm: FieldTree<TModel>,
    extraDirty = false,
  ): boolean => extraDirty || retainedDirty() || settingsForm().dirty();

  const canHydrate = <TModel>(
    settingsForm: FieldTree<TModel>,
    extraDirty = false,
  ): boolean =>
    !locked() &&
    tenantSettingsShouldHydrate(hasUnsavedChanges(settingsForm, extraDirty));

  const markHydrated = <TModel>(
    settingsForm: FieldTree<TModel>,
    snapshot: TSnapshot,
  ): void => {
    expectedSettings = snapshot;
    settingsForm().reset();
    retainedDirty.set(false);
  };

  const isSaveDisabled = <TModel>(
    settingsForm: FieldTree<TModel>,
    mutationPending: boolean,
  ): boolean =>
    tenantSettingsSaveDisabled({
      formInvalid: settingsForm().invalid(),
      formSubmitting: settingsForm().submitting(),
      interactionReady: interactionReady(),
      mutationPending: mutationPending || locked(),
    });

  const reload = (): void => {
    if (phase() !== null || saveOutcome() === null) return;
    document.defaultView?.location.reload();
  };

  const save = async <TModel>({
    event,
    extraDirty = false,
    form: settingsForm,
    mutationPending,
    readFilters,
    reloadOnSuccess = false,
    successMessage,
    write,
  }: {
    event: Event;
    extraDirty?: boolean;
    form: FieldTree<TModel>;
    mutationPending: boolean;
    readFilters: readonly [QueryFilters, ...QueryFilters[]];
    reloadOnSuccess?: boolean;
    successMessage: string;
    write: (values: TModel, expected: TSnapshot) => Promise<unknown>;
  }): Promise<void> => {
    event.preventDefault();
    const snapshot = expectedSettings;
    if (!snapshot || isSaveDisabled(settingsForm, mutationPending)) {
      return;
    }

    await submit(settingsForm, async (formState) => {
      if (locked()) return;
      const values = formState().value();
      retainedDirty.set(hasUnsavedChanges(settingsForm, extraDirty));
      phase.set('saving');
      try {
        try {
          await write(values, snapshot);
        } catch (error) {
          if (isTenantSettingsConflict(error)) {
            saveOutcome.set('stale');
            return;
          }
          const denial = tenantSettingsSaveDenial(error);
          if (denial) {
            notifications.showError(denial);
          } else {
            saveOutcome.set('unknown');
          }
          return;
        }
        phase.set('reading');
        try {
          const readState = await readTenantSettings(queryClient, readFilters);
          if (readState === 'paused') {
            saveOutcome.set('saved-read-paused');
            return;
          }
        } catch {
          saveOutcome.set('saved-read-failed');
          return;
        }
        settingsForm().reset();
        retainedDirty.set(false);
        notifications.showSuccess(successMessage);
        if (reloadOnSuccess) {
          document.defaultView?.location.reload();
        }
      } finally {
        phase.set(null);
      }
    });
  };

  return {
    canHydrate,
    currentTenant,
    hasUnsavedChanges,
    interactionReady,
    isSaveDisabled,
    locked,
    markHydrated,
    phase: phase.asReadonly(),
    reload,
    save,
    saveOutcome: saveOutcome.asReadonly(),
  };
};
