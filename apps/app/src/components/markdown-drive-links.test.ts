import { expect, it } from 'vitest';
import { encodeDriveLinkDestinations as encode } from './markdown-drive-links.js';

it.each([
  [String.raw`[Backlog.md](C:\Users\me\My Project\docs\Backlog.md)`, '[Backlog.md](C:/Users/me/My%20Project/docs/Backlog.md)'],
  [String.raw`[Notes](C:\Users\me\My Project\notes.md:12)`, '[Notes](C:/Users/me/My%20Project/notes.md:12)'],
  ['[Notes](C:/Users/me/My Project/x.md)', '[Notes](C:/Users/me/My%20Project/x.md)'],
  ['[Notes](c:/Users/me/My Project/x (1).md)', '[Notes](c:/Users/me/My%20Project/x%20(1).md)'],
  [String.raw`See [a](C:\My Dir\a.md) and [b](D:\Other Dir\b.md) now`, 'See [a](C:/My%20Dir/a.md) and [b](D:/Other%20Dir/b.md) now'],
  ['`x` then [a](C:\\My Dir\\a.md)', '`x` then [a](C:/My%20Dir/a.md)']
])('encodes the drive destination in %s', (input, expected) => {
  expect(encode(input)).toBe(expected);
});

it.each([
  'Plain prose with [brackets] and (parentheses) and (see a b).',
  '[see](a b) and [x] (C:\\My Dir\\a.md)',
  '[Doc](not a drive path.md)',
  '[Site](https://example.com/a b)',
  '[Notes](C:/Users/me/NoSpace/x.md)',
  '[Notes](<C:/Users/me/My Project/x.md>)',
  '[Notes](C:\\My Dir\\unclosed.md',
  '`[a](C:\\My Dir\\a.md)`',
  '``[a](C:\\My Dir\\a.md)`` and ` b `',
  '```\n[a](C:\\My Dir\\a.md)\n```',
  '~~~md\n[a](C:\\My Dir\\a.md)\n~~~',
  '    [a](C:\\My Dir\\a.md)',
  'text\n\n\t[a](C:\\My Dir\\a.md)'
])('leaves %j unchanged', (input) => {
  expect(encode(input)).toBe(input);
});

it('resumes rewriting after a fence closes and around inline code', () => {
  const input = '```\n[a](C:\\A B\\a.md)\n```\n[b](C:\\A B\\b.md) `[c](C:\\A B\\c.md)` [d](C:\\A B\\d.md)';
  expect(encode(input)).toBe('```\n[a](C:\\A B\\a.md)\n```\n[b](C:/A%20B/b.md) `[c](C:\\A B\\c.md)` [d](C:/A%20B/d.md)');
});

it('keeps a longer fence open until a fence at least as long closes it', () => {
  const input = '````\n```\n[a](C:\\A B\\a.md)\n````\n[b](C:\\A B\\b.md)';
  expect(encode(input)).toBe('````\n```\n[a](C:\\A B\\a.md)\n````\n[b](C:/A%20B/b.md)');
});
