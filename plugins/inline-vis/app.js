import { parsePreviewHeight, parsePreviewSource, previewKindForFile, requirePreviewFile, renderSafeMarkdown, MAX_HTML_CHARS } from './src/preview.js';
import { frameDocument, frameHeight, frameResult, frameThemeMessage, readFrameContentHeight, readFrameLinkRequest } from './src/frame.js';
import { useFrameTheme } from './src/theme.js';
import { loadPreview } from './src/content.js';

const react = () => globalThis.__ZCC_HOST_REACT__;
const h = (...args) => react().createElement(...args);
const pages = new Map();
const expanded = new Map();
const heights = new Map();
function remember(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value);
}

function button(label, onClick, props) {
  return h('button', { type: 'button', className: 'plugin-directive-card-open', onClick, ...props }, label);
}
function error(message) {
  return h('div', { className: 'plugin-directive-card plugin-directive-card--error', role: 'alert' }, message);
}

function Page({ content, title, limit, identity, panel }) {
  const { useState, useRef, useEffect, useLayoutEffect } = react();
  const theme = useFrameTheme();
  const frame = useRef(null);
  const [reported, setReported] = useState();
  // Keep the document stable across theme changes to preserve interactive state.
  const token = react().useMemo(() => crypto.randomUUID(), [content]);
  const latestTheme = useRef(theme);
  latestTheme.current = theme;
  const updateTheme = () => frame.current?.contentWindow?.postMessage(frameThemeMessage(theme), '*');
  useEffect(updateTheme, [theme]);
  useLayoutEffect(() => {
    let sent = false;
    function receive(event) {
      const node = frame.current;
      if (!node?.contentWindow || event.source !== node.contentWindow) return;
      if (!sent && event.data?.type === 'preview-document-ready' && event.data.token === token && event.ports?.[0]) {
        sent = true;
        const port = event.ports[0];
        port.postMessage(frameDocument(content, { theme: latestTheme.current, baseHref: 'about:blank' }));
        port.close();
        return;
      }
      const size = readFrameContentHeight(event.data);
      if (size !== undefined) {
        remember(heights, identity, size, 200);
        setReported(size);
        return;
      }
      const link = readFrameLinkRequest(event.data);
      if (link && document.activeElement === node && navigator.userActivation?.isActive) {
        window.open(link.url, '_blank', 'noopener,noreferrer');
        node.contentWindow.postMessage(frameResult(link.id), '*');
      }
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [identity, token, content]);
  const height = frameHeight({ requested: limit, contentHeight: reported, remembered: heights.get(identity) });
  return h('iframe', { key: token, ref: frame, title, sandbox: 'allow-scripts allow-forms', src: '/api/v1/file-preview/inline-document#' + token,
    className: 'plugin-directive-vis-frame', onLoad: updateTheme, style: { height: panel ? '100%' : height, flex: panel ? '1 1 auto' : undefined, colorScheme: theme.appearance } });
}

function DocumentCard({ identity, content, limit, children }) {
  const { useState, useRef, useLayoutEffect } = react();
  const body = useRef(null);
  const [open, setOpen] = useState(() => expanded.has(identity));
  const [long, setLong] = useState(false);
  const height = limit ?? 256;
  useLayoutEffect(() => {
    const measure = () => setLong(body.current.scrollHeight > height + 64);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body.current);
    return () => observer.disconnect();
  }, [height, content]);
  const clipped = long && !open;
  return h('div', { style: { padding: 12 } },
    h('div', { style: clipped ? { maxHeight: height, overflow: 'hidden', maskImage: 'linear-gradient(black 75%, transparent)' } : {} },
      h('div', { ref: body }, children)),
    long && button(open ? 'Show less' : 'Show more', () => {
      if (open) expanded.delete(identity);
      else remember(expanded, identity, true, 200);
      setOpen(!open);
    }, { 'aria-expanded': open }));
}

function Preview({ config, props }) {
  const { identity, file, source, thread, limit, fence } = config;
  const { useEffect, useState } = react();
  const [result, setResult] = useState(() => pages.get(identity));
  const [code, setCode] = useState(false);
  const [copy, setCopy] = useState('Copy');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (fence) return;
    const controller = new AbortController();
    const { signal } = controller;
    loadPreview(thread, file, source, signal).then(({ content, raw }) => {
      if (signal.aborted) return;
      const previous = pages.get(identity);
      const next = { content, raw, version: (previous?.version ?? 0) + Number(previous?.content !== content) };
      remember(pages, identity, next, 8);
      setResult(next);
      setCopy('Copy');
    }).catch(reason => {
      if (signal.aborted) return;
      const cached = pages.get(identity);
      const temporary = !reason.status || reason.status >= 500;
      if (!temporary) pages.delete(identity);
      setResult({ ...(temporary ? cached : {}), error: reason.message });
    });
    return () => controller.abort();
  }, [identity, revision, !!fence]);
  if (fence?.status === 'streaming') return h('div', { role: 'status' }, 'Writing visualization…');
  const content = fence?.body ?? result?.content;
  const raw = fence?.body ?? result?.raw;
  const markdown = file && previewKindForFile(file) === 'markdown';
  const open = props.openPreviewFile
    ? () => props.openPreviewFile(file, source, markdown ? undefined : 'page')
    : source === 'workspace' && props.openWorkspaceFile ? () => props.openWorkspaceFile(file) : null;
  const title = file || 'Inline HTML';
  if (props.panel && content && !code && !result?.error) {
    return h('div', { style: { display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' } },
      h('div', { className: 'plugin-directive-vis-chrome' },
        button('Show code', () => setCode(true)), button('Refresh', () => refresh(n => n + 1))),
      h(Page, { identity, content, title, limit, panel: true }));
  }
  return h('div', { className: 'plugin-directive-vis' },
    h('div', { className: 'plugin-directive-vis-chrome' },
      h('span', { className: 'plugin-directive-card-title' }, title),
      content && !markdown && button(code ? 'Hide code' : 'Show code', () => setCode(!code), { 'aria-expanded': code }),
      content && button(copy, async () => {
        try { await navigator.clipboard.writeText(raw); setCopy('Copied'); }
        catch { setCopy('Copy failed'); }
      }),
      file && button('Refresh', () => refresh(n => n + 1)),
      file && open && button('Open', open, { 'aria-label': 'Open ' + file + ' in side panel' })),
    result?.error && error('Could not load ' + file + ': ' + result.error),
    !content && !result?.error && h('div', { role: 'status', className: 'plugin-directive-vis-frame--loading', style: { height: limit ?? 224 } }, 'Loading…'),
    content && !(props.panel && code) && (markdown
      ? h(DocumentCard, { identity, content, limit }, props.renderMarkdown?.(content, file, source === 'thread-storage') ?? renderSafeMarkdown(react(), content))
      : h(Page, { key: result?.version ?? 0, identity, content, title, limit })),
    code && content && h('pre', { style: { maxHeight: 420, overflow: 'auto' } }, h('code', null, raw)));
}

function InlineVisDirective(props) {
  const { fence, attributes = {}, message } = props;
  const file = requirePreviewFile(attributes.file);
  const source = parsePreviewSource(attributes.source);
  const limit = attributes.height === undefined ? null : parsePreviewHeight(attributes.height);
  const thread = message?.threadId;
  if (!fence && (!file || !source || !thread || Object.keys(attributes).some(key => !['source','file','height'].includes(key)))) {
    return error('Choose a relative HTML or Markdown file in this workspace or thread storage.');
  }
  if (limit === null && attributes.height !== undefined) return error('Height must be a whole number from 80 to 2000.');
  if (fence?.status === 'closed' && new TextEncoder().encode(fence.body).length > MAX_HTML_CHARS) return error('HTML exceeds 5 MiB.');
  const identity = JSON.stringify([thread, message?.id, source, file, fence?.offset]);
  return h(Preview, { key: identity, config: { identity, file, source, thread, limit, fence }, props });
}

export default {
  __zccPluginApp: true,
  setup(app) {
    app.slots.fileOpener({
      id: 'page', title: 'Interactive preview', extensions: ['html', 'htm'],
      component({ path, source, experimental_Original }) {
        if (!source.threadId || !requirePreviewFile(path) || !parsePreviewSource(source.kind)) return h(experimental_Original);
        return h(InlineVisDirective, { panel: true, attributes: { file: path, source: source.kind },
          message: { id: 'panel', threadId: source.threadId } });
      }
    });
    app.slots.messageDirective({ id: 'vis', component: InlineVisDirective });
    app.slots.messageDirective({ id: 'inline-vis', codeFence: true, component: InlineVisDirective });
  }
};
