import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { Section } from './BotSection.js';

type Startup = 'manual' | 'systemd' | 'launchd';
type Phase = 'enabling' | 'active' | 'disabling';
type Control = 'enable' | 'disable' | 'relaunch' | 'sync' | 'review' | 'clearTask';
const controlProgress: Record<Control, string> = {
  enable: 'Enabling autonomous scheduling…',
  disable: 'Disabling autonomous scheduling…',
  relaunch: 'Relaunching service…',
  sync: 'Reconnecting…',
  review: 'Clearing reviewed requests…',
  clearTask: 'Clearing the reviewed assignment request…'
};
export interface AutonomyLink {
  phase: Phase;
  ownerId: string;
  generation?: string;
  revision?: number;
  startup: Startup;
  lastSyncAt?: number;
  needsSync?: boolean;
  undelivered?: number;
}

interface Health extends Partial<AutonomyLink> {
  eligible: boolean;
  binding?: string;
  pendingManual?: string[];
  pendingTask?: { requestId: string; message: string };
  status: 'local' | 'unavailable' | 'uninstalled' | 'stopped' | 'ready' | 'offline' | 'changed';
  reason?: string;
}

const descriptions = {
  local: 'This bot uses the desktop scheduler.',
  unavailable: 'The remote service is unavailable.',
  uninstalled: 'The remote service is not installed.',
  stopped: 'The remote service is stopped.',
  ready: 'The remote service is ready.',
  offline: 'The machine is offline. Its service may still be running.',
  changed: 'The service identity changed. Verify the original machine and Project before reconnecting.'
};
const startupCopy = {
  manual: 'Manual startup · Relaunch the service after a reboot.',
  systemd: 'Automatic startup · The service starts with the systemd user session.',
  launchd: 'Automatic startup · The service starts when the macOS user signs in.'
};

/** Only poll a saved target while its settings or monitor is visible. */
export function useAutonomy(bot: string, link: AutonomyLink | undefined, remote: boolean, visible: boolean, route: string) {
  const rpc = useRpc();
  const [entry, setEntry] = useState<{ route: string; data: Health; draftKey?: string }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<Control>();
  const [checked, setChecked] = useState(false);
  const [revision, setRevision] = useState(0);
  const [recheck, setRecheck] = useState(0);
  const seq = useRef(0);
  const acting = useRef(false);
  const currentRoute = useRef<string | undefined>(route);
  useLayoutEffect(() => {
    currentRoute.current = route;
    return () => { currentRoute.current = undefined; };
  }, [route]);
  const snapshot = entry?.route === route ? entry.data : undefined;
  const binding = typeof snapshot?.binding === 'string' && snapshot.binding.trim() ? snapshot.binding : undefined;
  const accept = useCallback((data: Health) => {
    // Keep an uncertain request's key across a temporary outage. Only the
    // fresh, server-returned binding can ever be used for a mutation.
    setEntry(previous => ({ route, data, draftKey: data.binding ||
      (data.status === 'offline' && previous?.route === route ? previous.draftKey : undefined) }));
  }, [route]);
  const authorized = !!binding && !!snapshot?.eligible && !error && checked && visible;
  const enabled = remote || !!link;
  const refresh = useCallback(async () => {
    if (acting.current || currentRoute.current !== route) return;
    const request = ++seq.current;
    try {
      const data = await rpc.call('autonomyStatus', { bot }) as Health;
      if (request !== seq.current) return;
      accept(data);
      setChecked(true);
      setError('');
    } catch {
      if (request === seq.current) setError('Couldn’t check the service. Try again after reconnecting.');
    }
  }, [rpc, bot, accept, route]);
  useEffect(() => {
    if (!enabled || !visible) {
      setChecked(false);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await refresh();
      if (live) timer = setTimeout(poll, 15_000);
    };
    void poll();
    return () => { live = false; clearTimeout(timer); seq.current++; };
  }, [enabled, visible, refresh, link?.phase, link?.needsSync, recheck]);
  const control = async (action: Control, reviewed = binding) => {
    if (acting.current || currentRoute.current !== route || !authorized || reviewed !== binding) return;
    acting.current = true;
    seq.current++;
    setBusy(action);
    setError('');
    try {
      // The desktop IPC path signs the method and arguments, including the reviewed target.
      const data = await rpc.call('desktop.autonomyControl', { bot, action, binding }) as Health;
      if (currentRoute.current !== route) return;
      accept(data);
      setRevision(n => n + 1);
    } catch {
      // Raw remote exceptions can contain paths or authentication output.
      if (currentRoute.current === route) setError('Couldn’t confirm the change. Check service status before retrying.');
    } finally {
      acting.current = false;
      setBusy(undefined);
      // A realtime phase change can move the UI to a new route before this
      // RPC settles. Its initial poll was blocked by the pending action.
      if (currentRoute.current !== undefined && currentRoute.current !== route) setRecheck(n => n + 1);
    }
  };
  const phase = snapshot ? snapshot.phase : link?.phase;
  return { enabled, phase, busy, error, control, refresh, revision, snapshot, link, binding, authorized,
    draftKey: entry?.route === route ? entry.draftKey : undefined,
    undelivered: phase ? link?.undelivered ?? snapshot?.undelivered ?? 0 : 0,
    ready: authorized && snapshot?.status === 'ready' && phase === 'active' &&
      !(snapshot.needsSync ?? link?.needsSync) };
}

export type Autonomy = ReturnType<typeof useAutonomy>;

export function LastSync({ at }: { at?: number }) {
  const date = at ? new Date(at) : null;
  return <span className="bt-sub">{date && Number.isFinite(date.getTime())
    ? <>Last sync <time dateTime={date.toISOString()}>{date.toLocaleString()}</time></> : 'No sync recorded'}</span>;
}

export function ServicePanel({ state, settings, dirty, machine }: {
  state: Autonomy; settings?: boolean; dirty?: boolean; machine?: string;
}) {
  const [confirmation, setConfirmation] = useState<{ action: 'enable' | 'disable' | 'review'; binding: string; reviewed?: string }>();
  const { snapshot, link, error, phase, control, busy, refresh, authorized, binding } = state;
  const manual = phase === 'active' ? snapshot?.pendingManual ?? [] : [];
  const reviewKey = JSON.stringify(manual);
  const confirm = confirmation && confirmation.binding === binding &&
    (confirmation.action !== 'review' || (manual.length > 0 && confirmation.reviewed === reviewKey)) ? confirmation.action : undefined;
  const status = snapshot?.status;
  const startup = snapshot?.startup ?? link?.startup;
  const needsSync = snapshot?.needsSync ?? link?.needsSync;
  const pending = phase === 'enabling' || phase === 'disabling';
  const canEnable = snapshot?.eligible && status === 'ready';
  const canChange = !dirty && !busy && authorized && canEnable;
  const next = phase === 'active' || phase === 'disabling' ? 'disable' : 'enable';
  const action = next === 'enable' ? 'Enable' : 'Disable';
  useEffect(() => setConfirmation(undefined), [phase, dirty, machine, status, binding, reviewKey]);
  if (!state.enabled || (!phase && status === 'local')) return null;
  if (!settings && !phase) return null;
  return (
    <Section label={settings ? 'Autonomous scheduling' : 'Remote service'}>
      <div className="bt-inset bt-owner">
        <div className="bt-target-head">
          <strong>{phase === 'active' ? 'Autonomous' : pending ? 'Change pending' : 'Desktop scheduling'}{machine && ' · ' + machine}</strong>
          {phase && <LastSync at={snapshot?.lastSyncAt ?? link?.lastSyncAt} />}
        </div>
        <div role="status" className="bt-sub">{busy ? controlProgress[busy]
          : error ? 'Current service state unknown.' : status ? descriptions[status] : 'Checking service…'}</div>
        {snapshot?.reason && <p>{snapshot.reason}</p>}
        {snapshot?.eligible && !binding && (status === 'ready' || status === 'stopped') &&
          <p role="alert">This target hasn’t been verified. Check status before making changes.</p>}
        {startup && <p className="bt-sub">{startupCopy[startup]}</p>}
        {needsSync && <p role="alert">Changes haven’t synced. Previous schedules may still run. Reconnect to send the changes.</p>}
        {settings && <p>AI routines and assignments from Monitor run on the remote machine even when Zana is closed. Home and topics continue to use the normal chat interface.</p>}
        {status === 'uninstalled' && <div className="bt-owner-setup">
          <p>On the remote machine, run these commands from a trusted Zana installation. Replace the path with your Project’s absolute checkout path.</p>
          <code className="bt-owner-command">node scripts/bot-owner.mjs install --project /absolute/checkout</code>
          <code className="bt-owner-command">node scripts/bot-owner.mjs start</code>
        </div>}
        {settings && phase && <p className="bt-sub">Disable autonomous scheduling before moving or deleting this bot.</p>}
        {settings && phase === 'active' && snapshot?.pendingTask && <p role="alert">
          An assignment is unconfirmed. Open Monitor to retry it or review and clear its saved request before disabling autonomous scheduling.
        </p>}
        {settings && dirty && <p className="bt-sub">Save or cancel your changes before changing scheduling.</p>}
        {pending && <p>The previous {phase === 'enabling' ? 'activation' : 'deactivation'} is unconfirmed. Check service status before retrying in Settings.</p>}
        {manual.length > 0 && <div role="group" aria-label="Unconfirmed manual runs">
          <p><strong>Unconfirmed manual runs</strong></p>
          <ul>{manual.map((name, index) => <li key={index}>{name}</li>)}</ul>
          <p>Choosing <strong>Run now</strong> again reuses the same request for each routine. Check the remote history in Monitor before clearing these requests.</p>
        </div>}
        {error && <p role="alert">{error}</p>}
        {confirmation && confirm && (confirm === 'review' || confirm === next || phase === 'enabling') && canChange ? <div role="group"
          aria-label={confirm === 'review' ? 'Confirm clearing reviewed requests' : 'Confirm scheduling change'}>
          <p>{confirm === 'review'
            ? 'Clearing these requests leaves previous work and history intact. It starts no work. The next Run now creates a new request and could repeat an earlier action.'
            : confirm === 'enable'
            ? 'The remote service will own these schedules and run jobs using the accounts available to this Project and the saved AI permissions. Keep this machine running.'
            : 'The remote service must confirm it stopped scheduling before the desktop takes over. Future runs will need Zana open.'}</p>
          <div className="bt-owner-actions">
            <button type="button" autoFocus className="bt-btn" onClick={() => setConfirmation(undefined)}>Cancel</button>
            <button type="button" className="bt-btn is-primary" onClick={() => { setConfirmation(undefined); void control(confirm, confirmation.binding); }}>
              {confirm === 'review' ? 'Clear reviewed requests' : 'Confirm ' + confirm}
            </button>
          </div>
        </div> : <div className="bt-owner-actions">
          {manual.length > 0 && <button type="button" className="bt-btn" disabled={!canChange}
            onClick={() => binding && setConfirmation({ action: 'review', binding, reviewed: reviewKey })}>Review unconfirmed runs</button>}
          {settings && (phase || canEnable) && <button type="button"
            disabled={!canChange || (phase === 'active' && (!!snapshot?.pendingTask || manual.length > 0))} className="bt-btn"
            onClick={() => binding && setConfirmation({ action: next, binding })}>{pending ? 'Retry ' + next : action + ' autonomous scheduling'}</button>}
          {settings && phase === 'enabling' && <button type="button" disabled={!canChange} className="bt-btn"
            onClick={() => binding && setConfirmation({ action: 'disable', binding })}>Cancel transfer</button>}
          {status === 'stopped' && <button type="button" className="bt-btn" disabled={!!busy || !authorized} onClick={() => void control('relaunch')}>Relaunch service</button>}
          {phase === 'active' && authorized && status !== 'changed' && status !== 'stopped'
            ? <button type="button" disabled={!!busy} className="bt-btn" onClick={() => void control('sync')}>Reconnect</button>
            : <button type="button" className="bt-btn" disabled={!!busy} onClick={() => void refresh()}>Check status</button>}
        </div>}
      </div>
    </Section>
  );
}
