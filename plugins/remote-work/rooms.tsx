import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { callPluginRpc, requestApproval, useZccNavigate, type PluginApprovalRequest } from '@zana-ai/zcc-plugin-sdk/app';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import type { Room, RoomHistory, RoomSnapshot, TeamLink } from './rooms-server.js';
import type { LiveControl } from '../../services/remote-compute/team-contract.js';
import { roomStyles } from './room-styles.js';

type Props = {
  pluginId: string;
  projectId?: string;
  headerActions?: ReactNode;
  threadId?: string;
  active?: boolean;
  surface?: string;
  params?: unknown;
};
type Source = import('./thread-links.js').ThreadSource;
type Snapshot = RoomSnapshot;

type Mutation = { action: string; title?: string; text?: string; run?: string; userId?: string; controls?: LiveControl[] };
type Member = Room['members'][number];
type ShareDraft = { title: string; note: string; recipient: string };
const blankShare: ShareDraft = { title: '', note: '', recipient: '' };
type Unconfirmed = {
  id: string;
  operation: string;
  grantId: string;
  create: boolean;
  message?: Draft;
  editor: number;
  signature: string;
};
type Draft = { text: string; version: number; mode: 'comment' | 'agent' };
const labels = { steer: 'Steer the agent', answer: 'Answer questions', approve: 'Decide approvals' };
const actions: Record<string, string> = {
  create: 'Created the thread',
  'create-machine': 'Started a thread on a shared machine',
  'set-controls': 'Changed run controls for',
  restrict: 'Cleared run controls for',
  'invite-peer': 'Allowed parallel work',
  'remove-peer': 'Removed parallel access',
  share: 'Added',
  unshare: 'Removed',
  'run-machine': 'Sent to agent',
  send: 'Sent to agent',
  queue: 'Queued a follow-up',
  'queue-machine': 'Queued a follow-up',
  stop: 'Requested a stop'
};
const userLabel = (room: Room, userId: string) => room.members.find((m) => m.userId === userId)?.name ?? userId;
const initials = (value: string) =>
  value
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join('')
    .toUpperCase();
const active = (phase?: string) => ['queued', 'assigned', 'running', 'waiting'].includes(phase ?? '');
const modes = [
  { value: 'comment', label: 'Comment' },
  { value: 'agent', label: 'Ask agent' }
] as const;

export function useLink(pluginId: string) {
  const [link, setLink] = useState<TeamLink | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void callPluginRpc(pluginId, 'rooms.link').then(
      (value) => {
        if (current) setLink(value as TeamLink | null);
      },
      () => {
        if (current) setLink(null);
      }
    );
    return () => {
      current = false;
    };
  }, [pluginId, attempt]);
  return { link, retry: () => setAttempt((n) => n + 1) };
}

export function TeamShortcut({ link }: { link: TeamLink | null }) {
  const navigate = useZccNavigate();
  return (
    <article className="rw-team">
      <div>
        <b>Shared threads{link && ` · ${link.name}`}</b>
        <p>
          {link
            ? 'Follow shared runs, comment and manage access with your team.'
            : 'Add your private team client JSON in Plugins → Remote work → Settings to connect a Project.'}
        </p>
      </div>
      {link && (
        <button className="rw-primary" onClick={() => navigate.toProject(link.projectId, { tabId: 'rooms' })}>
          Open shared threads
        </button>
      )}
    </article>
  );
}

// An already-open dock is focused without remounting. Route repeat clicks to
// that dock too, without creating another tab or persisting private details.
const shareListeners = new Set<(projectId: string, threadId: string) => void>();

export function ShareThreadAction({ pluginId, projectId, threadId }: { pluginId: string; projectId: string; threadId: string }) {
  const { link } = useLink(pluginId);
  const navigate = useZccNavigate();
  if (!link || link.projectId !== projectId || !threadId) return null;
  return (
    <button
      className="rw-share"
      type="button"
      title="Share from this thread"
      onClick={() => {
        if (!navigate.openThreadPanel({ actionId: 'rooms', threadId, title: 'Shared threads', params: { share: true } })) {
          navigate.toProject(projectId, { tabId: 'rooms' });
        } else {
          for (const show of shareListeners) show(projectId, threadId);
        }
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        color: 'var(--text-primary)',
        background: 'var(--bg-elevated)',
        border: '1px solid var(--border)',
        borderRadius: 7,
        padding: '5px 9px',
        fontSize: 12,
        cursor: 'pointer'
      }}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <circle cx="9" cy="7" r="3.5" />
        <path d="M2 21v-2a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v2M19 7v6m-3-3h6" />
      </svg>
      Share
    </button>
  );
}

export function Rooms(props: Props) {
  const { link, retry } = useLink(props.pluginId);
  const [target, setTarget] = useState('');
  const [locked, setLocked] = useState(false);
  const selected = link?.targets.includes(target) ? target : link?.targets[0];
  if (!link || link.projectId !== props.projectId || !selected || locked)
    return (
      <div className="rw-rooms">
        <style>{roomStyles}</style>
        <div className="rr-bar">
          <strong>Shared threads</strong>
          {props.headerActions}
        </div>
        <div className="rr-empty">
          {locked
            ? 'Shared threads are hidden on this screen.'
            : link === undefined
              ? 'Checking team access…'
              : 'To open shared threads, add this Project’s team client JSON under Plugins → Remote work → Settings.'}
          <button
            onClick={() => {
              retry();
              setLocked(false);
            }}
          >
            {locked ? 'Reopen threads' : 'Check connection'}
          </button>
        </div>
      </div>
    );
  return (
    <RoomView
      key={JSON.stringify([props.pluginId, link.projectId, selected, props.threadId])}
      {...props}
      link={link}
      target={selected}
      select={setTarget}
      hide={() => setLocked(true)}
    />
  );
}

function RoomView({
  pluginId,
  link,
  target,
  select,
  hide,
  headerActions,
  threadId,
  surface,
  params,
  active: visibleTab = true
}: Props & {
  link: TeamLink;
  target: string;
  select: (value: string) => void;
  hide: () => void;
}) {
  const sourceId = surface === 'agent-session' || surface === 'plugin-page' ? undefined : threadId;
  const initialShare = useRef(!!sourceId && (params as { share?: unknown } | null)?.share === true);
  const [sharing, setSharing] = useState(false);
  const [shareDraft, setShareDraft] = useState(blankShare);
  const [offline, setOffline] = useState(false);
  const [expires, setExpires] = useState(0);
  const unresolved = useRef<Unconfirmed | undefined>(undefined);
  const [data, setData] = useState<Snapshot>();
  const [id, setId] = useState('');
  const [query, setQuery] = useState('');
  const [queueOnly, setQueueOnly] = useState(false);
  const [people, setPeople] = useState(false);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [machine, setMachine] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [history, setHistory] = useState<RoomHistory>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const editor = useRef(0);
  const seq = useRef(0);
  const pending = useRef(false);
  const mounted = useRef(false);
  const actor = useRef('');
  const room = data?.room?.id === id ? data.room : undefined;
  const address = { projectId: link.projectId, target };
  const choose = useCallback((next: string) => {
    editor.current++;
    seq.current++;
    setId(next);
    setHistory(undefined);
    setPeople(false);
    setCreating(false);
    setSharing(false);
    setShareDraft(blankShare);
    setNotice('');
  }, []);
  const showShare = () => {
    if (pending.current || sharing || !data?.source) return;
    if (data.source.sharedId) choose(data.source.sharedId);
    else if (data.canRun) {
      choose('');
      setSharing(true);
    } else setNotice('Starting a shared thread requires run access to this Project.');
  };
  useEffect(() => {
    if (!sourceId || (params as { share?: unknown } | null)?.share !== true) return;
    const show = (projectId: string, threadId: string) => {
      if (link.projectId === projectId && sourceId === threadId) showShare();
    };
    shareListeners.add(show);
    return () => {
      shareListeners.delete(show);
    };
  });
  const clearSession = useCallback(() => {
    actor.current = '';
    unresolved.current = undefined;
    setExpires(0);
    setData(undefined);
    setDrafts({});
    setMachine(false);
    setQuery('');
    setTitle('');
    setQueueOnly(false);
    setOffline(false);
    choose('');
    setError(true);
  }, [choose]);
  useEffect(() => {
    if (!expires) return;
    const timer = setTimeout(clearSession, Math.max(0, Math.min(expires - Date.now(), 2147483647)));
    return () => clearTimeout(timer);
  }, [expires, clearSession]);
  const refresh = useCallback(async () => {
    const stamp = ++seq.current;
    try {
      const check = unresolved.current;
      const snapshot = (await callPluginRpc(pluginId, 'rooms.read', {
        projectId: link.projectId,
        target,
        ...(sourceId && { sourceId }),
        ...(id && { id }),
        ...(check && { receipt: { id: check.id, operation: check.operation, grantId: check.grantId } })
      })) as Snapshot | { offline: true };
      if (stamp !== seq.current || !mounted.current) return;
      if ('offline' in snapshot) {
        // Never display old remote content while access cannot be checked.
        // Keep local edits only in this panel until the verified session expires.
        setData(undefined);
        setHistory(undefined);
        setPeople(false);
        setOffline(true);
        return;
      }
      if (snapshot.expires <= Date.now()) return clearSession();
      const identity = JSON.stringify([snapshot.account, snapshot.grantId]);
      const switched = !!actor.current && actor.current !== identity;
      if (switched) clearSession();
      actor.current = identity;
      setExpires(snapshot.expires);
      setOffline(false);
      if (!switched && check && snapshot.confirmed) {
        unresolved.current = undefined;
        const sameEditor = check.editor === editor.current;
        if (check.create && sameEditor) {
          setTitle('');
          setMachine(false);
          setQuery('');
          setQueueOnly(false);
          choose(snapshot.rooms.some((r) => r.id === check.id) ? check.id : '');
        } else if (check.message) {
          setDrafts((prev) => {
            if (prev[check.id] !== check.message) return prev;
            const next = { ...prev };
            delete next[check.id];
            return next;
          });
        }
        if (sameEditor) setNotice('Change confirmed. No need to send it again.');
      }
      setDrafts((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => snapshot.rooms.some((r) => r.id === key))));
      setData(snapshot);
      setError(false);
      if (initialShare.current) {
        initialShare.current = false;
        if (snapshot.source?.sharedId) choose(snapshot.source.sharedId);
        else if (snapshot.source && snapshot.canRun) setSharing(true);
        else setNotice('Starting a shared thread requires run access to this Project.');
      }
      if (id && !snapshot.room) {
        if (check?.id === id) unresolved.current = undefined;
        choose('');
        setNotice('This thread is no longer available.');
      }
    } catch {
      if (stamp !== seq.current || !mounted.current) return;
      clearSession();
    }
  }, [pluginId, link.projectId, target, id, sourceId, clearSession, choose]);
  useEffect(() => {
    mounted.current = true;
    if (!visibleTab)
      return () => {
        mounted.current = false;
        seq.current++;
      };
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (!pending.current && !document.hidden) await refresh();
      if (!disposed) timer = setTimeout(poll, id ? 4000 : 12000);
    }
    const visible = () => {
      if (!document.hidden && !pending.current) void refresh();
    };
    void poll();
    document.addEventListener('visibilitychange', visible);
    return () => {
      disposed = true;
      mounted.current = false;
      seq.current++;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [refresh, id, visibleTab]);

  async function apply(change: Mutation, version = room?.version) {
    if (pending.current || !visibleTab || !data || data.expires <= Date.now()) return;
    const create = change.action.startsWith('create');
    const signature = JSON.stringify([id, version, change, sourceId, data.account, data.grantId]);
    const operation = unresolved.current?.signature === signature ? unresolved.current.operation : crypto.randomUUID();
    const request = {
      ...address,
      grantId: data?.grantId,
      ...(sharing && sourceId && change.action === 'create' && change.userId && { sourceId }),
      command: { ...change, ...(!create && { id, version }), requestId: operation }
    };
    pending.current = true;
    seq.current++;
    setBusy(true);
    setNotice('');
    let sent = false;
    let created = false;
    try {
      const review = (await callPluginRpc(pluginId, 'rooms.review', request)) as PluginApprovalRequest;
      if (!mounted.current) return;
      const approval = await requestApproval(pluginId, review);
      if (!mounted.current) return;
      if (!approval.approved) {
        setNotice('Cancelled. No changes made.');
        return;
      }
      if (actor.current !== JSON.stringify([data.account, data.grantId]) || data.expires <= Date.now()) return;
      sent = true;
      unresolved.current = {
        id: create ? operation : id,
        operation,
        grantId: data.grantId,
        create,
        message: !create && change.text ? drafts[id] : undefined,
        editor: editor.current,
        signature
      };
      const receipt = (await callPluginRpc(pluginId, 'rooms.execute', { request, token: approval.token })) as {
        id: string;
        linkFailed?: boolean;
      };
      if (!mounted.current || actor.current !== JSON.stringify([data.account, data.grantId])) return;
      unresolved.current = undefined;
      if (create) {
        created = true;
        setTitle('');
        setMachine(false);
        setQuery('');
        setQueueOnly(false);
        choose(receipt.id);
      }
      if (change.text)
        setDrafts((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      setHistory(undefined);
      setNotice(
        receipt.linkFailed
          ? 'Shared successfully. Reopen this conversation from Shared threads.'
          : sharing && change.userId
            ? 'Shared successfully. The original thread remains private.'
            : change.action === 'comment'
              ? 'Comment posted.'
              : create
                ? 'Thread created.'
                : 'Thread updated.'
      );
    } catch {
      if (mounted.current)
        setNotice(
          sent
            ? 'Change unconfirmed. Check activity before trying again.'
            : 'Unable to review. Check access and the latest activity.'
        );
    } finally {
      pending.current = false;
      if (mounted.current) {
        if (!created) await refresh();
        setBusy(false);
      }
    }
  }
  async function older(before: number) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    const stamp = ++seq.current;
    try {
      const page = (await callPluginRpc(pluginId, 'rooms.read', {
        ...address,
        id,
        before,
        grantId: data?.grantId
      })) as RoomHistory;
      if (mounted.current && stamp === seq.current) setHistory(page);
    } catch {
      if (mounted.current) {
        setHistory(undefined);
        await refresh();
      }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const rows = data?.rooms.filter(
    (r) => (!queueOnly || r.queued || r.phase === 'queued') && r.title.toLowerCase().includes(query.trim().toLowerCase())
  );
  const page = history ?? room;
  const driver = room?.driver === data?.userId && data?.canRun && data.execution && (!room?.machine || room.machine.canDrive);
  const queued = active(room?.phase);
  const full = !!room && (room.queue.length >= 8 || (!queued && room.queue.length > 0));
  const draft: Draft = drafts[id] ?? { mode: 'comment', text: '', version: room?.version ?? 0 };
  const stale = !!draft.text && draft.version !== room?.version;
  const setDraft = (patch: Partial<Draft>) => setDrafts((prev) => ({ ...prev, [id]: { ...draft, ...patch } }));
  const prompt = draft.mode === 'agent';
  const operation = prompt ? (queued ? 'queue' : 'send') : 'comment';
  const action = prompt && room?.machine ? (queued ? 'queue-machine' : 'run-machine') : operation;
  return (
    <div className="rw-rooms">
      <style>{roomStyles}</style>
      <div className="rr-bar">
        <strong>Shared threads</strong>
        {link.targets.length > 1 ? (
          <PopoverPicklist
            ariaLabel="Team destination"
            options={link.targets.map((value) => ({ value, label: value }))}
            value={target}
            onChange={select}
            disabled={busy}
          />
        ) : (
          <span>{target}</span>
        )}
        <div className="rr-end" />
        <button disabled={busy} onClick={() => void refresh()}>
          Refresh
        </button>
        <button disabled={busy} onClick={hide}>
          Hide
        </button>
        {headerActions}
      </div>
      {offline ? (
        <div role="alert" className="rr-empty">
          <strong>Connection interrupted</strong>
          <p>Shared activity is hidden. Zana will check access again automatically.</p>
          {expires > 0 && <small>Drafts stay in this panel until your session expires. Nothing is resent automatically.</small>}
        </div>
      ) : error ? (
        <div role="alert" className="rr-empty">
          Team access unavailable. Check the Project, private tunnel and Connect grant.
        </div>
      ) : !data ? (
        <div className="rr-empty">Loading shared threads…</div>
      ) : (
        <div className={`rr-body ${id || creating || sharing ? 'rr-selected' : ''}`}>
          <div className="rr-list">
            {sourceId && data.source && (data.canRun || data.source.sharedId) && !sharing && (
              <button disabled={busy} className="rr-launch" onClick={showShare}>
                {data.source.sharedId ? 'Open linked thread' : 'Share from this thread'}
              </button>
            )}
            <div className="rr-line">
              <input
                aria-label="Search shared threads"
                placeholder="Search shared threads"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {data.canRun && (
                <button
                  aria-label="New thread"
                  disabled={busy}
                  onClick={() => {
                    choose('');
                    setCreating(true);
                  }}
                >
                  ＋
                </button>
              )}
            </div>
            <div className="rr-line">
              <button aria-pressed={!queueOnly} onClick={() => setQueueOnly(false)}>
                All
              </button>
              <button aria-pressed={queueOnly} onClick={() => setQueueOnly(true)}>
                Queue · {data.rooms.filter((r) => r.queued || r.phase === 'queued').length}
              </button>
            </div>
            {rows?.map((r) => (
              <button key={r.id} className="rr-row" disabled={busy} aria-current={id === r.id} onClick={() => choose(r.id)}>
                <b>{r.title}</b>
                <small>
                  {[r.phase ?? 'Idle', r.queued && 'Follow-up queued', r.id !== id && r.unread && 'Unread']
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </button>
            ))}
            {!rows?.length && <p>{!data.rooms.length ? 'No shared threads yet.' : 'No matching threads.'}</p>}
          </div>
          <div className="rr-main">
            <button className="rr-back" disabled={busy} onClick={() => choose('')}>
              ← Threads
            </button>
            {notice && (
              <div role="status" className="rr-notice">
                {notice}
              </div>
            )}
            {sharing && sourceId && data.source ? (
              <ShareForm
                draft={shareDraft}
                update={(next) => {
                  editor.current++;
                  setShareDraft(next);
                }}
                data={data}
                source={data.source}
                busy={busy}
                cancel={() => choose('')}
                apply={apply}
              />
            ) : creating ? (
              <form
                className="rr-empty"
                onSubmit={(e) => {
                  e.preventDefault();
                  void apply({ action: machine ? 'create-machine' : 'create', title });
                }}
              >
                <h2>New shared thread</h2>
                <input
                  aria-label="Thread title"
                  required
                  maxLength={120}
                  placeholder="Thread title"
                  value={title}
                  onChange={(e) => {
                    editor.current++;
                    setTitle(e.target.value);
                  }}
                />
                <small>Only you can see this thread until you share it.</small>
                {data.machineAccess && data.execution && (
                  <label>
                    <input
                      type="checkbox"
                      checked={machine}
                      onChange={(e) => {
                        editor.current++;
                        setMachine(e.target.checked);
                      }}
                    />{' '}
                    Use a shared machine
                  </label>
                )}
                <button className="rr-primary" disabled={busy || !title.trim()}>
                  Create thread
                </button>
              </form>
            ) : !room ? (
              <div className="rr-empty">
                <h2>{id ? 'Opening thread…' : 'Choose a shared thread'}</h2>
                {!id && <small>Choose a thread to follow team activity. Your private conversations stay private.</small>}
                {!id && data.canRun && <button onClick={() => setCreating(true)}>New shared thread</button>}
              </div>
            ) : (
              <>
                <div className="rr-heading">
                  <div>
                    <h2>{room.title}</h2>
                    <small>
                      {room.phase ?? 'Idle'} {room.machine && ` · Machine ${room.machine.state}`} · {room.viewing.length} viewing
                    </small>
                  </div>
                  <button
                    className="rr-members"
                    aria-label={
                      room.members.length === 1 && room.owner === data.userId
                        ? 'Share thread'
                        : `Members · ${room.members.length}`
                    }
                    aria-expanded={people}
                    onClick={() => setPeople(!people)}
                  >
                    <span className="rr-stack" aria-hidden>
                      {room.members.slice(0, 3).map((m) => (
                        <span key={m.grantId} title={m.name} className={room.viewing.includes(m.userId) ? 'rr-online' : ''}>
                          {initials(m.name)}
                        </span>
                      ))}
                    </span>
                    {room.members.length === 1 && room.owner === data.userId ? 'Share' : `Members · ${room.members.length}`}
                  </button>
                </div>
                <div className="rr-center">
                  {people && <Roster key={id} {...{ room, data, busy, apply }} close={() => setPeople(false)} />}
                  <div className={`rr-feed ${people ? 'rr-collapse' : ''}`}>
                    <div className="rr-scroll">
                      <details>
                        <summary>Run details · {room.queue.length} queued</summary>
                        <small>
                          {room.run ?? 'No run yet'} · Version {room.version}
                        </small>
                        {room.queue.map((item, i) => (
                          <small key={item}>
                            {i + 1}. {item}
                          </small>
                        ))}
                        {driver && queued && (
                          <button disabled={busy} onClick={() => void apply({ action: 'stop' })}>
                            Stop run
                          </button>
                        )}
                        {driver && !!room.queue.length && (
                          <button disabled={busy} onClick={() => void apply({ action: 'dequeue' })}>
                            Remove next follow-up
                          </button>
                        )}
                      </details>
                      {!!page?.nextBefore && (
                        <button disabled={busy} onClick={() => void older(page.nextBefore!)}>
                          Older activity
                        </button>
                      )}
                      {history && <button onClick={() => setHistory(undefined)}>Latest</button>}
                      {page?.events.map((event) => (
                        <div className="rr-message" key={event.seq}>
                          <span className="rr-avatar" aria-hidden>
                            {initials(userLabel(room, event.actor))}
                          </span>
                          <div>
                            <b title={event.actor}>{userLabel(room, event.actor)}</b>{' '}
                            <time>{new Date(event.at).toLocaleString()}</time>
                            {event.action !== 'comment' && (
                              <small>
                                {event.action === 'create' && event.recipient
                                  ? 'Shared with'
                                  : (actions[event.action] ?? event.action.replaceAll('-', ' '))}{' '}
                                {event.recipient && userLabel(room, event.recipient)} {event.delivery}
                              </small>
                            )}
                            {event.text && (
                              <p>
                                {event.action === 'set-controls'
                                  ? event.text
                                      .split(',')
                                      .map((k) => labels[k as LiveControl] ?? k)
                                      .join(' · ')
                                  : event.text}
                              </p>
                            )}
                            {event.summary && <p>{event.summary}</p>}
                          </div>
                        </div>
                      ))}
                      {!history && !!room.previews.length && (
                        <div className="rr-agent">
                          <b>Agent update</b>
                          <p>{room.previews.join('\n')}</p>
                        </div>
                      )}
                    </div>
                    {!history && (
                      <form
                        className="rr-compose"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!busy && !stale && draft.text.trim() && (!prompt || (driver && !full)))
                            void apply({ action, text: draft.text }, draft.version);
                        }}
                      >
                        <textarea
                          aria-label={prompt ? 'Instructions for the agent' : 'Thread comment'}
                          rows={2}
                          maxLength={200}
                          disabled={busy}
                          placeholder={prompt ? 'Describe the work…' : 'Comment to participants…'}
                          value={draft.text}
                          onChange={(e) => setDraft({ text: e.target.value, version: draft.text ? draft.version : room.version })}
                        />
                        {prompt && !driver && (
                          <div className="rr-notice">
                            You no longer drive this run.
                            <button type="button" onClick={() => setDraft({ text: '', mode: 'comment' })}>
                              Discard agent draft
                            </button>
                          </div>
                        )}
                        {stale && (
                          <div className="rr-notice">
                            The thread changed. Check activity before sending.
                            <button type="button" onClick={() => setDraft({ version: room.version })}>
                              Keep draft for this version
                            </button>
                          </div>
                        )}
                        <div className="rr-line">
                          {driver && (
                            <div className="rr-mode">
                              <PopoverPicklist
                                ariaLabel="Send to"
                                options={modes}
                                value={draft.mode}
                                onChange={(mode) => setDraft({ mode })}
                                disabled={busy || !!draft.text}
                              />
                            </div>
                          )}
                          <small>{prompt ? (full ? 'Queue unavailable' : 'May incur charges') : 'Members only'}</small>
                          <div className="rr-end" />
                          <button
                            className="rr-primary"
                            disabled={busy || stale || !draft.text.trim() || (prompt && (!driver || full))}
                          >
                            {prompt ? (queued ? 'Queue' : 'Run') : 'Post'}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Roster({
  room,
  data,
  busy,
  apply,
  close
}: {
  room: Room;
  data: RoomSnapshot;
  busy: boolean;
  apply: (change: Mutation) => Promise<void>;
  close: () => void;
}) {
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<{ member: Member; version: number; controls: LiveControl[] }>();
  const match = (p: { name: string; userId: string }) =>
    [p.name, p.userId].some((s) => s.toLowerCase().includes(query.toLowerCase().trim()));
  const owner = room.owner === data.userId;
  const candidates = owner ? data.people.filter((p) => !room.members.some((m) => m.grantId === p.grantId)).filter(match) : [];
  const current = room.members.find((m) => m.grantId === editing?.member.grantId);
  const changed =
    editing &&
    (editing.version !== room.version ||
      current?.canEditControls !== editing.member.canEditControls ||
      current?.canEditParallel !== editing.member.canEditParallel ||
      current?.canClearControls !== editing.member.canClearControls);
  const dirty =
    editing &&
    (Object.keys(labels) as LiveControl[]).some((c) => editing.controls.includes(c) !== editing.member.controls.includes(c));
  const save = async (action: string) => {
    if (!editing || changed || !current || !room.run) return;
    await apply({
      action,
      run: room.run,
      userId: current.userId,
      ...(action === 'set-controls' && { controls: editing.controls })
    });
    setEditing(undefined);
  };
  return (
    <div className="rr-people">
      <div className="rr-line">
        <b>{editing ? 'Run access' : 'Members'}</b>
        <div className="rr-end" />
        <button disabled={busy} onClick={() => (editing ? setEditing(undefined) : close())}>
          {editing ? 'Back' : 'Close'}
        </button>
      </div>
      {editing ? (
        <>
          <h3>{editing.member.name}</h3>
          <small>{editing.member.userId} · This run only</small>
          {changed && <p role="alert">Access or activity changed. Go back to review current permissions.</p>}
          {(Object.keys(labels) as LiveControl[]).map((control) => (
            <label key={control}>
              <input
                type="checkbox"
                disabled={busy || changed || !current?.canEditControls}
                checked={editing.controls.includes(control)}
                onChange={(e) =>
                  setEditing({
                    ...editing,
                    controls: e.target.checked ? [...editing.controls, control] : editing.controls.filter((c) => c !== control)
                  })
                }
              />
              {labels[control]}
            </label>
          ))}
          <div className="rr-line">
            <button
              disabled={!!changed || busy || !editing.controls.length}
              onClick={() => setEditing({ ...editing, controls: [] })}
            >
              Clear
            </button>
            <button
              className="rr-primary"
              disabled={busy || changed || !dirty}
              onClick={() => void save(editing.controls.length ? 'set-controls' : 'restrict')}
            >
              Save controls
            </button>
          </div>
          {current?.canEditParallel && (
            <>
              <h3>Parallel thread</h3>
              <p>Shares this machine and files. Work may incur charges. Removing access stops active parallel work.</p>
              <button
                disabled={busy || changed || dirty}
                onClick={() => void save(current.parallel ? 'remove-peer' : 'invite-peer')}
              >
                {current.parallel ? 'Remove parallel access' : 'Allow parallel thread'}
              </button>
            </>
          )}
        </>
      ) : (
        <>
          <input
            aria-label="Find a person"
            placeholder="Find a person"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {room.members.filter(match).map((m) => (
            <div key={m.grantId} className="rr-person">
              <span className="rr-avatar" aria-hidden>
                {initials(m.name)}
              </span>
              <div>
                <b title={m.userId}>
                  {m.name}
                  {m.self && ' (you)'}
                </b>
                <small>
                  {room.viewing.includes(m.userId) && 'Viewing · '}
                  {m.userId === room.driver
                    ? 'Driver'
                    : m.scope === 'review'
                      ? 'Review access'
                      : m.needsMachineAccess
                        ? 'Machine access needed'
                        : m.controls.length
                          ? m.controls.map((k) => labels[k]).join(' · ')
                          : 'Read and comment'}
                  {m.parallel && ' · Parallel thread'}
                  {m.userId === room.owner && ' · Manages sharing'}
                </small>
                {(m.canEditControls || m.canEditParallel || m.canClearControls) && (
                  <button
                    disabled={busy}
                    aria-label={`Edit access for ${m.name}`}
                    onClick={() => setEditing({ member: m, version: room.version, controls: m.controls })}
                  >
                    Access
                  </button>
                )}
                {owner && !m.self && m.userId !== room.driver && (
                  <button
                    disabled={busy}
                    aria-label={`Remove ${m.name}`}
                    onClick={() => void apply({ action: 'unshare', userId: m.userId })}
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
          ))}
          {candidates.length > 0 && (
            <>
              <h3>Share with Project members</h3>
              <small>Sharing includes previous prompts, comments and results.</small>
              {candidates.map((p) => (
                <div className="rr-person" key={p.grantId}>
                  <div>
                    {p.name}
                    <small>{p.userId}</small>
                  </div>
                  <button
                    disabled={busy}
                    aria-label={`Add ${p.name}`}
                    onClick={() => void apply({ action: 'share', userId: p.userId })}
                  >
                    Add
                  </button>
                </div>
              ))}
            </>
          )}
          {!candidates.length && !room.members.some(match) && <p>No matching people.</p>}
        </>
      )}
    </div>
  );
}

function ShareForm({
  draft,
  update,
  source,
  data,
  busy,
  apply,
  cancel
}: {
  draft: ShareDraft;
  update: (draft: ShareDraft) => void;
  source: Source;
  data: Snapshot;
  busy: boolean;
  apply: (change: Mutation) => Promise<void>;
  cancel: () => void;
}) {
  const { title, note, recipient } = draft;
  const setTitle = (title: string) => update({ ...draft, title });
  const setNote = (note: string) => update({ ...draft, note });
  const setRecipient = (recipient: string) => update({ ...draft, recipient });
  const members = data.people.filter((p) => p.grantId !== data.grantId && p.userId !== data.userId);
  const person = members.find((p) => p.grantId === recipient);
  const enabled = !busy && !!title.trim() && !!person && data.canRun;
  return (
    <form
      className="rr-empty rr-share-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (enabled && person)
          void apply({ action: 'create', title: title.trim(), userId: person.userId, ...(note.trim() && { text: note.trim() }) });
      }}
    >
      <h2>Share from this thread</h2>
      <p>Start a shared thread with a Project member. Only the title and message below will be shared.</p>
      <label>
        Title
        <input
          aria-label="Shared title"
          value={title}
          required
          maxLength={120}
          disabled={busy}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      {source.title && !title && (
        <button type="button" disabled={busy} onClick={() => setTitle(source.title)}>
          Use private thread title
        </button>
      )}
      <div>Share with</div>
      {members.length ? (
        <PopoverPicklist
          ariaLabel="Project member"
          value={person?.grantId ?? ''}
          options={members.map((m) => ({ value: m.grantId, label: m.name + ' · ' + m.userId }))}
          onChange={setRecipient}
          disabled={busy}
          placeholder="Choose a Project member"
          searchable
          searchPlaceholder="Search names and accounts"
        />
      ) : (
        <p role="status">No other members have access to this destination. Ask a Project manager to invite someone.</p>
      )}
      <label>
        Message (optional)
        <textarea
          aria-label="Shared message"
          rows={3}
          value={note}
          maxLength={200}
          disabled={busy}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What should your teammate know?"
        />
      </label>
      <small>Your conversation, files and machine access stay private. You can add more people later.</small>
      <div className="rr-line">
        <button type="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
        <div className="rr-end" />
        <button className="rr-primary" type="submit" disabled={!enabled}>
          Review sharing
        </button>
      </div>
    </form>
  );
}
