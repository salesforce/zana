import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bot as BotIcon, UserRound, MessageSquare } from 'lucide-react';
import { callPluginRpc } from '@zana-ai/zcc-plugin-sdk/app';
import type { TimelineRow } from '@zana-ai/zcc-server-contract';
import { buildOptimisticUserTimelineRow } from '../../components/thread/timeline/optimistic-timeline-row.js';
import { subscribeProductEvent } from '../../lib/product-ws.js';
import { createCoalescedRunner } from '../../lib/coalesced-runner.js';
import { product } from '../../lib/product-client.js';

import { useThreads } from '../../thread-store.js';

interface Post {
  id: string;
  at?: number;
  author: 'bot' | 'user';
  text: string;
  threadId?: string;
  noticeSeq?: number;
  replies?: number;
  lastAnswerSeq?: number;
  partialCount?: boolean;
  participants?: Array<'bot' | 'user'>;
  imagePaths?: string[];
}
type Identity = { id: string; name: string; color?: string; home?: boolean };
type Feed = { posts: Post[]; more: boolean };
const replyLabel = 'Reply in thread';
const empty: Feed = { posts: [], more: false };

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

function AuthorAvatar({ author, bot }: { author: Post['author']; bot: Identity }) {
  const isBot = author === 'bot';
  return <span className={'bot-post-avatar' + (isBot ? ' is-bot' : '')} title={isBot ? bot.name : 'You'}
    style={isBot && bot.color ? { backgroundColor:bot.color } : undefined} aria-hidden="true">
    {isBot ? <BotIcon/> : <UserRound/>}
  </span>;
}

export function mergeBotPosts(rows: TimelineRow[], posts: Post[], home: string) {
  if (!posts.length) return rows;
  const notices = new Set(posts.map(post => post.noticeSeq).filter(seq => seq !== undefined));
  const merged = rows.filter(row => !notices.has(row.sourceSeqStart));
  for (const post of posts) {
    const notice = post.noticeSeq && rows.find(row => row.sourceSeqStart === post.noticeSeq);
    const row = buildOptimisticUserTimelineRow({
      id: 'bot-post/' + post.id, threadId: post.threadId ?? home, text: post.text,
      now: post.at ?? (notice ? notice.createdAt : 0), localImagePaths: post.imagePaths
    });
    merged.push(post.author === 'bot' ? { ...row, role: 'assistant', turnRequest: null } : row);
  }
  return merged.sort((a, b) => a.createdAt - b.createdAt);
}

export function useBotConversation(threadId: string, owner: string | undefined, open: (id: string, title: string) => void) {
  const [bot, setBot] = useState<Identity | null>(null);
  const [feed, setFeed] = useState<Feed>(empty);
  const [limit, setLimit] = useState(20);
  const [error, setError] = useState('');
  const request = useRef<{ key: string; id: string } | null>(null);
  const opening = useRef(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (owner !== 'bots') return;
    let active = true;
    void callPluginRpc('bots', 'threadBot', { threadId }).then(value => {
      const identity = value as Identity | null;
      if (active) setBot(identity?.home ? identity : null);
    }).catch(() => {});
    return () => { active = false; };
  }, [threadId, owner, retry]);

  useEffect(() => {
    if (!bot) return;
    let active = true;
    const refresh = createCoalescedRunner(async () => {
      try {
        const result = await callPluginRpc('bots', 'conversationFeed', { bot: bot.id, limit }) as Feed;
        if (active) { setFeed(result); setError(''); }
      } catch (cause) { if (active) setError(String(cause)); }
    });
    refresh.run();
    const off = subscribeProductEvent<{ pluginId: string; channel: string; payload?: {botId?: string} }>('plugin-signal', signal => {
      if (signal.pluginId === 'bots' && signal.channel === 'bots:changed' &&
        (!signal.payload?.botId || signal.payload.botId === bot.id)) refresh.run();
    });
    return () => { active = false; off(); refresh.dispose(); };
  }, [bot, limit, retry]);

  const send = useCallback<typeof product.threads.send>(async (home, input, mode, options) => {
    const parts = Array.isArray(input) ? input.filter((p): p is Record<string, unknown> => !!p && typeof p === 'object') : [];
    const text = typeof input === 'string' ? input : parts.filter(p => p.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n');
    const key = JSON.stringify([home, input]);
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
    const result = await callPluginRpc('bots', 'prepareConversationPost', {
      threadId: home, requestId: request.current.id, text: text.trim().slice(0, 8000) || 'Attachment',
      imagePaths: parts.flatMap(p => p.type === 'localImage' && typeof p.path === 'string' ? [p.path] : [])
    }) as { threadId: string; submitted?: boolean };
    const response = result.submitted ? { ok: true } :
      await product.threads.send(result.threadId, input, mode, options);
    request.current = null;
    setRetry(value => value + 1);
    return response;
  }, []);

  async function show(post: Post) {
    if (!bot || opening.current) return;
    opening.current = true;
    try {
      const result = await callPluginRpc('bots', post.author === 'bot' ? 'openConversationPost' : 'openTopic',
        post.author === 'bot' ? { bot: bot.id, requestId: post.id, notice: true, noticeSeq: post.noticeSeq } :
          { bot: bot.id, threadId: post.threadId }) as {threadId: string};
      open(result.threadId, bot.name + ' · ' + post.text.slice(0, 60));
    } catch (cause) { setError(String(cause)); }
    finally { opening.current = false; }
  }

  const byId = useMemo(() => new Map(feed.posts.map(post => ['bot-post/' + post.id, post])), [feed]);
  const topicIds = useMemo(() => new Set(feed.posts.map(post => post.threadId)), [feed]);
  const statuses = useThreads(state => state.threads);
  const topics = useMemo(() => new Map(statuses.filter(t => topicIds.has(t.id)).map(t => [t.id, t])), [topicIds, statuses]);
  const header = (rowId: string, at: number, firstOfDay: boolean) => {
    const post = byId.get(rowId);
    if (!post || !bot) return null;
    return <>
      {firstOfDay && at > 0 && <div className="bot-post-day"><span>{dayFormat.format(at)}</span></div>}
      <div className="bot-post-byline">
        <AuthorAvatar author={post.author} bot={bot}/>
        <strong>{post.author === 'user' ? 'You' : bot.name}</strong>
        {at > 0 && <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>{timeFormat.format(at)}</time>}
        {!post.replies && <button type="button" className="bot-start-reply thread-message-action"
          aria-label={replyLabel} onClick={() => void show(post)}>
          <MessageSquare size={16} aria-hidden="true"/>
          <span className="bot-reply-tooltip" aria-hidden="true">{replyLabel}</span>
        </button>}
      </div>
    </>;
  };
  const actions = (rowId: string) => {
    const post = byId.get(rowId);
    if (!post) return null;
    const count = post.replies ?? 0;
    const topic = post.threadId ? topics.get(post.threadId) : undefined;
    const working = topic?.status === 'starting' || topic?.status === 'active';
    const unread = !!topic && (post.lastAnswerSeq ?? 0) > (topic.lastReadSeq ?? 0);
    if (!count && !working && !unread) return null;
    const label = count + (post.partialCount ? '+' : '') + (count === 1 && !post.partialCount ? ' reply' : ' replies');
    return <div className="bot-thread-replies">
      {count > 0 && <button onClick={() => void show(post)} aria-description={bot && post.participants?.length
        ? 'Replies from ' + post.participants.map(author => author === 'bot' ? bot.name : 'you').join(' and ')
        : undefined}>{post.participants?.length && bot
        ? <span className="bot-reply-participants">{post.participants.map(author => <AuthorAvatar key={author} author={author} bot={bot}/>)}</span>
        : <MessageSquare size={14}/>}<span>{label}</span></button>}
      {working && <span className="bot-reply-working" role="status">{bot?.name} is replying…</span>}
      {unread && <button type="button" className="bot-reply-unread" aria-label="Open unread replies" onClick={() => void show(post)}>Unread</button>}
    </div>;
  };
  return { bot, feed, send, header, actions, controls: <>
    {error && <p role="alert">{error} <button onClick={() => setRetry(value => value + 1)}>Retry</button></p>}
    {feed.more && <button type="button" onClick={() => setLimit(value => value + 20)}>Show older posts</button>}
  </> };
}
