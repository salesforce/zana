// @vitest-environment jsdom
import { act, fireEvent, render, renderHook, screen, waitFor, within, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { callPluginRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { buildTimelineViewRows } from '@zana-ai/zcc-thread-view';
import { buildOptimisticUserTimelineRow } from '../../components/thread/timeline/optimistic-timeline-row.js';
import { MessageActionBar } from '../../components/thread/timeline/MessageActionBar.js';
import { product } from '../../lib/product-client.js';
import { useThreads } from '../../thread-store.js';
import { mergeBotPosts, useBotConversation } from './useBotConversation.js';

vi.mock('../../lib/product-client.js', () => ({ product: { threads: { send: vi.fn() } } }));
vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({ callPluginRpc: vi.fn() }));
type PluginSignal = {pluginId: string; channel: string; payload?: {botId?: string}};
const signals = vi.hoisted(() => ({listener: undefined as ((signal: PluginSignal) => void) | undefined}));
vi.mock('../../lib/product-ws.js', () => ({subscribeProductEvent: (_event: string, listener: (signal: PluginSignal) => void) => {
  signals.listener = listener;
  return () => { signals.listener = undefined; };
}}));

const at = Date.UTC(2026, 5, 10, 12);
const update = { author: 'bot' as const, id: 'notice', text: 'Scheduled update', noticeSeq: 42, replies: 0, at };
const source = buildOptimisticUserTimelineRow({ threadId: 'home', text: 'The build passed.', now: at });
const answer = { ...source, id: 'native-answer', role: 'assistant' as const, turnRequest: null, sourceSeqStart: 29, sourceSeqEnd: 31 };
const open = vi.fn();
const rpc = vi.mocked(callPluginRpc);

function Chat({ owner = 'bots', streaming = false }: { owner?: string; streaming?: boolean }) {
  const state = useBotConversation('home', owner, open);
  const rows = buildTimelineViewRows(mergeBotPosts([answer], state.feed.posts, 'home'));
  return <>{rows.map(row => {
    if (row.kind !== 'conversation') return null;
    const onReply = row.id === answer.id && streaming ? undefined : state.reply(row);
    return <article key={row.id} aria-label={row.text}>
      {state.header(row, row.id === answer.id, <MessageActionBar text={row.text} onReply={onReply} grouped />)}
      {state.actions(row)}
    </article>;
  })}{state.controls}</>;
}

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot' ? { home: true, id: 'b', name: 'Scout' } :
    method === 'conversationFeed' ? { posts: [update], more: false } :
    { title: 'The build passed.', text: 'The build passed.', question: 'How did it go?' });
});
afterEach(() => { cleanup(); useThreads.setState({ threads: [] }); });

it('preserves native rows and replaces notice rows with attributed updates at the same sequence', () => {
  const old = buildOptimisticUserTimelineRow({ threadId: 'home', text: 'Earlier', now: 1 });
  const notice = { ...old, sourceSeqStart: 42, createdAt: 2 };
  expect(mergeBotPosts([old], [], 'home')).toEqual([old]);
  const rows = mergeBotPosts([old, notice], [{ ...update, at: undefined },
    { author: 'user', id: 'q', at: 3, text: 'Check', imagePaths: ['/image'] }], 'home');
  expect(rows.map(row => row.id)).toEqual([old.id, 'bot-post/notice', 'bot-post/q']);
  expect(rows[1]).toMatchObject({ role: 'assistant', createdAt: 2, sourceSeqStart: 42, sourceSeqEnd: 42 });
  expect(rows[2]).toMatchObject({ role: 'user', attachments: { localImagePaths: ['/image'] } });
});

it('opens a draft from an answer without preparing a topic', async () => {
  const { container } = render(<Chat />);
  await screen.findByRole('article', { name: update.text });
  expect(container.querySelector('time')?.dateTime).toBe('2026-06-10T12:00:00.000Z');
  expect(container.querySelector('.bot-post-day')?.textContent).toContain('2026');
  const reply = within(screen.getByRole('article', { name: answer.text })).getByRole('button', { name: 'Reply in thread' });
  fireEvent.click(reply);
  await waitFor(() => expect(open).toHaveBeenCalledWith(undefined, 'Scout · The build passed.',
    { sourceSeq: 31, text: answer.text, question: 'How did it go?' }));
  expect(rpc).toHaveBeenCalledWith('bots', 'replySource', { bot: 'b', threadId: 'home', sourceSeq: 31 });
  expect(rpc).not.toHaveBeenCalledWith('bots', 'replySource', expect.objectContaining({ prepare: true }));
});

it('prepares the source on submission and returns the topic as the send target', async () => {
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot' ? { home: true, id: 'b', name: 'Scout' } :
    method === 'conversationFeed' ? { posts: [], more: false } : { threadId: 'topic' });
  const { result } = renderHook(() => useBotConversation('home', 'bots', open));
  await expect(result.current.prepareReply(31)).rejects.toThrow('still loading');
  await waitFor(() => expect(result.current.bot?.id).toBe('b'));
  await expect(result.current.prepareReply(31)).resolves.toBe('topic');
  expect(rpc).toHaveBeenCalledWith('bots', 'replySource', { bot: 'b', threadId: 'home', sourceSeq: 31, prepare: true });
  rpc.mockResolvedValueOnce({});
  await expect(result.current.prepareReply(31)).rejects.toThrow('Could not open the reply thread');
});

it('opens a composer-created topic only for its original Home conversation', async () => {
  const { result, rerender } = renderHook(({ id }) => useBotConversation(id, 'bots', open), { initialProps: { id: 'home' } });
  await waitFor(() => expect(result.current.threadedSend).toBeDefined());
  const send = result.current.threadedSend!;
  rpc.mockResolvedValueOnce({ threadId: 'topic', submitted: true });
  await expect(send.prepare('request', 'Hello', [])).resolves.toEqual({ threadId: 'topic', submitted: true });
  expect(rpc).toHaveBeenCalledWith('bots', 'prepareConversationPost', {
    threadId: 'home', requestId: 'request', text: 'Hello', imagePaths: [], threaded: true
  });
  rpc.mockResolvedValueOnce({ threadId: 'home' });
  await expect(send.prepare('request', 'Hello', [])).rejects.toThrow('Could not open a reply thread');
  send.onSent('topic', '');
  expect(open).toHaveBeenCalledWith('topic', 'Scout · Attachment');
  rerender({ id: 'different' });
  send.onSent('topic', 'Hello');
  expect(open).toHaveBeenCalledTimes(1);
});

it('offers the bot default harness and forwards the composer pick for new topics and replies', async () => {
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot'
    ? { home: true, id: 'b', name: 'Scout', providerId: 'codex', model: 'gpt-5.5' }
    : { posts: [], more: false });
  const { result } = renderHook(() => useBotConversation('home', 'bots', open));
  await waitFor(() => expect(result.current.threadedSend?.defaultProviderId).toBe('codex'));
  rpc.mockResolvedValueOnce({ threadId: 'topic', providerId: 'claude-code' });
  await expect(result.current.threadedSend!.prepare('request', 'Hello', [], { providerId: 'claude-code', model: 'opus' }))
    .resolves.toEqual({ threadId: 'topic', providerId: 'claude-code' });
  expect(rpc).toHaveBeenLastCalledWith('bots', 'prepareConversationPost', {
    threadId: 'home', requestId: 'request', text: 'Hello', imagePaths: [], threaded: true,
    harness: { providerId: 'claude-code', model: 'opus' }
  });
  rpc.mockResolvedValueOnce({ threadId: 'reply', providerId: 'codex' });
  await expect(result.current.prepareReply(31)).resolves.toBe('reply');
  expect(rpc).toHaveBeenLastCalledWith('bots', 'replySource', { bot: 'b', threadId: 'home', sourceSeq: 31, prepare: true });
});

it('holds the composer until the bot destination is known and can retry a failed lookup', async () => {
  rpc.mockRejectedValueOnce(new Error('Offline'));
  function Destination() {
    const { composerStatus, threadedSend } = useBotConversation('home', 'bots', open);
    return composerStatus ?? <span>{threadedSend ? 'New thread' : 'Inline'}</span>;
  }
  render(<Destination />);
  expect(screen.getByRole('status').textContent).toContain('Loading bot conversation');
  await screen.findByRole('alert');
  expect(screen.queryByText('Inline')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText('New thread');
});

it('offers a draft from the scheduled update but waits for a streaming answer', async () => {
  render(<Chat streaming />);
  const reply = await screen.findByRole('button', { name: 'Reply in thread' });
  fireEvent.click(reply);
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('bots', 'replySource',
    { bot: 'b', threadId: 'home', sourceSeq: 42 }));
});

it('shows reply counts on native answers, updates, and existing topic posts', async () => {
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot' ? { home: true, id: 'b', name: 'Scout' } :
    method === 'conversationFeed' ? { posts: [
      { ...update, threadId: 'update-child', replies: 1, participants: ['user'] },
      { author: 'user', id: 'old', text: 'Old topic', threadId: 'old-child', replies: 499, partialCount: true }
    ], more: false, threadsBySource: [{ sourceSeq: 31, threadId: 'child', replies: 2, participants: ['bot', 'user'] }] } : { threadId: 'child' });
  render(<Chat />);
  const native = await screen.findByRole('button', { name: '2 replies' });
  expect(Array.from(native.querySelectorAll('[title]'), el => el.getAttribute('title'))).toEqual(['Scout', 'You']);
  const notice = screen.getByRole('article', { name: update.text });
  expect(within(notice).getByRole('button', { name: '1 reply' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '499+ replies' })).toBeTruthy();
  fireEvent.click(native);
  await waitFor(() => expect(open).toHaveBeenCalledWith('child', 'Scout · The build passed.', { sourceSeq: 31 }));
  open.mockClear();
  fireEvent.click(within(screen.getByRole('article', { name: answer.text })).getByRole('button', { name: 'Reply in thread' }));
  await waitFor(() => expect(open).toHaveBeenCalledWith('child', 'Scout · The build passed.', { sourceSeq: 31 }));
});

it('keeps the thread link available before its first reply', async () => {
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot' ? { home: true, id: 'b', name: 'Scout' } : {
    posts: [], more: false, threadsBySource: [{ sourceSeq: 31, threadId: 'child', replies: 0 }]
  });
  render(<Chat />);
  expect(await screen.findByRole('button', { name: 'View thread' })).toBeTruthy();
});

it('reports a source lookup failure without opening a tab', async () => {
  rpc.mockImplementation(async (_plugin, method) => {
    if (method === 'threadBot') return { home: true, id: 'b', name: 'Scout' };
    if (method === 'conversationFeed') return { posts: [], more: true };
    throw new Error('Offline');
  });
  render(<Chat />);
  fireEvent.click(await screen.findByRole('button', { name: 'Reply in thread' }));
  await screen.findByRole('alert');
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  fireEvent.click(screen.getByRole('button', { name: 'Show older posts' }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('bots', 'conversationFeed', { bot: 'b', limit: 40 }));
});

it('leaves ordinary threads on their existing path', () => {
  render(<Chat owner="another-plugin" />);
  expect(rpc).not.toHaveBeenCalled();
});

it('recognizes bot topics without starting a new discussion on each send', async () => {
  rpc.mockResolvedValueOnce({ id: 'b', name: 'Scout', topicTitle: 'Release monitor' });
  const { result } = renderHook(() => useBotConversation('topic', 'bots', open));
  await waitFor(() => expect(result.current.isBotConversation).toBe(true));
  expect(result.current.threadedSend).toBeUndefined();
  expect(result.current.bot).toBeNull();
});


it('opens a linked native reply with activity and unread markers', async () => {
  useThreads.setState({ threads: [{ id: 'topic', lastReadSeq: 1, status: 'active' } as never] });
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot' ? { home: true, id: 'b', name: 'Scout' } :
    method === 'conversationFeed' ? { posts: [update], more: false,
      threadsBySource: [{ sourceSeq: 31, threadId: 'topic', lastAnswerSeq: 2 }] } : { threadId: 'topic' });
  render(<Chat />);
  await screen.findByRole('status');
  fireEvent.click(await screen.findByRole('button', { name: 'Open unread replies' }));
  await waitFor(() => expect(open).toHaveBeenCalledWith('topic', 'Scout · The build passed.', { sourceSeq: 31 }));
  expect(rpc).toHaveBeenCalledWith('bots', 'openTopic', { bot: 'b', threadId: 'topic' });
});

it('retries unavailable feed data, loads older posts, and refreshes for matching bot signals', async () => {
  const current = { ...update, text: '**Scheduled**\nupdate', threadId: 'topic', replies: 8, partialCount: true };
  useThreads.setState({threads:[{id:'topic', status:'active'} as never]});
  const load = vi.fn().mockRejectedValueOnce(new Error('Feed offline'))
    .mockResolvedValue({posts:[current], more:true});
  rpc.mockImplementation(async (_plugin, method, args) => method === 'threadBot'
    ? {home:true,id:'b',name:'Bot',color:'#123456'} : method === 'conversationFeed' ? load(args) : {threadId:'topic'});
  const { container } = render(<Chat/>);
  expect((await screen.findByRole('alert')).textContent).toContain('Feed offline');
  fireEvent.click(screen.getByRole('button',{name:'Retry'}));
  expect((await screen.findByRole('status')).textContent).toBe('Bot is replying…');
  expect(container.querySelector<HTMLElement>('.bot-post-avatar')?.style.backgroundColor).toBe('rgb(18, 52, 86)');
  expect(rpc.mock.calls.filter(([, method]) => method === 'threadBot')).toHaveLength(1);
  expect(load).toHaveBeenCalledTimes(2);
  await act(async () => {
    signals.listener?.({pluginId:'another-plugin',channel:'bots:changed'});
    signals.listener?.({pluginId:'bots',channel:'other-event'});
    signals.listener?.({pluginId:'bots',channel:'bots:changed',payload:{botId:'elsewhere'}});
  });
  expect(load).toHaveBeenCalledTimes(2);
  await act(async () => signals.listener?.({pluginId:'bots',channel:'bots:changed',payload:{botId:'b'}}));
  expect(load).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole('button',{name:'Show older posts'}));
  await waitFor(() => expect(load).toHaveBeenLastCalledWith({bot:'b',limit:40}));
  fireEvent.click(screen.getByRole('button',{name:'8+ replies'}));
  await waitFor(() => expect(open).toHaveBeenCalledWith('topic','Bot · Scheduled update', { sourceSeq: 42 }));
});

it('uses the Zana logo for assistant messages on Home', async () => {
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot'
    ? { home: true, id: 'b', name: 'Zana', isPrimaryAssistant: true }
    : { posts: [update], more: false });
  render(<Chat />);
  const message = await screen.findByRole('article', { name: update.text });
  expect(message.querySelector('.bot-post-avatar[title="Zana"] .zana-brand-icon')).toBeTruthy();
});

it('identifies Zana on a reply thread while keeping the bot feed on Home', async () => {
  rpc.mockResolvedValue({ id: 'b', name: 'Zana', isPrimaryAssistant: true, topicTitle: 'Follow-up' });
  const { result } = renderHook(() => useBotConversation('reply', 'bots', open));
  await waitFor(() => expect(result.current.isPrimaryAssistant).toBe(true));
  expect(result.current.composerStatus).toBeNull();
  expect(result.current.threadedSend).toBeUndefined();
  expect(result.current.bot).toBeNull();
  expect(rpc).not.toHaveBeenCalledWith('bots', 'conversationFeed', expect.anything());
});

function offerReplies(replyOptions = ['Draft a reply', 'Draft a polite decline']) {
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot' ? { home: true, id: 'b', name: 'Scout' } :
    method === 'conversationFeed' ? { posts: [
      { ...update, replyOptions },
      { ...update, noticeSeq: 43, id: 'answered', replies: 2, threadId: 'answered-topic', replyOptions },
      { ...update, noticeSeq: 44, id: 'other', author: 'user', replyOptions }
    ], more: false } : { threadId: 'topic' });
}

it('submits one choice to its verified source and opens the reply without sending to Home', async () => {
  offerReplies();
  render(<Chat />);
  const choice = await screen.findByRole('button', { name: 'Draft a polite decline' });
  fireEvent.click(choice);
  fireEvent.click(choice);
  expect(screen.getByText('Opening reply thread…')).toBeTruthy();
  await waitFor(() => expect(open).toHaveBeenCalledWith('topic', 'Scout · Scheduled update', { sourceSeq: 42 }));
  expect(rpc).toHaveBeenCalledWith('bots', 'replySource', { bot: 'b', threadId: 'home', sourceSeq: 42, prepare: true });
  expect(product.threads.send).toHaveBeenCalledTimes(1);
  expect(product.threads.send).toHaveBeenCalledWith('topic', [{ type: 'text', text: expect.stringMatching(/^Draft a polite decline\n\nRespond in this thread only/) }], 'start');
  expect(screen.queryByRole('group', { name: 'Reply options' })).toBeNull();
});

it('targets the shared composer at a post and restores normal Home routing on cancel or success', async () => {
  offerReplies(['Compare options']);
  const { result } = renderHook(() => useBotConversation('home', 'bots', open));
  await waitFor(() => expect(result.current.feed.posts).toHaveLength(3));
  const [row] = buildTimelineViewRows(mergeBotPosts([], [result.current.feed.posts[0]!], 'home'));
  if (row?.kind !== 'conversation') throw new Error('Expected a Home post');
  render(<>{result.current.actions(row)}</>);
  expect(screen.queryByRole('textbox')).toBeNull();
  const other = screen.getByRole('button', { name: 'Other…' });
  fireEvent.click(other);
  expect(result.current.threadedSend?.replyTo).toMatchObject({ sourceSeq: 42, title: 'Scheduled update' });
  act(() => result.current.threadedSend?.replyTo?.cancel());
  expect(result.current.threadedSend?.replyTo).toBeUndefined();
  expect(rpc.mock.calls.some(([, method]) => method === 'replySource')).toBe(false);
  fireEvent.click(other);
  const send = result.current.threadedSend!;
  rpc.mockResolvedValueOnce({ threadId: 'home' });
  await expect(send.prepare('id', 'Compare costs', [])).rejects.toThrow('Could not open the reply thread.');
  expect(result.current.threadedSend?.replyTo).toBeDefined();
  await expect(send.prepare('id', 'Compare costs', ['/image'])).resolves.toEqual({ threadId: 'topic' });
  expect(rpc).toHaveBeenLastCalledWith('bots', 'replySource', { bot: 'b', threadId: 'home', sourceSeq: 42, prepare: true });
  act(() => send.onSent('topic', 'Compare costs'));
  expect(open).toHaveBeenCalledWith('topic', 'Scout · Scheduled update', { sourceSeq: 42 });
  expect(result.current.threadedSend?.replyTo).toBeUndefined();
  await result.current.threadedSend!.prepare('new', 'New request', []);
  expect(rpc).toHaveBeenLastCalledWith('bots', 'prepareConversationPost', expect.objectContaining({ text: 'New request' }));
});

it('keeps a failed preset available to retry', async () => {
  offerReplies();
  render(<Chat />);
  const choice = await screen.findByRole('button', { name: 'Draft a reply' });
  vi.mocked(product.threads.send).mockRejectedValueOnce(new Error('Offline'));
  fireEvent.click(choice);
  await screen.findByText('Offline');
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(choice);
  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
});

it('dismisses just the offer across remounts, allows undo and starts no conversation', async () => {
  offerReplies();
  const { unmount } = render(<Chat />);
  fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
  unmount();
  render(<Chat />);
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(screen.getByRole('button', { name: 'Other…' })).toBeTruthy();
  expect(rpc.mock.calls.some(([, method]) => method === 'replySource')).toBe(false);
  expect(product.threads.send).not.toHaveBeenCalled();
});

it.each([true, false])('routes enrolled primary input through one signed request without creating another thread (Home %s)', async home => {
  const state = { connected: true, activated: true, paused: false, binding: 'current' };
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot'
    ? { home, id:'primary', name:'Zana', isPrimaryAssistant:true, failover:true }
    : method === 'continuityStatus' ? state : {posts:[],more:false});
  const {result}=renderHook(()=>useBotConversation('original','bots',open));
  await waitFor(()=>expect(result.current.threadedSend).toBeDefined());
  const send=result.current.threadedSend!;
  await expect(send.prepare('request','Check',[])).resolves.toMatchObject({threadId:'original',submitted:true});
  expect(rpc).toHaveBeenCalledWith('bots','desktop.continuityControl',{
    bot:'primary',action:'submit',binding:'current',message:'Check',kind:'message',requestId:'request',
    ...(!home&&{topicId:'original'})
  });
  act(()=>send.onSent('original','Check'));
  expect(open).not.toHaveBeenCalled();
  state.paused=true;
  await expect(send.prepare('new','Text',[])).rejects.toThrow('unavailable');
  await expect(send.prepare('new','Text',['/file'])).rejects.toThrow('text only');
  expect(rpc.mock.calls.filter(c=>c[1]==='desktop.continuityControl')).toHaveLength(1);
});

it('refreshes the primary route only for the current bot and holds unrelated sends during an uncertain delivery', async () => {
  let shared = false;
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot'
    ? { id: 'primary', name: 'Zana', isPrimaryAssistant: true, failover: shared }
    : method === 'continuityStatus'
      ? { binding: 'verified', connected: true, activated: true, pending: { requestId: 'original' } }
      : {});
  const { result } = renderHook(() => useBotConversation('topic', 'bots', open));
  await waitFor(() => expect(result.current.isPrimaryAssistant).toBe(true));
  expect(result.current.threadedSend).toBeUndefined();
  const signal = (botId?: string) => act(() =>
    signals.listener?.({ pluginId: 'bots', channel: 'bots:changed', payload: { botId } }));
  shared = true;
  signal('someone-else');
  expect(rpc).toHaveBeenCalledTimes(1);
  signal('primary');
  await waitFor(() => expect(result.current.threadedSend).toBeDefined());
  const send = result.current.threadedSend!;
  await expect(send.prepare('changed', 'New work', [])).rejects.toThrow('unconfirmed');
  expect(rpc.mock.calls.some(([, method]) => method === 'desktop.continuityControl')).toBe(false);
  await expect(send.prepare('original', 'Original work', [])).resolves.toEqual({ threadId: 'topic', submitted: true });
  shared = false;
  signal();
  await waitFor(() => expect(result.current.threadedSend).toBeUndefined());
});
