import { useZccContext, useZccNavigate } from '@zana-ai/zcc-plugin-sdk/app';
import { OWN_FIND_ATTRIBUTE } from '../../../../apps/app/src/lib/thread-find.js';
import { passageContext } from '../shared/passage-context.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { ChevronDown, FileWarning, History, Maximize2, Minimize2, MessageSquare, PanelLeftOpen, X } from 'lucide-react';
import type { DesignDocComment, DesignDocDetail, DesignDocRevision } from '../shared/contract.js';
import { activateDocAgent, AskAgentButton, type AskRequest } from './Agents.js';
import { portal } from './portal.js';
import { useReviewTarget, type ReviewTab } from './ReviewTools.js';
import { markSeen, parseSeen } from './seen.js';
import { useDraftText } from './drafts.js';
import { PublishButton } from './Publish.js';
import { isMissingDoc, toast } from './api.js';
import type { DocKind } from './api.js';
import { CommentsPane, type PendingQuote } from './CommentsPane.js';
import { DocHeader } from './DocHeader.js';
import type { EditorState } from './FileEditor.js';
import { FilePane, type ViewMode } from './FilePane.js';
import type { PreviewHandle } from './FilePreview.js';
import { FileTree } from './FileTree.js';
import { HistoryPane } from './HistoryPane.js';
import { panelFindKey } from './panel-find.js';
import { useDoc, useNow, usePersistentState, useProjects, useWidthTier } from './hooks.js';
import { ConfirmDialog, EmptyState, FileIcon, IconButton, Popover, Spinner, type ConfirmRequest } from './ui.js';

export type DocLayout = 'workbench' | 'compact';
type RailTab = ReviewTab;

/**
 * Doc widths that fit the full header (summary, tags, labelled buttons), then
 * the file tree (220px), then also the rail (320px) beside a readable file.
 * Below them the header collapses, the tree becomes a dropdown and the rail
 * floats over the file.
 */
const HEADER_FULL_MIN = 560;
const TREE_INLINE_MIN = 640;
const RAIL_INLINE_MIN = 1100;
const DOC_BREAKPOINTS = [HEADER_FULL_MIN, TREE_INLINE_MIN, RAIL_INLINE_MIN] as const;

/** The file to show: the requested one, else the entry file, else the first. */
export function resolveActivePath(doc: Pick<DesignDocDetail, 'files' | 'entryPath'>, requested: string | null): string | null {
  const has = (path: string | null) => !!path && doc.files.some((file) => file.path === path);
  if (has(requested)) return requested;
  if (has(doc.entryPath)) return doc.entryPath;
  return doc.files[0]?.path ?? null;
}

function Rail({
  native, since, marker,
  doc,
  tab,
  onTab,
  activePath,
  now,
  pendingQuote,
  onClearQuote,
  commentDraft,
  onCommentDraft,
  onFocusComment,
  selectedRevision,
  onSelectRevision,
  onClose,
  template = false
}: {
  native?: boolean;
  marker?: { id: string };
  since?: number;
  doc: DesignDocDetail;
  tab: RailTab;
  onTab(tab: RailTab): void;
  activePath: string | null;
  now: number;
  pendingQuote: PendingQuote | null;
  onClearQuote(): void;
  commentDraft: string;
  onCommentDraft(value: string): void;
  onFocusComment(comment: DesignDocComment): void;
  selectedRevision: number | null;
  onSelectRevision(revision: DesignDocRevision): void;
  onClose?(): void;
  template?: boolean;
}) {
  const tabs: Array<{ id: RailTab; label: string; icon: typeof MessageSquare; count?: number }> = (template ? [
    { id: 'history' as RailTab, label: 'History', icon: History }
  ] : [
    { id: 'comments', label: 'Comments', icon: MessageSquare, count: doc.openComments },
    { id: 'history', label: 'History', icon: History }
  ]);
  const active: RailTab = template || tab === 'history' ? 'history' : 'comments';
  const body = template ? (
        <HistoryPane doc={doc} activePath={activePath} now={now} selectedId={selectedRevision} onSelect={onSelectRevision} docKind="template" />
      ) : active === 'comments' ? (
        <CommentsPane
          doc={doc}
          activePath={activePath}
          now={now}
          marker={marker}
          pendingQuote={pendingQuote}
          onClearQuote={onClearQuote}
          draft={commentDraft}
          onDraft={onCommentDraft}
          onFocusComment={onFocusComment}
        />
      ) : (
        <HistoryPane doc={doc} activePath={activePath} now={now} since={since} selectedId={selectedRevision} onSelect={onSelectRevision} />
      );
  if (native) return body;
  return (
    <aside className="dd-rail" aria-label="Comments and history">
      <div className="dd-rail-tabs" role="tablist">
        {tabs.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={active === entry.id}
            className={`dd-rail-tab${active === entry.id ? ' on' : ''}`}
            onClick={() => onTab(entry.id)}
          >
            <entry.icon size={13} aria-hidden />
            {entry.label}
            {entry.count ? <span className="dd-count">{entry.count}</span> : null}
          </button>
        ))}
        {onClose ? (
          <>
            <span className="dd-spacer" />
            <IconButton icon={X} label="Close" onClick={onClose} size={13} />
          </>
        ) : null}
      </div>
      {body}
    </aside>
  );
}

function FileSwitcher({
  doc,
  activePath,
  onOpen,
  onPathChanged,
  hasDraft
}: {
  doc: DesignDocDetail;
  activePath: string | null;
  onOpen(path: string): void;
  onPathChanged(from: string, to: string | null): void;
  hasDraft(path: string): boolean;
}) {
  const [open, setOpen] = useState(false);
  const active = doc.files.find((file) => file.path === activePath);
  return (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      align="start"
      className="dd-switcher-pop"
      anchor={
        <button type="button" className="dd-switcher" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)} title="Files in this doc">
          {active ? <FileIcon kind={active.kind} /> : null}
          <span>{doc.files.length === 1 ? activePath : doc.files.length + ' files'}</span>
          <ChevronDown size={12} aria-hidden />
        </button>
      }
    >
      <FileTree
        doc={doc}
        activePath={activePath}
        onOpen={(path) => {
          setOpen(false);
          onOpen(path);
        }}
        onPathChanged={onPathChanged}
        hasDraft={hasDraft}
      />
    </Popover>
  );
}

/**
 * One design doc: header, file tree, the active file (preview / edit / split
 * or a past revision) and the review rail. `compact` fits a thread side panel.
 */
export function DocView({
  docId,
  path,
  onOpenPath,
  layout,
  contextProjectId = null,
  onDeleted,
  headerExtra,
  kind = 'doc',
  reading,
  openAgent = false
}: {
  docId: string;
  path: string | null;
  /** Show another file; `replace` when it is not a new history step. */
  onOpenPath(path: string | null, replace?: boolean): void;
  layout: DocLayout;
  contextProjectId?: string | null;
  onDeleted(): void;
  headerExtra?: ReactNode;
  kind?: DocKind;
  /** Opened from a pinned tab: show the doc's agent beside it once the doc has loaded. */
  openAgent?: boolean;
  reading?: { guard: MutableRefObject<((action: () => void) => void) | null>; focused: boolean; toggleFocus(): void; library: ReactNode };
}) {
  const doc = useDoc(docId, kind === 'template' ? kind : undefined);
  const projects = useProjects();
  const now = useNow();
  const [visits, setVisits] = usePersistentState<string>('visits', '');
  const since = useMemo(() => parseSeen(visits, 0).docs[docId], [docId]);
  const updated = doc.data?.updatedAt;
  useEffect(() => {
    if (!updated || kind !== 'doc') return;
    const next = markSeen(parseSeen(visits, 0), docId, updated);
    if (next) setVisits(JSON.stringify(next));
  }, [docId, kind, updated, visits, setVisits]);
  const compact = layout === 'compact';
  const threadContext = useZccContext();
  const focused = !!reading?.focused;
  const besidePanel = !!reading && !!threadContext.sidePanelOpen;
  const [measureRef, tier] = useWidthTier(DOC_BREAKPOINTS);
  // Unmeasured counts as wide: keep every column until there is clearly no room.
  const narrow = !compact && (tier ?? DOC_BREAKPOINTS.length) < 1;
  const treeInline = !besidePanel && !compact && (tier ?? DOC_BREAKPOINTS.length) >= 2;
  const railInline = !besidePanel && !compact && (tier ?? DOC_BREAKPOINTS.length) >= 3;
  const [treeOpen, setTreeOpen] = usePersistentState<boolean>('tree', !reading);
  const treeShown = treeInline && treeOpen;
  const [mode, setMode] = usePersistentState<ViewMode>('view-mode', 'preview');
  // Separate memories: closing the floating rail must not hide the inline one.
  const [inlineRailOpen, setInlineRailOpen] = usePersistentState<boolean>('rail', !reading);
  const [floatingRailOpen, setFloatingRailOpen] = usePersistentState<boolean>('rail-compact', false);
  const railOpen = railInline ? inlineRailOpen : floatingRailOpen;
  const setRailOpen = railInline ? setInlineRailOpen : setFloatingRailOpen;
  const [tab, setTab] = usePersistentState<RailTab>('rail-tab', kind === 'template' ? 'history' : 'comments');
  const { setRoot, target } = useReviewTarget();
  const native = !!reading && !!threadContext.sidePanel && kind === 'doc';
  const attachRoot = useCallback((node: HTMLDivElement | null) => {
    measureRef(node);
    if (native) setRoot(node);
  }, [measureRef, native, setRoot]);
  const contextNavigate = useZccNavigate();
  const [marker, setMarker] = useState<{ id: string }>();
  const [askRequest, setAskRequest] = useState<AskRequest | null>(null);
  const [revision, setRevision] = useState<DesignDocRevision | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [focus, setFocus] = useState<{ path: string; quote: string; nonce: number } | null>(null);
  const editor = useRef<EditorState>({ dirty: false, saving: false });
  // Mirrors editor.current.dirty for rendering; the ref answers synchronous checks.
  const [dirty, setDirty] = useState(false);
  const previewHandle = useRef<PreviewHandle | null>(null);
  const shownPath = useRef<string | null>(null);
  // The path a save just put back, until the doc reloads with it.
  const recreating = useRef<string | null>(null);
  const data = doc.data;
  const resolvedPath = data ? resolveActivePath(data, path) : null;
  // An agent deleted or renamed the file being edited: stay on it so the draft
  // is not swapped for another file. FilePane offers to save it back.
  const shownMissing = !!data && !!shownPath.current && !data.files.some((file) => file.path === shownPath.current);
  if (!shownMissing) recreating.current = null;
  const keepDraft = shownMissing && (dirty || recreating.current === shownPath.current);
  const activePath = keepDraft ? shownPath.current : resolvedPath;
  shownPath.current = activePath;
  const activeId = data?.files.find(file => file.path === activePath)?.fileId;
  const commentKey = JSON.stringify([docId, activeId, activePath]);
  const [quote, setQuote] = useDraftText('quote:' + commentKey);
  const [commentDraft, setCommentDraft] = useDraftText('comment:' + commentKey);
  const pendingQuote = quote ? { path: activePath, text: quote } : null;
  const deletedElsewhere = !!data && !!doc.error && isMissingDoc(doc.error);
  const publishPageContext = contextNavigate.setPageContext;
  useLayoutEffect(() => {
    publishPageContext?.({
      title: deletedElsewhere || doc.error ? 'Design document unavailable' : (data?.title ?? 'Loading design document').slice(0, 160),
      resourceId: data?.id ?? docId,
      ...(activePath ? { path: activePath } : {}),
      ...(kind === 'doc' && data && !doc.error ? { mention: { providerId: 'design-doc', itemId: data.id } } : {})
    });
    return () => publishPageContext?.(null);
  }, [publishPageContext, docId, data?.id, data?.title, activePath, kind, deletedElsewhere, doc.error]);
  // Only a pinned doc has a tab to update; the host ignores anything else.
  const reportPinned = contextNavigate.updatePinnedItem && contextNavigate.isPinned
    ? (id: string, update: { title?: string; available?: boolean }) => {
        if (contextNavigate.isPinned!(id)) contextNavigate.updatePinnedItem!(id, update);
      }
    : undefined;
  const missing = deletedElsewhere || (!data && !!doc.error && isMissingDoc(doc.error));
  // A pinned tab's page is not mounted while hidden, so tell the host here what this visit learned.
  useEffect(() => {
    if (kind !== 'doc' || !data || doc.error) return;
    reportPinned?.(docId, { title: data.title.slice(0, 120), available: true });
  }, [contextNavigate, kind, docId, data?.title, doc.error]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (kind === 'doc' && missing) reportPinned?.(docId, { available: false });
  }, [contextNavigate, kind, docId, missing]); // eslint-disable-line react-hooks/exhaustive-deps
  const agentOpenedFor = useRef<string | null>(null);
  useEffect(() => {
    // The page is reused across pinned docs, and `data` can still be the previous doc's while the next loads.
    if (!openAgent || !data || data.id !== docId || doc.error || agentOpenedFor.current === docId) return;
    agentOpenedFor.current = docId;
    activateDocAgent(contextNavigate, data);
  }, [openAgent, data, docId, doc.error, contextNavigate]);
  const latest = useRef({ onDeleted, title: data?.title ?? '' });
  latest.current = { onDeleted, title: data?.title ?? latest.current.title };

  const onEditorState = useCallback((state: EditorState) => {
    // A save finished; if it recreated the shown file, the reload has not caught up yet.
    if (editor.current.saving && !state.saving && !state.dirty) recreating.current = shownPath.current;
    editor.current = state;
    setDirty(state.dirty);
  }, []);

  const dropDraft = useCallback(() => {
    editor.current.discard?.();
    editor.current = { dirty: false, saving: false };
    recreating.current = null;
    setDirty(false);
  }, []);

  /** Run `action` now, or after the user agrees to drop unsaved edits. */
  const guard = useCallback((action: () => void) => {
    if (editor.current.saving) { toast('Wait for the file to finish saving.', 'error'); return; }
    if (!editor.current.dirty) {
      action();
      return;
    }
    setConfirm({
      title: 'Discard unsaved changes?',
      body: 'Keep a draft in this window, discard your edits or cancel to keep editing.',
      keep: () => {
        editor.current = { dirty: false, saving: false };
        setDirty(false);
        action();
      },
      confirmLabel: 'Discard',
      danger: true,
      run: () => {
        dropDraft();
        action();
      }
    });
  }, [dropDraft]);

  const guardRef = reading?.guard;
  useLayoutEffect(() => {
    if (!guardRef) return;
    guardRef.current = guard;
    return () => { guardRef.current = null; };
  }, [guardRef, guard]);

  const openPath = useCallback(
    (next: string) => {
      if (next === activePath) {
        setRevision(null);
        return;
      }
      guard(() => {
        setRevision(null);
        onOpenPath(next);
      });
    },
    [activePath, guard, onOpenPath]
  );

  // Deleted by an agent or in another window: leave instead of showing a stale copy.
  useEffect(() => {
    if (!deletedElsewhere) return;
    toast(`“${latest.current.title}” was deleted`);
    latest.current.onDeleted();
  }, [deletedElsewhere]);

  // Scroll to a comment's quote once its file has rendered (mermaid and images settle late).
  useEffect(() => {
    if (!focus || focus.path !== activePath || revision) return;
    const timers = [80, 300, 900].map((delay) =>
      setTimeout(() => {
        if (previewHandle.current?.focusQuote(focus.quote)) {
          timers.forEach(clearTimeout);
          setFocus(null);
        }
      }, delay)
    );
    return () => timers.forEach(clearTimeout);
  }, [focus, activePath, revision]);

  if (!data) {
    return (
      <div className="dd-doc dd-center">
        {doc.error && reading?.library}
        {doc.error ? (
          <EmptyState icon={FileWarning} title="This design doc could not be opened">
            {doc.error}
          </EmptyState>
        ) : (
          <Spinner label="Loading design doc" />
        )}
      </div>
    );
  }

  const focusComment = (comment: DesignDocComment) =>
    guard(() => {
      setRevision(null);
      if (comment.path && comment.path !== activePath) onOpenPath(comment.path);
      if (mode !== 'preview') setMode('preview');
      // A floating rail covers the passage it is about to scroll to.
      if (!railInline && !native) setRailOpen(false);
      if (comment.quote) setFocus({ path: comment.path ?? activePath ?? '', quote: comment.quote, nonce: Date.now() });
    });

  const selectRevision = (entry: DesignDocRevision) =>
    guard(() => {
      setRevision(entry);
      if (reading && !railInline && !native) setRailOpen(false);
      if (entry.path !== activePath && data.files.some((file) => file.path === entry.path)) onOpenPath(entry.path);
    });

  const changeMode = (next: ViewMode) => {
    if (next === 'preview') guard(() => setMode(next));
    else setMode(next);
  };

  /** The tree renamed or deleted a file; it already asked before dropping a draft. */
  const pathChanged = (from: string, to: string | null) => {
    if (from !== activePath) return;
    dropDraft();
    onOpenPath(to, true);
  };

  const hasDraft = (file: string) => file === activePath && editor.current.dirty;

  const openReview = (next: ReviewTab) => {
    if (native) {
      if (!contextNavigate.openPanelTool?.({ actionId: 'doc-' + next })) toast('Unable to open the review panel.', 'error');
      return;
    }
    setTab(next);
    setRailOpen(true);
  };
  const rail = (
    <Rail
      doc={data}
      native={native && !!target}
      since={since}
      marker={marker}
      tab={native && target ? target.tab : tab}
      onTab={setTab}
      activePath={activePath}
      now={now}
      pendingQuote={pendingQuote}
      onClearQuote={() => setQuote('')}
      commentDraft={commentDraft}
      onCommentDraft={setCommentDraft}
      onFocusComment={focusComment}
      selectedRevision={revision?.id ?? null}
      onSelectRevision={selectRevision}
      onClose={railInline ? undefined : () => setRailOpen(false)}
      template={kind === 'template'}
    />
  );

  return (
    <div
      ref={attachRoot}
      {...{ [OWN_FIND_ATTRIBUTE]: '' }}
      // Focusable so a click on a non-focusable spot (banner text, a disabled button) keeps Ctrl+F inside the doc.
      tabIndex={-1}
      onKeyDown={(event) => {
        // Nothing mounted to search (editor, binary file, loading): leave the key unclaimed rather than swallow it.
        const handle = previewHandle.current;
        if (!handle || !panelFindKey(event)) return;
        event.preventDefault();
        handle.openFind();
      }}
      className={`dd-doc dd-doc-${layout}${narrow ? ' dd-doc-narrow' : ''}${railOpen ? ' dd-rail-open' : ''}${railInline ? '' : ' dd-rail-floating'}`}>
      <DocHeader
        leading={reading?.library}
        focusAction={reading ? <IconButton icon={focused ? Minimize2 : Maximize2}
          label={focused ? 'Exit focus' : 'Focus mode'} hint={focused ? 'Exit focus (Esc)' : 'Focus mode (F)'}
          size={16} pressed={focused} onClick={reading.toggleFocus} /> : null}
        doc={data}
        projects={projects.data ?? []}
        compact={compact}
        collapsible={!!reading || narrow}
        onDeleted={() => {
          if (kind === 'doc') reportPinned?.(docId, { available: false });
          onDeleted();
        }}
        onOpenHistory={() => openReview('history')}
        template={kind === 'template'}
        actions={
          <>
            {headerExtra}
            {reading && <button type="button" className="btn dd-comments-trigger" aria-label={`Comments (${data.openComments} open)`}
              title="Comments" onClick={() => openReview('comments')}><MessageSquare size={15} aria-hidden />{data.openComments || null}</button>}
            {kind === 'template' ? null : <>{!reading && <PublishButton doc={data} compact={compact || narrow} />}<AskAgentButton openInPanel={!compact} doc={data} activePath={activePath} request={askRequest} contextProjectId={contextProjectId} compact={compact || narrow} /></>}
          </>
        }
      />
      <div className="dd-doc-body">
        {treeShown ? (
          <FileTree doc={data} activePath={activePath} onOpen={openPath} onPathChanged={pathChanged} hasDraft={hasDraft} onHide={() => setTreeOpen(false)} docKind={kind === 'template' ? kind : undefined} />
        ) : null}
        {activePath ? (
          <FilePane
            doc={data}
            path={activePath}
            mode={mode}
            focused={focused}
            workbench={!!reading}
            onModeChange={changeMode}
            railOpen={railOpen}
            onToggleRail={() => setRailOpen(!railOpen)}
            revision={revision}
            onReview={kind === 'doc' ? selectRevision : undefined}
            onCloseRevision={() => setRevision(null)}
            previewHandle={previewHandle}
            onOpenPath={openPath}
            onMarker={text => {
              const match = data.comments.find(c => c.path === activePath && c.status === 'open' && c.quote === text);
              if (match) { setMarker({ id: match.id }); openReview('comments'); }
            }}
            onQuote={(text) => {
              if (commentDraft && quote !== text) toast('Finish your current comment before selecting a different passage.');
              else setQuote(text);
              openReview('comments');
            }}
            onAskAbout={(text, prompt = '') => setAskRequest({ prompt, references: [passageContext(docId, activePath!, text)], nonce: Date.now() })}
            onAddToThread={threadContext.threadId && contextNavigate.addThreadContext ? (text) => {
              if (!contextNavigate.addThreadContext?.(passageContext(docId, activePath!, text))) toast('Open this document beside a thread to add the selection.', 'error');
            } : undefined}
            onEditorState={onEditorState}
            kind={kind === 'template' ? kind : undefined}
            leading={
              treeShown ? null : (
                <>
                  {treeInline ? <IconButton icon={PanelLeftOpen} label="Show files" hint="Show the file list" onClick={() => setTreeOpen(true)} /> : null}
                  <FileSwitcher doc={data} activePath={activePath} onOpen={openPath} onPathChanged={pathChanged} hasDraft={hasDraft} />
                </>
              )
            }
          />
        ) : (
          <div className="dd-file-pane dd-center">
            <EmptyState icon={FileWarning} title="This doc has no files">
              Add one from the file list, or ask an agent to draft it.
            </EmptyState>
          </div>
        )}
        {native ? target && portal(rail, target.element) : railOpen ? rail : null}
      </div>
      {confirm ? <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} /> : null}
    </div>
  );
}
