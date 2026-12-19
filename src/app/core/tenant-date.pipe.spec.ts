import { LOCALE_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Settings } from 'luxon';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DeviceTimezoneService } from './device-timezone.service';
import {
  injectParticipantTime,
  TENANT_DATE_PIPE_TIMEZONE,
  TenantDatePipe,
} from './tenant-date.pipe';

describe('TenantDatePipe', () => {
  const originalDefaultZone = Settings.defaultZone;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        TenantDatePipe,
        { provide: LOCALE_ID, useValue: 'de-DE' },
        {
          provide: TENANT_DATE_PIPE_TIMEZONE,
          useValue: 'Europe/Berlin',
        },
      ],
    });
  });

  afterEach(() => {
    Settings.defaultZone = originalDefaultZone;
    TestBed.resetTestingModule();
  });

  it('updates participant labels and dates when a device reports or loses its zone', () => {
    const timezone = signal<null | string>(null);
    TestBed.overrideProvider(DeviceTimezoneService, { useValue: { timezone } });
    const display = TestBed.runInInjectionContext(injectParticipantTime);
    const pipe = TestBed.inject(TenantDatePipe);
    const stamp = () =>
      pipe.transform('2027-03-28T01:30:00Z', 'medium', display().zone) +
      display().suffix;
    expect(stamp()).toBe('28.03.2027, 03:30 Europe/Berlin');
    timezone.set('America/New_York');
    expect(stamp()).toBe('27.03.2027, 21:30 America/New_York');
    expect(display().details.map(({ zone }) => zone)).toEqual([
      'America/New_York',
      'Europe/Berlin',
    ]);
    timezone.set('Europe/Berlin');
    expect(stamp()).toBe('28.03.2027, 03:30');
    timezone.set(null);
    expect(stamp()).toBe('28.03.2027, 03:30 Europe/Berlin');
    expect(display().details).toHaveLength(1);
  });

  it('applies the tenant IANA timezone with the offset for each instant', () => {
    const pipe = TestBed.inject(TenantDatePipe);

    expect(pipe.transform('2026-01-15T23:30:45.000Z', 'medium')).toBe(
      '16.01.2026, 00:30',
    );
    expect(pipe.transform('2026-07-15T22:30:45.000Z', 'medium')).toBe(
      '16.07.2026, 00:30',
    );
  });

  it('keeps section wall time through device and section DST transitions', () => {
    const pipe = TestBed.inject(TenantDatePipe);
    // New York skips 02:30 on March 8, Berlin does not.
    expect(pipe.transform('2026-03-08T01:30:00Z', 'medium')).toBe(
      '08.03.2026, 02:30',
    );
    expect(pipe.transform('2026-03-29T00:59:00Z', 'shortTime')).toBe('01:59');
    expect(pipe.transform('2026-03-29T01:00:00Z', 'shortTime')).toBe('03:00');
    expect(pipe.transform('2026-10-25T00:30:00Z', 'shortTime')).toBe('02:30');
    expect(pipe.transform('2026-10-25T01:30:00Z', 'shortTime')).toBe('02:30');
  });

  // Run with TZ=America/Nuuk, where the device skips 23:30 on these dates.
  it.each([
    ['2026-03-28T22:30:00Z', '28.03.2026', '28.03.26'],
    ['2027-03-27T22:30:00Z', '27.03.2027', '27.03.27'],
  ])(
    'keeps the Berlin calendar day through the Nuuk gap at %s',
    (instant, medium, short) => {
      const pipe = TestBed.inject(TenantDatePipe);
      expect(pipe.transform(instant, 'medium')).toBe(`${medium}, 23:30`);
      expect(pipe.transform(instant, 'short')).toBe(`${short}, 23:30`);
      expect(pipe.transform(instant, 'mediumDate')).toBe(medium);
      expect(pipe.transform(instant, 'shortTime')).toBe('23:30');
    },
  );

  it('renders the same output for server and browser host timezones', () => {
    const pipe = TestBed.inject(TenantDatePipe);

    Settings.defaultZone = 'UTC';
    const serverOutput = pipe.transform(
      '2026-07-15T22:30:45.000Z',
      'yyyy-MM-dd HH:mm',
    );
    Settings.defaultZone = 'America/Los_Angeles';
    const browserOutput = pipe.transform(
      '2026-07-15T22:30:45.000Z',
      'yyyy-MM-dd HH:mm',
    );

    expect(serverOutput).toBe('2026-07-16 00:30');
    expect(browserOutput).toBe(serverOutput);
  });

  it('uses the injected tenant timezone for zone-less business dates', () => {
    const pipe = TestBed.inject(TenantDatePipe);

    expect(pipe.transform('2026-01-16T00:30:00', 'shortTime')).toBe('00:30');
    expect(pipe.transform('2026-01-16', 'mediumDate')).toBe('16.01.2026');
  });

  it('requires an explicit organization timezone', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [TenantDatePipe, { provide: LOCALE_ID, useValue: 'de-DE' }],
    });

    expect(() => TestBed.inject(TenantDatePipe)).toThrowError(
      /TENANT_DATE_PIPE_TIMEZONE/,
    );
  });
});
