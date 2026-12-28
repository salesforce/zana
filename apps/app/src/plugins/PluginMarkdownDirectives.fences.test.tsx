/** @vitest-environment happy-dom */
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import app from '../../../../plugins/inline-vis/app.js';
import { consumePendingOpenFile, resetThreadOpenFileBuffer } from '../components/thread/secondary-panel/useThreadOpenFileSignal.js';
import { PluginMarkdownDirectives } from './PluginMarkdownDirectives.js';
import { resolveFileOpener } from './plugin-slot-resolvers.js';
import { clearPluginSlots, interpretPluginApp, listFileOpeners } from './plugin-slots.js';
import { messageFences } from './message-fences.js';

vi.mock('../lib/product-client.js', () => ({ product: { threads: { onOpen: () => () => undefined } } }));
const fetchFile = vi.fn();
let id = 0;
beforeEach(() => {
  id++;
  vi.stubGlobal('__ZCC_HOST_REACT__', React);
  vi.stubGlobal('fetch', fetchFile.mockReset());
  interpretPluginApp('inline-vis', app);
});
afterEach(() => {
  cleanup();
  clearPluginSlots('inline-vis');
  resetThreadOpenFileBuffer();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const message = (text: string, streaming = false) =>
  <PluginMarkdownDirectives text={text} streaming={streaming} threadId="t" messageId={String(id)} />;
function receivePage(frame: HTMLIFrameElement) {
  // happy-dom disables network iframe navigation. Model the isolated window.
  vi.spyOn(frame, 'contentWindow', 'get').mockReturnValue({ postMessage: vi.fn() } as unknown as Window);
  const port = { postMessage: vi.fn(), close: vi.fn() };
  const ready = (token: string) => {
    const event = new MessageEvent('message', { source: frame.contentWindow, data: { type: 'preview-document-ready', token } });
    Object.defineProperty(event, 'ports', { value: [port] });
    fireEvent(window, event);
  };
  ready('wrong');
  expect(port.postMessage).not.toHaveBeenCalled();
  ready(frame.src.split('#')[1]);
  ready(frame.src.split('#')[1]);
  expect(port.close).toHaveBeenCalledTimes(1);
  return port.postMessage.mock.calls[0][0];
}
const response = (content: string) => ({ ok: true, json: async () => ({ content, encoding: 'utf8' }) });

it('waits for a matching close and keeps the interactive frame when toggling source', async () => {
  const start = 'Before\n\n````inline-vis\n<p>Sample</p>\n```\n::vis{file="secret.md"}';
  const view = render(message(start, true));
  expect(screen.getByRole('status').textContent).toContain('Writing');
  expect(document.querySelector('iframe')).toBeNull();
  view.rerender(message(start + '\n````\nAfter'));
  const frame = screen.getByTitle('Inline HTML') as HTMLIFrameElement;
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
  expect(receivePage(frame)).toContain('<p>Sample</p>');
  expect(fetchFile).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Show code'));
  expect(document.querySelector('pre')?.textContent).toContain('secret.md');
  fireEvent.click(screen.getByText('Hide code'));
  expect(document.querySelector('iframe')).toBe(frame);
  const resize = (source: Window | null) => fireEvent(window, new MessageEvent('message', {
    source, data: { jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 503 } }
  }));
  resize(null);
  expect(frame.style.height).toBe('224px');
  resize(frame.contentWindow);
  expect(frame.style.height).toBe('503px');
  const post = vi.spyOn(frame.contentWindow!, 'postMessage');
  document.documentElement.dataset.theme = 'light';
  await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ theme: 'light' }) }), '*'));
  delete document.documentElement.dataset.theme;
  expect(document.querySelector('iframe')).toBe(frame);
});

it.each(['```inline-vis\nunfinished', '~~~inline-vis\n\n~~~', '```html\n::vis{file="a.md"}\n```',
  '````md\n```inline-vis\nexample\n```\n````'])('keeps incomplete and example fences inert (%s)', text => {
  render(message(text));
  expect(document.querySelector('iframe')).toBeNull();
  expect(fetchFile).not.toHaveBeenCalled();
});

it('recognizes CRLF and multiple registered languages only', () => {
  const result = messageFences('~~~one\r\nfirst\r\n~~~\r\n```two\nsecond\n```', new Set(['one','two']), false);
  expect(result.directives.map(d => d.fence?.body)).toEqual(['first','second']);
});

it('loads a storage file with relative assets, enforces a cap, opens it and handles removal', async () => {
  fetchFile.mockResolvedValueOnce(response('<img src="logo.png"><img src="../.env">'))
    .mockResolvedValueOnce({ ok: true, json: async () => ({ content: 'YQ==', encoding: 'base64', contentType: 'image/png' }) })
    .mockResolvedValueOnce({ ok: false, status: 404 });
  render(message('::inline-vis{source="thread-storage" file="demo/page.html" height="180"}'));
  const frame = await screen.findByTitle('demo/page.html') as HTMLIFrameElement;
  expect(receivePage(frame)).toContain('data:image/png;base64,YQ==');
  expect(frame.style.height).toBe('180px');
  expect(fetchFile).toHaveBeenCalledTimes(2);
  expect(fetchFile.mock.calls[1][0]).toContain('thread-storage/content?path=demo%2Flogo.png');
  fireEvent.click(screen.getByText('Open'));
  expect(consumePendingOpenFile('t')).toEqual({ source: 'thread-storage', path: 'demo/page.html', lineNumber: null, openerKey: 'inline-vis/page' });
  fireEvent.click(screen.getByText('Refresh'));
  expect((await screen.findByRole('alert')).textContent).toContain('File not found');
  expect(document.querySelector('iframe')).toBeNull();
});

it('supports legacy Markdown, copy, expansion and workspace opening', async () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(800);
  const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  fetchFile.mockResolvedValue(response('## Results\n\n**Done**'));
  render(message('::vis{file="demo.md"}'));
  expect(await screen.findByText('Done')).toBeTruthy();
  fireEvent.click(screen.getByText('Show more'));
  fireEvent.click(screen.getByText('Show less'));
  fireEvent.click(screen.getByText('Copy'));
  expect(await screen.findByText('Copied')).toBeTruthy();
  expect(writeText).toHaveBeenCalledWith('## Results\n\n**Done**');
  fireEvent.click(screen.getByText('Open'));
  expect(consumePendingOpenFile('t')?.source).toBe('workspace');
});

it.each(['file="../bad.html"', 'file="ok.html" height="2001"', 'source="bad" file="ok.html"', 'file="ok.html" bad="x"'])('rejects %s before reading', attrs => {
  render(message('::vis{' + attrs + '}'));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(fetchFile).not.toHaveBeenCalled();
});

it('uses the themed opener only when selected and retains raw source', async () => {
  const openers = listFileOpeners();
  expect(resolveFileOpener('demo.htm', openers)).toBeNull();
  const registration = resolveFileOpener('demo.htm', openers, 'inline-vis/page')!;
  const Viewer = registration.component;
  const source = { kind: 'workspace' as const, threadId: 't', projectId: null, environmentId: null };
  const Original = () => <div>Original</div>;
  fetchFile.mockResolvedValueOnce(response('<p>Chart</p>'));
  const view = render(<Viewer pluginId={registration.pluginId} source={source} path="demo.htm" experimental_Original={Original} />);
  const frame = await screen.findByTitle('demo.htm') as HTMLIFrameElement;
  expect(frame.style.height).toBe('100%');
  expect(receivePage(frame)).toContain('<p>Chart</p>');
  fireEvent.click(screen.getByText('Show code'));
  expect(document.querySelector('pre')?.textContent).toBe('<p>Chart</p>');
  view.rerender(<Viewer pluginId={registration.pluginId} source={{ ...source, threadId: null }} path="demo.htm" experimental_Original={Original} />);
  expect(screen.getByText('Original')).toBeTruthy();
});

it('keeps the last good file during a transient refresh error and evicts it on access denial', async () => {
  fetchFile.mockResolvedValueOnce(response('Stored text')).mockResolvedValueOnce({ ok: false, status: 503 })
    .mockResolvedValueOnce({ ok: false, status: 403 });
  render(message('::vis{file="saved.md"}'));
  await screen.findByText('Stored text');
  fireEvent.click(screen.getByText('Refresh'));
  await screen.findByText(/HTTP 503/);
  expect(screen.getByText('Stored text')).toBeTruthy();
  fireEvent.click(screen.getByText('Refresh'));
  await screen.findByText(/HTTP 403/);
  expect(screen.queryByText('Stored text')).toBeNull();
});

it.each([
  [{ content: 'partial', truncated: true }, 'Incomplete file'],
  [{ content: 'Zm9v', encoding: 'base64' }, 'Expected UTF-8 text'],
  [{ content: '  ' }, 'File is empty'],
  [{ content: 'é'.repeat(3 * 1024 * 1024) }, 'File is larger than 5 MiB'],
] as const)('rejects unusable preview input %#', async (body, reason) => {
  fetchFile.mockResolvedValueOnce({ ok: true, json: async () => body });
  render(message('::vis{file="invalid.html"}'));
  expect((await screen.findByRole('alert')).textContent).toContain(reason);
  expect(document.querySelector('iframe')).toBeNull();
});

it('shares one theme across frames and keeps watching when a sibling closes', async () => {
  const root = document.documentElement;
  root.style.setProperty('--bg-panel', '#123456');
  try {
    const fence = '```inline-vis\n<p>Report</p>\n```';
    const view = render(message(fence + '\n\n' + fence));
    const frames = screen.getAllByTitle('Inline HTML') as HTMLIFrameElement[];
    expect(frames).toHaveLength(2);
    expect(receivePage(frames[0]!)).toContain('#123456');
    view.rerender(message(fence));
    expect(screen.getByTitle('Inline HTML')).toBe(frames[0]);
    const post = vi.spyOn(frames[0]!.contentWindow!, 'postMessage');
    root.style.setProperty('--bg-panel', '#abcdef');
    await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({
      params: expect.objectContaining({ styles: { variables: expect.objectContaining({ '--background': '#abcdef' }) } })
    }), '*'));
    post.mockClear();
    const styles = vi.spyOn(window, 'getComputedStyle');
    root.classList.add('unrelated-layout-change');
    await waitFor(() => expect(styles).toHaveBeenCalledWith(root));
    expect(post).not.toHaveBeenCalled();
  } finally {
    root.classList.remove('unrelated-layout-change');
    root.style.removeProperty('--bg-panel');
  }
});
