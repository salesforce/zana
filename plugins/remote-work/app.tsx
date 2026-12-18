import { Rooms, ShareThreadAction, TeamShortcut, useLink } from './rooms.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { callPluginRpc, definePluginApp, requestApproval, type PluginApprovalRequest } from '@zana-ai/zcc-plugin-sdk/app';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import type { Command } from '../../services/remote-compute/device.js';
import type { Snapshot } from './server.js';

const styles = `
.rw-page{height:100%;overflow:auto;color:var(--text-primary);font-size:13px;line-height:1.5;overflow-wrap:anywhere}
.rw-page section{max-width:860px;padding:24px clamp(14px,4vw,42px);margin:auto}
.rw-page h1{font-size:22px;margin:0}.rw-page h2{font-size:15px;margin:24px 0 8px}
.rw-page header,.rw-page article,.rw-page footer{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.rw-page article{border-bottom:1px solid var(--border);padding:12px 0}.rw-page article>div,.rw-page header>div{flex:1;min-width:150px}
.rw-page small,.rw-page p{display:block;color:var(--text-muted);margin:4px 0}.rw-page small{font-size:12px}
.rw-page form{margin-top:18px;padding:16px;border-radius:12px;background:var(--bg-elevated);border:1px solid var(--border)}
.rw-page label{display:block;font-weight:500}.rw-page textarea,.rw-page input,.rw-page button{font:inherit;color:inherit;max-width:100%;box-sizing:border-box;border-radius:7px;border:1px solid var(--border-strong);padding:7px 11px;background:var(--bg-base)}
.rw-page textarea{width:100%;resize:vertical;display:block;margin:7px 0 12px}.rw-page input{display:block;width:100%}
.rw-page button{cursor:pointer}.rw-page button:disabled{opacity:.5;cursor:default}.rw-page button:hover:not(:disabled){border-color:var(--accent-blue)}
.rw-page .rw-primary{background:var(--accent-blue,#3977d3);color:white;border-color:transparent;margin-left:auto}
.rw-page .rw-team{padding:16px;margin:20px 0;background:var(--bg-elevated);border:1px solid var(--border);border-radius:12px}
.rw-page .rw-team b{font-size:15px}
.rw-page .rw-note{padding:10px 12px;border-left:3px solid var(--accent-blue);margin:14px 0;background:var(--bg-elevated)}
.rw-page .rw-note:empty{display:none}.rw-page footer{margin-top:12px}.rw-page time{color:var(--text-muted)}
`;
const choices = [{ value: 'now', label: 'Run now' }, { value: 'once', label: 'Once (UTC)' }, { value: 'repeat', label: 'Repeat' }] as const;
const localTime = (stamp: number) => new Date(stamp).toLocaleString();

function RemoteHome({pluginId}: {pluginId: string}) {
  const {link,retry} = useLink(pluginId);
  if (link === undefined) return null;
  const shortcut = <TeamShortcut link={link}/>;
  if (link && !link.hasDevice) return <div className="rw-page"><style>{styles}</style><section>
    <header><div><h1>Remote work</h1></div><button onClick={retry}>Refresh</button></header>
    {shortcut}
    <h2>Personal runs</h2><p>Pair a device in Remote work settings to manage personal runs and automations.</p>
  </section></div>;
  return <Panel pluginId={pluginId} shortcut={shortcut} onRefresh={retry}/>;
}

export function Panel({ pluginId, shortcut, onRefresh }: { pluginId: string; shortcut?: React.ReactNode; onRefresh?: () => void }) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [when, setWhen] = useState<typeof choices[number]['value']>('now');
  const [at, setAt] = useState('');
  const [cron, setCron] = useState('0 2 * * 1-5');
  const [zone, setZone] = useState('UTC');
  const [pending, setPending] = useState<Extract<Command, { action: 'submit' }>>();
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++seq.current;
    try {
      const data = await callPluginRpc(pluginId, 'desktop.status') as Snapshot;
      if (seq.current !== current) return;
      setSnapshot(data);
      setError('');
    } catch {
      if (seq.current === current) {
        setSnapshot(undefined);
        setError('Unable to connect. Check the private tunnel, paired Project and device key in plugin settings.');
      }
    }
  }, [pluginId]);
  useEffect(() => {
    void refresh();
    const interval = setInterval(() => { if (!document.hidden) void refresh(); }, 15000);
    return () => { clearInterval(interval); seq.current++; };
  }, [refresh]);
  useEffect(() => {
    if (busy || !pending || !snapshot) return;
    const id = pending.input.requestId;
    if (snapshot.runs.some(run => run.id === id) || snapshot.schedules.some(row => row.requestId === id)) {
      setPending(undefined);
      setInstructions('');
      setNotice(`Receipt confirmed · ${id}. No retry needed.`);
    }
  }, [busy, pending, snapshot]);

  async function apply(request: Command) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    let dispatched = false;
    try {
      const review = await callPluginRpc(pluginId, 'desktop.review', request) as PluginApprovalRequest;
      const approval = await requestApproval(pluginId, review);
      if (!approval.approved) { setNotice('Not approved. Nothing was sent.'); return; }
      dispatched = true;
      if (request.action === 'submit') setPending(request);
      const { id } = await callPluginRpc(pluginId, 'desktop.execute', { request, token: approval.token }) as { id: string };
      if (request.action === 'submit') { setPending(undefined); setInstructions(''); }
      setNotice(`Request acknowledged · ${id}. Check the status below.`);
    } catch {
      setNotice(dispatched ? 'Acknowledgement missing. Check the original receipt before starting new work.' : 'Cannot review this request. Check the timing, connection and destination.');
    } finally { await refresh(); setBusy(false); }
  }

  const operate = snapshot?.access === 'operate';
  const blocked = busy || !operate || snapshot?.frozen;
  return <div className="rw-page"><style>{styles}</style><section>
    <header><div><h1>Remote work</h1><small>{snapshot ? `${snapshot.projectName} · ${snapshot.target.id}` : 'Private controller'}</small></div>
      <button disabled={busy} onClick={() => { onRefresh?.(); void refresh(); }}>Refresh</button></header>
    {shortcut}
    <div className="rw-note" role="status">{error || notice}</div>
    {pending && <div className="rw-note">Unconfirmed receipt · {pending.input.requestId}
      <p>Only retry this same receipt. The controller deduplicates submissions.</p>
      <button disabled={blocked || snapshot?.target.revision !== pending.input.revision} onClick={() => apply(pending)}>Review same request</button>
    </div>}
    {snapshot && <>
      <article><div><b>{snapshot.target.description}</b>
        <small>{snapshot.frozen ? 'Admission frozen' : operate ? 'Paired for operation' : 'Monitor only'} · Expires {localTime(snapshot.expires)}</small></div></article>
      {operate && !pending && <form onSubmit={event => {
        event.preventDefault();
        const timing = when === 'once' ? { at: new Date(`${at}Z`).toISOString() } : when === 'repeat' ? { cron, timezone: zone } : undefined;
        void apply({ action: 'submit', input: { requestId: crypto.randomUUID(), target: snapshot.target.id,
          revision: snapshot.target.revision, prompt: instructions, timing } });
      }}>
        <label>Instructions<textarea rows={3} required maxLength={200} disabled={busy} value={instructions} onChange={event => setInstructions(event.target.value)} placeholder="Describe the work and the result you want." /></label>
        <p>Up to 200 characters. The controller runs this work even when Zana is closed. Provider charges may apply.</p>
        <footer><PopoverPicklist ariaLabel="When to run" options={choices} value={when} onChange={setWhen} disabled={busy} />
          {when === 'once' && <label>Start (UTC)<input required type="datetime-local" value={at} onChange={event => setAt(event.target.value)} /></label>}
          {when === 'repeat' && <><label>Five-field cron<input required maxLength={100} value={cron} onChange={event => setCron(event.target.value)} /></label>
            <label>Timezone<input required maxLength={80} value={zone} onChange={event => setZone(event.target.value)} /></label></>}
          <button className="rw-primary" disabled={blocked || !instructions.trim()}>Review {when === 'now' ? 'run' : 'schedule'}</button>
        </footer>
      </form>}
      <h2>Automations · {snapshot.schedules.length}</h2>
      {!snapshot.schedules.length && <p>No remote schedules for this destination.</p>}
      {snapshot.schedules.map(row => <article key={row.requestId}><div>
        <b>{'at' in row.timing ? localTime(Date.parse(row.timing.at)) : `${row.timing.cron} · ${row.timing.timezone}`}</b>
        <small>{row.paused ? 'Paused' : row.next ? `Next: ${localTime(row.next)}` : 'Finished'} · {row.requestId}</small></div>
        {operate && row.next && <button disabled={busy || (row.paused && snapshot.frozen)} onClick={() => apply({ action: row.paused ? 'resume' : 'pause', id: row.requestId, next: row.next! })}>{row.paused ? 'Resume' : 'Pause'}</button>}
      </article>)}
      <h2>Runs · {snapshot.runs.length}</h2>
      <p>{snapshot.runs.length ? 'Open the private console for outputs and machine cleanup.' : 'No runs yet.'}</p>
      {snapshot.runs.map(run => <article key={run.id}><div><b>{run.phase} {run.machine && `· Machine ${run.machine}`}</b>
        <small>{localTime(run.due)} · {run.id}</small>{run.note && <small>{run.note}</small>}{run.schedule && <small>Schedule · {run.schedule}</small>}</div>
        {operate && (run.phase === 'queued' || (snapshot.target.stop && ['running', 'waiting'].includes(run.phase) && (!run.machine || run.machine === 'ready')))
          && <button disabled={busy} onClick={() => apply({ action: 'stop', id: run.id, phase: run.phase as 'queued' | 'waiting' | 'running' })}>Stop</button>}
      </article>)}
    </>}
  </section></div>;
}

export default definePluginApp(app => {
  app.slots.navPanel({ id: 'main', title: 'Remote work', icon: 'Cloud', component: RemoteHome });
  app.slots.experimental_threadHeaderAction({id:'share',title:'Share from this thread',component:ShareThreadAction});
  app.slots.experimental_projectMenuAction({
    id:'shared-threads',title:'Shared threads',icon:'Users',placement:'project',
    run:({projectId,toProject})=>{ if(projectId) toProject(projectId,{tabId:'rooms'}); }
  });
  app.slots.projectTab({ id: 'rooms', label: 'Shared threads', icon: 'Users', header: 'custom', statusbar: 'hidden', component: Rooms });
  app.slots.threadPanelAction({ id: 'rooms', title: 'Shared threads', icon: 'Users', layout: 'flush',
    scopes: ['thread', 'agent-session'], component: Rooms });
});
