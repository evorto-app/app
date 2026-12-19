import type { FieldTree } from '@angular/forms/signals';
import type { CanDeactivateFn } from '@angular/router';

import { DOCUMENT } from '@angular/common';
import {
  afterNextRender,
  ApplicationRef,
  computed,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import { submit } from '@angular/forms/signals';
import { TenantSettingsConflictError } from '@shared/tenant-settings-snapshot';
import {
  QueryClient,
  type QueryFilters,
} from '@tanstack/angular-query-experimental';
import { Schema } from 'effect';

import type { ClientTenantConfig } from '../../../shared/rpc-contracts/app-rpcs/config.rpcs';

import {
  RpcForbiddenError,
  RpcUnauthorizedError,
} from '../../../shared/errors/rpc-errors';
import { ConfigService } from '../../core/config.service';
import { getErrorMessage } from '../../core/error-message';
import { NotificationService } from '../../core/notification.service';

export interface TenantSettingsWithDirtyState {
  hasUnsavedSettingsChanges(): boolean;
}

const unsavedTenantSettingsMessage =
  'You have unsaved settings changes. Leave this page and discard them?';

export const initializedTenant = (
  configService: Pick<ConfigService, 'tenantSignal'>,
): ClientTenantConfig => {
  const tenant = configService.tenantSignal();
  if (tenant === null) {
    throw new Error('Tenant settings require initialized tenant configuration');
  }
  return tenant;
};

export const tenantSettingsShouldHydrate = (formDirty: boolean): boolean =>
  !formDirty;

export const tenantSettingsInteractionReady = (): Signal<boolean> => {
  const applicationRef = inject(ApplicationRef);
  const interactionReady = signal(false);
  afterNextRender(() => {
    void applicationRef.whenStable().then(() => interactionReady.set(true));
  });
  return interactionReady.asReadonly();
};

export const tenantSettingsCanDeactivate = (
  component: TenantSettingsWithDirtyState,
  confirmDiscard:
    ((message: string) => boolean) | undefined = globalThis.confirm,
): boolean => {
  if (!component.hasUnsavedSettingsChanges()) return true;
  return confirmDiscard?.(unsavedTenantSettingsMessage) ?? false;
};

export const tenantSettingsUnsavedChangesGuard: CanDeactivateFn<
  TenantSettingsWithDirtyState
> = (component) => tenantSettingsCanDeactivate(component);

export const tenantSettingsSaveDisabled = ({
  formInvalid,
  formSubmitting,
  interactionReady,
  mutationPending,
}: {
  formInvalid: boolean;
  formSubmitting: boolean;
  interactionReady: boolean;
  mutationPending: boolean;
}): boolean =>
  !interactionReady || formInvalid || formSubmitting || mutationPending;

export const optionalTrimmed = (value: string): string | undefined =>
  value.trim() || undefined;

export type TenantSettingsPhase = 'reading' | 'saving' | null;

export type TenantSettingsSaveOutcome =
  'saved-read-failed' | 'saved-read-paused' | 'stale' | 'unknown';

export const isTenantSettingsConflict = Schema.is(TenantSettingsConflictError);

export const tenantSettingsSaveDenial = (error: unknown): string => {
  if (error instanceof RpcUnauthorizedError) {
    return 'Sign in again before changing these settings.';
  }
  if (error instanceof RpcForbiddenError) {
    return 'Your account does not have access to change these settings. Ask an administrator to check your access.';
  }
  return getErrorMessage(error, '', [
    'RpcBadRequestError',
    'AdminTenantNotFoundError',
  ]);
};

export const readTenantSettings = async (
  queryClient: QueryClient,
  filters: readonly [QueryFilters, ...QueryFilters[]],
): Promise<'fresh' | 'paused'> => {
  const activeReadsByFilter = filters.map((filter) =>
    queryClient
      .getQueryCache()
      .findAll({ ...filter, type: 'active' })
      .filter((query) => !query.isDisabled() && !query.isStatic()),
  );
  const activeQueries = [...new Set(activeReadsByFilter.flat())];
  const invalidations = filters.map((filter) =>
    queryClient.invalidateQueries(filter, { throwOnError: true }),
  );
  // Initially paused reads resolve invalidation without reading current data.
  const wasPaused = activeQueries.some(
    (query) => query.state.fetchStatus === 'paused',
  );
  const siblings = activeQueries
    .filter((query) => query.state.fetchStatus === 'fetching')
    .map((query) => query.promise);
  const results = await Promise.allSettled([...invalidations, ...siblings]);
  const failures: unknown[] = [];
  for (const result of results) {
    if (result.status === 'rejected') failures.push(result.reason);
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Settings follow-up reads failed');
  }
  if (
    wasPaused ||
    activeQueries.some((query) => query.state.fetchStatus === 'paused')
  ) {
    return 'paused';
  }
  if (
    activeReadsByFilter[0]?.length === 0 ||
    activeQueries.some(
      (query) =>
        query.state.status !== 'success' ||
        query.state.fetchStatus !== 'idle' ||
        query.state.isInvalidated,
    )
  ) {
    throw new Error('A successful current settings read is required');
  }
  return 'fresh';
};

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
