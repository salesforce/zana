import { useState } from 'react';
import type { DesignDocDetail, DesignDocRevision } from '../shared/contract.js';
import { errorMessage, toast, useApi } from './api.js';
import { useResource } from './hooks.js';
import { ConfirmDialog, type ConfirmRequest } from './ui.js';

export function ReviewControls({ doc }: { doc: DesignDocDetail }) {
  const api = useApi();
  const info = useResource(JSON.stringify([doc.id, doc.revision]), () => api.reviewInfo(doc.id));
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const save = async () => {
    if (busy || !name.trim()) return;
    setBusy(true);
    try {
      await api.reviewAction(doc.id, doc.revision, { action: 'checkpoint', title: name });
      info.reload();
      setName('');
      toast('Saved a checkpoint of all saved files.');
    } catch (err) { toast(errorMessage(err), 'error'); }
    finally { setBusy(false); }
  };
  if (info.error) return <div role="alert" className="dd-banner dd-banner-error">{info.error}</div>;
  return <details className="dd-checkpoints">
    <summary>Checkpoints ({info.data?.checkpoints.length ?? 0})</summary>
    <p>Keep the five latest snapshots of saved files on this computer.</p>
    <form onSubmit={event => { event.preventDefault(); void save(); }}>
      <input className="dd-input" aria-label="Checkpoint name" maxLength={80} placeholder="e.g. Before review"
        value={name} onChange={event => setName(event.target.value)} />
      <button type="submit" className="btn" disabled={busy || !name.trim()}>Save checkpoint</button>
    </form>
    {info.data?.checkpoints.map(point => <button type="button" key={point.id} className="dd-history-row"
      onClick={() => setConfirm({
        title: 'Restore checkpoint?',
        body: `Restore ${point.files} saved file(s) from “${point.title}” at revision ${point.revision}? Later additions stay in the document. Existing files at these paths will be overwritten.`,
        confirmLabel: 'Restore files',
        run: async () => {
          try {
            await api.reviewAction(doc.id, doc.revision, { action: 'restore', checkpoint: point.id });
            toast('Restored saved files.');
          } catch (err) { toast(errorMessage(err), 'error'); }
        }
      })}>
      <span className="dd-history-main">{point.title}<span className="dd-history-meta">Revision {point.revision} · {new Date(point.createdAt).toLocaleString()}</span></span>
    </button>)}
    {confirm && <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />}
  </details>;
}

export function TurnReview({ doc, rows, onSelect }: {
  doc: DesignDocDetail; rows: DesignDocRevision[]; onSelect(entry: DesignDocRevision): void;
}) {
  const api = useApi();
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const groups = new Map<string, DesignDocRevision[]>();
  for (const row of rows) {
    if (!row.turnKey) continue;
    const group = groups.get(row.turnKey) ?? [];
    group.push(row);
    groups.set(row.turnKey, group);
  }
  return <>
    {[...groups].map(([turnKey, entries]) => {
      const paths = [...new Set(entries.map(row => row.path))];
      return <details key={turnKey} className="dd-turn">
        <summary>{entries[0].actor.label} · {paths.length} {paths.length === 1 ? 'file' : 'files'} · {new Date(entries[0].createdAt).toLocaleTimeString()}</summary>
        {entries.map(entry => <button type="button" key={entry.id} className="dd-history-row" onClick={() => onSelect(entry)}>
          {entry.path} · rev {entry.revision}{entry.note ? ' · ' + entry.note : ''}
        </button>)}
        <button type="button" className="btn" onClick={() => setConfirm({
          title: 'Undo all file changes from this turn?',
          body: <><p>Restore previous file contents and remove files added in this turn. Later edits block the entire undo.</p>
            <ul>{paths.map(path => <li key={path}>{path}</li>)}</ul></>,
          confirmLabel: 'Undo turn', danger: true,
          run: async () => {
            try {
              await api.reviewAction(doc.id, doc.revision, { action: 'undo', turnKey, revisionIds: entries.map(entry => entry.id) });
              toast('Undid the agent’s file changes.');
            } catch (err) { toast(errorMessage(err), 'error'); }
          }
        })}>Undo turn</button>
      </details>;
    })}
    {confirm && <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />}
  </>;
}
