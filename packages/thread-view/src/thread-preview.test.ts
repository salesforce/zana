import { expect, it } from 'vitest';
import { threadPreviewText, threadSearchMarkdownText } from './text-search.js';

it.each([
  ['Freed **23.9 GB**', 'Freed 23.9 GB'],
  ['**Find, implement', 'Find, implement'],
  ['Andreas, **Slack', 'Andreas, Slack'],
  ['## **Release**\n- [notes](https://example.test) and _tests_', 'Release notes and tests'],
  ['Use `**literal**` and `a ** b`', 'Use **literal** and a ** b'],
  ['2 ** 3 and foo_bar', '2 ** 3 and foo_bar'],
  ['\\*\\*bold\\*\\*', '**bold**'],
  ['', ''],
])('renders %s as a plain sidebar excerpt', (input, expected) => {
  expect(threadPreviewText(input)).toBe(expected);
});
it('keeps incomplete formatting in full-message search', () => {
  expect(threadSearchMarkdownText('**Pending')).toBe('**Pending');
});
