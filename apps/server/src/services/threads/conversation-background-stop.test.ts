import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@zana-ai/zcc-db', () => ({
  SERVER_PLACEMENT_HOST_ID: 'server-host',
  getConversationThread: vi.fn(),
  listConversationOpenBackgroundTaskItems: vi.fn()
}));
vi.mock('./conversation-lifecycle.js', () => ({
  sendConversationTurn: vi.fn(async () => ({ id: 'thr-1' }))
}));

import { getConversationThread, listConversationOpenBackgroundTaskItems } from '@zana-ai/zcc-db';
import { sendConversationTurn } from './conversation-lifecycle.js';
import { backgroundStopPrompt, stopConversationBackgroundTasks } from './conversation-background-stop.js';
import { ThreadCreateError } from '../../http/thread-create.js';
import type { ProductHttpContext } from '../../http/product-context.js';

function row(id: string, taskStatus: string, description = `desc-${id}`, workflowName?: string) {
  return {
    type: 'backgroundTask', id, taskType: 'local_bash', status: 'pending', taskStatus,
    skipTranscript: false, description, ...(workflowName ? { workflowName } : {})
  };
}
const listOpen = vi.mocked(listConversationOpenBackgroundTaskItems);

function makeCtx(rpc: (args: unknown) => Promise<unknown>) {
  const callHostOnlineRpc = vi.fn(rpc);
  return { ctx: { db: {}, hostHub: { callHostOnlineRpc } } as unknown as ProductHttpContext, callHostOnlineRpc };
}

describe('backgroundStopPrompt', () => {
  it('lists descriptions', () => {
    expect(backgroundStopPrompt(['a', 'b'])).toContain('tasks now: a; b.');
  });
  it('falls back when there are no descriptions', () => {
    expect(backgroundStopPrompt([])).toContain('the running background tasks');
  });
});

describe('stopConversationBackgroundTasks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(getConversationThread).mockReturnValue({ id: 'thr-1', hostId: 'host-1' } as never);
  });

  const stoppedRpc = async (args: unknown) => ({
    threadId: (args as { command: { threadId: string } }).command.threadId,
    stopped: true
  });

  it('404s for an unknown thread', async () => {
    vi.mocked(getConversationThread).mockReturnValue(undefined as never);
    const { ctx } = makeCtx(stoppedRpc);
    await expect(stopConversationBackgroundTasks(ctx, 'nope')).rejects.toMatchObject({
      status: 404,
      code: 'unknown-thread'
    });
    await expect(stopConversationBackgroundTasks(ctx, 'nope')).rejects.toBeInstanceOf(ThreadCreateError);
  });

  it('409s when nothing is open', async () => {
    listOpen.mockReturnValue([]);
    const { ctx } = makeCtx(stoppedRpc);
    await expect(stopConversationBackgroundTasks(ctx, 'thr-1')).rejects.toMatchObject({
      status: 409,
      code: 'not-running'
    });
  });

  it('409s when the itemIds filter matches nothing', async () => {
    listOpen.mockReturnValue([row('a', 'running')] as never);
    const { ctx, callHostOnlineRpc } = makeCtx(stoppedRpc);
    await expect(stopConversationBackgroundTasks(ctx, 'thr-1', ['zzz'])).rejects.toMatchObject({
      status: 409,
      code: 'not-running'
    });
    expect(callHostOnlineRpc).not.toHaveBeenCalled();
  });

  it('excludes settled items and treats pending/running/paused as open', async () => {
    listOpen.mockReturnValue([
      row('done', 'completed'),
      row('bad', 'failed'),
      row('killed', 'killed'),
      row('stopped', 'stopped'),
      row('p', 'pending'),
      row('r', 'running'),
      row('z', 'paused')
    ] as never);
    const { ctx } = makeCtx(stoppedRpc);
    const result = await stopConversationBackgroundTasks(ctx, 'thr-1');
    expect(result).toEqual({ ok: true, stopped: ['p', 'r', 'z'], requested: [] });
  });

  it('409s when only settled items exist', async () => {
    listOpen.mockReturnValue([row('done', 'completed')] as never);
    const { ctx } = makeCtx(stoppedRpc);
    await expect(stopConversationBackgroundTasks(ctx, 'thr-1')).rejects.toMatchObject({ code: 'not-running' });
  });

  it('uses the existing agent fallback for an open delegation and includes the native child reference', async () => {
    listOpen.mockReturnValue([
      { type: 'delegation', id: 'review', label: 'Review changes', childRef: 'child-review', status: 'pending', background: false },
      { type: 'delegation', id: 'done', label: 'Done', childRef: 'child-done', status: 'completed', background: false },
      { type: 'delegation', id: 'unnamed', label: '', childRef: 'child-unnamed', status: 'pending', background: true },
    ]);
    const { ctx, callHostOnlineRpc } = makeCtx(stoppedRpc);
    expect(await stopConversationBackgroundTasks(ctx, 'thr-1')).toEqual({ ok: true, stopped: [], requested: ['review', 'unnamed'] });
    expect(callHostOnlineRpc).not.toHaveBeenCalled();
    expect(sendConversationTurn).toHaveBeenCalledWith(ctx, 'thr-1',
      backgroundStopPrompt(['Review changes (child-review)', 'Agent (child-unnamed)']), 'auto', undefined, { skipAdmission: true });
  });

  it('stops natively without messaging the agent and sends the RPC shape', async () => {
    listOpen.mockReturnValue([row('a', 'running')] as never);
    const { ctx, callHostOnlineRpc } = makeCtx(stoppedRpc);
    const result = await stopConversationBackgroundTasks(ctx, 'thr-1');
    expect(result).toEqual({ ok: true, stopped: ['a'], requested: [] });
    expect(callHostOnlineRpc).toHaveBeenCalledWith({
      hostId: 'host-1',
      command: { type: 'thread.background.stop', threadId: 'thr-1', itemId: 'a' }
    });
    expect(sendConversationTurn).not.toHaveBeenCalled();
  });

  it('falls back to the agent for stopped:false, mismatched thread, and rpc errors', async () => {
    listOpen.mockReturnValue([
      row('ok', 'running', 'fine'),
      row('no', 'running', '  build server  '),
      row('other', 'running', 'ignored-desc', 'deploy-flow'),
      row('boom', 'running', '   ')
    ] as never);
    const { ctx } = makeCtx(async (args) => {
      const id = (args as { command: { itemId: string } }).command.itemId;
      if (id === 'ok') return { threadId: 'thr-1', stopped: true };
      if (id === 'no') return { threadId: 'thr-1', stopped: false };
      if (id === 'other') return { threadId: 'someone-else', stopped: true };
      throw new Error('host offline');
    });
    const result = await stopConversationBackgroundTasks(ctx, 'thr-1');
    expect(result).toEqual({ ok: true, stopped: ['ok'], requested: ['no', 'other', 'boom'] });
    expect(sendConversationTurn).toHaveBeenCalledTimes(1);
    const [, threadId, prompt, mode] = vi.mocked(sendConversationTurn).mock.calls[0] as unknown[];
    expect(threadId).toBe('thr-1');
    expect(mode).toBe('auto');
    expect(prompt).toBe(backgroundStopPrompt(['build server', 'deploy-flow']));
    expect(prompt).not.toContain('ignored-desc');
  });

  it('only targets the requested itemIds', async () => {
    listOpen.mockReturnValue([
      row('a', 'running'),
      row('b', 'running'),
      row('c', 'running')
    ] as never);
    const { ctx, callHostOnlineRpc } = makeCtx(stoppedRpc);
    const result = await stopConversationBackgroundTasks(ctx, 'thr-1', ['b', 'missing']);
    expect(result.stopped).toEqual(['b']);
    expect(callHostOnlineRpc).toHaveBeenCalledTimes(1);
    expect(callHostOnlineRpc.mock.calls[0]?.[0]).toMatchObject({ command: { itemId: 'b' } });
  });

  it('reads the open items of this thread only and skips malformed rows', async () => {
    listOpen.mockReturnValue([{ id: 'broken' }, row('a', 'running')]);
    const { ctx, callHostOnlineRpc } = makeCtx(stoppedRpc);
    const result = await stopConversationBackgroundTasks(ctx, 'thr-1');
    expect(listOpen).toHaveBeenCalledWith(ctx.db, 'thr-1');
    expect(result.stopped).toEqual(['a']);
    expect(callHostOnlineRpc).toHaveBeenCalledTimes(1);
  });

  it('logs a failed native stop', async () => {
    listOpen.mockReturnValue([row('a', 'running')]);
    const { ctx } = makeCtx(async () => { throw 'bridge gone'; });
    await stopConversationBackgroundTasks(ctx, 'thr-1');
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('thr-1'), 'bridge gone');
  });

  it('keeps native stops when the agent cannot be asked about the rest', async () => {
    listOpen.mockReturnValue([row('a', 'running'), row('b', 'running')]);
    vi.mocked(sendConversationTurn).mockRejectedValueOnce(new Error('thread is archived'));
    const { ctx } = makeCtx(async (args) => ({
      threadId: 'thr-1',
      stopped: (args as { command: { itemId: string } }).command.itemId === 'a'
    }));
    await expect(stopConversationBackgroundTasks(ctx, 'thr-1')).resolves.toEqual({
      ok: true, stopped: ['a'], requested: [], fallbackError: 'thread is archived'
    });
  });

  it('rethrows the fallback failure when nothing was stopped', async () => {
    listOpen.mockReturnValue([row('a', 'running')]);
    vi.mocked(sendConversationTurn).mockRejectedValueOnce('nope');
    const { ctx } = makeCtx(async () => ({ threadId: 'thr-1', stopped: false }));
    await expect(stopConversationBackgroundTasks(ctx, 'thr-1')).rejects.toBe('nope');
  });

  it('stringifies a non-Error fallback failure', async () => {
    listOpen.mockReturnValue([row('a', 'running'), row('b', 'running')]);
    vi.mocked(sendConversationTurn).mockRejectedValueOnce('busy');
    const { ctx } = makeCtx(async (args) => ({
      threadId: 'thr-1',
      stopped: (args as { command: { itemId: string } }).command.itemId === 'a'
    }));
    expect((await stopConversationBackgroundTasks(ctx, 'thr-1')).fallbackError).toBe('busy');
  });
});

const stopScript = vi.hoisted(() => vi.fn(async () => true));
vi.mock('../providers/server-threads.js', () => ({
  serverThreads: () => ({ stopBackgroundTask: stopScript }),
}));
it('routes only open script IDs from this server thread without host or model fallback', async () => {
  vi.clearAllMocks();
  const id = '2d958641-2494-4a07-bdcd-22c87f37924c';
  const thread = {
    id: 'thr-1',
    hostId: 'server-host',
    providerThreadId: 'conversation',
    environmentId: null,
    archivedAt: null,
  };
  vi.mocked(getConversationThread).mockReturnValue(thread as never);
  listOpen.mockReturnValue([
    { ...row('job:' + id, 'running'), taskType: 'local_script', familyId: id },
  ] as never);
  const { ctx, callHostOnlineRpc } = makeCtx(async () => {
    throw Error('unexpected host');
  });
  const ref = 'job:' + id;
  expect(await stopConversationBackgroundTasks(ctx, 'thr-1', [ref])).toEqual({
    ok: true,
    stopped: [ref],
    requested: [],
  });
  expect(stopScript).toHaveBeenCalledWith(thread, ref);
  stopScript.mockResolvedValueOnce(false);
  await expect(stopConversationBackgroundTasks(ctx, 'thr-1')).rejects.toMatchObject({ status: 409 });
  await expect(stopConversationBackgroundTasks(ctx, 'thr-1', ['other'])).rejects.toMatchObject({
    status: 409,
  });
  listOpen.mockReturnValue([row('shell', 'running')] as never);
  await expect(stopConversationBackgroundTasks(ctx, 'thr-1')).rejects.toMatchObject({ status: 409 });
  vi.mocked(getConversationThread).mockReturnValue({ ...thread, archivedAt: 123 } as never);
  await expect(stopConversationBackgroundTasks(ctx, 'thr-1')).rejects.toMatchObject({ status: 409 });
  expect(stopScript).toHaveBeenCalledTimes(2);
  expect(callHostOnlineRpc).not.toHaveBeenCalled();
  expect(sendConversationTurn).not.toHaveBeenCalled();
});
