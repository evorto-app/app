import { describe, expect, it, vi } from 'vitest';

import { shouldShowTimezone } from './device-timezone.service';

describe('timezone label visibility', () => {
  it('hides the label for the same timezone', () => {
    expect(shouldShowTimezone('Europe/Berlin', 'Europe/Berlin')).toBe(false);
  });

  it('recognizes aliases for the same timezone', () => {
    // Chromium canonicalizes these aliases. The host ICU may preserve them.
    const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
    using _browserTimezones = vi
      .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockImplementation(function (this: Intl.DateTimeFormat) {
        const options = resolvedOptions.call(this);
        if (options.timeZone === 'Etc/UTC')
          return { ...options, timeZone: 'UTC' };
        if (options.timeZone === 'US/Eastern')
          return { ...options, timeZone: 'America/New_York' };
        return options;
      });
    expect(shouldShowTimezone('UTC', 'Etc/UTC')).toBe(false);
    expect(shouldShowTimezone('America/New_York', 'US/Eastern')).toBe(false);
  });

  it('keeps the label for different zones even when their current offsets match', () => {
    expect(shouldShowTimezone('Europe/Berlin', 'Africa/Johannesburg')).toBe(
      true,
    );
    expect(shouldShowTimezone('Europe/London', 'UTC')).toBe(true);
  });

  it('keeps the label until the device timezone is known', () => {
    expect(shouldShowTimezone('Europe/Berlin', null)).toBe(true);
  });
});
