import { useEffect, useState, useRef } from 'react';
import { RefreshCw, Server } from 'lucide-react';
import { callPluginRpc, requestApproval } from '@zana-ai/zcc-plugin-sdk/app';
import './inbound-activity.css';

const labels = {
  running: 'Working',
  submitted: 'Submitted',
  replied: 'Replied',
  uncertain: 'Check delivery',
  answered: 'Answered privately',
};
type Row = {
  origin: string;
  id: string;
  conversation: string;
  source: string;
  question: string;
  answer?: string;
  at: number;
  state: keyof typeof labels;
};
type Page = {
  offers?: { id: string; name: string }[];
  observing?: boolean;
  limited?: boolean;
  eligible?: string[];
  origin?: string;
  mode: 'live' | 'saved' | 'history' | 'offer';
  machine: string;
  syncedAt: number;
  checked?: number;
  waiting?: number;
  running?: boolean;
  rows: Row[];
};
const stamp = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
function checked(value: unknown) {
  const p = value as Page;
  if (!p) return null;
  if (
    !['live', 'saved', 'history', 'offer'].includes(p.mode) ||
    (p.mode === 'offer' &&
      (!Array.isArray(p.offers) ||
        p.offers.length > 10 ||
        p.offers.some((h) => typeof h?.id !== 'string' || typeof h.name !== 'string'))) ||
    typeof p.machine !== 'string' ||
    !Number.isFinite(p.syncedAt) ||
    !Array.isArray(p.rows) ||
    p.rows.length > 40 ||
    p.rows.some(
      (r) =>
        !r ||
        !Object.hasOwn(labels, r.state) ||
        !Number.isFinite(r.at) ||
        ![r.id, r.origin, r.conversation, r.source, r.question, r.answer ?? ''].every(
          (s) => typeof s === 'string' && s.length <= 4000,
        ),
    )
  )
    throw Error();
  return p;
}
function Followup({
  bot,
  plugin,
  id,
  refresh,
}: {
  bot: string;
  plugin: string;
  id: string;
  refresh(): void;
}) {
  const [message, edit] = useState(''),
    [busy, setBusy] = useState(false),
    [status, setStatus] = useState('');
  const mounted = useRef(true),
    lock = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function submit() {
    if (lock.current || !message.trim()) return;
    lock.current = true;
    setBusy(true);
    setStatus('Checking the original conversation…');
    let sent = false;
    try {
      const plan = (await callPluginRpc(plugin, 'inboundFollowup', { bot, op: 'prepare', id, message })) as {
        plugin: string;
        result: { approval: Parameters<typeof requestApproval>[1]; key: string };
      };
      if (!mounted.current) return;
      const approval = await requestApproval(plan.plugin, plan.result.approval);
      if (!approval.approved || !mounted.current) {
        setStatus('Cancelled. No message sent.');
        return;
      }
      sent = true;
      setStatus('Sending privately…');
      const result = (await callPluginRpc(plugin, 'inboundFollowup', {
        bot,
        op: 'send',
        key: plan.result.key,
        token: approval.token,
      })) as { result: { accepted: boolean } };
      if (!result?.result?.accepted) throw Error();
      edit('');
      setStatus('Sent privately. Refresh to check the reply.');
      refresh();
    } catch {
      setStatus(
        sent
          ? 'Delivery unconfirmed. Check the conversation before sending again.'
          : 'Refresh the conversation and try again.',
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label>
        Private follow-up
        <textarea
          rows={2}
          maxLength={1500}
          value={message}
          disabled={busy}
          onChange={(e) => edit(e.target.value)}
        />
      </label>
      <button type="submit" disabled={busy || !message.trim()}>
        Review private message
      </button>
      <span role="status">{status}</span>
    </form>
  );
}
export function InboundActivity({
  plugin,
  bot,
  onActivity,
}: {
  plugin: string;
  bot: string;
  onActivity?: (active: boolean) => void;
}) {
  const [changing, change] = useState(false),
    [notice, notify] = useState('');
  async function observe(hostId?: string) {
    if (changing) return;
    change(true);
    notify('');
    const call = (args: object) => callPluginRpc(plugin, 'inboundFollowup', { bot, ...args });
    try {
      if (!hostId) {
        const stopped = (await call({ op: 'forget' })) as { result: { forgotten: boolean } };
        if (!stopped.result.forgotten) throw Error();
      } else {
        const plan = (await call({ op: 'observe', hostId })) as {
          plugin: string;
          result: { key: string; approval: Parameters<typeof requestApproval>[1] };
        };
        const answer = await requestApproval(plan.plugin, plan.result.approval);
        if (!answer.approved) return;
        const linked = (await call({ op: 'confirm', key: plan.result.key, token: answer.token, hostId })) as {
          result: { observing: boolean };
        };
        if (!linked.result.observing) throw Error();
      }
      set(null);
      refresh((v) => v + 1);
    } catch {
      notify('Reconnect the machine and check your account, then retry.');
    } finally {
      change(false);
    }
  }
  const [page, set] = useState<Page | null>(null),
    [selected, select] = useState(''),
    [epoch, refresh] = useState(0);
  const [busy, loading] = useState(false),
    [failed, fail] = useState(false);
  useEffect(() => {
    let live = true,
      timer: ReturnType<typeof setTimeout>;
    const read = async (cached: boolean) =>
      checked(await callPluginRpc(plugin, 'inboundActivity', { bot, cached }));
    async function update(first = false) {
      if (!live) return;
      loading(true);
      try {
        if (first) {
          const prior = await read(true);
          if (!live) return;
          set(prior);
          if (!prior || prior.mode === 'history' || prior.mode === 'offer') {
            fail(false);
            return;
          }
        }
        const next = await read(false);
        if (live) {
          set(next);
          fail(false);
        }
      } catch {
        if (live) {
          set(null);
          fail(true);
        }
      } finally {
        if (live) {
          loading(false);
          timer = setTimeout(() => void update(), 30000);
        }
      }
    }
    void update(true);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [plugin, bot, epoch]);
  const hasActivity = !!page && page.mode !== 'offer';
  useEffect(() => {
    onActivity?.(hasActivity);
    return () => onActivity?.(false);
  }, [onActivity, hasActivity]);
  if (!page && !failed) return null;
  if (!page)
    return (
      <div className="inbound-activity" role="status">
        Could not verify remote activity. <button onClick={() => refresh((v) => v + 1)}>Retry</button>
      </div>
    );
  if (page.mode === 'offer')
    return (
      <section className="inbound-activity" aria-label="View remote activity">
        <strong>Already running on another machine?</strong>
        <span>Connect to view recent requests and replies here. The bot stays on its machine.</span>
        {page.offers?.map((h) => (
          <button key={h.id} disabled={changing} onClick={() => void observe(h.id)}>
            View activity on {h.name}
          </button>
        ))}
        <span role="status">{notice}</span>
      </section>
    );
  const live = page.mode === 'live',
    title = live
      ? 'Running on ' + page.machine
      : page.mode === 'saved'
        ? 'Connection unconfirmed · ' + page.machine
        : 'Previous machine activity';
  const groups = new Map<string, Row[]>();
  for (const r of page.rows) {
    const k = r.origin + r.conversation;
    const a = groups.get(k) ?? [];
    a.push(r);
    groups.set(k, a);
  }
  const current = groups.has(selected) ? selected : groups.keys().next().value;
  const history = current ? groups.get(current) : undefined;
  const latest = history?.[0];
  const follow =
    live &&
    latest &&
    page.origin === latest.origin &&
    Array.isArray(page.eligible) &&
    page.eligible.includes(latest.id);
  return (
    <section className="inbound-activity" aria-label="Remote bot activity">
      <div className="ia-top">
        <Server size={17} aria-hidden="true" />
        <div role="status">
          <strong>{title}</strong>
          <span>
            {page.syncedAt
              ? (live ? 'Synced ' : 'Saved ') + stamp(page.syncedAt)
              : busy
                ? 'Checking activity…'
                : 'Reconnect to load activity'}
            {live && page.checked ? ' · Last check ' + stamp(page.checked) : ''}
            {live && page.waiting ? ' · ' + page.waiting + ' waiting' : ''}
            {live && page.running ? ' · Working' : ''}
          </span>
        </div>
        {page.observing && (
          <button type="button" disabled={changing} onClick={() => void observe()}>
            Stop viewing
          </button>
        )}
        {notice && <span role="status">{notice}</span>}
        <button disabled={busy} aria-label="Refresh remote activity" onClick={() => refresh((v) => v + 1)}>
          <RefreshCw size={16} aria-hidden="true" />
        </button>
      </div>
      {history ? (
        <details open>
          <summary>Recent conversations ({groups.size})</summary>
          <div className="ia-grid">
            <div className="ia-list">
              {[...groups].map(([k, [r]]) => (
                <button key={k} aria-current={current === k} onClick={() => select(k)}>
                  <strong>{r!.question || 'Request'}</strong>
                  <span>
                    {labels[r!.state]} · {stamp(r!.at)}
                  </span>
                </button>
              ))}
            </div>
            <div
              className="ia-detail"
              key={current}
              role="region"
              aria-label="Selected conversation"
              tabIndex={0}
            >
              {history
                .slice()
                .reverse()
                .map((r) => (
                  <div key={r.id}>
                    <span>
                      {r.source} · {stamp(r.at)}
                    </span>
                    <strong>You</strong>
                    <p>{r.question}</p>
                    <strong>Bot · {labels[r.state]}</strong>
                    {r.answer && <p>{r.answer}</p>}
                  </div>
                ))}
              {follow && latest && (
                <Followup
                  key={latest.id}
                  bot={bot}
                  plugin={plugin}
                  id={latest.id}
                  refresh={() => refresh((v) => v + 1)}
                />
              )}
            </div>
          </div>
        </details>
      ) : live ? (
        <p>
          {page.limited
            ? 'The bot is connected. Reconnect its machine to read replies, or check for a plugin update.'
            : 'No recent conversations on this machine.'}
        </p>
      ) : null}
      <span>
        {follow
          ? 'Use Private follow-up above to continue on the remote machine.'
          : 'Remote history is read-only.'}{' '}
        The composer below starts a local conversation.
      </span>
    </section>
  );
}
