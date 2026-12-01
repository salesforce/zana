import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ChevronRight, House, MessageSquare, Plus } from 'lucide-react';
import { useRealtime, useRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { Section } from './BotSection.js';

type Topic = { threadId: string; title: string };
type Props = { botId: string; visible: boolean; open(threadId: string, title?: string): void };

export function BotConversations({ botId, visible, open }: Props) {
  const rpc = useRpc();
  const [topics, setTopics] = useState<Topic[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState('');
  const [title, setTitle] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const fetchId = useRef(0);
  const live = useRef(false);
  const submission = useRef<{ title: string; requestId: string } | null>(null);
  const refresh = useCallback(async () => {
    if (!visible) return;
    const id = ++fetchId.current;
    try {
      const rows = await rpc.call('topics', { bot: botId }) as Topic[];
      if (id === fetchId.current) { setTopics(rows); setLoadError(false); }
    } catch {
      if (id === fetchId.current) setLoadError(true);
    }
  }, [botId, rpc, visible]);
  useEffect(() => {
    live.current = visible;
    void refresh();
    return () => { live.current = false; fetchId.current++; };
  }, [refresh, visible]);
  useRealtime('bots:changed', payload => {
    const changed = (payload as { botId?: string } | null)?.botId;
    if (!changed || changed === botId) void refresh();
  });

  async function openConversation(method: 'openThread' | 'openTopic' | 'createTopic', args: Record<string, string>, label?: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const { threadId } = await rpc.call(method, { bot: botId, ...args }) as { threadId: string };
      if (method === 'createTopic') {
        submission.current = null;
        setTitle(null);
        void refresh();
      }
      if (live.current) open(threadId, label);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function create(event: FormEvent) {
    event.preventDefault();
    const name = title?.trim();
    if (!name || inFlight.current) return;
    if (submission.current?.title !== name) submission.current = { title: name, requestId: crypto.randomUUID() };
    void openConversation('createTopic', submission.current, name);
  }

  return <Section label="Conversations" action={title === null &&
    <button type="button" className="bt-btn is-sm" disabled={busy} onClick={() => { setError(''); setTitle(''); }}><Plus size={14} aria-hidden="true" />New chat</button>}>
    {title !== null && <form onSubmit={create} onKeyDown={event => {
      if (event.key === 'Escape' && !busy) { setTitle(null); setError(''); }
    }}>
      <label className="bt-form-row">Conversation title<input autoFocus value={title} maxLength={80} disabled={busy} onChange={event => setTitle(event.target.value)} /></label>
      <div className="bt-form-footer">
        <button type="button" className="bt-btn" disabled={busy} onClick={() => { setTitle(null); setError(''); }}>Cancel</button>
        <button type="submit" className="bt-btn is-primary" disabled={busy || !title.trim()}>Create chat</button>
      </div>
    </form>}
    <button type="button" className="bt-conversation" disabled={busy} onClick={() => void openConversation('openThread', {})}>
      <House size={16} aria-hidden="true" /><span className="bt-grow">Home</span><ChevronRight size={15} aria-hidden="true" />
    </button>
    {(expanded ? topics : topics.slice(0, 5)).map(topic =>
      <button type="button" key={topic.threadId} className="bt-conversation" disabled={busy}
        onClick={() => void openConversation('openTopic', { threadId: topic.threadId }, topic.title)}>
        <MessageSquare size={16} aria-hidden="true" /><span className="bt-grow">{topic.title}</span><ChevronRight size={15} aria-hidden="true" />
      </button>)}
    {topics.length > 5 && <button type="button" className="bt-btn is-ghost" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? 'Show less' : 'Show all ' + topics.length + ' topic chats'}</button>}
    {loadError && <p role="alert" className="bt-empty-line">Couldn’t load conversations. <button type="button" className="bt-btn" onClick={() => void refresh()}>Retry</button></p>}
    {error && <p role="alert" className="bt-empty-line">{error}</p>}
  </Section>;
}
