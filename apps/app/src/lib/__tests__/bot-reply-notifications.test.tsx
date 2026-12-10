// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { callPluginRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { useThreads, type ThreadListItem } from '../../thread-store.js';
import { registerAppNavigate } from '../app-navigate.js';
import { openBotReply, useUnreadBotReplies, type BotReply } from '../bot-reply-notifications.js';

vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({ callPluginRpc: vi.fn() }));
vi.mock('../inspect-session.js', () => ({ inspectRouteProjectId: () => null }));

function thread(id: string, fields: Partial<ThreadListItem> = {}): ThreadListItem {
  return { id, title: id, projectId: 'p', originPluginId: 'bots', status: 'idle', maxSeq: 5, createdAt: 1,
    hostId: 'local', providerId: 'codex', environmentId: null, cwd: null, branchName: null, isWorktree: false, ...fields };
}
function reply(threadId: string): BotReply {
  return { homeId: 'home', threadId, projectId: 'p', name: 'Helper', title: threadId, lastAnswerSeq: 4 };
}
afterEach(() => {
  cleanup();
  useThreads.setState({ threads: [] });
  vi.mocked(callPluginRpc).mockReset();
  registerAppNavigate(null);
});

it('lists only unseen completed bot replies in order and reuses lookups while the read cursor advances', async () => {
  const roster = [
    thread('older'), thread('recent', {updatedAt: 10}), thread('read', {lastReadSeq: 5}), thread('archived', {archivedAt: 1}),
    thread('streaming', {status: 'active'}), thread('starting', {status: 'starting'}), thread('ordinary', {originPluginId: null}),
    thread('empty', {maxSeq: undefined}), thread('other-project', {projectId: 'another'}), thread('no-answer'), thread('offline')
  ];
  useThreads.setState({threads: roster});
  vi.mocked(callPluginRpc).mockImplementation(async (_plugin, _method, payload) => {
    const {threadId} = payload as {threadId: string};
    if (threadId === 'offline') throw new Error('Offline');
    return threadId === 'no-answer' ? null : reply(threadId);
  });
  const {result, rerender} = renderHook(({scope}: {scope: string | null}) => useUnreadBotReplies(scope), {initialProps: {scope: 'p' as string | null}});
  await waitFor(() => expect(result.current.map(item => item.threadId)).toEqual(['recent', 'older']));
  expect(callPluginRpc).toHaveBeenCalledTimes(4);
  act(() => useThreads.setState({threads: roster.map(item => item.id === 'recent' ? {...item, lastReadSeq: 4} : item)}));
  await waitFor(() => expect(result.current.map(item => item.threadId)).toEqual(['older']));
  expect(callPluginRpc).toHaveBeenCalledTimes(5); // Only the failed lookup is retried.
  rerender({scope: null});
  await waitFor(() => expect(result.current.map(item => item.threadId)).toEqual(['older', 'other-project']));
});

it('discards an in-flight lookup when switching projects and refreshes it upon return', async () => {
  let finish!: (value: BotReply) => void;
  vi.mocked(callPluginRpc).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue(reply('one'));
  useThreads.setState({threads: [thread('one')]});
  const {result, rerender} = renderHook(({scope}) => useUnreadBotReplies(scope), {initialProps: {scope: 'p'}});
  rerender({scope: 'other'});
  await act(async () => finish(reply('one')));
  expect(result.current).toEqual([]);
  rerender({scope: 'p'});
  await waitFor(() => expect(result.current).toEqual([reply('one')]));
  expect(callPluginRpc).toHaveBeenCalledTimes(2);
});

it('opens the reply in its Home conversation and encodes the thread identifier', () => {
  const navigate = vi.fn();
  registerAppNavigate(navigate);
  expect(openBotReply(reply('one/two?'))).toBe(true);
  expect(navigate).toHaveBeenCalledWith('/threads/home?replyThread=one%2Ftwo%3F', undefined);
});
