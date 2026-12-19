import { describe, expect, it } from 'vitest';

import { eventDocumentTitle } from './event-document-title';

describe('eventDocumentTitle', () => {
  it('names an unlisted event everywhere except in the signed-out server response', () => {
    const listed = {
      linkPreview: { url: 'https://section.example.org/events/event-1' },
      title: 'Recovery workshop',
    };
    const unlisted = { ...listed, linkPreview: null };
    expect(eventDocumentTitle(unlisted, true)).toBe('Event');
    expect(eventDocumentTitle(unlisted, false)).toBe('Recovery workshop');
    expect(eventDocumentTitle(listed, true)).toBe('Recovery workshop');
  });
});
