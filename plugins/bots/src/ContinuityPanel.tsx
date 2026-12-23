import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Laptop, RefreshCw, Server } from 'lucide-react';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { useRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { Section } from './BotSection.js';
import type { ContinuityView } from './continuity-types.js';

type Submission = NonNullable<ContinuityView['pending']>;
type Policy = NonNullable<ContinuityView['returnMode']>;
export type Change =
  | { action: 'activate'; textRoutineIds?: string[] }
  | { action: 'sync' | 'pause' | 'resume' | 'retire' | 'clearPending' }
  | { action: 'transfer' | 'revoke'; targetId: string }
  | { action: 'policy'; returnMode: Policy }
  | { action: 'cancel'; workId: string }
  | { action: 'resolve'; workId: string; evidence: string }
  | ({ action: 'submit' } & Submission);

export const continuityCss = `
.bt-continuity { overflow-wrap:anywhere }
.bt-continuity .bt-btn,.bt-continuity .bt-chip {white-space:normal;max-width:100%}
.bt-continuity .bt-chip {display:inline-flex;align-items:center;gap:4px;line-height:17px}
.bt-continuity .bt-chip[data-tone=live] {color:color-mix(in srgb,var(--success,#35b67e) 68%,var(--text-primary));background:color-mix(in srgb,var(--success,#35b67e) 11%,transparent)}
.bt-continuity .bt-chip[data-tone=attention] {color:color-mix(in srgb,var(--accent-gold,#d68a10) 68%,var(--text-primary));background:color-mix(in srgb,var(--accent-gold,#d68a10) 12%,transparent)}
.bt-continuity .bt-c-state {border-radius:8px;background:color-mix(in srgb,var(--accent-blue) 5%,transparent)}
.bt-continuity .bt-c-state strong {font-size:15px;font-weight:550}
.bt-continuity .bt-c-routines {flex:1 1 100%}
.bt-continuity .bt-c-routines legend {font-weight:550;padding:0 0 3px}
.bt-continuity .bt-c-routines label {display:flex;align-items:center;gap:8px;min-height:32px}
.bt-continuity .bt-c-routines input {margin:0;flex:none;width:16px;height:16px;accent-color:var(--accent-blue)}
.bt-continuity .bt-c-state .bt-dot {margin-right:8px}
.bt-continuity .bt-c-line,.bt-continuity .bt-c-actions {display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px}
.bt-continuity .bt-c-line {justify-content:space-between}
.bt-continuity .bt-c-actions {margin-top:10px}
.bt-continuity p {margin:6px 0 0}
.bt-continuity .bt-c-prompt {padding:10px 12px;border:1px solid var(--border);border-radius:8px;flex:1 1 100%;min-width:0;background:var(--bg-base);color:var(--text-primary)}
.bt-continuity .bt-c-prompt p:first-child {margin-top:0}
.bt-continuity .bt-c-device {display:flex;align-items:center;gap:12px}
.bt-continuity .bt-c-device > svg {flex:none;color:var(--text-muted)}
.bt-continuity .bt-c-copy {white-space:pre-wrap}
.bt-continuity .bt-c-time {font-variant-numeric:tabular-nums}
.bt-continuity .bt-c-text {display:block;box-sizing:border-box;min-width:0;width:100%;resize:vertical;margin-top:6px}
.bt-continuity .bt-c-list {padding-left:20px;margin:8px 0 0}
.bt-continuity summary {cursor:pointer}
.bt-continuity .bt-c-ledger summary {list-style:none}
.bt-continuity .bt-c-ledger summary::-webkit-details-marker {display:none}
.bt-continuity .bt-c-ledger .bt-row-title {display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.bt-continuity .bt-c-ledger[open] .bt-row-title {display:block}
.bt-continuity .bt-c-ledger[open] .bt-c-arrow {transform:rotate(90deg)}
.bt-continuity .bt-c-ledger[open] summary {background:var(--bg-hover)}
.bt-continuity .bt-c-ledger summary:hover {background:var(--bg-hover)}
.bt-continuity .bt-c-ledger time {display:inline}
.bt-continuity .bt-c-evidence {display:block;margin-top:8px}
.bt-continuity .bt-c-submit {min-width:0;flex:1 1 150px}
.bt-continuity .bt-c-message {min-height:58px}
@container bot-page (max-width:400px) {
  .bt-continuity .bt-c-device>svg {display:none}
  .bt-continuity .bt-c-device {gap:6px}
  .bt-continuity .bt-c-ledger summary .bt-grow {flex:1 1 60%}
  .bt-continuity .bt-c-line .bt-c-time {flex-basis:100%}
}
`;

function projection(value: unknown): ContinuityView {
  const data = value as ContinuityView;
  if (!data || !Array.isArray(data.devices) || !Array.isArray(data.items) || !Array.isArray(data.events)
    || !Array.isArray(data.blocked) || typeof data.connected !== 'boolean' || typeof data.installed !== 'boolean'
    || typeof data.activated !== 'boolean' || typeof data.retired !== 'boolean' || typeof data.paused !== 'boolean') {
    throw new Error('Invalid failover status');
  }
  return data;
}

/** Read-only status drives both the main Bots view and the responsive thread profile. */
export function useContinuity(bot: string, enabled: boolean, linked: boolean, scope: string) {
  const rpc = useRpc();
  const [entry, setEntry] = useState<{ scope: string; data: ContinuityView }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);
  const [retry, setRetry] = useState<Submission>();
  const generation = useRef(0);
  const writing = useRef(false);
  const route = useRef(scope);
  const mounted = useRef(false);
  const view = entry?.scope === scope ? entry.data : undefined;
  const managed = linked || !!view && !view.retired && (!!view.phase || view.activated);
  const online = enabled && checked && !error && !!view?.connected;
  const binding = online && view?.role === 'controller' && (!view.retired || view.phase === 'retiring') && view.installed &&
    typeof view.binding === 'string' && view.binding.trim() ? view.binding : undefined;

  useLayoutEffect(() => {
    mounted.current = true;
    route.current = scope;
    setRetry(undefined);
    setError('');
    setChecked(false);
    return () => { mounted.current = false; generation.current++; };
  }, [scope]);
  const refresh = useCallback(async () => {
    if (writing.current || !enabled || route.current !== scope) return;
    const seq = ++generation.current;
    try {
      const data = projection(await rpc.call('continuityStatus', { bot }));
      if (generation.current !== seq) return;
      setEntry({ scope, data });
      setError('');
    } catch {
      if (generation.current === seq) setError('Couldn’t verify which machine is active. Check the connection and retry.');
    } finally {
      if (generation.current === seq) setChecked(true);
    }
  }, [bot, enabled, rpc, scope]);
  useEffect(() => {
    if (!enabled) { setChecked(false); return; }
    if (busy) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await refresh();
      if (alive) timer = setTimeout(poll, 10_000);
    };
    void poll();
    return () => { alive = false; generation.current++; clearTimeout(timer); };
  }, [enabled, refresh, busy, linked]);

  const [feedback, setFeedback] = useState('');
  const control = async (change: Change, reviewed = binding) => {
    if (writing.current || !binding || reviewed !== binding || route.current !== scope) return false;
    writing.current = true;
    generation.current++;
    setBusy(true);
    setFeedback('');
    try {
      // The normal desktop IPC path signs the exact reviewed action and binding.
      const data = projection(await rpc.call('desktop.continuityControl', { bot, binding, ...change }));
      if (!mounted.current || route.current !== scope) return false;
      setEntry({ scope, data });
      if (change.action === 'submit' || change.action === 'clearPending') setRetry(undefined);
      setFeedback(change.action === 'submit' ? 'Request accepted. Follow its progress in Monitor.'
        : change.action === 'clearPending' ? 'Reviewed request cleared. No new work started.' : '');
      return true;
    } catch {
      if (mounted.current && route.current === scope) {
        if (change.action === 'submit') {
          const { action: _, ...request } = change;
          setRetry(request);
        }
        setFeedback('Couldn’t confirm the change. Check the current status before trying again.');
        setChecked(false);
      }
      return false;
    } finally {
      writing.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  return { view, managed, refresh, error, online, checked, binding, busy, control, feedback, setFeedback,
    retry: view?.pending ?? retry, discardRetry: () => { setRetry(undefined); setFeedback(''); }, canChange: !!binding && !busy };
}

export type Continuity = ReturnType<typeof useContinuity>;

export function stamp(at?: number) {
  if (!at || !Number.isFinite(new Date(at).getTime())) return 'Never';
  const date = new Date(at);
  return <time className="bt-c-time" dateTime={date.toISOString()}>{date.toLocaleString()}</time>;
}

export function machineName(view: ContinuityView, id?: string | null) {
  return view.devices.find(device => device.id === id)?.name ?? 'Unknown machine';
}

function headline(state: Continuity) {
  const v = state.view;
  if (state.error) return 'Status unavailable';
  if (!v) return 'Checking failover…';
  if (v.retired && v.phase !== 'retiring') return 'Laptop only';
  if (!v.installed) return state.managed ? 'Device setup unavailable' : 'Failover is off';
  if (!state.online) return state.checked ? 'Coordinator unavailable' : 'Checking failover…';
  if (v.phase === 'retiring') return 'Returning to laptop only';
  if (v.phase === 'activating') return 'Activation needs confirmation';
  if (!v.activated) return 'Ready to set up';
  if (v.paused) return 'Automation paused';
  if (v.drainingTo) return 'Transferring to ' + machineName(v, v.drainingTo);
  if (!v.ownerId) return 'Waiting for an active machine';
  return machineName(v, v.ownerId) + ' is active';
}

export function ConfirmChange({ state, command, label, confirm, children, disabled, danger = false }: {
  state: Continuity; command: Change; label: string; confirm: string; children: ReactNode; disabled?: boolean; danger?: boolean;
}) {
  const [review, setReview] = useState<string>();
  const available = state.canChange && !disabled;
  const key = JSON.stringify([state.binding, command, label]);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!available || key !== review) setReview(undefined); }, [available, key]);
  const close = () => { setReview(undefined); trigger.current?.focus(); };
  const open = available && review === key;
  return <>
    <button type="button" className={'bt-btn is-sm' + (danger ? ' is-danger' : '')}
      disabled={!available} ref={trigger} aria-expanded={open} onClick={() => setReview(open ? undefined : key)}>{label}</button>
    {open && <div className="bt-c-prompt" role="group" aria-label={confirm} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); close(); }
    }}>
      {children}
      <div className="bt-c-actions">
        <button type="button" className="bt-btn is-sm" autoFocus onClick={close}>Cancel</button>
        <button type="button" className={'bt-btn is-sm ' + (danger ? 'is-danger' : 'is-primary')} onClick={() => {
          close();
          void state.control(command, state.binding);
        }}>{confirm}</button>
      </div>
    </div>}
  </>;
}

function Devices({ state, view, settings, disabled }: {
  state: Continuity; view: ContinuityView; settings: boolean; disabled: boolean;
}) {
  return <Section label="Machines" action={<span className="bt-sub">In order of preference</span>}>
    {[...view.devices].sort((a, b) => a.priority - b.priority).map(device => {
      const current = view.ownerId === device.id && view.activated && !view.paused;
      const Here = device.priority === 0 ? Laptop : Server;
      const label = device.revoked ? 'Revoked' : !state.online ? 'Unverified' : current ? 'Active'
        : !device.lastSeenAt ? 'Not connected' : !device.ready ? 'Unavailable'
        : view.drainingTo === device.id ? 'Receiving handoff' : 'Standby';
      return <div className="bt-inset" key={device.id}>
        <div className="bt-c-device">
          <Here aria-hidden="true" size={19} />
          <div className="bt-grow"><strong className="bt-row-title">{device.name}</strong>
            <span className="bt-sub">{device.priority ? 'Backup ' + device.priority : 'Preferred machine'}
              {device.id === view.deviceId && ' · This machine'}</span>
            <span className="bt-sub">Last seen {stamp(device.lastSeenAt)}</span>
          </div>
          <span className="bt-chip" data-tone={label === 'Active' ? 'live' : undefined}>{label}</span>
        </div>
        {view.activated && !device.revoked && view.role === 'controller' && (!current || settings && device.priority > 0) &&
          <div className="bt-c-actions">
            {!current && <ConfirmChange state={state} command={{ action: 'transfer', targetId: device.id }}
              disabled={disabled || !view.ownerId || !device.ready || view.paused || !!view.drainingTo}
              label={'Transfer to ' + device.name} confirm="Confirm transfer">
              <p>Ask the current machine to finish or safely pause its work before {device.name} takes over.</p>
            </ConfirmChange>}
            {settings && device.priority > 0 && <ConfirmChange state={state} danger command={{ action: 'revoke', targetId: device.id }}
              disabled={disabled} label={'Revoke ' + device.name} confirm="Confirm revocation">
              <p>Remove {device.name} from failover. It will lose access to future work. Already downloaded data may remain on that machine.</p>
            </ConfirmChange>}
          </div>}
      </div>;
    })}
  </Section>;
}

function PolicyControl({ state, view, disabled }: { state: Continuity; view: ContinuityView; disabled: boolean }) {
  const [next, setNext] = useState<Policy>();
  useEffect(() => setNext(undefined), [state.binding]);
  return <Section label="When the laptop returns">
    <div className="bt-form-row settings-field">
      <span>Return policy</span>
      <PopoverPicklist ariaLabel="Return policy" className="bt-picker" value={next ?? view.returnMode ?? 'automatic'}
        disabled={disabled || !state.canChange}
        options={[{ value: 'automatic', label: 'Automatic after sync' }, { value: 'manual', label: 'Wait for me' }]}
        onChange={value => setNext(value)} />
    </div>
    <div className="bt-inset">
      <span className="bt-sub">{(next ?? view.returnMode) === 'manual'
        ? 'The backup stays active until you request a transfer.'
        : 'After two healthy minutes and a full sync, the backup finishes or pauses its work and hands control back.'}</span>
      {next && next !== view.returnMode && <div className="bt-c-actions">
        <button type="button" className="bt-btn is-sm" onClick={() => setNext(undefined)}>Discard</button>
        <button type="button" className="bt-btn is-sm is-primary" disabled={!state.canChange || disabled}
          onClick={() => void state.control({ action: 'policy', returnMode: next })}>Save return policy</button>
      </div>}
    </div>
  </Section>;
}

// The parent keys this form to the exact signed review and displayed list.
// A changed scope, lost connection or tab switch discards every approval.
function Activation({ state, view, dirty }: { state: Continuity; view: ContinuityView; dirty: boolean }) {
  const [selected, setSelected] = useState<string[]>([]);
  const routines = view.textRoutines ?? [];
  const approved = routines.filter(routine => selected.includes(routine.id));
  return <>
    {routines.length > 0 && <fieldset className="bt-c-routines" disabled={dirty || !state.canChange}>
      <legend>Text-only routines</legend>
      <span className="bt-sub">Select only routines that can run without tools. Unselected routines and work that requires tools stay paused.</span>
      {routines.map(routine => <label key={routine.id}>
        <input type="checkbox" checked={selected.includes(routine.id)}
          onChange={event => {
            const checked = event.target.checked;
            setSelected(ids => checked ? [...ids, routine.id] : ids.filter(id => id !== routine.id));
          }} />
        {routine.name}
      </label>)}
    </fieldset>}
    <ConfirmChange state={state} command={{ action: 'activate', ...(approved.length > 0 && { textRoutineIds: approved.map(r => r.id) }) }}
      disabled={dirty} label={view.phase === 'activating' ? 'Retry activation' : 'Enable failover'} confirm="Confirm activation">
      <p>Finish active work and resolve pending requests before enabling failover.</p>
      <p>Text requests use GPT-5.4 mini with Codex or Haiku with Claude, based on the Home provider. Other providers can use reminders only.</p>
      <p>Share the approved assistant profile, scoped memory, visible history and eligible schedules with the enrolled machines. Shared data is encrypted.</p>
      <p>Interactive tool sessions, shell jobs and unsupported connectors such as Gmail and webhooks will pause. Shared requests use text-only inference and at most one approved text file.</p>
      {routines.length > 0 && (approved.length > 0 ? <>
        <p><strong>Approved for text-only work</strong></p>
        <ul className="bt-c-list">{approved.map(routine => <li key={routine.id}>{routine.name}</li>)}</ul>
      </> : <p>No existing AI routines will run during failover.</p>)}
    </ConfirmChange>
  </>;
}

export function MachinesPanel({ state, settings = false, overview = false, dirty = false, openMonitor }: {
  state: Continuity; settings?: boolean; overview?: boolean; dirty?: boolean; openMonitor?: () => void;
}) {
  const { view: v, managed, busy, online, canChange } = state;
  const canRetire = !!v?.paused && !state.retry && v.items.every(item => ['cancelled', 'completed'].includes(item.status));
  const active = online && v?.activated && !v.paused && !!v.ownerId;
  const setup = v && !v.installed && !managed;
  return <div className="bt-continuity">
    <Section label="Failover" action={<button type="button" className="bt-btn is-sm is-ghost" disabled={busy}
      aria-label="Refresh failover status" onClick={() => void state.refresh()}>
      <RefreshCw aria-hidden="true" size={14} />{state.error || v?.installed && !online ? 'Retry' : 'Check status'}
    </button>}>
      <div className="bt-inset bt-c-state">
        <div className="bt-c-line">
          <strong role="status"><span className="bt-dot" data-state={active ? 'working' : managed ? 'unknown' : 'asleep'} />{headline(state)}</strong>
          {!!v?.lastSyncAt && <span className="bt-sub">{online ? 'Last sync' : 'Saved copy'} · {stamp(v.lastSyncAt)}</span>}
        </div>
        {state.error && <p role="alert">{state.error}</p>}
        {state.feedback && <p role="status">{state.feedback}</p>}
        {busy && <p role="status">Waiting for confirmation…</p>}
        {!!v?.reason && <p>{v.reason}</p>}
        {v?.installed && !online && state.checked && <p>Saved history stays readable. No new work can be confirmed from here.</p>}
        {v?.installed && online && !state.binding && !v.retired && v.role === 'controller' && <p role="alert">This change needs a verified target. Refresh the status.</p>}
        {setup && <p>Use the laptop and up to two trusted backups. Each machine needs its own device file. See <code>docs/help/super-zana-failover.md</code> for setup.</p>}
        {settings && setup && <details><summary>Set up this laptop</summary>
          <p>Install the controller file on this laptop from the trusted Zana checkout, then check status. Keep the file private.</p>
          <p><code>node scripts/continuity-device.mjs install --file /path/to/controller.json</code></p>
        </details>}
        {online && v?.activated && <p>{v.paused ? 'New launches are paused. Check the outstanding work before resuming.'
          : v.drainingTo ? 'The current machine is finishing its work before handing over.'
          : v.ownerId ? 'Only the active machine can start work. Backups keep their saved state current.'
          : 'Waiting for a healthy, synchronized machine to receive permission to start work.'}</p>}
        {v?.retired && v.phase === 'retiring' ? <>
          <p>Remote ownership has ended. Complete the final sync before laptop scheduling can resume.</p>
          <div className="bt-c-actions">
            <button type="button" className="bt-btn" disabled={!canChange || dirty}
              onClick={() => void state.control({ action: 'sync' })}>Finish return to laptop</button>
          </div>
        </> : v?.retired && <p>Failover has ended for this enrollment.</p>}
        {dirty && <p>Save or cancel your edits before changing failover.</p>}
        {v?.blocked.length ? <><p><strong>Blocked work</strong></p><ul className="bt-c-list">{v.blocked.map((reason, i) => <li key={i}>{reason}</li>)}</ul></> : null}
        {v && !v.retired && <div className="bt-c-actions">
          {overview && <button type="button" className="bt-btn is-sm" onClick={openMonitor}>Open Monitor</button>}
          {v.installed && v.role === 'controller' && !overview && <>
            {settings && !v.activated && <Activation state={state} view={v} dirty={dirty}
              key={JSON.stringify([state.binding, v.textRoutines, dirty])} />}
            {v.activated && <ConfirmChange state={state} command={{ action: v.paused ? 'resume' : 'pause' }} disabled={dirty}
              label={v.paused ? 'Resume automation' : 'Pause automation'} confirm={v.paused ? 'Confirm resume' : 'Confirm pause'}>
              <p>{v.paused ? 'Allow the active machine to pick up eligible queued work.' : 'Stop new launches on every machine. Check any work already in progress before repeating it.'}</p>
            </ConfirmChange>}
            {managed && <button type="button" disabled={!canChange || dirty} className="bt-btn is-sm"
              onClick={() => void state.control({ action: 'sync' })}>Sync now</button>}
          </>}
        </div>}
      </div>
    </Section>
    {v && !v.retired && !overview && <>
      {v.devices.length > 0 && <Devices state={state} view={v} settings={settings} disabled={dirty} />}
      {settings && v.activated && v.role === 'controller' && <>
        <PolicyControl view={v} state={state} disabled={dirty} />
        <Section label="Return to laptop only">
          <div className="bt-inset">
            <span className="bt-sub">This permanently ends the current enrollment. Pause automation and finish or review all outstanding work in Monitor first.</span>
            <div className="bt-c-actions"><ConfirmChange state={state} danger disabled={!canRetire || dirty}
              label="Return to laptop only" confirm="End failover" command={{ action: 'retire' }}>
              <p>Revoke the remote grants and restore laptop scheduling after the final sync. Setting up failover again requires a new enrollment.</p>
            </ConfirmChange></div>
          </div>
        </Section>
      </>}
    </>}
  </div>;
}
