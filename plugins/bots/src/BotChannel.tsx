import { MessageSquare } from 'lucide-react';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { experimental_NewThreadComposer as NewThreadComposer, Markdown, useRealtime, useRpc, useZccNavigate, type NewThreadComposerProps } from '@zana-ai/zcc-plugin-sdk/app';
import type { ChannelPost } from './channel.js';

interface ChannelBot {
  id: string;
  name: string;
  color?: string;
  mainThreadId?: string;
  projectId?: string;
  providerId?: string;
  model?: string;
  hostId?: string;
}

interface ChannelPage {
  bot: ChannelBot;
  posts: ChannelPost[];
  nextCursor?: string;
  olderPostsRemoved?: boolean;
}

const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

export const botChannelPath = (id: string) => `channel/${id}`;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function threadTitle(post: ChannelPost): string {
  const title = post.text.split('\n', 1)[0]!.trim().replace(/^#+\s*/, '').replace(/^\*\*(.+)\*\*$/, '$1');
  return title.length > 64 ? `${title.slice(0, 63).trimEnd()}…` : title || 'Thread';
}

export function BotChannel({ botId, avatar }: { botId: string; avatar(bot: ChannelBot, size: number): ReactNode }) {
  const rpc = useRpc();
  const navigate = useZccNavigate();
  const setPanelScope = navigate.setPanelScope;
  const [page, setPage] = useState<ChannelPage>();
  const [older, setOlder] = useState<ChannelPost[]>([]);
  const [olderCursor, setOlderCursor] = useState<string | null>();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [opening, setOpening] = useState<string | null>(null);
  const pendingPost = useRef<{ key: string; requestId: string } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const hasOlder = useRef(false);
  const scroll = useRef<'end' | { previousHeight: number } | null>('end');
  const headRequest = useRef(0);
  const openRequest = useRef(0);
  const mounted = useRef(false);
  const projectId = page?.bot.projectId;
  const cursor = olderCursor === undefined ? page?.nextCursor : olderCursor;

  useEffect(() => {
    setPanelScope?.({ id: botChannelPath(botId), view: botChannelPath(botId), ...(projectId && { projectId }) });
    return () => setPanelScope?.(null);
  }, [botId, projectId, setPanelScope]);

  const refresh = useCallback(async () => {
    const request = ++headRequest.current;
    try {
      const current = await rpc.call('channel.list', { bot: botId }) as ChannelPage;
      if (request !== headRequest.current) return;
      const viewport = list.current;
      if (!scroll.current && viewport && viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 80) {
        scroll.current = 'end';
      }
      setPage(previous => {
        if (!previous || !hasOlder.current) return current;
        const ids = new Set(current.posts.map(post => post.id));
        return { ...current, posts: [...current.posts, ...previous.posts.filter(post => !ids.has(post.id))] };
      });
      setLoadError('');
    } catch (error) {
      if (request === headRequest.current) setLoadError(errorText(error));
    }
  }, [botId, rpc]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      headRequest.current++;
      openRequest.current++;
    };
  }, [refresh]);

  useRealtime('bots:changed', payload => {
    const changed = payload && typeof payload === 'object' && 'botId' in payload ? payload.botId : undefined;
    if (!changed || changed === botId) void refresh();
  });

  useLayoutEffect(() => {
    const viewport = list.current;
    const position = scroll.current;
    if (!viewport || !position) return;
    if (position === 'end') viewport.scrollTop = viewport.scrollHeight;
    else viewport.scrollTop += viewport.scrollHeight - position.previousHeight;
    scroll.current = null;
  }, [older, page]);

  async function loadOlder() {
    if (!cursor || loadingOlder) return;
    setLoadingOlder(true);
    setActionError('');
    try {
      const previous = await rpc.call('channel.list', { bot: botId, before: cursor }) as ChannelPage;
      if (!mounted.current) return;
      hasOlder.current = true;
      if (list.current) scroll.current = { previousHeight: list.current.scrollHeight };
      setOlder(posts => [...posts, ...previous.posts]);
      setOlderCursor(previous.nextCursor ?? null);
    } catch (error) {
      if (mounted.current) setActionError(errorText(error));
    } finally {
      if (mounted.current) setLoadingOlder(false);
    }
  }

  function showThread(threadId: string, title: string) {
    if (!navigate.openPanelAgent?.({ threadId, title })) navigate.toThread(threadId);
  }

  async function openThread(post: ChannelPost) {
    const request = ++openRequest.current;
    setOpening(post.id);
    setActionError('');
    try {
      const { threadId } = await rpc.call('channel.open', { bot: botId, postId: post.id }) as { threadId: string };
      if (request !== openRequest.current) return;
      const link = (row: ChannelPost) => row.id === post.id ? { ...row, threadId } : row;
      setPage(current => current && { ...current, posts: current.posts.map(link) });
      setOlder(posts => posts.map(link));
      showThread(threadId, threadTitle(post));
      void refresh();
    } catch (error) {
      if (request === openRequest.current) setActionError(errorText(error));
    } finally {
      if (request === openRequest.current) setOpening(null);
    }
  }

  const createThread: NewThreadComposerProps['onSubmit'] = async ({ input, providerId, execution }) => {
    if (!input.length) throw new Error('Enter a message first');
    const payload = { input, execution: { ...execution, providerId } };
    const key = JSON.stringify(payload);
    const request = ++openRequest.current;
    const attempt = pendingPost.current?.key === key ? pendingPost.current : { key, requestId: crypto.randomUUID() };
    pendingPost.current = attempt;
    setOpening(null);
    setActionError('');
    const { post } = await rpc.call('channel.post', { bot: botId, requestId: attempt.requestId, ...payload }) as { post: ChannelPost };
    if (!mounted.current) return;
    if (pendingPost.current === attempt) pendingPost.current = null;
    scroll.current = 'end';
    setPage(current => current && { ...current, posts: [post, ...current.posts.filter(row => row.id !== post.id)] });
    if (request === openRequest.current && post.threadId) showThread(post.threadId, threadTitle(post));
    void refresh();
  };

  const bot = page?.bot;
  const posts = [...new Map([...older, ...(page?.posts ?? [])].map(post => [post.id, post])).values()]
    .sort((left, right) => left.createdAt - right.createdAt);
  let sectionDate: string | undefined;
  return <section className="bt-channel" aria-label={bot ? `${bot.name} channel` : 'Bot channel'}>
    <style>{CHANNEL_CSS}</style>
    {bot && <header className="bt-channel-head">
      <div className="bt-channel-identity">
        {avatar(bot, 34)}
        <div><h1>{bot.name}</h1><span>Bot channel</span></div>
      </div>
      <div className="bt-channel-actions">
        {bot.mainThreadId && <button type="button" className="bt-btn" onClick={() => showThread(bot.mainThreadId!, 'Earlier conversation')}>Earlier conversation</button>}
        <button type="button" className="bt-btn" onClick={() => navigate.toPluginPanel('bots', { subPath: `${botChannelPath(bot.id)}/profile` })}>Bot profile</button>
      </div>
    </header>}
    <div className="bt-channel-scroll" ref={list}>
      <div className="bt-channel-content">
        {loadError && <p role="alert" className="bt-channel-feedback">{loadError} <button type="button" className="bt-btn" onClick={() => void refresh()}>Retry</button></p>}
        {!page && !loadError && <p role="status" className="bt-channel-feedback">Loading channel…</p>}
        {bot && !posts.length && <p className="bt-channel-feedback">No posts yet. Start a thread to talk with {bot.name}.</p>}
        {cursor && <div className="bt-channel-older"><button type="button" className="bt-btn" disabled={loadingOlder} onClick={() => void loadOlder()}>
          {loadingOlder ? 'Loading older posts…' : 'Load older posts'}
        </button></div>}
        {!cursor && page?.olderPostsRemoved && <p className="bt-channel-feedback">Some earlier posts expired. You can find their conversations in History.</p>}
        {bot && posts.map(post => {
          const date = dateFormatter.format(post.createdAt);
          const startDay = sectionDate !== date;
          sectionDate = date;
          const isBot = post.author === 'bot';
          const source = post.source === 'routine' ? 'Routine' : post.source === 'webhook' ? 'Webhook' : undefined;
          return <Fragment key={post.id}>
            {startDay && <div className="bt-channel-day">{date}</div>}
            <article className="bt-channel-post">
              {isBot ? avatar(bot, 30) : <div className="bt-channel-user" aria-hidden="true">Y</div>}
              <div className="bt-channel-post-body">
                <div className="bt-channel-byline">
                  <strong>{isBot ? bot.name : 'You'}</strong>
                  <time dateTime={new Date(post.createdAt).toISOString()}>{timeFormatter.format(post.createdAt)}</time>
                  {source && <span className="bt-channel-source">{source}</span>}
                </div>
                {isBot ? <Markdown content={post.text} /> : <div className="bt-channel-user-text">{post.text}</div>}
                <button type="button" className="bt-channel-replies" disabled={opening === post.id} onClick={() => void openThread(post)}>
                  <MessageSquare size={13} aria-hidden="true" />
                  {opening === post.id ? 'Opening thread…' : post.threadId ? 'Open thread' : 'Reply in thread'}
                </button>
              </div>
            </article>
          </Fragment>;
        })}
      </div>
    </div>
    {bot && <footer className="bt-channel-footer">
      {actionError && <p role="alert" className="bt-channel-feedback">{actionError}</p>}
      <NewThreadComposer
        fixedTarget
        draftKey={`bot-channel:${bot.id}`}
        defaultProjectId={bot.projectId}
        defaultProviderId={bot.providerId}
        defaultModel={bot.model}
        defaultHostId={bot.hostId}
        defaultPermissionMode="full"
        onSubmit={createThread}
      />
    </footer>}
  </section>;
}

const CHANNEL_CSS = `
.bt-channel{display:flex;flex:1;min-width:0;min-height:0;flex-direction:column;container-type:inline-size}
.bt-channel-head{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:12px 18px;border-bottom:1px solid var(--border)}
.bt-channel-identity,.bt-channel-actions{display:flex;align-items:center;gap:8px}
.bt-channel-identity{min-width:0}
.bt-channel-identity>div{min-width:0;overflow-wrap:anywhere}
.bt-channel h1{font-size:15px;line-height:1.35;margin:0}
.bt-channel-identity span,.bt-channel-byline time,.bt-channel-day{color:var(--text-muted);font-size:11px}
.bt-channel-actions{flex-wrap:wrap;justify-content:flex-end;flex:none}
.bt-channel-scroll{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain}
.bt-channel-content,.bt-channel-footer{box-sizing:border-box;width:100%;max-width:760px;margin-inline:auto;padding:10px 16px}
.bt-channel-day{display:flex;align-items:center;gap:8px;margin:8px 0 4px}
.bt-channel-day::before,.bt-channel-day::after{content:'';flex:1;height:1px;background:var(--border)}
.bt-channel-older{margin:4px 0 8px;text-align:center}
.bt-channel-post{display:flex;align-items:flex-start;gap:8px;padding:8px;border-radius:6px}
.bt-channel-post:hover{background:var(--bg-elevated)}
.bt-channel-post-body{min-width:0;flex:1;overflow-wrap:anywhere}
.bt-channel-post-body>div>p{margin-block:2px 5px}
.bt-channel-byline{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px}
.bt-channel-source{color:var(--text-muted);font-size:11px;border:1px solid var(--border);border-radius:4px;padding-inline:4px}
.bt-channel-user{display:grid;place-items:center;width:30px;height:30px;flex:none;border-radius:6px;background:var(--bg-elevated);font-size:11px;font-weight:600}
.bt-channel-user-text{white-space:pre-wrap}
.bt-channel-replies{display:inline-flex;align-items:center;gap:6px;margin:4px 0 0;padding:2px 5px;border:0;border-radius:4px;background:transparent;color:var(--accent-blue);font-size:12px;cursor:pointer}
.bt-channel-replies:hover{background:color-mix(in srgb,var(--accent-blue) 13%,transparent)}
.bt-channel-replies:disabled{color:var(--text-muted);cursor:wait}
.bt-channel-feedback{margin:4px 0 8px;color:var(--text-muted)}
.bt-channel-feedback[role="alert"]{color:var(--color-danger,var(--text-primary))}
@container (width < 470px){.bt-channel-head{padding-inline:10px}.bt-channel-actions{gap:4px}.bt-channel-actions .bt-btn{font-size:11px;padding-inline:5px}.bt-channel-content,.bt-channel-footer{padding-inline:8px}}
`;
