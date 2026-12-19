import {
  computed,
  inject,
  InjectionToken,
  LOCALE_ID,
  Pipe,
  type PipeTransform,
} from '@angular/core';
import { DateTime, FixedOffsetZone } from 'luxon';

import { type SupportedTenantTimezone } from '../../types/custom/tenant';
import {
  DeviceTimezoneService,
  shouldShowTimezone,
} from './device-timezone.service';

const fixedOffsetTimezonePattern = /^([+-])(\d{2}):?(\d{2})$/;
const numericDatePattern = /^-?\d+(?:\.\d+)?$/;

export const TENANT_DATE_PIPE_TIMEZONE =
  new InjectionToken<SupportedTenantTimezone>('TENANT_DATE_PIPE_TIMEZONE');

export const injectParticipantTime = () => {
  const section = inject(TENANT_DATE_PIPE_TIMEZONE);
  const device = inject(DeviceTimezoneService);
  return computed(() => {
    const zone = device.timezone();
    const different = shouldShowTimezone(section, zone);
    const primary = {
      suffix: !zone || different ? ' ' + (zone ?? section) : '',
      zone: zone ?? section,
    };
    return {
      ...primary,
      details: different
        ? [primary, { suffix: ' ' + section, zone: section }]
        : [primary],
    };
  });
};

export const injectRowTimezoneSuffix = () => {
  const device = inject(DeviceTimezoneService);
  const suffixes = computed(() => {
    const deviceZone = device.timezone();
    const cache = new Map<string, string>();
    return (timezone: string) => {
      const cached = cache.get(timezone);
      if (cached !== undefined) return cached;
      const suffix = shouldShowTimezone(timezone, deviceZone)
        ? ' ' + timezone
        : '';
      cache.set(timezone, suffix);
      return suffix;
    };
  });
  return (timezone: string) => suffixes()(timezone);
};

export const injectTimezoneSuffix = () => {
  const timezone = inject(TENANT_DATE_PIPE_TIMEZONE);
  const suffix = injectRowTimezoneSuffix();
  return computed(() => suffix(timezone));
};

const resolveLuxonZone = (timezone: string) => {
  const fixedOffsetMatch = fixedOffsetTimezonePattern.exec(timezone);
  if (!fixedOffsetMatch) {
    return timezone;
  }

  const [, sign, hours, minutes] = fixedOffsetMatch;
  const offsetMinutes = Number(hours) * 60 + Number(minutes);
  return FixedOffsetZone.instance(
    sign === '-' ? -offsetMinutes : offsetMinutes,
  );
};

const parseDateValue = (
  value: Date | number | string,
  zone: ReturnType<typeof resolveLuxonZone>,
): DateTime => {
  if (value instanceof Date) {
    return DateTime.fromJSDate(value);
  }
  if (typeof value === 'number') {
    return DateTime.fromMillis(value);
  }
  if (numericDatePattern.test(value)) {
    return DateTime.fromMillis(Number(value));
  }

  return DateTime.fromISO(value, { setZone: true, zone });
};

@Pipe({
  name: 'date',
})
export class TenantDatePipe implements PipeTransform {
  private readonly defaultLocale = inject(LOCALE_ID);
  private readonly defaultTimezone = inject(TENANT_DATE_PIPE_TIMEZONE);

  transform(
    value: Date | number | string,
    format?: string,
    timezone?: string,
    locale?: string,
  ): null | string;
  transform(
    value: null | undefined,
    format?: string,
    timezone?: string,
    locale?: string,
  ): null;
  transform(
    value: Date | null | number | string | undefined,
    format = 'mediumDate',
    timezone = this.defaultTimezone,
    locale = this.defaultLocale,
  ): null | string {
    if (
      value === null ||
      value === undefined ||
      value === '' ||
      (typeof value === 'number' && Number.isNaN(value))
    ) {
      return null;
    }

    const zone = resolveLuxonZone(timezone);
    const dateTime = parseDateValue(value, zone).setZone(zone);
    if (!dateTime.isValid) {
      throw new Error(
        `TenantDatePipe: Unable to convert "${String(value)}" into a date.`,
      );
    }

    // Shifting a device-local Date can cross midnight in a device DST gap.
    // Format both parts directly in the requested zone.
    const date = (dateStyle: 'medium' | 'short') =>
      dateTime.toLocaleString({ dateStyle }, { locale });
    const time = () =>
      dateTime.toLocaleString(DateTime.TIME_SIMPLE, { locale });
    if (format === 'medium' || format === 'short') {
      return `${date(format)}, ${time()}`;
    }
    if (format === 'mediumDate') return date('medium');
    if (format === 'shortDate') return date('short');
    if (format === 'shortTime' || format === 'mediumTime') return time();
    return dateTime.toFormat(format, { locale });
  }
}
