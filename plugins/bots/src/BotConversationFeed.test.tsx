// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BotConversationFeed } from './BotConversationFeed.js';

const rpc = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({ useRpc: () => rpc, useRealtime: () => {} }));
const open = vi.fn();
beforeEach(() => { rpc.call.mockReset(); open.mockReset(); });
afterEach(cleanup);

it('keeps the post and request ID for retry when the first response is lost', async () => {
  let attempts = 0;
  rpc.call.mockImplementation(async method => {
    if (method === 'conversationFeed') return { posts: [], more: false };
    if (++attempts === 1) throw new Error('Connection interrupted');
    return { threadId: 'thread-1' };
  });
  render(<BotConversationFeed name="Scout" botId="scout" visible open={open}/>);
  const field = screen.getByRole('textbox', { name: 'Post to Scout' });
  fireEvent.change(field, { target: { value: 'Check the release' } });
  fireEvent.keyDown(field, { key: 'Enter', shiftKey: true });
  expect(attempts).toBe(0);
  fireEvent.keyDown(field, { key: 'Enter' });
  await screen.findByText('Connection interrupted');
  expect((field as HTMLTextAreaElement).value).toBe('Check the release');
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(open).toHaveBeenCalledWith('thread-1', 'Scout · Check the release'));
  const requests = rpc.call.mock.calls.filter(([name]) => name === 'openConversationPost');
  expect(requests).toHaveLength(2);
  expect(requests[1][1]).toEqual(requests[0][1]);
  expect((field as HTMLTextAreaElement).value).toBe('');
});

it('loads older posts and opens a standalone update by its recorded identity', async () => {
  const notice = { id: 'update', author: 'bot', text: 'Build completed', noticeSeq: 8 };
  rpc.call.mockImplementation(async (method, args) => method === 'conversationFeed'
    ? { posts: [notice], more: args.limit === 20 } : { threadId: 'update-thread' });
  render(<BotConversationFeed name="Scout" botId="scout" visible open={open}/>);
  fireEvent.click(await screen.findByRole('button', { name: 'Show older messages' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Show older messages' })).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Open in side panel' }));
  await waitFor(() => expect(open).toHaveBeenCalledWith('update-thread', 'Scout · Build completed'));
  expect(rpc.call).toHaveBeenCalledWith('openConversationPost', { bot: 'scout', requestId: 'update', noticeSeq: 8, notice: true });
});
