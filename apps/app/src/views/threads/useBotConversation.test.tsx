// @vitest-environment jsdom
import { act, fireEvent, render, renderHook, screen, waitFor, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { callPluginRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { product } from '../../lib/product-client.js';
import { buildTimelineViewRows } from '@zana-ai/zcc-thread-view';
import { buildOptimisticUserTimelineRow } from '../../components/thread/timeline/optimistic-timeline-row.js';
import { useThreads } from '../../thread-store.js';
import { mergeBotPosts, useBotConversation } from './useBotConversation.js';

vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({ callPluginRpc: vi.fn() }));
vi.mock('../../lib/product-client.js', () => ({ product: { threads: { send: vi.fn() } } }));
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
  return <>{state.bot && <button onClick={() => void state.sendReply(31, 'What next?')}>Send draft</button>}{rows.map(row => {
    if (row.kind !== 'conversation') return null;
    return <article key={row.id} aria-label={row.text}>
      {state.header(row, row.id === answer.id, row.id === answer.id && streaming)}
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
  const reply = screen.getByRole('article', { name: answer.text }).querySelector('button')!;
  expect(reply.querySelector('.bot-reply-tooltip')?.textContent).toBe('Continue in thread');
  fireEvent.click(reply);
  await waitFor(() => expect(open).toHaveBeenCalledWith(undefined, 'Scout · The build passed.',
    { sourceSeq: 31, text: answer.text, question: 'How did it go?' }));
  expect(rpc).toHaveBeenCalledWith('bots', 'replySource', { bot: 'b', threadId: 'home', sourceSeq: 31 });
  expect(rpc).not.toHaveBeenCalledWith('bots', 'replySource', expect.objectContaining({ prepare: true }));
});

it('prepares the source on submission and sends only to the returned topic', async () => {
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot' ? { home: true, id: 'b', name: 'Scout' } :
    method === 'conversationFeed' ? { posts: [], more: false } : { threadId: 'topic' });
  render(<Chat />);
  fireEvent.click(await screen.findByRole('button', { name: 'Send draft' }));
  await waitFor(() => expect(product.threads.send).toHaveBeenCalledWith('topic', 'What next?', 'queue-if-active'));
  expect(rpc).toHaveBeenCalledWith('bots', 'replySource', { bot: 'b', threadId: 'home', sourceSeq: 31, prepare: true });
});

it('offers a draft from the scheduled update but waits for a streaming answer', async () => {
  render(<Chat streaming />);
  const reply = await screen.findByRole('button', { name: 'Continue in thread' });
  fireEvent.click(reply);
  await waitFor(() => expect(rpc).toHaveBeenCalledWith('bots', 'replySource',
    { bot: 'b', threadId: 'home', sourceSeq: 42 }));
});

it('reopens a linked native thread and keeps existing topic reply counts', async () => {
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot' ? { home: true, id: 'b', name: 'Scout' } :
    method === 'conversationFeed' ? { posts: [update, {
      author: 'user', id: 'old', text: 'Old topic', threadId: 'old-child', replies: 3, participants: ['bot', 'user']
    }], more: false, threadsBySource: [{ sourceSeq: 31, threadId: 'child', lastAnswerSeq: 0 }] } : { threadId: 'child' });
  render(<Chat />);
  const legacy = await screen.findByRole('button', { name: '3 replies' });
  expect(Array.from(legacy.querySelectorAll('[title]'), el => el.getAttribute('title'))).toEqual(['Scout', 'You']);
  fireEvent.click(screen.getByRole('button', { name: 'View thread' }));
  await waitFor(() => expect(open).toHaveBeenCalledWith('child', 'Scout · The build passed.', { sourceSeq: 31 }));
});

it('reports a source lookup failure without opening a tab', async () => {
  rpc.mockImplementation(async (_plugin, method) => {
    if (method === 'threadBot') return { home: true, id: 'b', name: 'Scout' };
    if (method === 'conversationFeed') return { posts: [], more: true };
    throw new Error('Offline');
  });
  render(<Chat />);
  fireEvent.click(await screen.findByRole('button', { name: 'Continue in thread' }));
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
  const current = { ...update, threadId: 'topic', replies: 8, partialCount: true };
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
  const presentLoadCount = load.mock.calls.length;
  await act(async () => {
    signals.listener?.({pluginId:'another-plugin',channel:'bots:changed'});
    signals.listener?.({pluginId:'bots',channel:'other-event'});
    signals.listener?.({pluginId:'bots',channel:'bots:changed',payload:{botId:'elsewhere'}});
  });
  expect(load).toHaveBeenCalledTimes(presentLoadCount);
  await act(async () => signals.listener?.({pluginId:'bots',channel:'bots:changed',payload:{botId:'b'}}));
  expect(load).toHaveBeenCalledTimes(presentLoadCount + 1);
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
  expect(result.current.bot).toBeNull();
  expect(rpc).not.toHaveBeenCalledWith('bots', 'conversationFeed', expect.anything());
});
