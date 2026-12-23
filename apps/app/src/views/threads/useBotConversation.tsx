import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Bot as BotIcon, UserRound, MessageSquare } from 'lucide-react';
import { callPluginRpc } from '@zana-ai/zcc-plugin-sdk/app';
import type { TimelineRow } from '@zana-ai/zcc-server-contract';
import type { ThreadTimelineViewRow } from '@zana-ai/zcc-thread-view';
import type { BotReplySource } from '../../components/thread/secondary-panel/BotReplyDraft.js';
import { buildOptimisticUserTimelineRow } from '../../components/thread/timeline/optimistic-timeline-row.js';
import { subscribeProductEvent } from '../../lib/product-ws.js';
import { createCoalescedRunner } from '../../lib/coalesced-runner.js';
import { botDiscussionTitle } from '../../lib/bot-discussion-title.js';
import { useThreads } from '../../thread-store.js';
import { product } from '../../lib/product-client.js';
import { notifyThreadSubmitted } from '../../plugins/thread-context-target.js';
import { dispatchThreadMessageSent } from '../../components/thread/timeline/thread-optimistic-events.js';
import { BotReplyOptions } from './BotReplyOptions.js';
import { ZanaIcon } from '../../components/icons/ZanaIcon.js';

type ReplySummary = {
  replies?: number;
  partialCount?: boolean;
  participants?: Array<'bot' | 'user'>;
};

interface Post extends ReplySummary {
  id: string;
  at?: number;
  author: 'bot' | 'user';
  text: string;
  threadId?: string;
  noticeSeq?: number;
  replyOptions?: string[];
  sourceSeq?: number;
  lastAnswerSeq?: number;
  imagePaths?: string[];
}
type Identity = { id: string; name: string; color?: string; home?: boolean; isPrimaryAssistant?: true; failover?: true; providerId?: string; model?: string };
export type BotTopicHarness = { providerId?: string; model?: string };
type PreparedTarget = { threadId: string; submitted?: boolean; providerId?: string };
type Feed = {
  posts: Post[];
  more: boolean;
  threadsBySource?: Array<ReplySummary & { sourceSeq: number; threadId: string; lastAnswerSeq: number }>;
};
type ConversationRow = Extract<ThreadTimelineViewRow, { kind: 'conversation' }>;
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
  const [identity, setIdentity] = useState<{ threadId: string; bot: Identity | null; failed?: boolean } | null>(null);
  const [result, setResult] = useState<{ threadId: string; feed: Feed } | null>(null);
  const botOwned = owner === 'bots';
  const lookup = botOwned && identity?.threadId === threadId ? identity : null;
  const threadBot = lookup?.bot;
  const bot = threadBot?.home ? threadBot : null;
  const feed = bot && result?.threadId === threadId ? result.feed : empty;
  const [limit, setLimit] = useState(20);
  const [error, setError] = useState('');
  const [replyTo, setReplyTo] = useState<{ sourceSeq: number; title: string; cancel: () => void }>();
  useEffect(() => { setReplyTo(undefined); }, [threadId]);
  const opening = useRef(false);
  const currentThread = useRef(threadId);
  currentThread.current = threadId;
  const [identityRetry, setIdentityRetry] = useState(0);
  const [feedRetry, setFeedRetry] = useState(0);

  useEffect(() => {
    if (!botOwned) return;
    let active = true;
    void callPluginRpc('bots', 'threadBot', { threadId }).then(value => {
      const bot = value as Identity | null;
      if (active) setIdentity({ threadId, bot });
    }).catch(() => {
      if (active) setIdentity({ threadId, bot: null, failed: true });
    });
    return () => { active = false; };
  }, [threadId, botOwned, identityRetry]);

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
  }, [bot, limit, feedRetry, threadId]);

  async function show(text: string, sourceSeq: number, topicId?: string) {
    if (!bot || opening.current) return;
    opening.current = true;
    setError('');
    try {
      if (topicId) {
        const { threadId: id } = await callPluginRpc('bots', 'openTopic', { bot: bot.id, threadId: topicId }) as { threadId: string };
        if (currentThread.current === threadId) open(id, bot.name + ' · ' + botDiscussionTitle(text).slice(0, 60), sourceSeq > 0 ? { sourceSeq } : undefined);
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

  async function prepareReplyTarget(sourceSeq: number, harness?: BotTopicHarness): Promise<PreparedTarget> {
    if (!bot) throw new Error('The bot conversation is still loading.');
    const target = await callPluginRpc('bots', 'replySource', {
      bot: bot.id, threadId, sourceSeq, prepare: true, ...(harness?.providerId && { harness })
    }) as { threadId?: string; providerId?: string } | null;
    if (!target?.threadId || target.threadId === threadId) throw new Error('Could not open the reply thread.');
    return { threadId: target.threadId, ...(target.providerId && { providerId: target.providerId }) };
  }

  async function prepareReply(sourceSeq: number) {
    return (await prepareReplyTarget(sourceSeq)).threadId;
  }

  function clearReply(sourceSeq: number) {
    setReplyTo(current => current?.sourceSeq === sourceSeq ? undefined : current);
  }

  useEffect(() => {
    if (!threadBot?.isPrimaryAssistant) return;
    return subscribeProductEvent<{ pluginId: string; channel: string; payload?: {botId?: string} }>('plugin-signal', signal => {
      if (signal.pluginId === 'bots' && signal.channel === 'bots:changed' &&
          (!signal.payload?.botId || signal.payload.botId === threadBot.id)) setIdentityRetry(value => value + 1);
    });
  }, [threadBot?.id, threadBot?.isPrimaryAssistant]);

  // Keep the native composer and its persistent request ID. An enrolled Home
  // or topic sends only through the signed queue, even while the laptop is a standby.
  const shared = threadBot?.isPrimaryAssistant && threadBot.failover;
  const threadedSend = shared ? {
    replyTo,
    defaultProviderId: threadBot.providerId,
    async prepare(requestId: string, text: string, imagePaths: string[], _harness?: BotTopicHarness): Promise<PreparedTarget> {
      if (imagePaths.length) throw new Error('Failover conversations currently accept text only.');
      if (replyTo) throw new Error('Open the original topic to continue this conversation while failover is active.');
      const status = await callPluginRpc('bots', 'continuityStatus', {bot:threadBot.id}) as {
        connected?: boolean; activated?: boolean; binding?: string; paused?:boolean; pending?: {requestId: string};
      };
      if (!status?.binding || !status.connected || !status.activated || status.paused)
        throw new Error('The shared assistant is unavailable. Your message has not been sent.');
      if (status.pending && status.pending.requestId !== requestId)
        throw new Error('Review the unconfirmed request in Monitor before sending another message.');
      await callPluginRpc('bots','desktop.continuityControl',{
        bot:threadBot.id,binding:status.binding,action:'submit',kind:'message',requestId,message:text,
        ...(!threadBot.home && {topicId:threadId})
      });
      return {threadId,submitted:true};
    },
    onSent(_id:string,_text:string) {
      if(currentThread.current===threadId)setFeedRetry(value=>value+1);
    }
  } : bot ? {
    replyTo,
    // Each Home post starts a new topic, so the composer may pick its harness. The bot's setting is the default.
    defaultProviderId: bot.providerId,
    async prepare(requestId: string, text: string, imagePaths: string[], harness?: BotTopicHarness) {
      if (replyTo) return prepareReplyTarget(replyTo.sourceSeq, harness);
      const target = await callPluginRpc('bots', 'prepareConversationPost', {
        threadId, requestId, text, imagePaths, threaded: true, ...(harness?.providerId && { harness })
      }) as PreparedTarget | null;
      if (!target?.threadId || target.threadId === threadId) throw new Error('Could not open a reply thread.');
      return target;
    },
    onSent(id: string, text: string) {
      if (currentThread.current !== threadId) return;
      if (replyTo) {
        clearReply(replyTo.sourceSeq);
        open(id, bot.name + ' · ' + replyTo.title, { sourceSeq: replyTo.sourceSeq });
      } else open(id, bot.name + ' · ' + (botDiscussionTitle(text).slice(0, 60) || 'Attachment'));
    }
  } : undefined;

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
    return { post, link, sourceSeq, topicId: post?.threadId ?? link?.threadId,
      lastAnswerSeq: post?.lastAnswerSeq ?? link?.lastAnswerSeq ?? 0, text: post?.text ?? row.text };
  }

  const header = (row: ConversationRow, firstOfDay: boolean, toolbar?: ReactNode) => {
    if (!bot || (row.role === 'user' && (row.initiator !== 'user' || row.messageSource))) return null;
    const post = byId.get(row.id);
    const author = post?.author ?? (row.role === 'assistant' ? 'bot' : 'user');
    const at = row.createdAt;
    return <>
      {firstOfDay && at > 0 && <div className="bot-post-day"><span>{dayFormat.format(at)}</span></div>}
      <div className="bot-post-byline">
        <AuthorAvatar author={author} bot={bot}/>
        <strong>{author === 'user' ? 'You' : bot.name}</strong>
        {at > 0 && <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>{timeFormat.format(at)}</time>}
        {toolbar}
      </div>
    </>;
  };
  const reply = (row: ConversationRow) => {
    if (!bot || row.role !== 'assistant') return undefined;
    const { sourceSeq, topicId, text } = discussion(row);
    if (!topicId && (sourceSeq <= 0 || !text.trim())) return undefined;
    return () => { void show(text, sourceSeq, topicId); };
  };
  const actions = (row: ConversationRow) => {
    if (!bot) return null;
    const { post, link, sourceSeq, topicId, lastAnswerSeq, text } = discussion(row);
    const title = post?.replyOptions?.length ? botDiscussionTitle(text).slice(0, 80) : '';
    const options = post?.author === 'bot' && post.noticeSeq && post.replyOptions?.length && !post.replies
      ? <BotReplyOptions key={post.id} postId={post.id} options={post.replyOptions}
          onOther={() => setReplyTo({ sourceSeq, title, cancel: () => clearReply(sourceSeq) })}
          onDismiss={() => clearReply(sourceSeq)}
          submit={async instruction => {
            const id = await prepareReply(sourceSeq);
            const request = instruction + '\n\nRespond in this thread only. Do not send, schedule or change anything externally.';
            await product.threads.send(id, [{ type: 'text', text: request }], 'start');
            notifyThreadSubmitted(id);
            dispatchThreadMessageSent(id);
            if (currentThread.current === threadId) {
              clearReply(sourceSeq);
              open(id, bot.name + ' · ' + title, { sourceSeq });
            }
          }} /> : null;
    if (!topicId) return <>{options}</>;
    const topic = topics.get(topicId);
    const working = topic?.status === 'starting' || topic?.status === 'active';
    const unread = !!topic && lastAnswerSeq > (topic.lastReadSeq ?? 0);
    const summary = post?.threadId ? post : link;
    const { replies: count = 0, partialCount, participants = [] } = summary ?? {};
    const countLabel = count + (partialCount ? '+' : '') + (count === 1 && !partialCount ? ' reply' : ' replies');
    const openThread = () => void show(text, sourceSeq, topicId);
    return <>{options}<div className="bot-thread-replies">
      <button type="button" onClick={openThread} aria-description={participants.length > 0
        ? 'Replies from ' + participants.map(author => author === 'bot' ? bot.name : 'you').join(' and ') : undefined}>
        {participants.length > 0
          ? <span className="bot-reply-participants">{participants.map(author => <AuthorAvatar key={author} author={author} bot={bot}/>)}</span>
          : <MessageSquare size={14} />}
        <span>{count > 0 ? countLabel : 'View thread'}</span>
      </button>
      {working && <span className="bot-reply-working" role="status">{bot.name} is replying…</span>}
      {unread && <button type="button" className="bot-reply-unread" aria-label="Open unread replies" onClick={openThread}>Unread</button>}
    </div></>;
  };
  let composerStatus: ReactNode = null;
  if (botOwned && !lookup) {
    composerStatus = <p role="status">Loading bot conversation…</p>;
  } else if (lookup?.failed) {
    composerStatus = <p role="alert">Could not load the bot conversation. <button type="button" onClick={() => {
      setIdentity(null);
      setIdentityRetry(value => value + 1);
    }}>Retry</button></p>;
  }
  return { bot, isBotConversation: Boolean(threadBot), isPrimaryAssistant: threadBot?.isPrimaryAssistant === true, feed, header, reply, actions, prepareReply, threadedSend, composerStatus, controls: <>
    {shared && <p role="status">Failover is active. Text requests run on the current owner. Track results in Monitor.</p>}
    {error && <p role="alert">{error} <button onClick={() => { setError(''); setFeedRetry(value => value + 1); }}>Retry</button></p>}
    {feed.more && <button type="button" onClick={() => setLimit(value => value + 20)}>Show older posts</button>}
  </> };
}
