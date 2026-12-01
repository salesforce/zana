import { useEffect, useRef, useState } from 'react';
import { FileText, RefreshCw } from 'lucide-react';
import { useRpc, useZccNavigate } from '@zana-ai/zcc-plugin-sdk/app';
import type { BotFilePage } from './bot-files.js';

export function BotFiles({ botId }: { botId: string }) {
  const rpc = useRpc();
  const navigate = useZccNavigate();
  const [selected, setSelected] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState<BotFilePage | null>(null);
  const [busy, setBusy] = useState(true);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);
  useEffect(() => {
    let current = true;
    active.current = true;
    setBusy(true);
    setError('');
    rpc.call('files', { bot: botId, ...(selected && { threadId: selected }) }).then(result => {
      if (current) {
        const next = result as BotFilePage;
        setPage(next);
        setError(next.filesError ?? '');
      }
    }).catch(cause => {
      if (current) { setPage(null); setError(cause instanceof Error ? cause.message : String(cause)); }
    }).finally(() => { if (current) setBusy(false); });
    return () => { current = false; active.current = false; };
  }, [rpc, botId, selected, refresh]);

  async function open(path: string) {
    if (!page?.threadId || opening) return;
    setOpening(true);
    setError('');
    try {
      const result = await rpc.call('openFile', { bot: botId, threadId: page.threadId, path }) as { threadId: string };
      if (active.current) navigate.toThread(result.threadId);
    } catch (cause) {
      if (active.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally { if (active.current) setOpening(false); }
  }
  const displayed = !busy && page && (!selected || selected === page.threadId);
  return <div>
    <div className="bt-row">
      {Boolean(page?.sources.length) && <label className="bt-form-row bt-grow">Files from
        <select value={selected || page?.threadId || ''} disabled={opening} onChange={event => setSelected(event.target.value)}>
          {page?.sources.map(source => <option key={source.threadId} value={source.threadId}>
            {source.kind === 'job' ? 'Job · ' : ''}{source.title}
          </option>)}
        </select>
      </label>}
      <button type="button" className="bt-btn is-sm" aria-label="Refresh files" disabled={busy || opening}
        onClick={() => setRefresh(value => value + 1)}><RefreshCw size={14} aria-hidden="true" /></button>
    </div>
    {busy && <p className="bt-empty-line" role="status">Loading files…</p>}
    {error && <p className="bt-empty-line" role="alert">{error}</p>}
    {displayed && <>
      {page.files.map(file => <button type="button" key={file.path} className="bt-conversation" disabled={opening}
        onClick={() => void open(file.path)}><FileText size={15} aria-hidden="true" /><span>{file.path}</span></button>)}
      {!page.files.length && !error && <p className="bt-empty-line">{page.threadId ? 'No files saved in this conversation.' : 'No conversations with saved files yet.'}</p>}
      {page.truncated && <p className="bt-sub">Showing a limited list of saved files.</p>}
      {page.threadId && <button type="button" className="bt-btn is-ghost" onClick={() => navigate.toThread(page.threadId!)}>Open conversation</button>}
    </>}
  </div>;
}
