// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ resolve: vi.fn(), open: vi.fn() }));
vi.mock('../lib/product-client.js', () => ({ product: { threads: { resolvePreviewPath: h.resolve } } }));
vi.mock('./thread/secondary-panel/useThreadOpenFileSignal.js', () => ({
  dispatchThreadOpenFile: h.open
}));
import { MarkdownFileLink } from './MarkdownFileLink.js';
import { MarkdownContent } from './MarkdownContent.js';

beforeEach(() => { vi.resetAllMocks(); });
afterEach(cleanup);

const openNotice = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /show details/i }));
  return screen.findByRole('status');
};

it('shows duplicate basename choices and opens only the selected path', async () => {
  h.resolve.mockResolvedValue({ kind: 'ambiguous', paths: ['docs/guide.md', 'examples/guide.md'] });
  render(<MarkdownFileLink token="guide.md" threadId="thread-1" />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview guide.md' }));
  const choice = await screen.findByRole('button', { name: 'docs/guide.md' });
  expect(h.resolve).toHaveBeenCalledWith('thread-1', { path: 'guide.md', hints: [] });
  fireEvent.click(choice);
  expect(h.open).toHaveBeenCalledWith('thread-1', 'docs/guide.md', null);
});

it('shows an incomplete-search message without guessing a file', async () => {
  h.resolve.mockResolvedValue({ kind: 'incomplete', paths: ['docs/guide.md'] });
  render(<MarkdownFileLink token="guide.md" threadId="thread-1" />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview guide.md' }));
  expect((await screen.findByRole('status')).textContent).toMatch(/could not check every folder/i);
  expect(h.open).not.toHaveBeenCalled();
});

it('shows an incomplete-search message when no matches were found', async () => {
  h.resolve.mockResolvedValue({ kind: 'incomplete', paths: [] });
  render(<MarkdownFileLink token="guide.md" threadId="thread-1" />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview guide.md' }));
  const status = await screen.findByRole('status');
  expect(status.textContent).toBe('Could not check every folder. Use a full path.');
  expect(h.open).not.toHaveBeenCalled();
});

it('opens a uniquely resolved path and passes thread scope, project and hints', async () => {
  h.resolve.mockResolvedValue({ kind: 'resolved', path: 'docs/guide.md' });
  render(<MarkdownFileLink token="guide.md" threadId="thread-2" projectId="project-2" hints={['docs/guide.md']} />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview guide.md' }));
  await waitFor(() => expect(h.open).toHaveBeenCalledWith('thread-2', 'docs/guide.md', null));
  expect(h.resolve).toHaveBeenCalledWith('thread-2', { path: 'guide.md', hints: ['docs/guide.md'], projectId: 'project-2' });
});

it('reports a missing path and retries after the file becomes available', async () => {
  h.resolve.mockResolvedValueOnce({ kind: 'not_found', path: 'reports/missing.md' })
    .mockResolvedValueOnce({ kind: 'resolved', path: 'reports/missing.md' });
  render(<MarkdownFileLink token="reports/missing.md" threadId="thread-3" />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview missing.md' }));
  await openNotice();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(h.open).toHaveBeenCalledWith('thread-3', 'reports/missing.md', null));
});

it('renders resolver errors and permits retry', async () => {
  h.resolve.mockRejectedValueOnce(new Error('Host is offline'))
    .mockResolvedValueOnce({ kind: 'not_found', path: 'guide.md' });
  render(<MarkdownFileLink token="guide.md" threadId="thread-4" />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview guide.md' }));
  expect((await openNotice()).textContent).toContain('Host is offline');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect((await openNotice()).textContent).toContain('Could not find guide.md');
});

it('preserves file URL anchors and resolves their normalized path', async () => {
  h.resolve.mockResolvedValue({ kind: 'resolved', path: 'docs/guide.md' });
  render(<MarkdownFileLink token="D:/repo/docs/guide.md" threadId="thread-5" href="file:///D:/repo/docs/guide.md" link>
    Guide
  </MarkdownFileLink>);
  const link = screen.getByRole('link', { name: 'Preview guide.md' });
  expect(link.getAttribute('href')).toBe('file:///D:/repo/docs/guide.md');
  fireEvent.click(link);
  expect(h.resolve).toHaveBeenCalledWith('thread-5', { path: 'D:/repo/docs/guide.md', hints: [] });
  await waitFor(() => expect(h.open).toHaveBeenCalledWith('thread-5', 'docs/guide.md', null));
});

it('does not allow choices from an old token or thread to open after rerender', async () => {
  h.resolve.mockResolvedValue({ kind: 'ambiguous', paths: ['docs/old.md', 'archive/old.md'] });
  const view = render(<MarkdownFileLink token="old.md" threadId="thread-old" />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview old.md' }));
  const oldChoice = await screen.findByRole('button', { name: 'docs/old.md' });
  view.rerender(<MarkdownFileLink token="new.md" threadId="thread-new" />);
  expect(screen.queryByRole('button', { name: 'docs/old.md' })).toBeNull();
  fireEvent.click(oldChoice);
  expect(h.open).not.toHaveBeenCalled();
});

it.each([
  { initialProjectId: null, opens: true },
  { initialProjectId: 'old-project', opens: false }
])('handles project scope changes from $initialProjectId during resolution', async ({ initialProjectId, opens }) => {
  let resolve!: (value: unknown) => void;
  h.resolve.mockReturnValue(new Promise((yes) => { resolve = yes; }));
  const view = render(<MarkdownFileLink token="docs/guide.md" threadId="thread-1" projectId={initialProjectId} />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview guide.md' }));
  view.rerender(<MarkdownFileLink token="docs/guide.md" threadId="thread-1" projectId="project-1" />);
  await act(async () => resolve({ kind: 'resolved', path: 'docs/guide.md' }));
  expect(h.open.mock.calls).toEqual(opens ? [['thread-1', 'docs/guide.md', null]] : []);
});

it('deduplicates relevant hints and omits hints for explicit paths', async () => {
  h.resolve.mockResolvedValue({ kind: 'not_found', path: 'guide.md' });
  const hints = ['docs/guide.md', 'docs/guide.md', 'examples/other.md', 'examples/guide.md'];
  const view = render(<MarkdownFileLink token="guide.md" threadId="thread-1" hints={hints} />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview guide.md' }));
  await waitFor(() => expect(h.resolve).toHaveBeenCalledWith('thread-1', {
    path: 'guide.md', hints: ['docs/guide.md', 'examples/guide.md']
  }));
  view.rerender(<MarkdownFileLink token="docs/guide.md" threadId="thread-1" hints={hints} />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview guide.md' }));
  await waitFor(() => expect(h.resolve).toHaveBeenLastCalledWith('thread-1', {
    path: 'docs/guide.md', hints: []
  }));
});

it('forwards hints with differing basename case for bare tokens', async () => {
  h.resolve.mockResolvedValue({ kind: 'resolved', path: 'docs/Guide.md' });
  render(<MarkdownFileLink token="guide.md" threadId="thread-1" hints={['docs/Guide.md']} />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview guide.md' }));
  await waitFor(() => expect(h.resolve).toHaveBeenCalledWith('thread-1', {
    path: 'guide.md', hints: ['docs/Guide.md']
  }));
});

it('falls back to full search instead of truncating over-limit ambiguity hints', async () => {
  h.resolve.mockResolvedValue({ kind: 'not_found', path: 'guide.md' });
  const hints = Array.from({ length: 51 }, (_, index) => `dir-${index}/guide.md`);
  render(<MarkdownFileLink token="guide.md" threadId="thread-many" hints={hints} />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview guide.md' }));
  await waitFor(() => expect(h.resolve).toHaveBeenCalledWith('thread-many', { path: 'guide.md', hints: [] }));
});

it('resolves a bare filename when a single timeline hint is stale and opens the live server match', async () => {
  h.resolve.mockResolvedValue({ kind: 'resolved', path: 'docs/guide.md' });
  render(
    <MarkdownContent
      text="Check `guide.md`"
      threadId="thread-1"
      filePathHints={['old/guide.md']}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Preview guide.md' }));
  await waitFor(() => expect(h.resolve).toHaveBeenCalledWith('thread-1', {
    path: 'guide.md',
    hints: ['old/guide.md']
  }));
  expect(h.open).toHaveBeenCalledWith('thread-1', 'docs/guide.md', null);
});

it('renders three or more duplicate basename choices from server ambiguity', async () => {
  h.resolve.mockResolvedValue({
    kind: 'ambiguous',
    paths: ['docs/guide.md', 'examples/guide.md', 'archive/guide.md']
  });
  render(<MarkdownFileLink token="guide.md" threadId="thread-1" />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview guide.md' }));
  expect(await screen.findByRole('button', { name: 'docs/guide.md' })).toBeDefined();
  expect(await screen.findByRole('button', { name: 'examples/guide.md' })).toBeDefined();
  expect(await screen.findByRole('button', { name: 'archive/guide.md' })).toBeDefined();
});

it('renders checkedPath in not_found error message', async () => {
  h.resolve.mockResolvedValue({ kind: 'not_found', path: 'missing.md', checkedPath: '/work/missing.md' });
  render(<MarkdownFileLink token="missing.md" threadId="thread-err" />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview missing.md' }));
  expect(screen.queryByRole('status')).toBeNull();
  expect((await openNotice()).textContent).toContain('Could not find missing.md (checked /work/missing.md)');
});

it('keeps the not-found message out of the sentence and closes it with Escape or Dismiss', async () => {
  h.resolve.mockResolvedValue({ kind: 'not_found', path: 'findings/example-note.md' });
  const view = render(<p>Saved as <MarkdownFileLink token="findings/example-note.md" threadId="thread-n" /> for later.</p>);
  fireEvent.click(screen.getByRole('button', { name: 'Preview example-note.md' }));
  const badge = await screen.findByRole('button', { name: /show details/i });
  expect(view.container.querySelector('.inbox-md-file-notice-pop')).toBeNull();
  expect(badge.getAttribute('aria-expanded')).toBe('false');
  await openNotice();
  expect(badge.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(badge, { key: 'Escape' });
  expect(screen.queryByRole('status')).toBeNull();
  await openNotice();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByRole('status')).toBeNull();
});

it('announces the failure without opening the note and leaves Escape alone while closed', async () => {
  h.resolve.mockResolvedValue({ kind: 'not_found', path: 'missing.md' });
  const outer = vi.fn();
  const view = render(<div onKeyDown={outer}><MarkdownFileLink token="missing.md" threadId="thread-a" /></div>);
  fireEvent.click(screen.getByRole('button', { name: 'Preview missing.md' }));
  const badge = await screen.findByRole('button', { name: /show details/i });
  const live = view.container.querySelector('.sr-only[aria-live="polite"]');
  expect(live?.textContent).toContain('Could not find missing.md');
  fireEvent.keyDown(badge, { key: 'Escape' });
  expect(outer).toHaveBeenCalledTimes(1);
  await openNotice();
  fireEvent.keyDown(badge, { key: 'Escape' });
  expect(outer).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('status')).toBeNull();
});

it('closes the note when the pointer goes down outside it but not inside it', async () => {
  h.resolve.mockResolvedValue({ kind: 'not_found', path: 'missing.md' });
  render(<MarkdownFileLink token="missing.md" threadId="thread-o" />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview missing.md' }));
  const note = await openNotice();
  fireEvent.pointerDown(note);
  expect(screen.queryByRole('status')).not.toBeNull();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('status')).toBeNull();
});

it.each(['ambiguous', 'incomplete'])('preserves line focus in %s choices', async (kind) => {
  h.resolve.mockResolvedValue({ kind, paths: ['docs/guide.md', 'examples/guide.md'] });
  render(<MarkdownFileLink token="guide.md" threadId="t1" lineNumber={9} />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview guide.md' }));
  fireEvent.click(await screen.findByRole('button', { name: 'docs/guide.md' }));
  expect(h.open).toHaveBeenCalledWith('t1', 'docs/guide.md', 9);
});

it.each(['resolved', 'rejected'])('ignores stale %s requests after line focus changes', async (outcome) => {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  h.resolve.mockReturnValue(new Promise((yes, no) => { resolve = yes; reject = no; }));
  const view = render(<MarkdownFileLink token="guide.md" threadId="t1" lineNumber={2} />);
  fireEvent.click(screen.getByRole('button', { name: 'Preview guide.md' }));
  view.rerender(<MarkdownFileLink token="guide.md" threadId="t1" lineNumber={3} />);
  await act(async () => {
    if (outcome === 'resolved') resolve({ kind: 'resolved', path: 'guide.md' });
    else reject(new Error('Old error'));
  });
  expect(h.open).not.toHaveBeenCalled();
  expect(screen.queryByRole('status')).toBeNull();
});

it('prevents repeat and auxiliary navigation while resolving an anchor', async () => {
  let resolve!: (value: unknown) => void;
  h.resolve.mockReturnValue(new Promise((yes) => { resolve = yes; }));
  render(<MarkdownFileLink token="docs/guide.md" threadId="t1" link />);
  const link = screen.getByRole('link');
  fireEvent.click(link);
  expect(fireEvent.click(link)).toBe(false);
  expect(fireEvent(link, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))).toBe(false);
  expect(fireEvent(link, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 2 }))).toBe(false);
  expect(h.resolve).toHaveBeenCalledTimes(1);
  await act(async () => resolve({ kind: 'resolved', path: 'docs/guide.md' }));
});

it('renders a file-like href as a plain anchor when the host resolves file links itself', () => {
  const { container, rerender } = render(<MarkdownContent text="[x](diagrams/architecture.mmd)" fileLinksAsAnchors />);
  expect(container.querySelector('a')?.getAttribute('href')).toBe('diagrams/architecture.mmd');
  expect(screen.queryByRole('button', { name: 'x' })).toBeNull();
  // Default behaviour is unchanged: without a thread the link is unavailable, not an anchor.
  rerender(<MarkdownContent text="[x](diagrams/architecture.mmd)" />);
  expect(container.querySelector('a')).toBeNull();
  expect(screen.getByRole('button', { name: 'x' })).toBeTruthy();
});
