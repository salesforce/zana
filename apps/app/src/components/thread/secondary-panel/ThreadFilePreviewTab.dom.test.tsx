/** @vitest-environment happy-dom */
// @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { ThreadFilePreviewTab, ThreadFilePreviewView, ThreadHtmlPreviewFrame } from './ThreadFilePreviewTab.js';
import { FilePreviewScrollPositionContext } from './filePreviewScrollPositionContext.js';
import { disposeRetainedHtmlPreviews } from './htmlPreviewRetention.js';

const mocks = vi.hoisted(() => ({ readFile: vi.fn(), hostFileContent: vi.fn(), storageContent: vi.fn() }));
vi.mock('../../../lib/product-client.js', () => ({
  product: {
    fs: { readFile: mocks.readFile },
    threads: { hostFileContent: mocks.hostFileContent, storageContent: mocks.storageContent }
  }
}));
vi.mock('../../../plugins/plugin-slots.js', async () => {
  const { DocsOpener } = await import('../../../../../../plugins/docs/src/app/DocsOpener.js');
  const openers = [{
    id: 'markdown', pluginId: 'docs', generation: 1, title: 'Docs',
    extensions: ['md', 'mdx'], component: DocsOpener
  }];
  return { listFileOpeners: () => openers, subscribePluginSlots: () => () => undefined };
});

afterEach(() => { cleanup(); disposeRetainedHtmlPreviews(document); vi.restoreAllMocks(); vi.resetAllMocks(); localStorage.clear(); });

describe('file opener host preview lifetime', () => {
  it('keeps Open with choices scoped to their file type and honors a changed explicit opener', async () => {
    mocks.hostFileContent.mockResolvedValue({ content: '# Report' });
    const view = render(<ThreadFilePreviewTab path="first.md" threadId="t1" />);
    await view.findByRole('heading', { name: 'Report' });
    fireEvent.change(view.getByRole('combobox', { name: 'Open with' }), { target: { value: 'host' } });
    expect(view.container.querySelector('.docs-file-opener')).toBeNull();
    view.rerender(<ThreadFilePreviewTab path="second.mdx" threadId="t1" />);
    await view.findByRole('heading', { name: 'Report' });
    expect(view.container.querySelector('.docs-file-opener')).not.toBeNull();
    view.rerender(<ThreadFilePreviewTab path="second.mdx" threadId="t1" openerKey="host" />);
    expect(view.container.querySelector('.docs-file-opener')).toBeNull();
    view.rerender(<ThreadFilePreviewTab path="first.md" threadId="t1" />);
    await view.findByRole('heading', { name: 'Report' });
    expect(view.container.querySelector('.docs-file-opener')).toBeNull();
  });
  it('passes the CLI panel project scope when a relative workspace file needs the host reader', async () => {
    mocks.readFile.mockResolvedValue({ ok: false, message: 'Path is not inside a known project' });
    mocks.hostFileContent.mockImplementation(async (_id, _path, projectId) => ({ content: `# ${projectId}`, encoding: 'utf8' }));
    const view = render(<ThreadFilePreviewTab path=".zcc/report.md" threadId="cli-session" projectId="p1" />);
    await view.findByRole('heading', { name: 'p1' });
    expect(mocks.hostFileContent).toHaveBeenCalledWith('cli-session', '.zcc/report.md', 'p1');
    view.rerender(<ThreadFilePreviewTab path=".zcc/report.md" threadId="cli-session" projectId="p2" />);
    await view.findByRole('heading', { name: 'p2' });
    expect(mocks.hostFileContent).toHaveBeenLastCalledWith('cli-session', '.zcc/report.md', 'p2');
  });

  it('loads CLI workspace images using the same project scope', async () => {
    mocks.hostFileContent.mockResolvedValue({ content: 'iVBORw0KGgo=', encoding: 'base64', contentType: 'image/png' });
    const view = render(<ThreadFilePreviewTab path="shot.png" threadId="cli-session" projectId="p1" />);
    expect((await view.findByRole('img', { name: 'shot.png' })).getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(mocks.hostFileContent).toHaveBeenCalledWith('cli-session', 'shot.png', 'p1');
  });

  it('keeps thread-storage files on the storage reader even when a project is supplied', async () => {
    mocks.storageContent.mockResolvedValue({ content: '# Stored', encoding: 'utf8' });
    const view = render(<ThreadFilePreviewTab path="stored.md" threadId="t1" projectId="p1" storage />);
    await view.findByRole('heading', { name: 'Stored' });
    expect(mocks.storageContent).toHaveBeenCalledWith('t1', 'stored.md');
    expect(mocks.hostFileContent).not.toHaveBeenCalled();
    expect(mocks.readFile).not.toHaveBeenCalled();
  });

  it('preserves conversation previews without a project and displays read errors', async () => {
    mocks.readFile.mockResolvedValue({ ok: false });
    mocks.hostFileContent.mockRejectedValue(new Error('file not found'));
    const view = render(<ThreadFilePreviewTab path="missing.md" threadId="t1" />);
    await view.findByText('file not found');
    expect(mocks.hostFileContent).toHaveBeenCalledWith('t1', 'missing.md', undefined);
  });

  it('plays videos without reading them as text and resets errors when the file changes', async () => {
    mocks.readFile.mockClear();
    const view = render(<ThreadFilePreviewTab path="clips/demo.MP4" threadId="t1" lineNumber={10} />);
    const player = view.getByLabelText('Video preview: demo.MP4') as HTMLVideoElement;
    expect(player.getAttribute('src')).toBe('/api/v1/file-preview/video?path=clips%2Fdemo.MP4&source=workspace&threadId=t1');
    expect(player.controls).toBe(true);
    expect(player.autoplay).toBe(false);
    expect(player.preload).toBe('metadata');
    expect(mocks.readFile).not.toHaveBeenCalled();
    fireEvent.error(player);
    expect(view.getByRole('status').textContent).toContain('Could not play this video');
    fireEvent.loadedMetadata(player);
    expect(view.queryByRole('status')).toBeNull();
    fireEvent.error(player);
    view.rerender(<ThreadFilePreviewTab path="clips/demo.MP4" threadId="t1" previewRevision={1} />);
    expect(view.getByLabelText('Video preview: demo.MP4')).not.toBe(player);
    expect(view.queryByRole('status')).toBeNull();
    view.rerender(<ThreadFilePreviewTab path="clip.webm" threadId="t1" storage />);
    const storagePlayer = view.getByLabelText('Video preview: clip.webm');
    expect(storagePlayer.getAttribute('src')).toContain('source=thread-storage');
    expect(view.queryByRole('status')).toBeNull();
    expect(storagePlayer).not.toBe(player);
    view.rerender(<ThreadFilePreviewTab path="/project/clip.mov" projectId="p1" />);
    expect(view.getByLabelText('Video preview: clip.mov').getAttribute('src')).not.toContain('threadId');
    expect(view.getByLabelText('Video preview: clip.mov').getAttribute('src')).toContain('projectId=p1');
    expect(mocks.readFile).not.toHaveBeenCalled();
  });

  it('preserves the document DOM and scroll through unrelated parent updates', async () => {
    mocks.hostFileContent.mockResolvedValue({ content: '# Document\n\nRead this independently.' });
    const view = render(<ThreadFilePreviewTab path="guide.md" threadId="t1" />);
    await view.findByRole('heading', { name: 'Document' });
    const preview = view.getByTestId('thread-file-preview');
    preview.scrollTop = 640;
    const heading = view.getByRole('heading', { name: 'Document' });
    for (let i = 0; i < 5; i++) {
      view.rerender(<ThreadFilePreviewTab path="guide.md" threadId="t1" />);
      expect(view.getByTestId('thread-file-preview')).toBe(preview);
      expect(view.getByRole('heading', { name: 'Document' })).toBe(heading);
      expect(preview.scrollTop).toBe(640);
    }
    expect(mocks.hostFileContent).toHaveBeenCalledTimes(1);
  });

  it('recovers after a read error and clears old content while another file loads', async () => {
    mocks.hostFileContent.mockRejectedValueOnce(new Error('file not found'));
    const view = render(<ThreadFilePreviewTab path="missing.md" threadId="t1" />);
    await view.findByText('file not found');
    mocks.hostFileContent.mockResolvedValueOnce({ content: '# Recovered' });
    view.rerender(<ThreadFilePreviewTab path="valid.md" threadId="t1" />);
    await view.findByRole('heading', { name: 'Recovered' });
    expect(view.queryByText('file not found')).toBeNull();
    const pending = Promise.withResolvers<{ content: string }>();
    mocks.hostFileContent.mockReturnValueOnce(pending.promise);
    view.rerender(<ThreadFilePreviewTab path="next.md" threadId="t1" />);
    expect(view.queryByRole('heading', { name: 'Recovered' })).toBeNull();
    pending.resolve({ content: '# Next' });
    await view.findByRole('heading', { name: 'Next' });
  });

  it('reloads the same file only on an explicit preview revision and ignores cancelled reads', async () => {
    mocks.hostFileContent.mockResolvedValueOnce({ content: '# Original' });
    const view = render(<ThreadFilePreviewTab path="report.md" threadId="t1" />);
    await view.findByRole('heading', { name: 'Original' });
    const stale = Promise.withResolvers<{ content: string }>();
    mocks.hostFileContent.mockReturnValueOnce(stale.promise);
    view.rerender(<ThreadFilePreviewTab path="report.md" threadId="t1" previewRevision={1} />);
    mocks.hostFileContent.mockResolvedValueOnce({ content: '# Updated' });
    view.rerender(<ThreadFilePreviewTab path="report.md" threadId="t1" previewRevision={2} />);
    await view.findByRole('heading', { name: 'Updated' });
    await act(async () => { stale.resolve({ content: '# Obsolete' }); });
    expect(view.queryByRole('heading', { name: 'Obsolete' })).toBeNull();
    expect(view.getByRole('heading', { name: 'Updated' })).toBeTruthy();
    expect(mocks.hostFileContent).toHaveBeenCalledTimes(3);
  });

  it('delivers updated preview content without a stale closure and isolates simultaneous previews', async () => {
    mocks.readFile.mockImplementation(async (path: string) => ({ ok: true, content: `# ${path}` }));
    const view = render(<>
      <ThreadFilePreviewTab path="first.md" />
      <ThreadFilePreviewTab path="second.md" />
    </>);
    await view.findByRole('heading', { name: 'first.md' });
    await view.findByRole('heading', { name: 'second.md' });
    view.rerender(<>
      <ThreadFilePreviewTab path="changed.md" />
      <ThreadFilePreviewTab path="second.md" />
    </>);
    await view.findByRole('heading', { name: 'changed.md' });
    expect(view.getByRole('heading', { name: 'second.md' })).toBeTruthy();
    await waitFor(() => expect(view.queryByRole('heading', { name: 'first.md' })).toBeNull());
  });

  it('keeps line navigation current without scrolling back on unrelated updates', async () => {
    const scrollIntoView = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
    mocks.readFile.mockResolvedValue({ ok: true, content: 'one\ntwo\nthree' });
    const view = render(<ThreadFilePreviewTab path="guide.md" lineNumber={2} />);
    await view.findByTestId('thread-file-preview-focus-line');
    // The scroll runs in a passive effect, which can flush after the element appears.
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    view.rerender(<ThreadFilePreviewTab path="guide.md" lineNumber={2} />);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    view.rerender(<ThreadFilePreviewTab path="guide.md" lineNumber={3} />);
    expect(view.getByTestId('thread-file-preview-focus-line').textContent).toContain('three');
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it('supports switching to the host preview and surfaces read failures', async () => {
    mocks.readFile.mockResolvedValue({ ok: true, content: '# Loaded' });
    const view = render(<ThreadFilePreviewTab path="guide.md" />);
    await view.findByRole('heading', { name: 'Loaded' });
    expect(view.container.querySelector('.docs-file-opener')).not.toBeNull();
    fireEvent.change(view.getByRole('combobox', { name: 'Open with' }), { target: { value: 'host' } });
    expect(view.container.querySelector('.docs-file-opener')).toBeNull();
    expect(view.getByRole('heading', { name: 'Loaded' })).toBeTruthy();
    fireEvent.change(view.getByRole('combobox', { name: 'Open with' }), { target: { value: 'docs/markdown' } });
    expect(view.container.querySelector('.docs-file-opener')).not.toBeNull();
    mocks.readFile.mockRejectedValue(new Error('unavailable'));
    view.rerender(<ThreadFilePreviewTab path="missing.md" />);
    await view.findByText('Could not read file');
    expect(view.queryByRole('heading', { name: 'Loaded' })).toBeNull();
  });
});

it('retains the same document during refresh and hides it immediately for a new scope', async () => {
  mocks.hostFileContent.mockResolvedValueOnce({ content: '# Original' });
  const view = render(<ThreadFilePreviewTab path="report.md" threadId="t1" openerKey="host" />);
  await view.findByRole('heading', { name: 'Original' });
  let resolveRefresh!: (value: { content: string }) => void;
  mocks.hostFileContent.mockImplementationOnce(() => new Promise(resolve => { resolveRefresh = resolve; }));
  view.rerender(<ThreadFilePreviewTab path="report.md" threadId="t1" openerKey="host" previewRevision={1} />);
  expect(view.getByRole('heading', { name: 'Original' })).toBeTruthy();
  mocks.hostFileContent.mockResolvedValueOnce({ content: '# Other' });
  view.rerender(<ThreadFilePreviewTab path="report.md" threadId="t2" openerKey="host" />);
  expect(view.queryByRole('heading', { name: 'Original' })).toBeNull();
  await view.findByRole('heading', { name: 'Other' });
  await act(async () => { resolveRefresh({ content: '# Stale' }); });
  expect(view.queryByRole('heading', { name: 'Stale' })).toBeNull();
});
it('keeps the existing document and shows a failed-refresh status', async () => {
  mocks.hostFileContent.mockResolvedValueOnce({ content: '# Original' });
  const view = render(<ThreadFilePreviewTab path="report.md" threadId="t1" openerKey="host" />);
  await view.findByRole('heading', { name: 'Original' });
  mocks.hostFileContent.mockRejectedValueOnce(new Error('offline'));
  mocks.readFile.mockResolvedValue({ ok: false });
  view.rerender(<ThreadFilePreviewTab path="report.md" threadId="t1" openerKey="host" previewRevision={1} />);
  await view.findByText('Refresh failed: offline');
  expect(view.getByRole('heading', { name: 'Original' })).toBeTruthy();
});

describe('HTML file preview', () => {
  it('reloads only its own frame on a retry signal and removes the listener when the registry shuts down', () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    const view = render(<ThreadHtmlPreviewFrame path="a.html" src="/api/v1/file-preview/html?path=a.html" />);
    const original = view.getByTestId('thread-file-preview-html') as HTMLIFrameElement;
    // Page loading is disabled in happy-dom; supply the frame's window identity.
    const frameWindow = {} as Window;
    vi.spyOn(original, 'contentWindow', 'get').mockReturnValue(frameWindow);
    const signal = (source: Window | null, data: unknown) => act(() => {
      window.dispatchEvent(new MessageEvent('message', { source, data }));
    });
    signal(window, { type: 'zcc:html-preview:retry' });
    signal(null, { type: 'zcc:html-preview:retry' });
    signal(original.contentWindow, null);
    signal(original.contentWindow, { type: 'unknown' });
    expect(view.getByTestId('thread-file-preview-html')).toBe(original);
    signal(original.contentWindow, { type: 'zcc:html-preview:retry', url: 'https://untrusted.invalid' });
    const reloaded = view.getByTestId('thread-file-preview-html');
    expect(reloaded).not.toBe(original);
    expect(reloaded.getAttribute('src')).toBe('/api/v1/file-preview/html?path=a.html');
    signal(original.contentWindow, { type: 'zcc:html-preview:retry' });
    expect(view.getByTestId('thread-file-preview-html')).toBe(reloaded);
    view.unmount();
    disposeRetainedHtmlPreviews(document);
    expect(remove).toHaveBeenCalledWith('message', expect.any(Function));
  });

  it('renders HTML in a sandboxed frame by default and toggles to the source', async () => {
    mocks.hostFileContent.mockResolvedValue({ content: '<h1>Mock</h1>', encoding: 'utf8' });
    const view = render(<ThreadFilePreviewTab path="mockups/page.html" threadId="t1" />);
    const frame = await view.findByTestId('thread-file-preview-html');
    // Served with its own CSP: a srcdoc frame would inherit the app CSP and block scripts.
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-modals');
    expect(frame.getAttribute('srcdoc')).toBeNull();
    expect(frame.getAttribute('src')).toBe('/api/v1/file-preview/html?path=mockups%2Fpage.html&source=workspace&threadId=t1');
    expect(view.getByTestId('thread-file-preview-mode-preview').getAttribute('aria-pressed')).toBe('true');
    expect(mocks.hostFileContent).not.toHaveBeenCalled();
    expect(mocks.readFile).not.toHaveBeenCalled();

    fireEvent.click(view.getByTestId('thread-file-preview-mode-code'));
    expect(view.queryByTestId('thread-file-preview-html')).toBeNull();
    expect((await view.findByTestId('thread-file-preview')).textContent).toContain('<h1>Mock</h1>');
    expect(view.getByTestId('thread-file-preview-mode-code').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(view.getByTestId('thread-file-preview-mode-preview'));
    expect(view.getByTestId('thread-file-preview-html')).toBeTruthy();
  });

  it('points the frame at thread storage with the project and refresh revision', async () => {
    mocks.storageContent.mockResolvedValue({ content: '<script>1</script>', encoding: 'utf8' });
    const view = render(<ThreadFilePreviewTab path="out/page.html" threadId="t1" projectId="p1" storage previewRevision={3} />);
    const src = (await view.findByTestId('thread-file-preview-html')).getAttribute('src')!;
    expect(Object.fromEntries(new URL(src, 'http://app').searchParams)).toEqual({
      path: 'out/page.html', source: 'thread-storage', threadId: 't1', projectId: 'p1', rev: '3'
    });
    expect(mocks.storageContent).not.toHaveBeenCalled();
    expect(mocks.hostFileContent).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId('thread-file-preview-mode-code'));
    await view.findByTestId('thread-file-preview');
    expect(mocks.storageContent).toHaveBeenCalledWith('t1', 'out/page.html');
  });

  it('renders a project HTML file independently of the text read cap and refreshes its URL', () => {
    mocks.readFile.mockResolvedValue({ ok: false, message: 'file exceeds the read cap' });
    const view = render(<ThreadFilePreviewTab path="/project/large.HTML" projectId="p1" />);
    const frame = view.getByTestId('thread-file-preview-html');
    expect(frame.getAttribute('src')).toContain('projectId=p1');
    expect(mocks.readFile).not.toHaveBeenCalled();
    view.rerender(<ThreadFilePreviewTab path="/project/large.HTML" projectId="p1" previewRevision={2} />);
    expect(view.getByTestId('thread-file-preview-html').getAttribute('src')).toContain('rev=2');
    expect(mocks.readFile).not.toHaveBeenCalled();
  });

  it('keeps Preview available after source exceeds the cap and lets a source read retry', async () => {
    mocks.hostFileContent.mockRejectedValueOnce(new Error('file exceeds the read cap'));
    const view = render(<ThreadFilePreviewTab path="large.html" threadId="t1" lineNumber={1} />);
    await view.findByRole('heading', { name: 'Source is too large to display' });
    expect(view.getByRole('status').textContent).toContain('Switch to Preview');
    expect(view.queryByText('file exceeds the read cap')).toBeNull();
    fireEvent.click(view.getByTestId('thread-file-preview-mode-preview'));
    expect(view.getByTestId('thread-file-preview-html')).toBeTruthy();
    expect(view.queryByRole('status')).toBeNull();
    expect(mocks.hostFileContent).toHaveBeenCalledTimes(1);

    mocks.hostFileContent.mockRejectedValueOnce(new Error('temporarily offline'));
    fireEvent.click(view.getByTestId('thread-file-preview-mode-code'));
    await view.findByText('temporarily offline');
    mocks.hostFileContent.mockResolvedValueOnce({ content: '<p>Recovered</p>' });
    fireEvent.click(view.getByRole('button', { name: 'Try again' }));
    expect((await view.findByTestId('thread-file-preview')).textContent).toContain('Recovered');
    expect(view.queryByRole('status')).toBeNull();
    expect(mocks.hostFileContent).toHaveBeenCalledTimes(3);
  });

  it('gives a readable size error for non-HTML source files', () => {
    const view = render(<ThreadFilePreviewView path="large.txt" content={null} error="file exceeds the read cap" />);
    expect(view.getByRole('status').textContent).toContain('This file is too large to preview.');
    expect(view.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('shows an installer card without reading binary contents', () => {
    const view = render(<ThreadFilePreviewTab path="dist/build.dmg" threadId="t1" />);
    expect(view.getByText('macOS disk image')).toBeTruthy();
    expect(view.getByRole('button', { name: 'Download file' })).toBeTruthy();
    expect(mocks.readFile).not.toHaveBeenCalled();
    expect(mocks.hostFileContent).not.toHaveBeenCalled();
  });

  it('opens on the source when a line is targeted and forgets the choice for another file', async () => {
    mocks.hostFileContent.mockResolvedValue({ content: '<p>a</p>\n<p>b</p>', encoding: 'utf8' });
    const view = render(<ThreadFilePreviewTab path="a.htm" threadId="t1" lineNumber={2} />);
    await view.findByTestId('thread-file-preview-focus-line');
    expect(view.queryByTestId('thread-file-preview-html')).toBeNull();
    view.rerender(<ThreadFilePreviewTab path="b.html" threadId="t1" />);
    expect(await view.findByTestId('thread-file-preview-html')).toBeTruthy();
  });

  it('offers no HTML toggle for other file types', async () => {
    mocks.hostFileContent.mockResolvedValue({ content: 'plain', encoding: 'utf8' });
    const view = render(<ThreadFilePreviewTab path="notes.txt" threadId="t1" />);
    await waitFor(() => expect(view.getByTestId('thread-file-preview').textContent).toContain('plain'));
    expect(view.queryByTestId('thread-file-preview-mode-code')).toBeNull();
  });
});

describe('retained reading offset', () => {
  const doc = (position: { scrollTop: number } | null, content: string | null = 'plain text') => (
    <FilePreviewScrollPositionContext.Provider value={position}>
      <ThreadFilePreviewView path="notes.txt" content={content} error={null} />
    </FilePreviewScrollPositionContext.Provider>
  );

  it('opens at the retained offset and writes scrolling back to it', () => {
    const position = { scrollTop: 320 };
    const view = render(doc(position));
    const node = view.getByTestId('thread-file-preview');
    expect(node.scrollTop).toBe(320);
    node.scrollTop = 515;
    fireEvent.scroll(node);
    expect(position.scrollTop).toBe(515);
  });

  it('tracks the actual inner Markdown scroll container', async () => {
    const position = { scrollTop: 320 };
    const view = render(<FilePreviewScrollPositionContext.Provider value={position}>
      <ThreadFilePreviewView path="notes.md" content="# Notes" error={null} storage />
    </FilePreviewScrollPositionContext.Provider>);
    await view.findByRole('heading', { name: 'Notes' });
    const preview = view.container.querySelector('.md-document-preview')!;
    expect(preview.scrollTop).toBe(320);
    preview.scrollTop = 515; fireEvent.scroll(preview);
    expect(position.scrollTop).toBe(515);
    view.unmount();
    preview.scrollTop = 0; fireEvent.scroll(preview);
    expect(position.scrollTop).toBe(515);
  });

  it('stops tracking when the document unmounts or its tab changes', () => {
    const first = { scrollTop: 10 };
    const second = { scrollTop: 20 };
    const view = render(doc(first));
    const node = view.getByTestId('thread-file-preview');
    view.rerender(doc(second));
    expect(node.scrollTop).toBe(20);
    node.scrollTop = 99;
    fireEvent.scroll(node);
    expect(first.scrollTop).toBe(10);
    expect(second.scrollTop).toBe(99);
    view.unmount();
    node.scrollTop = 0;
    fireEvent.scroll(node);
    expect(second.scrollTop).toBe(99);
  });

  it('restores only once the document is ready', () => {
    const position = { scrollTop: 240 };
    const view = render(doc(position, null));
    expect(view.queryByTestId('thread-file-preview')).toBeNull();
    expect(position.scrollTop).toBe(240);
    view.rerender(doc(position));
    expect(view.getByTestId('thread-file-preview').scrollTop).toBe(240);
  });

  it('leaves a targeted line list and a standalone preview alone', () => {
    const position = { scrollTop: 77 };
    const lines = render(
      <FilePreviewScrollPositionContext.Provider value={position}>
        <ThreadFilePreviewView path="a.ts" content={'one\ntwo'} error={null} lineNumber={2} />
      </FilePreviewScrollPositionContext.Provider>
    );
    const list = lines.getByTestId('thread-file-preview');
    list.scrollTop = 5;
    fireEvent.scroll(list);
    expect(position.scrollTop).toBe(77);
    lines.unmount();

    const standalone = render(doc(null));
    const node = standalone.getByTestId('thread-file-preview');
    node.scrollTop = 33;
    fireEvent.scroll(node);
    expect(node.scrollTop).toBe(33);
  });

function extractCssRuleBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`));
  if (!match) throw new Error(`Expected CSS rule block for ${selector} in production stylesheet`);
  return match[0];
}

  it('allows thread markdown previews to expand past 42rem/900px while preserving table scroll containment', async () => {
    const globalCss = readFileSync(resolve(__dirname, '../../../styles/global.css'), 'utf8');
    const markdownDocCss = readFileSync(resolve(__dirname, '../../markdown/markdown-document.css'), 'utf8');
    const style = document.createElement('style');
    style.textContent = [
      extractCssRuleBlock(globalCss, '.explorer-md-preview .inbox-md'),
      extractCssRuleBlock(globalCss, '.inbox-md-table-wrap'),
      extractCssRuleBlock(globalCss, '.thread-file-preview .inbox-md'),
      extractCssRuleBlock(markdownDocCss, '.md-document .library-md-editor-surface'),
      extractCssRuleBlock(markdownDocCss, '.thread-file-preview .md-document .library-md-editor-surface')
    ].join('\n');
    document.head.appendChild(style);
    try {
      const markdown = [
        '# Wide Report',
        '',
        '| Col 1 | Col 2 | Col 3 | Col 4 |',
        '| --- | --- | --- | --- |',
        '| alpha | beta | gamma | delta |',
        '',
        '```mermaid',
        'graph TD',
        '  A --> B',
        '```'
      ].join('\n');
      const view = render(<ThreadFilePreviewView path="report.md" content={markdown} error={null} storage />);
      await view.findByRole('heading', { name: 'Wide Report' });
      const md = view.container.querySelector('.thread-file-preview .inbox-md')!;
      const tableWrap = view.container.querySelector('.inbox-md-table-wrap')!;
      expect(getComputedStyle(md).maxWidth).toBe('none');
      expect(getComputedStyle(tableWrap).overflowX).toBe('auto');
      expect(tableWrap.querySelector('table')).toBeTruthy();
      // Mermaid diagrams remain as a loading placeholder in jsdom (no canvas/worker support).
      // Verify the placeholder element is present — it carries class inbox-mermaid-loading
      // before the renderer finalises and inbox-mermaid once complete. Either satisfies the
      // requirement that the diagram node is not silently dropped.
      expect(view.container.querySelector('[data-mermaid]')).toBeTruthy();
    } finally {
      style.remove();
    }
  });
});
