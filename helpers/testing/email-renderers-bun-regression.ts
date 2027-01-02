import { render as renderFromComponents } from '@react-email/components';
import { render } from '@react-email/render';
import assert from 'node:assert/strict';
import { createElement } from 'react';

// Exercise both html-to-text trees through their public entry points. Use
// block content in table cells, as in the email templates' Text components.
const email = createElement('div', {
  dangerouslySetInnerHTML: {
    __html: `<p>Caf&eacute; &amp; &#8364;</p>
      <a href="https://example.org/r?a=1&amp;b=2">Open</a>
      <ul><li>First</li><li>Second</li></ul>
      <table><tbody>
        <tr><td><p>City</p></td><td><p>Berlin</p></td></tr>
        <tr><td><p>Room</p></td><td><p>West</p></td></tr>
      </tbody></table><p>End</p>`,
  },
});

for (const [source, renderEmail] of [
  ['@react-email/render', render],
  ['@react-email/components', renderFromComponents],
] as const) {
  const html = await renderEmail(email);
  assert.ok(html.includes('href="https://example.org/r?a=1&amp;b=2"'), source);
  const text = await renderEmail(email, { plainText: true });
  assert.deepEqual(
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
    [
      'Café & €',
      'Open https://example.org/r?a=1&b=2',
      '* First',
      '* Second',
      'City',
      'Berlin',
      'Room',
      'West',
      'End',
    ],
    source,
  );
}
