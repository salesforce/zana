import { describe, expect, it, vi } from 'vitest';
import type { PluginSdkThreadEventRow, PluginSdkThreads, PluginSdkThreadSummary } from '@zana-ai/zcc-plugin-sdk/server';
import { readJobStatus } from './job-status.js';

const origin = { id: 'home', projectId: 'p', originPluginId: 'bots', visibility: 'visible' };
function event(type: string, detail: Record<string, unknown>, turnId = 'turn'): PluginSdkThreadEventRow {
  return { type, seq: 1, payload: { event: { type, scope: { kind: 'turn', turnId }, ...detail } } };
}
const done = event('turn/completed', { status: 'completed' });
const say = (text: string, turnId?: string, phase?: string) => event('item/completed', { item: { type: 'agentMessage', text, phase } }, turnId);
function fixture(status = 'idle') {
  const parent = { ...origin };
  const child: Partial<PluginSdkThreadSummary> = { ...origin, id: 'job', status, visibility: 'hidden', parentThreadId: 'home' };
  const get = vi.fn(async ({ threadId }) => threadId === 'job' ? child : parent);
  const events = vi.fn(async (): Promise<PluginSdkThreadEventRow[]> => []);
  const list = vi.fn(async (): Promise<{ files: Array<{ name: string; path: string }>; truncated: boolean }> => ({ files: [], truncated: false }));
  const threads = { get, events: { list: events } } as unknown as PluginSdkThreads;
  return { parent, child, get, events, list, threads, read: (expected?: unknown) => readJobStatus(threads, 'bots', 'home', 'job', expected) };
}

describe('bot_job_status', () => {
  it('reports a still-active job after a blank notice on a host without the file SDK', async () => {
    const f = fixture('active');
    await expect(f.read(['brief.pptx'])).resolves.toMatchObject({
      nativeStatus: 'active', result: 'running', output: null, files: null, expectedFiles: [{ path: 'brief.pptx', status: 'unverified' }]
    });
    expect(f.events).not.toHaveBeenCalled();
  });
  it('returns only assistant output from the matching terminal turn and checks named files beyond the preview cap', async () => {
    const f = fixture();
    f.threads.storageFiles = { list: f.list, open: vi.fn() };
    f.list.mockResolvedValue({ files: Array.from({ length: 20 }, (_, i) => ({ name: i + '.md', path: 'report/' + i + '.md' })), truncated: false });
    f.events.mockResolvedValue([done, event('item/completed', { item: { type: 'tool', text: 'tool output' } }), say('Working', 'turn', 'commentary'), say('x'.repeat(4050), 'turn', 'final_answer')]);
    const result = await f.read(['report/19.md', 'missing.md', 'report/19.md']);
    expect(result).toMatchObject({ result: 'completed', nativeStatus: 'idle', output: 'x'.repeat(4000), outputTruncated: true, filesTruncated: true,
      expectedFiles: [{ path: 'report/19.md', status: 'present' }, { path: 'missing.md', status: 'absent' }] });
    expect(result.files).toHaveLength(16);
    expect(f.events).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'job', order: 'desc', limit: 120 }));
    f.list.mockResolvedValue({ files: [], truncated: true });
    expect((await f.read(['maybe.md'])).expectedFiles).toEqual([{ path: 'maybe.md', status: 'unverified' }]);
  });
  it.each([
    [[], 'unconfirmed'],
    [[done, say('Previous response', 'older')], 'unconfirmed'],
    [[say('Still writing'), done, say('Previous response')], 'unconfirmed'],
    [[done, event('turn/started', {}), say('Prior turn')], 'unconfirmed'],
    [[done, event('item/completed', { item: { type: 'commandExecution' } }), say('A progress update')], 'unconfirmed'],
    [[done, say('Private reasoning', 'turn', 'analysis')], 'unconfirmed'],
    [[event('turn/completed', { status: 'interrupted' })], 'interrupted'],
    [[event('system/thread/interrupted', {})], 'interrupted'],
    [[event('turn/failed', {})], 'failed']
  ] as Array<[PluginSdkThreadEventRow[], string]>)('reports the native outcome without inferring final output from unrelated events', async (events, result) => {
    const f = fixture();
    f.events.mockResolvedValue(events);
    await expect(f.read()).resolves.toMatchObject({ result, output: null });
  });
  it('matches a deployed dot terminal to the latest root slash item after an earlier empty cold-start turn', async () => {
    const f = fixture();
    const native = (seq: number, type: string, turn: string, payload: Record<string, unknown>): PluginSdkThreadEventRow => ({
      seq, type, payload: { type: type.replaceAll('.', '/'), scope: { kind: 'turn', turnId: turn }, ...payload }
    });
    const rows = [
      native(102, 'turn.completed', 't1', { status: 'completed' }), // delayed previous turn
      native(101, 'turn.completed', 't2', { status: 'completed' }),
      native(100, 'item.completed', 't2', { parentToolCallId: 'child-call', item: { type: 'agentMessage', text: 'Nested agent' } }),
      native(97, 'item/completed', 't2', { item: { type: 'agentMessage', text: 'Delivered the report.' } }),
      native(75, 'item/completed', 't2', { item: { type: 'agentMessage', text: 'Still working' } }),
      native(11, 'turn/started', 't2', {}), native(10, 'turn.completed', 't1', { status: 'completed' }), native(8, 'turn/started', 't1', {})
    ];
    // The production host filters on the stored type before returning payloads.
    f.events.mockImplementation(async function (args: { types: string[] } = { types: [] }) { return rows.filter(row => args.types.includes(row.type)); });
    await expect(f.read()).resolves.toMatchObject({ result: 'completed', output: 'Delivered the report.' });
    for (const dotted of [false, true]) {
      const wrap = native(103, dotted ? 'turn.started' : 'turn/started', 't3', {});
      rows.unshift(wrap);
      await expect(f.read()).resolves.toMatchObject({ result: 'unconfirmed', output: null });
      rows.shift();
    }
    rows.unshift(native(103, 'client/turn/requested', '', { target: { kind: 'new' } }));
    await expect(f.read()).resolves.toMatchObject({ result: 'unconfirmed', output: null });
  });
  it('keeps native failure and read errors distinct from a confirmed result', async () => {
    const f = fixture('error');
    f.threads.storageFiles = { list: f.list.mockRejectedValue(new Error('storage offline')), open: vi.fn() };
    await expect(f.read()).resolves.toMatchObject({ result: 'failed', files: null });
    f.child.status = 'idle';
    f.events.mockRejectedValue(new Error('host offline'));
    await expect(f.read()).resolves.toMatchObject({ result: 'unconfirmed', output: null });
    await expect(f.read(['../other'])).rejects.toThrow('relative file paths');
  });
  it.each([
    { parentThreadId: 'sibling' }, { projectId: 'other' }, { originPluginId: 'another-plugin' },
    { originKind: 'fork' }, { visibility: 'visible' }, { deletedAt: 1 }
  ])('rejects native mismatches before reading child contents', async patch => {
    const f = fixture();
    Object.assign(f.child, patch);
    await expect(f.read()).rejects.toThrow('belongs to this conversation');
    expect(f.events).not.toHaveBeenCalled();
  });
  it('validates origin ownership too', async () => {
    const f = fixture();
    f.parent.originPluginId = 'other';
    await expect(f.read()).rejects.toThrow('belongs to this conversation');
  });
});
