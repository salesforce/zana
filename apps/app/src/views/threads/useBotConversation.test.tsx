// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { callPluginRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { product } from '../../lib/product-client.js';
import { buildOptimisticUserTimelineRow } from '../../components/thread/timeline/optimistic-timeline-row.js';
import { mergeBotPosts, useBotConversation } from './useBotConversation.js';
import { useThreads } from '../../thread-store.js';
vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({ callPluginRpc: vi.fn() }));
vi.mock('../../lib/product-client.js', () => ({ product: { threads: {send:vi.fn()} } }));
vi.mock('../../lib/product-ws.js', () => ({subscribeProductEvent: () => () => {}}));

const update = { author:'bot' as const, id:'notice', text:'Scheduled update', noticeSeq:42, replies:0 };
const open = vi.fn();
const rpc = vi.mocked(callPluginRpc);
const input = [{type:'text', text:'Check this'}, {type:'localImage', path:'/p/image.png'}];
function Chat({owner = 'bots'}: {owner?: string}) {
  const state = useBotConversation('home', owner, open);
  return <>{state.bot && <button onClick={() => void state.send('home', input, 'auto', {model:'selected'}).catch(() => {})}>Send</button>}{state.header('bot-post/notice', Date.UTC(2026, 5, 10, 12), true)}{state.actions('bot-post/notice')}{state.controls}</>;
}
beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot' ? {home:true,id:'b',name:'Bot'} :
    method === 'conversationFeed' ? {posts:[update],more:false} : {threadId:'child'});
});
afterEach(cleanup);

it('merges bot roots into existing Home history, preserving native message order and image previews', () => {
  const old = buildOptimisticUserTimelineRow({threadId:'home', text:'Earlier', now:1});
  const notice = {...old, sourceSeqStart:42, createdAt:2};
  const rows = mergeBotPosts([old,notice], [update,{author:'user',id:'q',at:3,text:'Check',imagePaths:['/image']}], 'home');
  expect(rows.map(row => row.id)).toEqual([old.id,'bot-post/notice','bot-post/q']);
  expect(rows[1]).toMatchObject({role:'assistant',createdAt:2});
  expect(rows[2]).toMatchObject({role:'user',attachments:{localImagePaths:['/image']}});
});

it('sends the native input and settings to a durable topic, preserving the request ID on retry', async () => {
  vi.mocked(product.threads.send).mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ok:true});
  render(<Chat/>);
  const send = await screen.findByText('Send');
  await act(async () => fireEvent.click(send));
  await act(async () => fireEvent.click(send));
  const calls = rpc.mock.calls.filter(([,method]) => method === 'prepareConversationPost');
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
  expect(product.threads.send).toHaveBeenCalledWith('child',input,'auto',{model:'selected'});
  expect(open).not.toHaveBeenCalled();
  expect(document.querySelector('.bot-thread-replies')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Reply in thread'}));
  await waitFor(() => expect(open).toHaveBeenCalledWith('child','Bot · Scheduled update'));
});

it('keeps ordinary thread sends on their existing path', () => {
  render(<Chat owner="another-plugin"/>);
  expect(rpc).not.toHaveBeenCalled();
});

it('labels a bot post with its actual sender, timestamp and reply participants', async () => {
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot' ? {home:true,id:'b',name:'Scout'} :
    {posts:[{...update, replies:3, participants:['bot','user']}],more:false});
  const { container } = render(<Chat/>);
  const link = await screen.findByRole('button', {name:'3 replies'});
  expect(screen.queryByRole('button', {name:'Reply in thread'})).toBeNull();
  expect(link.parentElement?.querySelectorAll('button')).toHaveLength(1);
  expect(screen.getByText('Scout')).toBeTruthy();
  expect(container.querySelector('time')?.dateTime).toBe('2026-06-10T12:00:00.000Z');
  expect(container.querySelector('.bot-post-day')?.textContent).toContain('2026');
  expect(Array.from(link.querySelectorAll('[title]'), el => el.getAttribute('title'))).toEqual(['Scout','You']);
});

it('opens the reply thread from the Unread marker', async () => {
  useThreads.setState({threads:[{id:'topic', lastReadSeq:1} as never]});
  rpc.mockImplementation(async (_plugin, method) => method === 'threadBot' ? {home:true,id:'b',name:'Bot'} :
    method === 'conversationFeed' ? {posts:[{...update, author:'user', threadId:'topic', replies:1, lastAnswerSeq:2}],more:false} : {threadId:'topic'});
  render(<Chat/>);
  fireEvent.click(await screen.findByRole('button', {name:'Open unread replies'}));
  await waitFor(() => expect(open).toHaveBeenCalledWith('topic', 'Bot · Scheduled update'));
  expect(rpc).toHaveBeenCalledWith('bots', 'openTopic', {bot:'b', threadId:'topic'});
  useThreads.setState({threads:[]});
});
