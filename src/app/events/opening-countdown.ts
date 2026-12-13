const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'always' });

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const countdownUnit = (remainingMs: number) => {
  if (remainingMs >= day) return day;
  if (remainingMs >= hour) return hour;
  return minute;
};

export const openingCountdown = (remainingMs: number) => {
  const unit = countdownUnit(remainingMs);
  if (unit === minute)
    return formatter.format(
      Math.max(1, Math.ceil(remainingMs / unit)),
      'minute',
    );
  return formatter.format(
    Math.round(remainingMs / unit),
    unit === day ? 'day' : 'hour',
  );
};

export const nextOpeningChange = (opensAt: number, now: number) => {
  const remaining = opensAt - now;
  if (remaining <= minute) return opensAt;
  const unit = countdownUnit(remaining);
  if (unit === minute)
    return opensAt - (Math.ceil(remaining / unit) - 1) * unit;
  const roundingBoundary = (Math.round(remaining / unit) - 0.5) * unit;
  return opensAt - Math.max(unit, roundingBoundary) + 1;
};
