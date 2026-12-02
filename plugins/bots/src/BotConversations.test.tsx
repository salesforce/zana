// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BotConversations } from './BotConversations.js';

const state = vi.hoisted(() => ({ rpc: { call: vi.fn() }, notify: (_v: unknown) => {} }));
vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({
  useRpc: () => state.rpc,
  useRealtime: (_channel: string, handler: (v: unknown) => void) => { state.notify = handler; }
}));
const topics = Array.from({ length: 6 }, (_, index) => ({ threadId: 'id-' + index, title: 'Brief ' + index }));
const open = vi.fn();
beforeEach(() => {
  open.mockReset();
  state.rpc.call.mockReset().mockImplementation(async (method, args) => method === 'topics'
    ? topics : { threadId: args.threadId ?? 'home' });
});
afterEach(cleanup);

it('opens Home and saved topics through the bot service and expands long lists', async () => {
  render(<BotConversations botId="research" visible open={open} />);
  await screen.findByRole('button', { name: 'Brief 0' });
  expect(screen.queryByRole('button', { name: 'Brief 5' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show all 6 topic chats' }));
  fireEvent.click(screen.getByRole('button', { name: 'Brief 5' }));
  await waitFor(() => expect(open).toHaveBeenCalledWith('id-5', 'Brief 5'));
  expect(state.rpc.call).toHaveBeenCalledWith('openTopic', { bot: 'research', threadId: 'id-5' });
  fireEvent.click(screen.getByRole('button', { name: 'Home' }));
  await waitFor(() => expect(open).toHaveBeenCalledWith('home', undefined));
});

it('recovers a failed create using the same request ID and normalized title', async () => {
  let attempt = 0;
  state.rpc.call.mockImplementation(async method => {
    if (method === 'topics') return [];
    if (!attempt++) throw new Error('Response lost');
    return { threadId: 'created' };
  });
  render(<BotConversations botId="research" visible open={open} />);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  const submit = screen.getByRole('button', { name: 'Create chat' });
  expect((submit as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Conversation title'), { target: { value: ' My briefing ' } });
  fireEvent.click(submit);
  await screen.findByText('Response lost');
  fireEvent.click(submit);
  await waitFor(() => expect(open).toHaveBeenCalledWith('created', 'My briefing'));
  const requests = state.rpc.call.mock.calls.filter(([method]) => method === 'createTopic').map(([, args]) => args);
  expect(requests).toEqual([requests[0], requests[0]]);
  expect(requests[0]).toMatchObject({ bot: 'research', title: 'My briefing', requestId: expect.stringMatching(/^[\da-f-]{36}$/) });
});

it('refreshes visible lists on relevant changes, retries errors, and cancels the title form', async () => {
  state.rpc.call.mockRejectedValueOnce(new Error('not ready'));
  const view = render(<BotConversations botId="research" visible={false} open={open} />);
  expect(state.rpc.call).not.toHaveBeenCalled();
  view.rerender(<BotConversations botId="research" visible open={open} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await screen.findByRole('button', { name: 'Brief 0' });
  state.notify({ botId: 'other' });
  expect(state.rpc.call).toHaveBeenCalledTimes(2);
  state.notify({ botId: 'research' });
  await waitFor(() => expect(state.rpc.call).toHaveBeenCalledTimes(3));
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  fireEvent.keyDown(screen.getByLabelText('Conversation title'), { key: 'Escape' });
  expect(screen.queryByLabelText('Conversation title')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByLabelText('Conversation title')).toBeNull();
});
