const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'always' });

export const openingCountdown = (remainingMs: number) => {
  const seconds = remainingMs / 1000;
  if (seconds >= 86_400)
    return formatter.format(Math.round(seconds / 86_400), 'day');
  if (seconds >= 3600)
    return formatter.format(Math.round(seconds / 3600), 'hour');
  return formatter.format(Math.max(1, Math.ceil(seconds / 60)), 'minute');
};
