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

it.each([
  '    line1\n    [a](C:\\My Dir\\a.md)',
  '    line1\n\n    [a](C:\\My Dir\\a.md)',
  'text\n\n    code\n        [a](C:\\My Dir\\a.md)',
  '- item\n\n      ```\n      [a](C:\\My Dir\\a.md)\n      ```',
  '- item\n    ```\n    [a](C:\\My Dir\\a.md)\n    ```',
  '`start\n[x](C:\\My Dir\\x.md)\nend`',
  '``start `\n[x](C:\\My Dir\\x.md)\n` end``'
])('leaves multi-line code %j unchanged', (input) => {
  expect(encode(input)).toBe(input);
});

it('rewrites again after an indented block and after a closed multi-line span', () => {
  expect(encode('    code\n\npara [a](C:\\A B\\a.md)')).toBe('    code\n\npara [a](C:/A%20B/a.md)');
  expect(encode('`a\nb` [x](C:\\A B\\x.md)\n[y](C:\\A B\\y.md)')).toBe('`a\nb` [x](C:/A%20B/x.md)\n[y](C:/A%20B/y.md)');
});

it('does not pair backticks across paragraphs', () => {
  expect(encode('a ` b\n\n[x](C:\\A B\\x.md) `')).toBe('a ` b\n\n[x](C:/A%20B/x.md) `');
});

it.each([
  [String.raw`[a](C:\My Dir\100% done.md)`, '[a](C:/My%20Dir/100%25%20done.md)'],
  [String.raw`[a](C:\My Dir\C# notes.md:3)`, '[a](C:/My%20Dir/C%23%20notes.md:3)'],
  [String.raw`[a](C:\My Dir\a%20b.md)`, '[a](C:/My%20Dir/a%2520b.md)']
])('encodes percent and hash in %s', (input, expected) => {
  expect(encode(input)).toBe(expected);
});

it.each([
  '> ```\n> [a](C:\\My Dir\\a.md)\n> ```',
  '> - item\n> ~~~\n> [a](C:\\My Dir\\a.md)\n> ~~~',
  '```\r\n[a](C:\\My Dir\\a.md)\r\n```\r\n'
])('leaves fenced code %j unchanged (blockquote, CRLF)', (input) => {
  expect(encode(input)).toBe(input);
});

it('rewrites after a blockquote fence closes and keeps CRLF line endings', () => {
  expect(encode('> ```\n> x\n> ```\n[a](C:\\A B\\a.md)')).toBe('> ```\n> x\n> ```\n[a](C:/A%20B/a.md)');
  expect(encode('[a](C:\\A B\\a.md)\r\nnext')).toBe('[a](C:/A%20B/a.md)\r\nnext');
});

it.each([
  '![shot](C:\\My Dir\\shot.png)',
  '![a [b] c](C:\\My Dir\\shot.png)',
  '[a](C:\\My Dir\\a.md "Title")'
])('leaves images and titled links %j unchanged', (input) => {
  expect(encode(input)).toBe(input);
});

it('still rewrites a link next to an image and names with an apostrophe or ampersand', () => {
  expect(encode('![i](C:\\A B\\i.png) [a](C:\\A B\\it\'s & co.md)')).toBe("![i](C:\\A B\\i.png) [a](C:/A%20B/it's%20&%20co.md)");
});
