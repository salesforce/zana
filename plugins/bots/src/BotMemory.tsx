import { useEffect, useState } from 'react';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { callPluginRpc } from '@zana-ai/zcc-plugin-sdk/app';

interface Note {
  id: string; name: string; summary: string; details: string; version: number; editable: boolean; sourceThreadId?: string;
}
interface Page { memories: Note[]; hasMore: boolean; chats: { id: string; title: string }[] }
type Editor = Pick<Note, 'name' | 'summary' | 'details'> & { note?: Note; sourceThreadId?: string };

export function BotMemory({ botId }: { botId: string }) {
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<Page | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [source, setSource] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [pendingForget, setPendingForget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const call = (action: string, args: object) => callPluginRpc('memory', 'desktop.botMemory', { botId, action, ...args });

  useEffect(() => {
    let current = true;
    setLoadError(false);
    setPage(null);
    void callPluginRpc('memory', 'desktop.botMemory', { botId, action: 'list', offset, query })
      .then(value => { if (current) setPage(value as Page); })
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
  function finish() {
    setEditor(null);
    setPendingForget(null);
    setOffset(0);
    setRefresh(n => n + 1);
  }
  const chats = page?.chats ?? [];
  const threadId = chats.find(row => row.id === source)?.id ?? chats[0]?.id;
  return <>
    <label className="bt-field">Search memories
      <input value={query} maxLength={200} onChange={e => { setQuery(e.target.value); setOffset(0); }} />
    </label>
    {loadError ? <div className="bt-row"><span role="alert">Couldn’t load memories. Enable the Memory plugin and update Zana for bot-specific notes.</span>
      <a href="/settings/plugins/memory">Open Memory settings</a>
      <button className="bt-btn" onClick={() => setRefresh(n => n + 1)}>Retry</button></div>
      : !page ? <p className="bt-empty-line">Loading memories…</p>
      : !page.memories.length && <p className="bt-empty-line">{offset ? 'No memories on this page.' : query ? 'No matching memories.' : 'No memories yet.'}</p>}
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
    {!editor && threadId && <div className="bt-row">
      <div className="bt-field">
        <span>Source conversation</span>
        <PopoverPicklist ariaLabel="Source conversation" className="bt-picker" value={threadId}
          options={chats.map(chat => ({ value: chat.id, label: chat.title }))} onChange={setSource} />
      </div>
      <button className="bt-btn" disabled={busy} onClick={() => void run(async () => {
        const { details } = await call('draft', { sourceThreadId: threadId }) as { details: string };
        setPendingForget(null);
        setEditor({ name: '', summary: '', details, sourceThreadId: threadId });
      })}>Remember last reply</button>
    </div>}
    {editor && <form className="bt-memory" onSubmit={event => { event.preventDefault(); void run(async () => {
      if (editor.note) await call('update', { id: editor.note.id, version: editor.note.version, summary: editor.summary, details: editor.details });
      else await call('save', { name: editor.name, summary: editor.summary, details: editor.details, sourceThreadId: editor.sourceThreadId });
      finish();
    }); }}>
      {!editor.note && <label className="bt-field">Memory name<input value={editor.name} required maxLength={80}
        pattern="[a-z0-9][a-z0-9._\-]*" placeholder="meeting-preferences" onChange={e => setEditor({ ...editor, name: e.target.value })} /></label>}
      <label className="bt-field">Summary<input value={editor.summary} required maxLength={400} onChange={e => setEditor({ ...editor, summary: e.target.value })} /></label>
      <label className="bt-field">Details<textarea value={editor.details} required maxLength={16000} onChange={e => setEditor({ ...editor, details: e.target.value })} /></label>
      <div className="bt-row"><button type="submit" className="bt-btn" disabled={busy}>Save memory</button>
        <button type="button" className="bt-btn" disabled={busy} onClick={() => { setEditor(null); setError(''); }}>Cancel</button></div>
    </form>}
    {error && <div className="bt-row"><span role="alert">{error}</span><button className="bt-btn" disabled={busy} onClick={() => {
      setError(''); setEditor(null); setPendingForget(null); setRefresh(n => n + 1);
    }}>Reload memories</button></div>}
    <details className="bt-memory"><summary>CLI command</summary><code>zcc memory search bot:{botId} --scope all</code></details>
  </>;
}
