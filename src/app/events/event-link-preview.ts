import { convert } from 'html-to-text';
import { DateTime } from 'luxon';

import type { LinkPreview } from '../core/config.service';

const MAX_DESCRIPTION_LENGTH = 200;

interface PreviewableEvent {
  readonly description: string;
  readonly linkPreview: null | Pick<LinkPreview, 'imageUrl' | 'url'>;
  readonly start: string;
  readonly title: string;
}

const plainText = (html: string): string =>
  convert(html, {
    selectors: [
      { options: { ignoreHref: true }, selector: 'a' },
      { format: 'skip', selector: 'hr' },
      { format: 'skip', selector: 'img' },
      { options: { itemPrefix: '• ' }, selector: 'ul' },
      ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((selector) => ({
        options: { uppercase: false },
        selector,
      })),
    ],
    wordwrap: false,
  })
    .replaceAll(/\s+/gu, ' ')
    .trim();

const shorten = (text: string): string => {
  const characters = [...text];
  if (characters.length <= MAX_DESCRIPTION_LENGTH) return text;
  const start = characters.slice(0, MAX_DESCRIPTION_LENGTH - 1).join('');
  const lastSpace = start.lastIndexOf(' ');
  return `${lastSpace > 0 ? start.slice(0, lastSpace) : start}…`;
};

/** The server sets `event.linkPreview` only when the event is listed publicly. */
export const eventLinkPreview = (
  event: PreviewableEvent,
  timezone: string,
): LinkPreview | null => {
  if (!event.linkPreview) return null;
  const start = DateTime.fromISO(event.start, { zone: timezone }).toFormat(
    'dd.MM.yyyy · HH:mm',
  );
  const description = shorten(plainText(event.description));
  return {
    description: description ? `${start} – ${description}` : start,
    imageUrl: event.linkPreview.imageUrl,
    title: event.title,
    url: event.linkPreview.url,
  };
};
