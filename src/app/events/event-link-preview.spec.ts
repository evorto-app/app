import { describe, expect, it } from 'vitest';

import { eventLinkPreview } from './event-link-preview';

const event = {
  description: '<p>Bring a notebook.</p>',
  linkPreview: {
    imageUrl: 'https://section.example.org/logo.png',
    url: 'https://section.example.org/events/event-1',
  },
  start: '2030-01-02T23:30:00.000Z',
  title: 'Recovery workshop',
};

describe('eventLinkPreview', () => {
  it('shows the start in the organization timezone before the description', () => {
    expect(eventLinkPreview(event, 'Europe/Berlin')).toEqual({
      description: '03.01.2030 · 00:30 – Bring a notebook.',
      imageUrl: 'https://section.example.org/logo.png',
      title: 'Recovery workshop',
      url: 'https://section.example.org/events/event-1',
    });
  });

  it('returns nothing for an event that is not listed publicly', () => {
    expect(
      eventLinkPreview({ ...event, linkPreview: null }, 'Europe/Berlin'),
    ).toBeNull();
  });

  it('reads rich text as one plain line without link targets or images', () => {
    const description =
      '<h2>Schedule</h2><p>Meet <a href="https://example.org">here</a><img src="https://example.org/a.png" alt="Map"></p><ul><li>Lunch</li><li>Hike</li></ul>';
    expect(
      eventLinkPreview({ ...event, description }, 'Europe/Berlin')?.description,
    ).toBe('03.01.2030 · 00:30 – Schedule Meet here • Lunch • Hike');
  });

  it('shortens a long description at a word', () => {
    const preview = eventLinkPreview(
      { ...event, description: `<p>${'lake '.repeat(100)}</p>` },
      'Europe/Berlin',
    );
    expect(preview?.description).toMatch(/ – (?:lake )+lake…$/u);
    expect(preview?.description.length).toBeLessThanOrEqual(222);
  });

  it('shows only the start when the description has no text', () => {
    expect(
      eventLinkPreview({ ...event, description: '<p></p>' }, 'Europe/Berlin')
        ?.description,
    ).toBe('03.01.2030 · 00:30');
  });
});
