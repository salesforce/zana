import { ThreadAssetAction } from './ThreadAssetAction.js';
import { PopoverPicklist } from '../../ui/PopoverPicklist.js';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Code2, Copy, Eye, FileText } from 'lucide-react';
import { product } from '../../../lib/product-client.js';
import { useBasicUi } from '../../../lib/basic-ui.js';
import { useThreadPanelOwnerId } from '../../../plugins/thread-panel-owner.js';
import { htmlPreviewRetention } from './htmlPreviewRetention.js';
import { DocContent } from '../../MarkdownContent.js';
import { MarkdownFilePreview } from '../../markdown/MarkdownFilePreview.js';
import { DocumentPdfButton } from '../../DocumentPdfButton.js';
import { PluginSlotBoundary } from '../../../plugins/PluginSlotBoundary.js';
import { listFileOpeners, subscribePluginSlots } from '../../../plugins/plugin-slots.js';
import {
  fileExtensionOf,
  fileOpenerKey,
  matchingFileOpeners,
  resolveFileOpener,
  writeFileOpenerPin
} from '../../../plugins/plugin-slot-resolvers.js';
import type { PluginFileOpenerRegistration } from '@zana-ai/zcc-plugin-sdk';
import type { ThreadTimelinePendingTodos } from '@zana-ai/zcc-domain/thread-runtime';
import { videoContentType } from '@zana-ai/zcc-domain';
import { ThreadVideoPreview, videoPreviewUrl } from './ThreadVideoPreview.js';
import { useRetainedFilePreviewScroll } from './filePreviewScrollPositionContext.js';
import {
  copyText,
  loadFilePreview,
  previewKind,
  previewPathParts
} from './threadSecondaryPanelLogic.js';
import { StencilLines } from '../../ui/Skeleton.js';
import { PlanStatusBadge, ThreadPlanPanel, type DurablePlanPanelView } from './ThreadPlanPanel.js';
import {
  type ThreadPlanDocument,
  planDocumentBadge
} from './thread-plan-document.js';
import './file-preview-error.css';
import { binaryPreviewKind, FilePreviewFallback, FilePreviewRevealButton, useFilePreviewReveal, type FilePreviewRevealState } from './FilePreviewReveal.js';

const HostPreviewContext = createContext<ReactNode>(null);

// File openers render this as a component. Keep its type stable across thread
// updates so React preserves the document DOM and its scroll position.
function OriginalFilePreview() {
  return useContext(HostPreviewContext);
}

export function ThreadFilePreviewView({
  path,
  content,
  error,
  threadId,
  projectId,
  storage = false,
  lineNumber = null,
  onRetry,
  reveal,
  revision = 0
}: {
  path: string;
  content: string | null;
  error: string | null;
  threadId?: string;
  projectId?: string | null;
  storage?: boolean;
  lineNumber?: number | null;
  onRetry?: () => void;
  reveal?: FilePreviewRevealState;
  revision?: number;
}) {
  const retainScroll = useRetainedFilePreviewScroll();
  if (error && content === null) {
    const tooLarge = /exceeds the read cap|too.large/i.test(error);
    if (tooLarge && !isHtmlPreviewPath(path)) return <FilePreviewFallback path={path} threadId={threadId} projectId={projectId} storage={storage} tooLarge reveal={reveal} />;
    return (
      <div className="thread-file-preview-error" role="status">
        <FileText size={28} strokeWidth={1.5} aria-hidden />
        <h3>{tooLarge ? 'Source is too large to display' : 'Could not open this file'}</h3>
        <p>{tooLarge
          ? isHtmlPreviewPath(path)
            ? 'Switch to Preview to view the page.'
            : 'Try opening a smaller file or a shorter excerpt.'
          : error}</p>
        {onRetry ? <button type="button" onClick={onRetry}>Try again</button> : null}
      </div>
    );
  }
  if (binaryPreviewKind(path)) return <FilePreviewFallback path={path} threadId={threadId} projectId={projectId} storage={storage} reveal={reveal} />;
  if (content === null) {
    return (
      <StencilLines
        label="Loading file"
        widths={['75%', '100%', '83%', '67%']}
        className="zcc-stencil-padded"
      />
    );
  }
  if (previewKind(path, content) === 'image') {
    return <img className="thread-file-preview-image" src={content} alt={path} />;
  }
  if (lineNumber != null && lineNumber > 0) {
    return (
      <FilePreviewLineList content={content} lineNumber={lineNumber} />
    );
  }
  return (
    <div ref={retainScroll} className="thread-file-preview" data-testid="thread-file-preview">
      {error ? <p role="status" className="thread-detail-empty">Refresh failed: {error}</p> : null}
      {/\.(md|markdown)$/i.test(path) ? <MarkdownFilePreview key={JSON.stringify([path, threadId, projectId, storage])} path={path} content={content} threadId={threadId} projectId={projectId} storage={storage} revision={revision} previewRef={retainScroll} /> : <DocContent
        path={path}
        content={content}
        exportable
        threadId={threadId}
        projectId={projectId}
        storage={storage}
      />}
    </div>
  );
}

export function FilePreviewLineList({
  content,
  lineNumber
}: {
  content: string;
  lineNumber: number;
}) {
  const rootRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const node = rootRef.current?.querySelector(`[data-preview-line="${lineNumber}"]`);
    if (node instanceof HTMLElement) {
      node.scrollIntoView({ block: 'center' });
    }
  }, [content, lineNumber]);
  const lines = content.split('\n');
  return (
    <pre
      ref={rootRef}
      className="thread-file-preview thread-file-preview-lines"
      data-testid="thread-file-preview"
      data-focus-line={lineNumber}
    >
      {lines.map((line, index) => {
        const n = index + 1;
        return (
          <div
            key={n}
            data-preview-line={n}
            data-testid={n === lineNumber ? 'thread-file-preview-focus-line' : undefined}
            className={n === lineNumber ? 'thread-file-preview-line is-highlighted' : 'thread-file-preview-line'}
          >
            <span className="thread-file-preview-line-no">{n}</span>
            <span>{line.length > 0 ? line : ' '}</span>
          </div>
        );
      })}
    </pre>
  );
}

export type HtmlPreviewMode = 'code' | 'preview';

export function isHtmlPreviewPath(path: string): boolean {
  return /\.html?$/i.test(path);
}

export function htmlPreviewUrl(
  path: string,
  threadId?: string,
  storage = false,
  projectId?: string | null,
  revision = 0
): string {
  const params = new URLSearchParams({ path, source: storage ? 'thread-storage' : 'workspace' });
  if (threadId) params.set('threadId', threadId);
  if (projectId) params.set('projectId', projectId);
  if (revision) params.set('rev', String(revision));
  return `/api/v1/file-preview/html?${params}`;
}

export function ThreadHtmlPreviewFrame({ path, src, ownerId, tabId }: {
  path: string;
  src: string;
  ownerId?: string | null;
  tabId?: string | null;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    return htmlPreviewRetention(anchor.ownerDocument).mount(anchor, { path, src, ownerId, tabId });
  }, [path, src, ownerId, tabId]);
  // A srcdoc frame inherits the app CSP, which blocks inline and CDN scripts.
  // The server sends the file with its own sandboxing CSP, so scripts run in an
  // opaque origin with no same-origin access to the app or its IPC.
  return (
    <div ref={anchorRef} style={{ display: 'contents' }} />
  );
}

export function ThreadFilePreviewChrome({
  path,
  matches,
  selectedKey,
  onSelect,
  documentContent = null,
  statusBadge = null,
  htmlMode = null,
  onHtmlModeChange,
  reveal,
  basic = false,
  assetAction
}: {
  assetAction?: ReactNode;
  path: string;
  matches: readonly PluginFileOpenerRegistration[];
  selectedKey: string;
  onSelect: (key: string) => void;
  documentContent?: string | null;
  statusBadge?: ReturnType<typeof planDocumentBadge>;
  htmlMode?: HtmlPreviewMode | null;
  onHtmlModeChange?: (mode: HtmlPreviewMode) => void;
  reveal?: FilePreviewRevealState;
  basic?: boolean;
}) {
  const { name, dir } = previewPathParts(path);
  const [copied, setCopied] = useState(false);
  return (
    <header className="thread-file-preview-chrome" data-testid="thread-file-preview-chrome">
      <FileText size={14} strokeWidth={1.75} className="thread-file-preview-chrome-icon" aria-hidden />
      <span className="thread-file-preview-path" title={path}>
        {!basic && dir ? <span className="thread-file-preview-dir">{dir}/</span> : null}
        <span className="thread-file-preview-name">{name}</span>
      </span>
      {statusBadge ? <PlanStatusBadge badge={statusBadge} /> : null}
      <div className="thread-file-preview-chrome-actions">
        {assetAction}
        {!basic && htmlMode && onHtmlModeChange ? (
          <div className="thread-file-preview-mode" role="group" aria-label="HTML view">
            {(['code', 'preview'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                className={htmlMode === mode ? 'active' : undefined}
                aria-pressed={htmlMode === mode}
                data-testid={`thread-file-preview-mode-${mode}`}
                onClick={() => onHtmlModeChange(mode)}
              >
                {mode === 'code' ? <Code2 size={12} aria-hidden /> : <Eye size={12} aria-hidden />}
                {mode === 'code' ? 'Code' : 'Preview'}
              </button>
            ))}
          </div>
        ) : null}
        {/\.(md|mdx|markdown)$/i.test(path) && (
          <DocumentPdfButton path={path} title={name} content={documentContent} />
        )}
        {!basic ? <button
          type="button"
          className="thread-file-preview-copy"
          data-testid="thread-file-preview-copy"
          aria-label={copied ? 'Copied' : 'Copy path'}
          title={copied ? 'Copied' : 'Copy path'}
          onClick={() => {
            void copyText(path).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            });
          }}
        >
          <Copy size={12} />
        </button> : null}
        {reveal ? <FilePreviewRevealButton state={reveal} /> : null}
        {!basic && matches.length > 0 ? (
          <label className="thread-file-open-with">
            <span className="thread-file-open-with-label">Open with</span>
            <PopoverPicklist
              ariaLabel="Open with"
              triggerTestId="thread-file-open-with"
              value={selectedKey}
              onChange={next => onSelect(next)}
              options={[
                { value: 'host', label: 'Host preview' },
                ...matches.map(row => ({ value: fileOpenerKey(row), label: row.title }))
              ]}
            />
          </label>
        ) : null}
      </div>
    </header>
  );
}

export function ThreadFilePreviewTab({
  threadId,
  path,
  openerKey,
  projectId,
  storage = false,
  livePlan = null,
  planDocument = null,
  todos = null,
  lineNumber = null,
  previewRevision = 0,
  previewId
}: {
  threadId?: string;
  path: string;
  openerKey?: string | null;
  projectId?: string | null;
  storage?: boolean;
  livePlan?: DurablePlanPanelView | null;
  planDocument?: ThreadPlanDocument | null;
  todos?: ThreadTimelinePendingTodos | null;
  lineNumber?: number | null;
  previewRevision?: number;
  /** Stable panel tab identity; closing the tab releases its live HTML page. */
  previewId?: string;
}) {
  const basic = useBasicUi();
  const panelOwnerId = useThreadPanelOwnerId() ?? threadId;
  const openerScope = JSON.stringify([path, threadId, projectId, storage, openerKey]);
  const [selection, setSelection] = useState({ scope: openerScope, key: openerKey ?? null });
  // This component is reused across tabs. Only this file's local selection can
  // override its explicit opener or the saved preference for its extension.
  const override = selection.scope === openerScope ? selection.key : openerKey ?? null;
  const contentScope = JSON.stringify([path, threadId, projectId, storage]);
  const [retryRevision, setRetryRevision] = useState(0);
  const reveal = useFilePreviewReveal({ path, threadId, projectId: projectId ?? undefined,
    source: storage ? 'thread-storage' : 'workspace' }, previewRevision + retryRevision);
  const binary = binaryPreviewKind(path) !== null;
  const [loaded, setLoaded] = useState<{ scope: string; content: string | null; error: string | null }>({ scope: contentScope, content: null, error: null });
  const content = loaded.scope === contentScope ? loaded.content : null;
  const error = loaded.scope === contentScope ? loaded.error : null;
  const openers = useSyncExternalStore(subscribePluginSlots, listFileOpeners, listFileOpeners);
  const opener = resolveFileOpener(path, openers, override);
  const OpenerComponent = opener?.component;
  const matches = matchingFileOpeners(path, openers);
  const videoSrc = videoContentType(path) ? videoPreviewUrl(path, threadId, storage, projectId) : null;
  // A line jump means "show me the source", so it opens on Code.
  const [htmlChoice, setHtmlChoice] = useState<{ scope: string; mode: HtmlPreviewMode } | null>(null);
  const htmlMode: HtmlPreviewMode | null = isHtmlPreviewPath(path) && !opener && !livePlan
    ? (basic ? 'preview' : htmlChoice?.scope === contentScope ? htmlChoice.mode : lineNumber != null && lineNumber > 0 ? 'code' : 'preview')
    : null;

  const liveDocument = livePlan
    ? (planDocument ?? {
      markdown: livePlan.markdown,
      filePath: null,
      prompt: null,
      source: 'durable' as const
    })
    : null;
  const liveBadge = livePlan
    ? planDocumentBadge({
      status: livePlan.status,
      processing: livePlan.processing,
      progress: livePlan.progress,
      tasks: livePlan.tasks,
      markdown: liveDocument?.markdown ?? livePlan.markdown
    })
    : null;

  useEffect(() => {
    // Render HTML directly through the bounded HTML endpoint. Reading its source
    // first applies the smaller text cap and can prevent a valid page opening.
    if (livePlan || videoSrc || htmlMode === 'preview' || binary) return;
    setLoaded(previous => previous.scope === contentScope
      ? { ...previous, error: null }
      : { scope: contentScope, content: null, error: null });
    let cancelled = false;
    const hostReader = storage
      ? product.threads.storageContent
      : threadId
        ? (id: string, filePath: string) => product.threads.hostFileContent(id, filePath, projectId ?? undefined)
        : undefined;
    void loadFilePreview(
      product.fs.readFile,
      hostReader,
      threadId,
      path,
      {
        skipLocal: storage ? true : undefined,
        readDataUrl: typeof product.fs.readDataUrl === 'function'
          ? product.fs.readDataUrl
          : undefined
      }
    ).then((result) => {
      if (!cancelled) setLoaded(previous => ({ scope: contentScope,
        content: ('content' in result ? result.content : null) ?? (previous.scope === contentScope ? previous.content : null),
        error: 'error' in result ? result.error : null }));
    });
    return () => { cancelled = true; };
  }, [path, storage, threadId, projectId, livePlan, videoSrc, htmlMode, previewRevision, retryRevision, contentScope, binary]);

  const chrome = (
    <>
      <ThreadFilePreviewChrome
        basic={basic}
        assetAction={threadId && projectId && !livePlan ? <ThreadAssetAction key={contentScope} threadId={threadId} projectId={projectId} path={path} storage={storage}/> : null}
        path={path}
        matches={matches}
        selectedKey={opener ? fileOpenerKey(opener) : 'host'}
        statusBadge={liveBadge}
        documentContent={error ? null : liveDocument?.markdown ?? content}
        reveal={reveal}
        htmlMode={htmlMode}
        onHtmlModeChange={(mode) => setHtmlChoice({ scope: contentScope, mode })}
        onSelect={(next) => {
          setSelection({ scope: openerScope, key: next });
          const extension = fileExtensionOf(path);
          if (extension) writeFileOpenerPin(extension, next);
        }}
      />
      {reveal.error ? <p className="thread-file-preview-reveal-error" role="alert">{reveal.error}</p> : null}
    </>
  );
  if (livePlan && liveDocument) {
    return (
      <div className="thread-file-preview-host" data-testid="thread-live-plan-preview">
        {chrome}
        <ThreadPlanPanel
          document={liveDocument}
          durablePlan={livePlan}
          todos={todos}
          showStatusBadge={false}
        />
      </div>
    );
  }
  const hostPreview = videoSrc ? (
    <ThreadVideoPreview key={`${videoSrc}:${previewRevision}`} src={videoSrc} path={path} />
  ) : htmlMode === 'preview' ? (
    <ThreadHtmlPreviewFrame
      path={path}
      src={htmlPreviewUrl(path, threadId, storage, projectId, previewRevision)}
      ownerId={panelOwnerId}
      tabId={previewId}
    />
  ) : (
    <ThreadFilePreviewView
      path={path}
      content={content}
      error={error}
      threadId={threadId}
      projectId={projectId}
      storage={storage}
      lineNumber={lineNumber}
      onRetry={() => setRetryRevision(revision => revision + 1)}
      revision={previewRevision + retryRevision}
      reveal={reveal}
    />
  );
  const preview = !opener || !OpenerComponent ? (
    <div className="thread-file-preview-host">
      {chrome}
      {hostPreview}
    </div>
  ) : (
    <div className="thread-file-preview-host">
      {chrome}
      <PluginSlotBoundary pluginId={opener.pluginId} generation={opener.generation}>
        <HostPreviewContext.Provider value={hostPreview}>
          <OpenerComponent
            key={`${threadId ?? ''}:${storage}:${path}:${previewRevision}`}
            pluginId={opener.pluginId}
            path={path}
            source={{
              kind: storage ? 'thread-storage' : 'workspace',
              threadId: threadId ?? null,
              environmentId: null,
              projectId: projectId ?? null
            }}
            lineNumber={lineNumber}
            experimental_Original={OriginalFilePreview}
          />
        </HostPreviewContext.Provider>
      </PluginSlotBoundary>
    </div>
  );
  return preview;
}
