import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useRealtime, useRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import type { WebhookCreated, WebhookSender, WebhookStatus, WebhookView } from './webhook-types.js';

const statuses: Record<WebhookStatus, string> = {
  test: 'Test received',
  queued: 'Queued',
  running: 'Running',
  posting: 'Posting result',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  expired: 'Expired',
  uncertain: 'Outcome uncertain'
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useWebhooks(bot: string, enabled: boolean) {
  const rpc = useRpc();
  const [account, setAccount] = useState<{ bot: string; rows: WebhookView[]; error: string } | null>(null);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    if (!enabled) return;
    const request = ++generation.current;
    try {
      const rows = await rpc.call('listWebhooks', { bot }) as WebhookView[];
      if (request === generation.current) setAccount({ bot, rows: Array.isArray(rows) ? rows : [], error: '' });
    } catch (error) {
      if (request === generation.current) setAccount({ bot, rows: [], error: errorText(error) });
    }
  }, [bot, enabled, rpc]);
  useEffect(() => {
    void refresh();
    return () => { generation.current++; };
  }, [refresh]);
  useRealtime('bots:webhooks-changed', () => { void refresh(); });
  return { rows: enabled && account?.bot === bot ? account.rows : [], error: enabled && account?.bot === bot ? account.error : '', refresh };
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [feedback, setFeedback] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback('Copied');
    } catch {
      setFeedback('Select the text to copy it.');
    }
  }
  return <div className="bt-form-row">
    <label>{label}<input readOnly value={value} onFocus={event => event.currentTarget.select()} /></label>
    <div className="bt-form-footer">
      <button type="button" className="bt-btn is-sm" onClick={() => void copy()}>Copy {label}</button>
      {feedback && <span className="bt-sub" role="status">{feedback}</span>}
    </div>
  </div>;
}

function Setup({ url, secret, sender }: { url: string; secret?: string; sender: WebhookSender }) {
  const testUrl = url + '&test=1';
  return <div className="bt-form">
    <CopyField label="Webhook URL" value={url} />
    {secret && <>
      <CopyField label="Secret" value={secret} />
      <span className="bt-sub">Save this secret now. You can replace it later.</span>
    </>}
    {sender === 'github'
      ? <p className="bt-sub">In GitHub, use JSON, paste the secret, and send a ping. GitHub.com needs an HTTPS receiver. This URL is local to Zana’s computer.</p>
      : <p className="bt-sub">POST JSON with an Authorization Bearer header and a unique Idempotency-Key for each event. Use the test URL to check delivery without running the routine.</p>}
    {sender === 'bearer' && <CopyField label="Test URL" value={testUrl} />}
  </div>;
}

export function WebhookForm({ bot, initialName, onSchedule, onDone, onSaved }: {
  bot: string; initialName: string; onSchedule(name: string): void; onDone(): void; onSaved(): void;
}) {
  const rpc = useRpc();
  const [name, setName] = useState(initialName);
  const [sender, setSender] = useState<WebhookSender>('bearer');
  const [fields, setFields] = useState('');
  const [prompt, setPrompt] = useState('');
  const [event, setEvent] = useState('');
  const [created, setCreated] = useState<WebhookCreated>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await rpc.call('addWebhook', { bot, routine: { name, sender, fields, prompt, event } }) as WebhookCreated;
      setCreated(result);
      onSaved();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  if (created) return <div className="bt-form settings-field" role="group" aria-label="Webhook setup">
    <Setup url={created.url} secret={created.secret} sender={sender} />
    <button type="button" className="bt-btn is-primary" onClick={onDone}>Done</button>
  </div>;
  return <form aria-label="Add webhook routine" className="bt-form settings-field" onSubmit={event => void submit(event)}>
    <label className="bt-form-row">Name<input value={name} onChange={e => setName(e.target.value)} placeholder="Release summary" /></label>
    <div className="bt-form-row">When
      <PopoverPicklist ariaLabel="When" className="bt-picker" value="webhook" options={[{ value: 'webhook', label: 'Webhook' }, { value: 'schedule', label: 'On a schedule' }]}
        onChange={next => { if (next === 'schedule') onSchedule(name); }} />
    </div>
    <div className="bt-form-row">Sender
      <PopoverPicklist ariaLabel="Sender" className="bt-picker" value={sender} options={[{ value: 'bearer', label: 'App or script' }, { value: 'github', label: 'GitHub' }]}
        onChange={setSender} />
    </div>
    <label className="bt-form-row">Event name (optional)<input value={event} onChange={e => setEvent(e.target.value)} placeholder={sender === 'github' ? 'release' : 'build.finished'} /></label>
    <label className="bt-form-row">JSON fields to include<input value={fields} onChange={e => setFields(e.target.value)} placeholder="action, release.tag_name" /></label>
    <label className="bt-form-row">Instructions<textarea value={prompt} onChange={e => setPrompt(e.target.value)} rows={3} placeholder="Post a short summary when a release is published." /></label>
    <p className="bt-sub">The routine reads only the selected fields and posts a text report in this bot’s Home.</p>
    {error && <p className="bt-alert" role="alert">{error}</p>}
    <div className="bt-form-footer">
      <button type="button" className="bt-btn is-ghost" onClick={onDone}>Cancel</button>
      <button type="submit" className="bt-btn is-primary" disabled={busy || !name.trim() || !fields.trim() || !prompt.trim()}>{busy ? 'Saving…' : 'Add webhook'}</button>
    </div>
  </form>;
}

export function WebhookRow({ bot, webhook, onChange }: { bot: string; webhook: WebhookView; onChange(): void }) {
  const rpc = useRpc();
  const [setup, setSetup] = useState(false);
  const [confirm, setConfirm] = useState<'rotate' | 'remove'>();
  const [secret, setSecret] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function change(action: 'pause' | 'resume' | 'rotate' | 'remove') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await rpc.call('changeWebhook', { bot, id: webhook.id, action }) as Partial<WebhookCreated>;
      if (result.secret) {
        setSecret(result.secret);
        setSetup(true);
      }
      setConfirm(undefined);
      onChange();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return <div className="bt-row is-routine" role="group" aria-label={webhook.name}>
    <div className="bt-grow">
      <div className="bt-row-title">{webhook.name}</div>
      <div className="bt-sub">Webhook · {webhook.sender === 'github' ? 'GitHub' : 'App or script'} · {webhook.enabled ? 'Enabled' : 'Paused'}</div>
      <div className="bt-rowacts">
        <button className="bt-btn is-sm" aria-expanded={setup} onClick={() => { setSetup(!setup); if (setup) setSecret(undefined); }}>Setup</button>
        <button className="bt-btn is-sm" disabled={busy} onClick={() => void change(webhook.enabled ? 'pause' : 'resume')}>{webhook.enabled ? 'Pause' : 'Resume'}</button>
      </div>
      {setup && <>
        <Setup url={webhook.url} secret={secret} sender={webhook.sender} />
        <div className="bt-form-footer">
          {confirm ? <>
            <button className="bt-btn is-sm is-danger" disabled={busy} onClick={() => void change(confirm)}>{confirm === 'rotate' ? 'Replace secret' : 'Remove webhook'}</button>
            <button className="bt-btn is-sm" onClick={() => setConfirm(undefined)}>Cancel</button>
          </> : <>
            <button className="bt-btn is-sm" onClick={() => setConfirm('rotate')}>Rotate secret</button>
            <button className="bt-btn is-sm" onClick={() => setConfirm('remove')}>Remove</button>
          </>}
        </div>
      </>}
      {error && <p className="bt-alert" role="alert">{error}</p>}
      <details className="bt-sub">
        <summary>Recent deliveries</summary>
        {webhook.receipts.length ? webhook.receipts.map(receipt => <div key={receipt.id}>
          <time>{new Date(receipt.at).toLocaleString()}</time> · {receipt.eventId} · {statuses[receipt.status]}
        </div>) : <span>No deliveries yet.</span>}
      </details>
    </div>
  </div>;
}
