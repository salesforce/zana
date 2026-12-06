import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, MessageSquare, PanelRightOpen } from 'lucide-react';
import { useRealtime, useRpc } from '@zana-ai/zcc-plugin-sdk/app';
import type { FeedPost } from './conversation-feed.js';

type Feed = { posts: FeedPost[]; more: boolean };
type Props = { botId: string; name: string; visible: boolean; open(id: string, title: string): void };

const css = `
.bt-feed{display:flex;flex-direction:column;min-height:210px}.bt-feed-list{display:grid;gap:4px;align-content:start}.bt-feed-post{border-bottom:1px solid var(--border);padding:14px 6px}.bt-feed-by{display:flex;gap:8px;align-items:baseline;font-weight:600}.bt-feed-by time{font-size:11px;color:var(--text-muted);font-weight:400}.bt-feed-post p{white-space:pre-wrap;overflow-wrap:anywhere;margin:5px 0 9px}.bt-feed-tools{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.bt-feed-tools button{display:inline-flex;align-items:center;gap:5px;font:inherit;font-size:12px;padding:3px 0;color:var(--accent-blue);background:none;border:0;cursor:pointer}.bt-feed-tools button:last-child{color:var(--text-muted)}.bt-feed-tools button:hover{text-decoration:underline}.bt-feed-form{position:sticky;bottom:0;margin-top:16px;background:var(--bg-panel);border:1px solid var(--border);border-radius:10px;padding:10px;display:flex;align-items:flex-end;gap:8px}.bt-feed-form textarea{min-width:0;flex:1;resize:vertical;min-height:48px;font:inherit;color:var(--text-primary);background:transparent;border:0}.bt-feed-form button{flex:none}.bt-feed-empty{padding:18px 0;color:var(--text-muted)}`;

export function BotConversationFeed({ botId, name, visible, open }: Props) {
  const rpc = useRpc();
  const [feed, setFeed] = useState<Feed | null>(null);
  const [limit, setLimit] = useState(20);
  const [text, setText] = useState('');
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<{ id: string; text: string } | null>(null);
  const locked = useRef(false);
  const generation = useRef(0);
  const active = useRef(false);

  const refresh = useCallback(async () => {
    if (!visible) return;
    const current = ++generation.current;
    try {
      const result = await rpc.call('conversationFeed', { bot: botId, limit }) as Feed;
      if (current === generation.current) { setFeed(result); setLoadError(''); }
    } catch (cause) {
      if (current === generation.current) setLoadError(String(cause));
    }
  }, [rpc, botId, visible, limit]);

  useEffect(() => {
    active.current = visible;
    void refresh();
    return () => { generation.current++; active.current = false; };
  }, [refresh, visible]);
  useRealtime('bots:changed', payload => {
    if (!(payload as {botId?: string})?.botId || (payload as {botId: string}).botId === botId) void refresh();
  });

  async function show(post?: FeedPost) {
    if (locked.current || (!post && !text.trim())) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      let id: string;
      if (post?.threadId && post.author !== 'bot') {
        const result = await rpc.call('openTopic', { bot: botId, threadId: post.threadId }) as {threadId: string};
        id = result.threadId;
      } else {
        const prompt = text.trim();
        if (!post && request.current?.text !== prompt) request.current = { id: crypto.randomUUID(), text: prompt };
        const args = post ? { requestId: post.id, noticeSeq: post.noticeSeq, notice: true } : { requestId: request.current!.id, text: prompt };
        const result = await rpc.call('openConversationPost', { bot: botId, ...args }) as {threadId: string};
        id = result.threadId;
        if (!post) { request.current = null; setText(''); }
      }
      if (active.current) {
        open(id, name + ' · ' + (post?.text ?? text).slice(0, 60));
        void refresh();
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { locked.current = false; setBusy(false); }
  }

  return <section className="bt-feed" aria-label={name + ' conversation'}>
    <style>{css}</style>
    {loadError && <p role="alert">{loadError} <button onClick={() => void refresh()}>Retry</button></p>}
    {feed?.more && <button className="bt-btn is-sm" onClick={() => setLimit(n => n + 20)}>Show older messages</button>}
    <div className="bt-feed-list">{feed?.posts.map(post => <article className="bt-feed-post" key={post.id}>
      <div className="bt-feed-by"><strong>{post.author === 'user' ? 'You' : name}</strong>
        {post.at && <time dateTime={new Date(post.at).toISOString()}>{new Date(post.at).toLocaleString(undefined, {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'})}</time>}</div>
      <p>{post.text}</p><div className="bt-feed-tools">
        <button disabled={busy} onClick={() => void show(post)}><MessageSquare size={14}/>{post.replies ? post.replies + (post.partialCount ? '+' : '') + (post.replies === 1 && !post.partialCount ? ' reply' : ' replies') : 'Reply in thread'}</button>
        <button disabled={busy} onClick={() => void show(post)}><PanelRightOpen size={15}/>Open in side panel</button>
      </div></article>)}</div>
    {!feed && !loadError && <p role="status">Loading conversation…</p>}
    {feed?.posts.length === 0 && <p className="bt-feed-empty">Start a conversation with {name}. Replies will stay with your message.</p>}
    {error && <p role="alert" className="bt-alert">{error}</p>}
    <form className="bt-feed-form" onSubmit={event => { event.preventDefault(); void show(); }}>
      <textarea aria-label={'Post to ' + name} placeholder={'Message ' + name + '…'} maxLength={8000} value={text} disabled={busy}
        onChange={event => setText(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void show(); }
        }}/>
      <button className="bt-btn is-primary" type="submit" aria-label="Send message" disabled={!text.trim() || busy}><ArrowUp size={16}/></button>
    </form>
  </section>;
}
