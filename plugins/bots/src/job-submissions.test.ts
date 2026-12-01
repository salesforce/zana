import { describe, expect, it, vi } from 'vitest';
import type { JsonObject } from '@zana-ai/zcc-domain/thread-runtime';
import type { PluginSdkThreadEventRow, PluginSdkThreadSpawnArgs, PluginSdkThreadSummary } from '@zana-ai/zcc-plugin-sdk/server';
import { submitJob } from './job-submissions.js';
import { jobDelivery, newBot } from './model.js';

const requestId = 'ae6ea8fa-4de9-4118-8cb6-05862a279ade';
function fixture() {
  const records = new Map<string, JsonObject>();
  const children: PluginSdkThreadSummary[] = [];
  const events: PluginSdkThreadEventRow[] = [];
  const store = { addJob: vi.fn(async () => undefined) };
  const bot = newBot({ name: 'Scout', projectId: 'p' }, 'scout', 1);
  const threads = {
    messageSources: true as const,
    getPluginMetadata: vi.fn(async ({ threadId }: { threadId: string }) => records.get(threadId) ?? {}),
    updatePluginMetadata: vi.fn(async ({ threadId, set }: { threadId: string; set?: JsonObject }) => {
      const merged = { ...records.get(threadId), ...set };
      records.set(threadId, merged);
      return merged;
    }),
    spawn: vi.fn(async (spawn: PluginSdkThreadSpawnArgs) => {
      const id = 'child-' + children.length;
      children.push({ id, projectId: 'p', hostId: 'local', environmentId: null, status: 'idle', providerId: 'codex', parentThreadId: 'origin' });
      records.set(id, spawn.pluginMetadata!);
      return { id };
    }),
    list: vi.fn(async () => children),
    send: vi.fn(async ({ threadId }: { threadId: string }) => ({ id: threadId })),
    events: { list: vi.fn(async () => events) }
  };
  const input = { threads, store, pluginId: 'bots', originId: 'origin', bot, requestId, title: 'Deck',
    delivery: jobDelivery(bot, 'Build a deck'), now: 123, prepare: vi.fn(async () => ({
      projectId: 'p', parentThreadId: 'origin', visibility: 'hidden' as const, pluginMetadata: { botId: 'scout', botRole: 'job' }
    })) };
  return { threads, input, records, store, events, children };
}

describe('recovering job submissions', () => {
  it('persists the child and role before the first model turn, then replays a matching receipt without another run', async () => {
    const f = fixture();
    f.threads.send.mockImplementationOnce(async ({ threadId }) => {
      expect(f.records.get('origin')?.['jobSubmission_' + requestId]).toMatchObject({ state: 'sending', threadId });
      expect(f.store.addJob).toHaveBeenCalledWith(expect.objectContaining({ threadId, botId: 'scout' }));
      return { id: threadId };
    });
    const result = await submitJob(f.input);
    expect(f.threads.spawn).toHaveBeenCalledWith(expect.objectContaining({ deferFirstTurn: true }));
    expect(f.threads.spawn.mock.calls[0][0]).not.toHaveProperty('prompt');
    expect(f.threads.send).toHaveBeenCalledWith(expect.objectContaining({ threadId: result.threadId, prompt: 'Build a deck', agentContext: expect.stringContaining(requestId) }));
    await expect(submitJob(f.input)).resolves.toEqual(result);
    await expect(submitJob({ ...f.input, title: 'Other' })).rejects.toThrow('different assignment');
    expect(f.threads.spawn).toHaveBeenCalledTimes(1);
    expect(f.threads.send).toHaveBeenCalledTimes(1);
  });

  it('reconciles a lost spawn acknowledgement with the exact parent, digest, request and bot', async () => {
    const f = fixture();
    const spawn = f.threads.spawn.getMockImplementation()!;
    f.threads.spawn.mockImplementationOnce(async args => { await spawn(args); throw new Error('lost'); });
    await expect(submitJob(f.input)).rejects.toThrow('lost');
    f.threads.list.mockResolvedValueOnce([{ ...f.children[0], parentThreadId: 'unrelated' }]);
    await expect(submitJob(f.input)).rejects.toThrow('uncertain');
    await expect(submitJob(f.input)).resolves.toEqual({ threadId: 'child-0' });
    expect(f.input.prepare).toHaveBeenCalledTimes(1);
    expect(f.threads.spawn).toHaveBeenCalledTimes(1);
    expect(f.threads.send).toHaveBeenCalledTimes(1);
  });

  it('recovers while binding, and never resends an ambiguously accepted or unrelated provider turn', async () => {
    const f = fixture();
    f.store.addJob.mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(submitJob(f.input)).rejects.toThrow('storage unavailable');
    expect(f.threads.send).not.toHaveBeenCalled();
    f.threads.send.mockRejectedValueOnce(new Error('response lost'));
    await expect(submitJob(f.input)).rejects.toThrow('response lost');
    f.events.push(
      { seq: 1, type: 'client/turn/requested', payload: { requestId: 'native', input: [{ visibility: 'agent-only', text: 'From Scout\n[Job request: ' + requestId + ']' }] } },
      { seq: 2, type: 'turn/input/accepted', payload: { event: { clientRequestId: 'another' } } }
    );
    await expect(submitJob(f.input)).rejects.toThrow('uncertain');
    f.events.push({ seq: 3, type: 'turn/input/accepted', payload: { event: { clientRequestId: 'native' } } });
    await expect(submitJob(f.input)).resolves.toEqual({ threadId: 'child-0' });
    expect(f.threads.send).toHaveBeenCalledTimes(1);
    expect(f.threads.spawn).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid ids, unsupported hosts and excess receipts before starting work', async () => {
    const f = fixture();
    await expect(submitJob({ ...f.input, requestId: 'no' })).rejects.toThrow('UUID');
    await expect(submitJob({ ...f.input, threads: { ...f.threads, messageSources: undefined } })).rejects.toThrow('Update Zana');
    f.records.set('origin', Object.fromEntries(Array.from({ length: 200 }, (_, n) => ['jobSubmission_' + n, {}])));
    await expect(submitJob(f.input)).rejects.toThrow('another bot topic');
    expect(f.threads.spawn).not.toHaveBeenCalled();
  });
});
