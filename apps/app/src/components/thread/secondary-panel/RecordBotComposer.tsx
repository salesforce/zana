import { useEffect, useRef, useState } from 'react';
import { Bot, Send } from 'lucide-react';
import type { PluginPageContext } from '@zana-ai/zcc-domain/thread-runtime';
import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk/app';
import type { PanelBotTarget } from '../../../plugins/plugin-panel-agent.js';
import { PANEL_AGENT_DRAFT_MAX_LENGTH } from '../../../plugins/plugin-panel-agent.js';

export interface PanelBotDraft extends PanelBotTarget {
  /** Captured when the record action was selected. Missing/changed page context fails closed. */
  page?: PluginPageContext;
}

type RecordThread = NonNullable<NonNullable<PluginNavPanelRegistration['experimental_profileBots']>['recordThread']>;

/** A record bot has a fixed Project and harness. The normal thread view takes over after the first send. */
export function RecordBotComposer({ target, name, prompt, recordThread, onThread }: {
  target: PanelBotDraft; name: string; prompt: string; recordThread?: RecordThread; onThread(threadId: string): void;
}) {
  const [message, setMessage] = useState(prompt);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'sending' | 'failed'>('loading');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const submitted = useRef(false);
  const request = useRef<{ prompt: string; requestId: string } | null>(null);
  const onThreadRef = useRef(onThread);
  onThreadRef.current = onThread;
  const scope = target.page;
  const generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current;
    submitted.current = false;
    setError('');
    setPhase('loading');
    if (recordThread && scope) {
      void Promise.resolve().then(() => recordThread(target.contributorId, target.botId, scope)).then(id => {
        if (current !== generation.current) return;
        if (id) onThreadRef.current(id);
        else setPhase('ready');
      }).catch((reason: unknown) => {
        if (current === generation.current) { setPhase('failed'); setError(reason instanceof Error ? reason.message : 'Could not open this conversation.'); }
      });
    }
    return () => { generation.current++; };
  }, [recordThread, target, scope, attempt]);

  async function send() {
    const text = message.trim();
    if (!scope || !recordThread || !text || phase !== 'ready' || submitted.current) return;
    const current = generation.current;
    submitted.current = true;
    setPhase('sending');
    setError('');
    if (request.current?.prompt !== text) request.current = { prompt: text, requestId: crypto.randomUUID() };
    try {
      const threadId = await recordThread(target.contributorId, target.botId, scope, request.current);
      if (!threadId) throw new Error('The bot could not start a thread for this record.');
      if (current === generation.current) onThreadRef.current(threadId);
    } catch (reason) {
      if (current === generation.current) {
        submitted.current = false;
        setPhase('ready');
        setError(reason instanceof Error ? reason.message : 'The message could not be sent.');
      }
    }
  }

  return <section className="record-bot-composer" aria-label="Record bot conversation">
    <header><Bot size={18} aria-hidden="true" /><h3>{name}</h3></header>
    <p className="record-bot-scope">{scope?.page?.title || 'Record unavailable'} · {target.connectionLabel}</p>
    {!scope || !recordThread ? <p role="alert">This bot or its record is unavailable. Reopen the record and choose an available bot.</p>
      : phase === 'loading' ? <p role="status">Opening record conversation…</p>
      : <>{error && <p className="panel-agent-tab-error" role="alert">{error}</p>}
        {phase === 'failed' ? <button className="btn" onClick={() => setAttempt(n => n + 1)}>Try again</button>
          : <form onSubmit={event => { event.preventDefault(); void send(); }}>
            <label>Message about this record
              <textarea autoFocus rows={5} maxLength={PANEL_AGENT_DRAFT_MAX_LENGTH} value={message}
                readOnly={phase === 'sending'} onChange={event => setMessage(event.target.value)}
                onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void send(); } }} />
            </label>
            <button className="btn btn-primary" type="submit" disabled={phase === 'sending' || !message.trim()}>
              <Send size={14} aria-hidden="true" /> {phase === 'sending' ? 'Sending…' : 'Send message'}
            </button>
          </form>}
      </>}
  </section>;
}
