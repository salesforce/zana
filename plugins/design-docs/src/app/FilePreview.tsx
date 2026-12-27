import { CommentMarkers } from './CommentMarkers.js';
import type { Marker } from '../shared/frame-protocol.js';
import { PassageActions, type AskPassage } from './PassageActions.js';
import { useContext, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject } from 'react';
import { copyContextSelection, MAX_CONTEXT_REFERENCE_TEXT, useZccNavigate } from '@zana-ai/zcc-plugin-sdk/app';
import { passageContext } from '../shared/passage-context.js';
import { Markdown } from '@zana-ai/zcc-plugin-sdk/app';
import { ExternalLink } from 'lucide-react';
import type { DesignDocFileMeta } from '../shared/contract.js';
import { isCrossDocScheme, isRenderableMarkdownPath, parseCrossDocLink, shieldCrossDocLinks, unshieldCrossDocHref, type FileKind } from '../shared/paths.js';
import { toast, useApi, type DocKind } from './api.js';
import { codeFence, fenced, fileDataUrl, formatSubPath, inlineImages, referencedImages, resolveDocLink } from './content.js';
import { COMMENT_HIGHLIGHT, FOCUS_HIGHLIGHT, findQuoteRanges, markerPositions, paintRanges } from './highlight.js';
import { useOpenInBrowser } from './hooks.js';
import { DomFindBar } from '../../../../apps/app/src/components/DomFindBar.js';
import { useDomFind } from '../../../../apps/app/src/lib/use-dom-find.js';
import { PageFrame, PageToolbarTarget } from './PageFrame.js';
import { portal } from './portal.js';
import { IconButton } from './ui.js';
import { findHeading, onAnchorRequest, requestAnchor, takeAnchor } from './anchors.js';

export interface PreviewFile {
  path: string;
  kind: FileKind;
  content: string;
  encoding: 'utf8' | 'base64';
}

export interface PreviewHandle {
  /** Scroll to and flash a quoted passage; false when it is not on screen. */
  focusQuote(quote: string): boolean;
  /** Open the find bar over the rendered doc (Ctrl+F from elsewhere in the panel). */
  openFind(): void;
}

/** The nav panel's route segment; mirrors NAV_PATH in slots.tsx (which imports this module's tree). */
const DOCS_PANEL = 'design-docs';
const CROSS_DOC_ERRORS = {
  'missing-doc': 'That design doc does not exist (or was removed)',
  'missing-file': 'That file does not exist in the linked design doc',
  forbidden: 'That doc came from a paired computer and is not mapped to a project yet. Map it to a project (doc menu, Map to a Project) and the link will open'
} as const;

const MAX_INLINE_IMAGES = 24;
const ASSET_CACHE_LIMIT = 64;
const assetCache = new Map<string, string>();

function rememberAsset(key: string, url: string) {
  assetCache.delete(key);
  assetCache.set(key, url);
  while (assetCache.size > ASSET_CACHE_LIMIT) assetCache.delete(assetCache.keys().next().value!);
}

/** Data URLs for the doc images a markdown/HTML file references, keyed by path. */
export function useImageAssets(docId: string, files: readonly DesignDocFileMeta[], paths: readonly string[], kind?: DocKind): ReadonlyMap<string, string> {
  const api = useApi();
  const wanted = useMemo(() => {
    const byPath = new Map(files.map((file) => [file.path, file]));
    return paths
      .map((path) => byPath.get(path))
      .filter((file): file is DesignDocFileMeta => !!file && (file.kind === 'image' || file.kind === 'svg'))
      .slice(0, MAX_INLINE_IMAGES);
  }, [files, paths]);
  const signature = wanted.map((file) => `${file.path}@${file.revision}`).join('|');
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;
  const [assets, setAssets] = useState<ReadonlyMap<string, string>>(new Map());

  // `signature` captures everything about `wanted` that changes the result.
  useEffect(() => {
    const wanted = wantedRef.current;
    let cancelled = false;
    const next = new Map<string, string>();
    const missing: DesignDocFileMeta[] = [];
    for (const file of wanted) {
      const cached = assetCache.get(`${docId}\u0000${file.path}\u0000${file.revision}`);
      if (cached) next.set(file.path, cached);
      else missing.push(file);
    }
    setAssets(next);
    if (!missing.length) return;
    void Promise.all(
      missing.map(async (meta) => {
        try {
          const file = await api.readFile(docId, meta.path, kind);
          const url = fileDataUrl(file);
          if (url) {
            rememberAsset(`${docId}\u0000${file.path}\u0000${file.revision}`, url);
            next.set(file.path, url);
          }
        } catch {
          // A missing image renders as its alt text, like a broken link would.
        }
      })
    ).then(() => {
      if (!cancelled) setAssets(new Map(next));
    });
    return () => {
      cancelled = true;
    };
  }, [api, docId, signature]);
  return assets;
}

interface SelectionChip {
  text: string;
  top: number;
  left: number;
}

export function FilePreview({
  docId,
  file,
  files,
  quotes = [],
  onOpenPath,
  onQuote,
  onAskAbout,
  onMarker,
  onAddToThread,
  handleRef,
  draft = false,
  kind
}: {
  docId: string;
  file: PreviewFile;
  files: readonly DesignDocFileMeta[];
  /** Open comment quotes to highlight in this file. */
  quotes?: readonly string[];
  onOpenPath?(path: string): void;
  onQuote?(text: string): void;
  onAskAbout?: AskPassage;
  onMarker?(quote: string): void;
  onAddToThread?(text: string): void;
  handleRef?: MutableRefObject<PreviewHandle | null>;
  /** `file.content` is not the saved file (an editor draft, an old revision). */
  draft?: boolean;
  kind?: DocKind;
}) {
  const api = useApi();
  const navigate = useZccNavigate();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  // Ctrl+F in the rendered text. An html page is a sandboxed frame with its own find (PageFrame).
  const find = useDomFind(contentRef, scrollRef, `${file.path}
${file.content}`);
  const ownFind = file.kind !== 'html';
  const openFindBar = find.openBar;
  const openInBrowser = useOpenInBrowser(docId, file.path);
  const toolbar = useContext(PageToolbarTarget);
  const openButton = <IconButton icon={ExternalLink} label="Open in browser" onClick={() => void openInBrowser()} />;
  // The standalone view serves saved docs only: not a draft or old revision, not a template.
  const canOpenInBrowser = file.kind === 'markdown' && isRenderableMarkdownPath(file.path) && !draft && kind !== 'template';
  const owner = useRef({});
  const [markers, setMarkers] = useState<Marker[]>([]);
  const [chip, setChip] = useState<SelectionChip | null>(null);
  // HTML pages are bundled by the server, images included.
  const imagePaths = useMemo(
    () => (file.kind === 'markdown' ? referencedImages(file.path, file.content) : []),
    [file.path, file.content, file.kind]
  );
  const assets = useImageAssets(docId, files, imagePaths, kind);
  const known = useMemo(() => new Set(files.map((entry) => entry.path)), [files]);

  const markdown = useMemo(() => {
    if (file.kind === 'markdown') return shieldCrossDocLinks(inlineImages(file.path, file.content, assets));
    if (file.kind === 'mermaid') return fenced(file.content, 'mermaid');
    if (file.kind === 'code') return codeFence(file.path, file.content);
    return null;
  }, [file.kind, file.path, file.content, assets]);

  // Paint open-comment quotes after the host renderer (and mermaid) settle.
  const quoteKey = quotes.join('\u0000');
  useEffect(() => {
    const root = contentRef.current;
    const self = owner.current;
    const quotes = quoteKey ? quoteKey.split('\u0000') : [];
    if (!root || !quotes.length) {
      paintRanges(COMMENT_HIGHLIGHT, self, []);
      return;
    }
    const paint = () => {
      const ranges = findQuoteRanges(root, quotes);
      paintRanges(COMMENT_HIGHLIGHT, self, [...ranges.values()]);
      const scroller = scrollRef.current;
      if (scroller) setMarkers(markerPositions(quotes, ranges, scroller.scrollTop - scroller.getBoundingClientRect().top, scroller.scrollHeight));
    };
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(paint) : null;
    resize?.observe(root);
    const timer = setTimeout(paint, 60);
    const observer = typeof MutationObserver === 'function' ? new MutationObserver(() => paint()) : null;
    observer?.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      clearTimeout(timer);
      observer?.disconnect();
      resize?.disconnect();
      paintRanges(COMMENT_HIGHLIGHT, self, []);
      paintRanges(FOCUS_HIGHLIGHT, self, []);
    };
  }, [quoteKey, markdown, file.kind, file.content]);

  // Scroll to the heading a link named (`file.md#section`), once the host renderer has produced it.
  useEffect(() => {
    if (file.kind !== 'markdown') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const go = () => {
      const anchor = takeAnchor(docId, file.path);
      if (!anchor) return;
      let tries = 0;
      const attempt = () => {
        if (cancelled) return;
        const heading = contentRef.current ? findHeading(contentRef.current, anchor) : null;
        if (heading) heading.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
        else if ((tries += 1) < 10) timer = setTimeout(attempt, 80);
      };
      attempt();
    };
    go();
    const off = onAnchorRequest(go);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      off();
    };
  }, [docId, file.path, file.kind, markdown]);

  // For HTML pages the page frame sets the handle; this effect runs after the frame's.
  const ownsHandle = file.kind !== 'html';
  useEffect(() => {
    if (!handleRef || !ownsHandle) return;
    handleRef.current = {
      openFind: openFindBar,
      focusQuote(quote) {
        const root = contentRef.current;
        const range = root ? findQuoteRanges(root, [quote]).get(quote) : undefined;
        if (!range) return false;
        const target = range.startContainer.parentElement;
        target?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        paintRanges(FOCUS_HIGHLIGHT, owner.current, [range]);
        setTimeout(() => paintRanges(FOCUS_HIGHLIGHT, owner.current, []), 1800);
        return true;
      }
    };
    return () => {
      handleRef.current = null;
    };
  }, [handleRef, ownsHandle, openFindBar]);

  const onClickCapture = (event: ReactMouseEvent) => {
    const anchor = (event.target as Element | null)?.closest?.('a');
    if (!anchor) return;
    const href = unshieldCrossDocHref(anchor.getAttribute('href') ?? '');
    if (href.startsWith('#')) {
      event.preventDefault();
      event.stopPropagation();
      let anchorName = href.slice(1);
      try { anchorName = decodeURIComponent(anchorName); } catch { /* keep raw text */ }
      requestAnchor(docId, file.path, anchorName);
      return;
    }
    if (isCrossDocScheme(href)) {
      event.preventDefault();
      event.stopPropagation();
      const link = parseCrossDocLink(href);
      if (!link) {
        toast('This doc link is not valid', 'error');
        return;
      }
      void api.resolveCrossDocLink(docId, href).then(
        (result) => {
          if ('error' in result) { toast(CROSS_DOC_ERRORS[result.error], 'error'); return; }
          requestAnchor(result.docId, result.path, link.anchor);
          if (result.docId === docId) onOpenPath?.(result.path);
          else navigate.toPluginPanel(DOCS_PANEL, { subPath: formatSubPath({ docId: result.docId, path: result.path }) });
        },
        () => toast(CROSS_DOC_ERRORS['missing-doc'], 'error')
      );
      return;
    }
    const target = resolveDocLink(file.path, href);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    const folderEntry = [...known].find((path) => path.startsWith(`${target}/`));
    const hash = href.indexOf('#');
    let relAnchor = hash >= 0 ? href.slice(hash + 1) : '';
    try { relAnchor = decodeURIComponent(relAnchor); } catch { /* keep raw text */ }
    if (known.has(target)) {
      requestAnchor(docId, target, relAnchor);
      onOpenPath?.(target);
    } else if (folderEntry) onOpenPath?.(folderEntry);
    else toast(`${target} is not a file in this design doc`, 'error');
  };

  const onMouseUp = (event: ReactMouseEvent) => {
    if ((event.target as Element).closest?.('.dd-selection-chip')) return;
    if (!onQuote && !onAskAbout && !onAddToThread) return;
    const selection = globalThis.getSelection?.();
    const scroller = scrollRef.current;
    const text = selection?.toString() ?? '';
    if (!selection || selection.isCollapsed || !text.trim() || text.length > MAX_CONTEXT_REFERENCE_TEXT || !scroller || !contentRef.current?.contains(selection.anchorNode) || !contentRef.current.contains(selection.focusNode)) {
      setChip(null);
      return;
    }
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    setChip({
      text,
      top: Math.max(4, rect.top - box.top + scroller.scrollTop - 36),
      left: Math.min(Math.max(80, rect.left - box.left + rect.width / 2), Math.max(80, box.width - 80))
    });
  };

  const applyChip = (handler: ((text: string) => void) | undefined) => {
    if (!chip || !handler) return;
    handler(chip.text);
    setChip(null);
    globalThis.getSelection?.()?.removeAllRanges();
  };

  let body;
  if (file.kind === 'html') {
    body = (
      <PageFrame
        key={`${docId}\u0000${file.path}`}
        docId={docId}
        file={file}
        files={files}
        draft={draft}
        quotes={quotes}
        onOpenPath={onOpenPath}
        onQuote={onQuote}
        onAskAbout={onAskAbout}
        onMarker={onMarker}
        onAddToThread={onAddToThread}
        handleRef={handleRef}
        kind={kind}
      />
    );
  } else if (file.kind === 'image' || file.kind === 'svg') {
    const url = fileDataUrl(file);
    body = (
      <div className="dd-image-stage">
        {url ? <img src={url} alt={file.path} /> : <span className="dd-muted">This image cannot be displayed.</span>}
      </div>
    );
  } else if (file.kind === 'font') {
    body = (
      <div className="dd-image-stage">
        <span className="dd-muted">Font file. Pages in this doc load it through @font-face.</span>
      </div>
    );
  } else if (markdown !== null) {
    body = (
      <div className={`dd-prose dd-prose-${file.kind}`} ref={contentRef} onClickCapture={onClickCapture}>
        {file.kind === 'markdown' && !file.content.trim() ? (
          <p className="dd-muted">This file is empty. Switch to Edit, or ask an agent to fill it in.</p>
        ) : (
          <Markdown content={markdown} />
        )}
      </div>
    );
  } else {
    body = (
      <div className="dd-prose" ref={contentRef}>
        <pre className="dd-plain">{file.content}</pre>
      </div>
    );
  }

  return (
    <div
      className={`dd-preview dd-preview-${file.kind}`}
      ref={scrollRef}
      {...(ownFind ? find.hostProps : {})}
      onCopy={(event) => {
        if (contentRef.current) copyContextSelection(event, contentRef.current, passageContext(docId, file.path, ''));
      }}
      onMouseUp={onMouseUp}
      onMouseDown={(event) => {
        if (!(event.target as Element).closest?.('.dd-selection-chip')) setChip(null);
      }}
    >
      {ownFind && find.open ? (
        <DomFindBar
          label="Find in doc"
          value={find.query}
          onChange={find.setQuery}
          onStep={find.step}
          onClose={find.close}
          matchIndex={find.matchIndex}
          matchCount={find.matchCount}
          focusRequest={find.focusRequest}
        />
      ) : null}
      {canOpenInBrowser ? toolbar ? portal(openButton, toolbar) : (
        <div className="dd-html-toolbar dd-md-toolbar">
          <span />
          <span />
          <div className="dd-html-actions">
            {openButton}
          </div>
        </div>
      ) : null}
      {body}
      {file.kind !== 'html' && <CommentMarkers markers={markers} quotes={quotes} onOpen={onMarker} />}
      {chip ? (
        <div className="dd-selection-chip" style={{ top: chip.top, ['--selection-x' as string]: chip.left + 'px' }}>
          <PassageActions docId={docId} path={file.path} apply={applyChip} quote={onQuote} ask={onAskAbout} add={onAddToThread} />
        </div>
      ) : null}
    </div>
  );
}
