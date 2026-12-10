import { useEffect, useMemo, useRef, useState } from 'react';
import { Bot as BotIcon, UserRound, MessageSquare } from 'lucide-react';
import { callPluginRpc } from '@zana-ai/zcc-plugin-sdk/app';
import type { TimelineRow } from '@zana-ai/zcc-server-contract';
import type { ThreadTimelineViewRow } from '@zana-ai/zcc-thread-view';
import type { BotReplySource } from '../../components/thread/secondary-panel/BotReplyDraft.js';
import { buildOptimisticUserTimelineRow } from '../../components/thread/timeline/optimistic-timeline-row.js';
import { subscribeProductEvent } from '../../lib/product-ws.js';
import { createCoalescedRunner } from '../../lib/coalesced-runner.js';
import { product } from '../../lib/product-client.js';
import { useThreads } from '../../thread-store.js';
import { ZanaIcon } from '../../components/icons/ZanaIcon.js';

interface Post {
  id: string;
  at?: number;
  author: 'bot' | 'user';
  text: string;
  threadId?: string;
  noticeSeq?: number;
  sourceSeq?: number;
  replies?: number;
  lastAnswerSeq?: number;
  partialCount?: boolean;
  participants?: Array<'bot' | 'user'>;
  imagePaths?: string[];
}
type Identity = { id: string; name: string; color?: string; home?: boolean; isPrimaryAssistant?: true };
type Feed = {
  posts: Post[];
  more: boolean;
  threadsBySource?: Array<{ sourceSeq: number; threadId: string; lastAnswerSeq: number }>;
};
type ConversationRow = Extract<ThreadTimelineViewRow, { kind: 'conversation' }>;
const replyLabel = 'Continue in thread';
const empty: Feed = { posts: [], more: false };

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

function AuthorAvatar({ author, bot }: { author: Post['author']; bot: Identity }) {
  const isBot = author === 'bot';
  return <span className={'bot-post-avatar' + (isBot ? ' is-bot' : '')} title={isBot ? bot.name : 'You'}
    style={isBot && bot.color ? { backgroundColor:bot.color } : undefined} aria-hidden="true">
    {isBot ? bot.isPrimaryAssistant ? <ZanaIcon size={19} /> : <BotIcon /> : <UserRound />}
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
    merged.push(post.author === 'bot' ? {
      ...row, role: 'assistant', turnRequest: null,
      ...(post.noticeSeq !== undefined && { sourceSeqStart: post.noticeSeq, sourceSeqEnd: post.noticeSeq })
    } : row);
  }
  return merged.sort((a, b) => a.createdAt - b.createdAt);
}

export function useBotConversation(
  threadId: string,
  owner: string | undefined,
  open: (id: string | undefined, title: string, source?: BotReplySource) => void
) {
  const [identity, setIdentity] = useState<{ threadId: string; bot: Identity } | null>(null);
  const [result, setResult] = useState<{ threadId: string; feed: Feed } | null>(null);
  const threadBot = owner === 'bots' && identity?.threadId === threadId ? identity.bot : null;
  const bot = threadBot?.home ? threadBot : null;
  const feed = bot && result?.threadId === threadId ? result.feed : empty;
  const [limit, setLimit] = useState(20);
  const [error, setError] = useState('');
  const opening = useRef(false);
  const currentThread = useRef(threadId);
  currentThread.current = threadId;
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (owner !== 'bots') return;
    let active = true;
    void callPluginRpc('bots', 'threadBot', { threadId }).then(value => {
      const bot = value as Identity | null;
      if (active) setIdentity(bot ? { threadId, bot } : null);
    }).catch(() => {});
    return () => { active = false; };
  }, [threadId, owner, retry]);

  useEffect(() => {
    if (!bot) return;
    let active = true;
    const refresh = createCoalescedRunner(async () => {
      try {
        const feed = await callPluginRpc('bots', 'conversationFeed', { bot: bot.id, limit }) as Feed;
        if (active) setResult({ threadId, feed });
      } catch (cause) { if (active) setError(String(cause)); }
    });
    refresh.run();
    const off = subscribeProductEvent<{ pluginId: string; channel: string; payload?: {botId?: string} }>('plugin-signal', signal => {
      if (signal.pluginId === 'bots' && signal.channel === 'bots:changed' &&
        (!signal.payload?.botId || signal.payload.botId === bot.id)) refresh.run();
    });
    return () => { active = false; off(); refresh.dispose(); };
  }, [bot, limit, retry, threadId]);

  async function show(text: string, sourceSeq: number, topicId?: string) {
    if (!bot || opening.current) return;
    opening.current = true;
    setError('');
    try {
      if (topicId) {
        const { threadId: id } = await callPluginRpc('bots', 'openTopic', { bot: bot.id, threadId: topicId }) as { threadId: string };
        if (currentThread.current === threadId) open(id, bot.name + ' · ' + text.slice(0, 60), sourceSeq > 0 ? { sourceSeq } : undefined);
      } else {
        const source = await callPluginRpc('bots', 'replySource', { bot: bot.id, threadId, sourceSeq }) as {
          title: string; text: string; question?: string; threadId?: string;
        };
        if (currentThread.current === threadId) open(source.threadId, bot.name + ' · ' + source.title,
          { sourceSeq, text: source.text, question: source.question });
      }
    } catch (cause) {
      if (currentThread.current === threadId) setError(String(cause));
    } finally { opening.current = false; }
  }

  async function sendReply(sourceSeq: number, text: string) {
    if (!bot) throw new Error('The bot conversation is still loading.');
    const { threadId: topicId } = await callPluginRpc('bots', 'replySource', {
      bot: bot.id, threadId, sourceSeq, prepare: true
    }) as { threadId: string };
    await product.threads.send(topicId, text, 'queue-if-active');
    return topicId;
  }

  const byId = useMemo(() => new Map(feed.posts.map(post => ['bot-post/' + post.id, post])), [feed.posts]);
  const bySource = useMemo(() => new Map(feed.threadsBySource?.map(reply => [reply.sourceSeq, reply])), [feed.threadsBySource]);
  const statuses = useThreads(state => state.threads);
  const topicIds = useMemo(() => new Set([
    ...feed.posts.map(post => post.threadId), ...(feed.threadsBySource ?? []).map(reply => reply.threadId)
  ]), [feed]);
  const topics = useMemo(() => new Map(statuses.filter(topic => topicIds.has(topic.id)).map(topic => [topic.id, topic])), [topicIds, statuses]);

  function discussion(row: ConversationRow) {
    const post = byId.get(row.id);
    const sourceSeq = post?.noticeSeq ?? row.sourceSeqEnd;
    const link = bySource.get(sourceSeq);
    return { post, sourceSeq, topicId: post?.threadId ?? link?.threadId,
      lastAnswerSeq: post?.lastAnswerSeq ?? link?.lastAnswerSeq ?? 0, text: post?.text ?? row.text };
  }

  const header = (row: ConversationRow, firstOfDay: boolean, streaming: boolean) => {
    if (!bot || (row.role === 'user' && (row.initiator !== 'user' || row.messageSource))) return null;
    const { post, sourceSeq, topicId, text } = discussion(row);
    const author = post?.author ?? (row.role === 'assistant' ? 'bot' : 'user');
    const at = row.createdAt;
    return <>
      {firstOfDay && at > 0 && <div className="bot-post-day"><span>{dayFormat.format(at)}</span></div>}
      <div className="bot-post-byline">
        <AuthorAvatar author={author} bot={bot}/>
        <strong>{author === 'user' ? 'You' : bot.name}</strong>
        {at > 0 && <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>{timeFormat.format(at)}</time>}
        {row.role === 'assistant' && !streaming && !topicId && sourceSeq > 0 && text.trim() &&
          <button type="button" className="bot-start-reply thread-message-action" aria-label={replyLabel}
            onClick={() => void show(text, sourceSeq)}>
            <MessageSquare size={16} aria-hidden="true"/>
            <span className="bot-reply-tooltip" aria-hidden="true">{replyLabel}</span>
          </button>}
      </div>
    </>;
  };
  const actions = (row: ConversationRow) => {
    if (!bot) return null;
    const { post, sourceSeq, topicId, lastAnswerSeq, text } = discussion(row);
    if (!topicId) return null;
    const topic = topics.get(topicId);
    const working = topic?.status === 'starting' || topic?.status === 'active';
    const unread = !!topic && lastAnswerSeq > (topic.lastReadSeq ?? 0);
    const count = post?.replies ?? 0;
    const legacy = post && post.sourceSeq === undefined;
    const countLabel = count + (post?.partialCount ? '+' : '') + (count === 1 && !post?.partialCount ? ' reply' : ' replies');
    const openThread = () => void show(text, sourceSeq, topicId);
    return <div className="bot-thread-replies">
      <button type="button" onClick={openThread} aria-description={post?.participants?.length
        ? 'Replies from ' + post.participants.map(author => author === 'bot' ? bot.name : 'you').join(' and ') : undefined}>
        {legacy && post.participants?.length
          ? <span className="bot-reply-participants">{post.participants.map(author => <AuthorAvatar key={author} author={author} bot={bot}/>)}</span>
          : <MessageSquare size={14} />}
        <span>{legacy && count > 0 ? countLabel : 'View thread'}</span>
      </button>
      {working && <span className="bot-reply-working" role="status">{bot.name} is replying…</span>}
      {unread && <button type="button" className="bot-reply-unread" aria-label="Open unread replies" onClick={openThread}>Unread</button>}
    </div>;
  };
  return { bot, isPrimaryAssistant: threadBot?.isPrimaryAssistant === true, feed, header, actions, sendReply, controls: <>
    {error && <p role="alert">{error} <button onClick={() => { setError(''); setRetry(value => value + 1); }}>Retry</button></p>}
    {feed.more && <button type="button" onClick={() => setLimit(value => value + 20)}>Show older posts</button>}
  </> };
}
