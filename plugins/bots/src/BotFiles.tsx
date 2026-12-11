import { useEffect, useRef, useState } from 'react';
import { FileText, RefreshCw } from 'lucide-react';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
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
  const source = page?.sources.find(row => row.threadId === page.threadId);
  return <details className="bt-card bt-sec bt-memory bt-library-disclosure">
    <summary><span className="bt-row-title bt-grow">Files</span><span className="bt-sub">
      {busy ? 'Loading…' : error ? 'Unavailable' : displayed
        ? `${page.files.length}${page.truncated ? '+' : ''} ${page.files.length === 1 && !page.truncated ? 'file' : 'files'}${source ? ' in ' + source.title : ''}` : 'No files'}
    </span></summary>
    <div>
      <div className="bt-row">
        {page && page.sources.length > 0 && <div className="bt-form-row bt-grow">
          <span>Files from</span>
          <PopoverPicklist ariaLabel="Files from" className="bt-picker" value={selected || page.threadId || ''}
            options={page.sources.map(source => ({ value: source.threadId, label: source.kind === 'job' ? 'Job · ' + source.title : source.title }))}
            disabled={opening} onChange={setSelected} />
        </div>}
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
    </div>
  </details>;
}
