// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ resolve: vi.fn(), open: vi.fn() }));
vi.mock('../lib/product-client.js', () => ({ product: { threads: { resolvePreviewPath: h.resolve } } }));
vi.mock('./thread/secondary-panel/useThreadOpenFileSignal.js', () => ({ dispatchThreadOpenFile: h.open }));
import { MarkdownContent } from './MarkdownContent.js';

beforeEach(() => { vi.resetAllMocks(); });
afterEach(cleanup);

it.each([
  [String.raw`C:\Users\me\My Project\docs\Backlog.md`, 'C:/Users/me/My Project/docs/Backlog.md', null],
  [String.raw`C:\Users\me\My Project\docs\Backlog.md:42`, 'C:/Users/me/My Project/docs/Backlog.md', 42],
  ['C:/Users/me/My Project/x.md', 'C:/Users/me/My Project/x.md', null],
  ['d:/Users/me/My Project/x.md:7', 'd:/Users/me/My Project/x.md', 7],
  [String.raw`C:\Users\me\My Project\100% done.md`, 'C:/Users/me/My Project/100% done.md', null],
  [String.raw`C:\Users\me\My Project\C# notes.md:3`, 'C:/Users/me/My Project/C# notes.md', 3]
])('previews the raw-space link %s like any other file link', async (destination, path, line) => {
  h.resolve.mockResolvedValue({ kind: 'resolved', path: 'docs/Backlog.md' });
  const view = render(<MarkdownContent text={`Open [Backlog.md](${destination}) now`} threadId="t1" projectId="p1" />);
  expect(view.container.textContent).toBe('Open Backlog.md now');
  expect(fireEvent.click(screen.getByRole('link'))).toBe(false);
  expect(h.resolve).toHaveBeenCalledWith('t1', { path, hints: [], projectId: 'p1' });
  await waitFor(() => expect(h.open).toHaveBeenCalledWith('t1', 'docs/Backlog.md', line));
});

it('still rejects traversal in a raw-space link without resolving it', () => {
  render(<MarkdownContent text={String.raw`[Up](C:\Users\me\My Project\..\secret.md)`} threadId="t1" />);
  fireEvent.click(screen.getByRole('button', { name: 'Up' }));
  expect(screen.getByRole('status').textContent).toMatch(/cannot preview/i);
  expect(h.resolve).not.toHaveBeenCalled();
});

it.each([
  'Prose with [brackets] and (parentheses) stays as written.',
  '[a] (see a b) and [c](see a b)',
  '`[x](C:\\My Dir\\x.md)`',
  '```\n[x](C:\\My Dir\\x.md)\n```'
])('does not turn %j into a link', (text) => {
  const view = render(<MarkdownContent text={text} threadId="t1" />);
  expect(view.container.querySelector('a')).toBeNull();
});

it('keeps an http link with a space as it renders today (literal, no file link)', () => {
  const view = render(<MarkdownContent text="[Site](https://example.com/a b)" threadId="t1" />);
  expect(view.container.textContent).toBe('[Site](https://example.com/a b)');
  expect(h.resolve).not.toHaveBeenCalled();
});

it('leaves raw-space links literal in editable documents, where task offsets map to the source', () => {
  const view = render(<MarkdownContent text={String.raw`- [ ] [x](C:\My Dir\x.md)`} onTaskChange={vi.fn()} />);
  expect(view.container.querySelector('a')).toBeNull();
});
