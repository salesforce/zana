import { useEffect, useState } from 'react';
import { callPluginRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { Section } from './BotSection.js';

interface Note {
  id: string; name: string; summary: string; details: string; version: number; editable: boolean; sourceThreadId?: string;
}
interface Page { memories: Note[]; hasMore: boolean; chats: { id: string; title: string }[] }
type Editor = Pick<Note, 'name' | 'summary' | 'details'> & { note?: Note; sourceThreadId?: string };
export type MemoryDraft = { details: string; sourceThreadId: string };

export function BotMemory({ botId, draft, onDismissDraft }: { botId: string; draft?: MemoryDraft; onDismissDraft?(): void }) {
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<Page | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [hasMemories, setHasMemories] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(() => draft ? { name: '', summary: '', ...draft } : null);
  const [pendingForget, setPendingForget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const call = (action: string, args: object) => callPluginRpc('memory', 'desktop.botMemory', { botId, action, ...args });

  useEffect(() => {
    let current = true;
    setLoadError(false);
    setPage(null);
    void callPluginRpc('memory', 'desktop.botMemory', { botId, action: 'list', offset, query })
      .then(value => {
        if (!current) return;
        const result = value as Page;
        setPage(result);
        if (!query && offset === 0) setHasMemories(result.memories.length > 0);
      })
      .catch(() => { if (current) setLoadError(true); });
    return () => { current = false; };
  }, [botId, offset, query, refresh]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Memory could not be saved.'); }
    finally { setBusy(false); }
  }
  function closeEditor() {
    setEditor(null);
    onDismissDraft?.();
  }
  function finish() {
    closeEditor();
    setPendingForget(null);
    setOffset(0);
    setRefresh(n => n + 1);
  }
  const chats = page?.chats ?? [];
  return <Section label="Memory" action={<button type="button" className="bt-btn is-sm" disabled={busy || !!editor || loadError || !page}
    onClick={() => { setPendingForget(null); setError(''); setEditor({ name: '', summary: '', details: '' }); }}>Add memory</button>}>
    {(hasMemories || query) && <label className="bt-form-row">Search memories
      <input type="search" value={query} maxLength={200} onChange={e => { setQuery(e.target.value); setOffset(0); }} />
    </label>}
    {loadError ? <div className="bt-row"><span role="alert">Couldn’t load memories. Enable the Memory plugin and update Zana for bot-specific notes.</span>
      <a href="/settings/plugins/memory">Open Memory settings</a>
      <button className="bt-btn" onClick={() => setRefresh(n => n + 1)}>Retry</button></div>
      : !page ? <p className="bt-empty-line">Loading memories…</p>
      : !page.memories.length && !editor && <p className="bt-empty-line">{offset ? 'No memories on this page.' : query ? 'No matching memories.' : 'No memories yet.'}</p>}
    {page?.memories.map(note => <details className="bt-memory" key={note.id}>
      <summary><span><span className="bt-row-title">{note.name}</span><span className="bt-sub">{note.summary}</span></span></summary>
      <p>{note.details}</p>
      {note.sourceThreadId && <p className="bt-sub">From {chats.find(c => c.id === note.sourceThreadId)?.title ?? 'a previous bot conversation'}</p>}
      {note.editable ? <div className="bt-row">
        <button className="bt-btn" disabled={busy || !!editor} onClick={() => { setPendingForget(null); setError(''); setEditor({ ...note, note }); }}>Correct</button>
        {pendingForget === note.id ? <>
          <button className="bt-btn" disabled={busy} onClick={() => void run(async () => { await call('forget', { id: note.id, version: note.version }); finish(); })}>Confirm forget</button>
          <button className="bt-btn" disabled={busy} onClick={() => setPendingForget(null)}>Cancel</button>
        </> : <button className="bt-btn" disabled={busy || !!editor} onClick={() => setPendingForget(note.id)}>Forget</button>}
      </div> : <p className="bt-sub">Shared memory. Edit in Memory settings.</p>}
    </details>)}
    {(offset > 0 || page?.hasMore) && <div className="bt-row">
      <button className="bt-btn" disabled={!offset} onClick={() => setOffset(offset - 20)}>Previous</button>
      <button className="bt-btn" disabled={!page?.hasMore} onClick={() => setOffset(offset + 20)}>Next</button>
    </div>}
    {editor && <form className="bt-memory" onSubmit={event => { event.preventDefault(); void run(async () => {
      if (editor.note) await call('update', { id: editor.note.id, version: editor.note.version, summary: editor.summary, details: editor.details });
      else await call('save', { name: editor.name, summary: editor.summary, details: editor.details, ...(editor.sourceThreadId && { sourceThreadId: editor.sourceThreadId }) });
      finish();
    }); }}>
      {!editor.note && <label className="bt-field">Memory name<input value={editor.name} required maxLength={80}
        pattern="[a-z0-9][a-z0-9._\-]*" placeholder="meeting-preferences" onChange={e => setEditor({ ...editor, name: e.target.value })} /></label>}
      <label className="bt-field">Summary<input value={editor.summary} required maxLength={400} onChange={e => setEditor({ ...editor, summary: e.target.value })} /></label>
      <label className="bt-field">Details<textarea value={editor.details} required maxLength={16000} onChange={e => setEditor({ ...editor, details: e.target.value })} /></label>
      <div className="bt-row"><button type="submit" className="bt-btn" disabled={busy}>Save memory</button>
        <button type="button" className="bt-btn" disabled={busy} onClick={() => { closeEditor(); setError(''); }}>Cancel</button></div>
    </form>}
    {error && <div className="bt-row"><span role="alert">{error}</span><button className="bt-btn" disabled={busy} onClick={() => {
      setError(''); closeEditor(); setPendingForget(null); setRefresh(n => n + 1);
    }}>Reload memories</button></div>}
    <details className="bt-memory"><summary>Advanced</summary>
      <p className="bt-sub">CLI command</p><code>zcc memory search bot:{botId} --scope all</code>
    </details>
  </Section>;
}
