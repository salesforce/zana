import { ReviewControls, TurnReview } from './ReviewControls.js';
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { FileDiff, FilePen, FilePlus2, FileX2, History, MoveRight, RotateCcw, X } from 'lucide-react';
import type { DesignDocDetail, DesignDocFileMeta, DesignDocRevision, RevisionOp } from '../shared/contract.js';
import { formatBytes } from '../shared/display.js';
import { fileKindOf, isBinaryKind } from '../shared/paths.js';
import { errorMessage, toast, useApi, type DocKind, type RevisionContent } from './api.js';
import { diffStats, foldDiff, lineDiff } from './diff.js';
import { DomFindBar } from '../../../../apps/app/src/components/DomFindBar.js';
import { useDomFind } from '../../../../apps/app/src/lib/use-dom-find.js';
import { FilePreview, type PreviewHandle } from './FilePreview.js';
import { usePersistentState, useResource } from './hooks.js';
import { ActorLabel, ConfirmDialog, EmptyState, IconButton, Popover, Spinner, TimeAgo, type ConfirmRequest, type Icon } from './ui.js';

const OP_ICONS: Record<RevisionOp, Icon> = {
  create: FilePlus2,
  write: FilePen,
  delete: FileX2,
  rename: MoveRight
};

const OP_LABELS: Record<RevisionOp, string> = {
  create: 'Created',
  write: 'Edited',
  delete: 'Deleted',
  rename: 'Renamed'
};

export function HistoryPane({
  since,
  doc,
  activePath,
  now,
  selectedId,
  onSelect,
  docKind
}: {
  doc: DesignDocDetail;
  activePath: string | null;
  now: number;
  selectedId: number | null;
  since?: number;
  onSelect(revision: DesignDocRevision): void;
  docKind?: DocKind;
}) {
  const api = useApi();
  const [scope, setScope] = usePersistentState<'file' | 'all'>('history-scope', 'file');
  const [recent, setRecent] = useState(false);
  const path = !recent && scope === 'file' ? activePath : null;
  // `doc.revision` moves on every write, so the list follows live edits.
  const history = useResource(`${doc.id}\u0000${path ?? '*'}\u0000${doc.revision}`, () =>
    api.history(doc.id, { ...(path ? { path } : {}), limit: 100 }, docKind)
  );

  const rows = (history.data ?? []).filter(entry => !recent || entry.createdAt > (since ?? 0));
  return (
    <div className="dd-rail-pane dd-history">
      <div className="dd-rail-toolbar">
        <div className="dd-segmented" role="group" aria-label="History scope">
          <button type="button" className={!recent && scope === 'file' ? 'on' : ''} onClick={() => { setRecent(false); setScope('file'); }} disabled={!activePath}>
            This file
          </button>
          <button type="button" className={!recent && scope === 'all' ? 'on' : ''} onClick={() => { setRecent(false); setScope('all'); }}>
            All files
          </button>
          {since !== undefined && <button type="button" className={recent ? 'on' : ''} onClick={() => setRecent(true)}>Since last visit</button>}
        </div>
      </div>
      <div className="dd-rail-scroll">
        {!docKind && <ReviewControls doc={doc} />}
        {!docKind && !path && <TurnReview doc={doc} rows={rows} onSelect={onSelect} />}
        {recent && history.data && !rows.length && <p className="dd-muted">No saved changes since your last visit.</p>}
        {history.data?.length === 100 && <p className="dd-muted">Showing the latest 100 revisions.</p>}
        {history.error ? <div className="dd-banner dd-banner-error">{history.error}</div> : null}
        {!history.data && history.loading ? (
          <div className="dd-center">
            <Spinner label="Loading history" />
          </div>
        ) : null}
        {history.data && !history.data.length ? (
          <EmptyState icon={History} title="No history yet">
            Every save by you or an agent is kept here, so you can compare and restore.
          </EmptyState>
        ) : null}
        <ol className="dd-history-list">
          {rows.map((revision) => {
            const Glyph = OP_ICONS[revision.op];
            return (
              <li key={revision.id}>
                <button
                  type="button"
                  className={`dd-history-row${selectedId === revision.id ? ' on' : ''}`}
                  onClick={() => onSelect(revision)}
                >
                  <Glyph size={13} className={`dd-op dd-op-${revision.op}`} aria-hidden />
                  <span className="dd-history-main">
                    <span className="dd-history-title">
                      {OP_LABELS[revision.op]}
                      {path ? null : <span className="dd-history-path">{revision.path}</span>}
                      <span className="dd-history-rev">rev {revision.revision}</span>
                    </span>
                    {revision.note ? <span className="dd-history-note">{revision.note}</span> : null}
                    <span className="dd-history-meta">
                      <ActorLabel actor={revision.actor} />
                      <TimeAgo at={revision.createdAt} now={now} />
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}

/** Only fetch history when opened. Pin the list to the displayed file version. */
export function ReviewChanges({ doc, file, onSelect }: {
  doc: DesignDocDetail;
  file: DesignDocFileMeta;
  onSelect(entry: DesignDocRevision): void;
}) {
  const api = useApi();
  const [open, setOpen] = useState(false);
  const history = useResource(open ? JSON.stringify([doc.id, doc.revision, file.path, file.fileId, file.revision]) : null,
    () => api.history(doc.id, { limit: 100 }));
  const rows = history.data ?? [];
  const forFile = rows.filter(row => row.path === file.path);
  const firstOther = forFile.findIndex(row => row.actor.kind !== 'agent' || row.actor.threadId !== file.updatedBy.threadId || row.turnKey);
  const changes = forFile[0]?.revision === file.revision ? forFile.slice(0, firstOther < 0 ? forFile.length : firstOther) : [];
  return <Popover fixed open={open} onClose={() => setOpen(false)} className="dd-review-pop" anchor={
    <button type="button" className="dd-review-trigger" aria-label="Review changes" title="Review changes"
      aria-expanded={open} onClick={() => setOpen(!open)}>
      <FileDiff size={14} aria-hidden /><span>Review changes</span>
    </button>
  }>
    <strong>Recent agent edits</strong>
    <TurnReview doc={doc} rows={rows} onSelect={entry => { setOpen(false); onSelect(entry); }} />
    {history.loading ? <Spinner label="Loading edits" /> : history.error ? <div role="alert">{history.error}</div> :
      !changes.length && !rows.some(entry => entry.turnKey) ? <p>Check version history for earlier changes.</p> :
      changes.map(entry => <button key={entry.id} type="button" className="dd-history-row"
        onClick={() => { setOpen(false); onSelect(entry); }}>
        <FileDiff size={15} aria-hidden />
        <span className="dd-history-main">
          <span>{entry.note || OP_LABELS[entry.op] + ' ' + entry.path}</span>
          <span className="dd-history-meta">Revision {entry.revision}</span>
        </span>
      </button>)}
  </Popover>;
}

interface RevisionPair {
  previous?: DesignDocRevision;
  after: RevisionContent;
  /** null when there is nothing earlier to compare with (created, or pruned). */
  before: string | null;
  pruned: boolean;
}

async function loadRevisionPair(
  api: ReturnType<typeof useApi>,
  docId: string,
  revision: DesignDocRevision,
  kind?: DocKind
): Promise<RevisionPair> {
  const after = await api.revision(docId, revision.id, kind);
  if (revision.op === 'create' || revision.op === 'rename' || after.encoding === 'base64') {
    return { after, before: null, pruned: false };
  }
  if (revision.op === 'delete') return { after, before: after.content, pruned: false };
  const older = (await api.history(docId, { path: revision.path, limit: 100 }, kind)).find((entry) => entry.id < revision.id);
  if (!older) return { after, before: null, pruned: true };
  if (older.op === 'delete') return { after, before: '', pruned: false };
  const previous = await api.revision(docId, older.id, kind);
  return { after, before: previous.content, previous: older, pruned: false };
}

/** One past revision: what changed in it, or the whole snapshot, plus Restore. */
export function RevisionView({
  doc,
  revision,
  onClose,
  onOpenPath,
  docKind,
  previewHandle
}: {
  doc: DesignDocDetail;
  revision: DesignDocRevision;
  onClose(): void;
  onOpenPath(path: string): void;
  docKind?: DocKind;
  /** Lets Ctrl+F from elsewhere in the panel reach the find bar of whatever this view shows. */
  previewHandle?: MutableRefObject<PreviewHandle | null>;
}) {
  const api = useApi();
  const [mode, setMode] = useState<'changes' | 'full' | 'visual'>(revision.op === 'write' || revision.op === 'delete' ? 'changes' : 'full');
  const [restoring, setRestoring] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const pair = useResource(`${docKind ?? 'doc'}\u0000${doc.id}\u0000${revision.id}`, () => loadRevisionPair(api, doc.id, revision, docKind));
  const fileKind = fileKindOf(revision.path);
  const current = doc.files.find((file) => file.path === revision.path) ?? null;
  const [observed] = useState(() => ({ revision: current?.revision ?? 0, fileId: current?.fileId ?? null }));
  const isCurrent = current?.revision === revision.revision && revision.op !== 'delete';

  const diff = useMemo(() => {
    const data = pair.data;
    if (!data || data.before === null || isBinaryKind(fileKind)) return null;
    const lines = lineDiff(data.before, revision.op === 'delete' ? '' : data.after.content);
    return lines ? { hunks: foldDiff(lines), stats: diffStats(lines) } : 'too-large';
  }, [pair.data, revision.op, fileKind]);

  const restore = async (target = revision) => {
    setRestoring(true);
    try {
      // Fails instead of overwriting if the file changed after this view opened.
      const result = await api.restore(doc.id, target.id, observed.revision, observed.fileId, docKind);
      toast(`Restored ${result.path} to revision ${target.revision} (now rev ${result.revision})`);
      onOpenPath(result.path);
      onClose();
    } catch (error) {
      toast(`Could not restore: ${errorMessage(error)}`, 'error');
    } finally {
      setRestoring(false);
    }
  };

  const askRestore = () => {
    if (current) {
      void restore();
      return;
    }
    setConfirm({
      title: `Recreate ${revision.path}?`,
      body: (
        <>
          <code>{revision.path}</code> is no longer in this doc{revision.op === 'delete' ? '' : '; it may have been renamed'}. Recreate it with the
          content of revision {revision.revision}?
        </>
      ),
      confirmLabel: 'Recreate',
      run: () => void restore()
    });
  };

  const previous = pair.data?.previous;
  const canUndo = previous && isCurrent && revision.actor.kind === 'agent' && revision.op === 'write'
    && current?.fileId === observed.fileId && current?.revision === observed.revision;
  const canDiff = diff !== null;
  const visual = fileKind === 'html' && pair.data?.before != null && revision.op === 'write';
  const showFull = mode !== 'changes' || !canDiff;

  // The diff has no preview of its own, so it gets a find bar; the full snapshot uses FilePreview's.
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const find = useDomFind(bodyRef, rootRef, `${revision.id}|${mode}|${pair.data ? 1 : 0}`);
  const openDiffFind = find.openBar;
  useEffect(() => {
    if (!previewHandle || showFull) return;
    const handle: PreviewHandle = { openFind: openDiffFind, focusQuote: () => false };
    previewHandle.current = handle;
    return () => {
      if (previewHandle.current === handle) previewHandle.current = null;
    };
  }, [previewHandle, showFull, openDiffFind]);

  return (
    <div className="dd-revision" ref={rootRef} {...(showFull ? {} : find.hostProps)}>
      {find.open && !showFull ? (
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
      <div className="dd-banner dd-banner-info dd-revision-banner">
        <History size={14} aria-hidden />
        <span className="dd-banner-text">
          <strong>{OP_LABELS[revision.op]}</strong> {revision.path} · rev {revision.revision} by <ActorLabel actor={revision.actor} />{' '}
          <TimeAgo at={revision.createdAt} now={Date.now()} />
          {revision.renamedFrom ? <> · from {revision.renamedFrom}</> : null}
          {revision.note ? <span className="dd-revision-note"> — {revision.note}</span> : null}
        </span>
        {canDiff || visual ? (
          <div className="dd-segmented" role="group" aria-label="Revision view">
            {visual && <button type="button" className={mode === 'visual' ? 'on' : ''} onClick={() => setMode('visual')}>Compare pages</button>}
            <button type="button" disabled={!canDiff} className={mode === 'changes' ? 'on' : ''} onClick={() => setMode('changes')}>
              Changes
            </button>
            <button type="button" className={mode === 'full' ? 'on' : ''} onClick={() => setMode('full')}>
              Full file
            </button>
          </div>
        ) : null}
        {canUndo ? <button type="button" className="btn" disabled={restoring} onClick={() => setConfirm({
          title: 'Undo this change?',
          body: `Restore ${revision.path} to revision ${previous.revision}? A new revision will keep both versions in history.`,
          confirmLabel: 'Undo change',
          run: () => void restore(previous)
        })}><RotateCcw size={12} aria-hidden /> Undo change</button> :
        <button type="button" className="btn" disabled={isCurrent || restoring || !pair.data} onClick={askRestore}>
          <RotateCcw size={12} aria-hidden /> {isCurrent ? 'Current' : current ? 'Restore' : 'Recreate file'}
        </button>}
        <IconButton icon={X} label="Close revision" onClick={onClose} />
      </div>
      <div className="dd-revision-body" ref={bodyRef}>
        {pair.error ? <div className="dd-banner dd-banner-error">{pair.error}</div> : null}
        {!pair.data ? (
          pair.loading ? (
            <div className="dd-center">
              <Spinner label="Loading revision" />
            </div>
          ) : null
        ) : mode === 'visual' && visual ? (
          <div className="dd-page-compare">
            {([pair.data.before!, pair.data.after.content]).map((content, index) => (
              <section key={index}>
                <strong>{index ? 'After' : 'Before'} · rev {index ? revision.revision : pair.data?.previous?.revision}</strong>
                <FilePreview docId={doc.id} file={{ path: revision.path, kind: 'html', content, encoding: 'utf8' }}
                  files={doc.files} draft kind={docKind} onOpenPath={onOpenPath} />
              </section>
            ))}
            <small>Both versions use the document’s current linked files.</small>
          </div>
        ) : showFull ? (
          <>
            {pair.data.pruned ? <p className="dd-muted dd-revision-hint">Earlier revisions of this file were pruned, so only the snapshot is shown.</p> : null}
            {diff === 'too-large' ? <p className="dd-muted dd-revision-hint">This change is too large to diff; showing the full snapshot.</p> : null}
            <FilePreview
              docId={doc.id}
              file={{ path: revision.path, kind: fileKind, content: pair.data.after.content, encoding: pair.data.after.encoding }}
              files={doc.files}
              onOpenPath={onOpenPath}
              draft
              kind={docKind}
              handleRef={previewHandle}
            />
          </>
        ) : diff && diff !== 'too-large' ? (
          <div className="dd-diff" role="table" aria-label={`Changes in revision ${revision.revision}`}>
            <div className="dd-diff-stats">
              <span className="dd-diff-added">+{diff.stats.added}</span>
              <span className="dd-diff-removed">−{diff.stats.removed}</span>
              <span className="dd-muted">{formatBytes(revision.size)}</span>
            </div>
            {diff.hunks.map((hunk, index) =>
              hunk.type === 'gap' ? (
                <div key={index} className="dd-diff-gap">
                  ⋯ {hunk.count} unchanged line{hunk.count === 1 ? '' : 's'}
                </div>
              ) : (
                hunk.lines.map((line, offset) => (
                  <div key={`${index}-${offset}`} className={`dd-diff-line dd-diff-${line.type}`} role="row">
                    <span className="dd-diff-sign" aria-hidden>
                      {line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '}
                    </span>
                    <span className="dd-diff-text">{line.text || ' '}</span>
                  </div>
                ))
              )
            )}
            {diff.stats.added + diff.stats.removed === 0 ? <p className="dd-muted dd-revision-hint">No line changes in this revision.</p> : null}
          </div>
        ) : null}
      </div>
      {confirm ? <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} /> : null}
    </div>
  );
}
