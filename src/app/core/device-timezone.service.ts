/// <reference lib="esnext.temporal" />

import {
  afterNextRender,
  computed,
  DestroyRef,
  DOCUMENT,
  inject,
  Injectable,
  signal,
} from '@angular/core';

// Newer Intl implementations preserve the spelling supplied by the caller.
// Temporal compares IANA identifiers including links, independent of offsets.
export const shouldShowTimezone = (
  sectionTimezone: string,
  deviceTimezone: null | string,
): boolean => {
  if (!deviceTimezone || sectionTimezone === deviceTimezone) return false;
  try {
    if (typeof Temporal !== 'undefined') {
      return !new Temporal.ZonedDateTime(0n, sectionTimezone).equals(
        new Temporal.ZonedDateTime(0n, deviceTimezone),
      );
    }
    const canonical = (timeZone: string) =>
      new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;
    return canonical(sectionTimezone) !== canonical(deviceTimezone);
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
};

export const injectTimezoneLabel = (timezone: string) => {
  const device = inject(DeviceTimezoneService);
  return computed(() =>
    shouldShowTimezone(timezone, device.timezone()) ? timezone : null,
  );
};

const readDeviceTimezone = (): null | string => {
  try {
    const timezone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    return timezone || null;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
};

@Injectable({ providedIn: 'root' })
export class DeviceTimezoneService {
  private readonly deviceTimezone = signal<null | string>(null);
  readonly timezone = this.deviceTimezone.asReadonly();

  constructor() {
    const document = inject(DOCUMENT);
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const refresh = () => this.deviceTimezone.set(readDeviceTimezone());
      const onVisibilityChange = () => {
        if (document.visibilityState === 'visible') refresh();
      };
      refresh();
      document.defaultView?.addEventListener('focus', refresh);
      document.addEventListener('visibilitychange', onVisibilityChange);
      destroyRef.onDestroy(() => {
        document.defaultView?.removeEventListener('focus', refresh);
        document.removeEventListener('visibilitychange', onVisibilityChange);
      });
    });
  }
}
