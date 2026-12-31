import { afterEach, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { resolvePluginSessionTools } from '../../apps/server/src/plugins/plugin-agent-tools.js';
import { rules, usage, usageType, purgeBinding } from './model.js';
import plugin from './server.js';
import compiled from './server.mjs';

const projects = [
  { id: 'p', name: 'Alpha', path: '/private' },
  { id: 'q', name: 'Beta' },
];
const thread = {
  id: 't',
  projectId: 'p',
  status: 'starting',
  originKind: null,
  parentThreadId: null,
  originPluginId: null,
  providerId: 'codex',
  visibility: 'visible',
  hostId: 'h',
  environmentId: null,
};
const ctx = { threadId: 't', projectId: 'p', thread, provider: { id: 'codex' } };
const point = (
  seq = 1,
  inputTokens = 200,
  cachedInputTokens = 150,
  outputTokens = 30,
  reasoningOutputTokens = 10,
) => ({
  seq,
  type: usageType,
  payload: {
    event: { tokenUsage: { total: { inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens } } },
  },
});
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  vi.useRealTimers();
});
function setup(activate = plugin) {
  const raw = new (createRequire(import.meta.url)('better-sqlite3'))(':memory:');
  const list = vi.fn(async () => [point()]);
  const host = createFakePluginHost({
    pluginId: 'caveman',
    listProjects: () => projects,
    getThread: async ({ threadId }) => (threadId === thread.id ? thread : null),
    listThreadEvents: list,
    database: {
      prepare: (sql) => raw.prepare(sql),
      migrate: (steps) => steps.forEach((sql) => raw.exec(sql)),
      runScript: (sql) => raw.exec(sql),
      transaction: (fn) => raw.transaction(fn)(),
    },
  });
  activate(host.zcc);
  const h = host.harness;
  cleanup.push(async () => {
    await h.lifecycle.dispose();
    raw.close();
  });
  const rpc = h.behavior.callRpc;
  const mode = (mode: string, projectId = 'p') => rpc('project', { op: 'mode', projectId, mode });
  const stats = (projectId = 'p') => rpc('project', { op: 'stats', projectId });
  const configure = h.agentConfigurers[0];
  const emit = async (
    name: 'thread.idle' | 'thread.archived' | 'thread.deleted' | 'thread.failed' = 'thread.idle',
  ) => {
    expect((await h.behavior.emitThreadEvent(name, { thread })).errors).toEqual([]);
  };
  const tool = h.events.find((e) => e.name === 'tool.settled')!.handler as (e: unknown) => void;
  return { raw, h, list, rpc, mode, stats, configure, emit, tool };
}
it('injects once through real session packing, scopes the preference and freezes a launch', async () => {
  const { h, mode, configure, rpc, raw } = setup();
  expect(await rpc('projects')).toEqual([{ id: 'p', name: 'Alpha' }, projects[1]]);
  expect(configure(ctx)).toBeUndefined();
  await mode('compact');
  const pack = () =>
    resolvePluginSessionTools([{ pluginId: 'caveman', tools: [], configurers: h.agentConfigurers }], ctx);
  expect((await pack()).instructions).toBe(rules.compact);
  await mode('concise');
  expect((await pack()).instructions).toBe(rules.compact);
  expect(configure({ ...ctx, threadId: 'other', thread: { ...thread, id: 'other' } })).toEqual({
    instructions: rules.concise,
  });
  expect(configure({})).toBeUndefined();
  expect(configure({ ...ctx, surface: 'pty' })).toBeUndefined();
  expect(configure({ ...ctx, provider: { id: 'claude-code' } })).toBeUndefined();
  for (const patch of [
    { visibility: 'hidden' },
    { originKind: 'fork' },
    { parentThreadId: 'parent' },
    { status: 'idle' },
    { originPluginId: 'bots' },
    { providerId: 'pi' },
    { projectId: 'q' },
    { archivedAt: 13 },
  ])
    expect(configure({ ...ctx, thread: { ...thread, ...patch } })).toBeUndefined();
  await mode('off');
  expect((await pack()).instructions).toBeUndefined();
  raw.prepare("UPDATE preferences SET mode='unknown'").run();
  expect(configure(ctx)).toBeUndefined();
});
it('validates commands and limits agent actions to the current Project', async () => {
  const { h, mode, stats } = setup();
  const run = (args: string[]) => h.runCli(args, { projectId: 'p', threadId: 't' });
  expect((await run(['--help'])).stdout).toContain('On selects Compact');
  expect(JSON.parse((await run(['on', '--json'])).stdout).mode).toBe('compact');
  expect(JSON.parse((await run(['mode', 'concise'])).stdout).mode).toBe('concise');
  expect(JSON.parse((await run([])).stdout).mode).toBe('concise');
  for (const args of [
    ['on', '--project', 'q'],
    ['mode', 'aggressive'],
    ['mode'],
    ['stats', 'extra'],
    ['purge'],
  ])
    expect((await run(args)).exitCode).toBe(1);
  expect((await h.runCli(['status'])).exitCode).toBe(1);
  expect((await h.runCli(['on', '--project', 'q'])).exitCode).toBe(0);
  expect((await run(['off'])).exitCode).toBe(0);
  expect(await stats('q')).toMatchObject({ mode: 'compact' });
  await expect(mode('on', 'missing')).rejects.toThrow('registered');
});
it('uses only the latest cumulative endpoint, deduplicates tools and never stores content', async () => {
  const { mode, configure, emit, stats, tool, list, raw } = setup();
  await mode('compact');
  configure(ctx);
  const event = {
    threadId: 't',
    projectId: 'p',
    providerId: 'codex',
    invocationId: 'a',
    outputBytes: 40,
    outputPreview: 'sensitive text',
    state: 'succeeded',
    durationMs: 2,
  };
  tool(event);
  tool(event);
  tool({ ...event, invocationId: 'b', state: 'failed', outputBytes: undefined });
  tool({ ...event, invocationId: 'c', projectId: 'q' });
  tool({ ...event, invocationId: 'c', sessionId: 'pty' });
  await emit();
  await emit();
  expect(list).toHaveBeenCalledWith({ threadId: 't', types: [usageType], order: 'desc', limit: 1 });
  expect(await stats()).toMatchObject({
    measured: 1,
    incomplete: 0,
    fresh: 50,
    cached: 150,
    output: 30,
    reasoning: 10,
    tools: 2,
    failed: 1,
    sized: 1,
    bytes: 40,
    durationMs: 4,
  });
  expect(JSON.stringify(raw.prepare('SELECT * FROM samples').all())).not.toContain('sensitive');
  list.mockResolvedValueOnce([point(3, 302)]);
  await emit('thread.failed');
  await emit();
  expect(await stats()).toMatchObject({ fresh: 152, measured: 1 });
  list.mockResolvedValueOnce([point(4, 20, 10)]);
  await emit();
  expect(await stats()).toMatchObject({ fresh: null, measured: 0, incomplete: 1 });
  await emit('thread.deleted');
  expect(await stats()).toMatchObject({ incomplete: 0 });
});
it('marks gaps unknown, discards in-flight reads on opt-out, and expires old records', async () => {
  vi.useFakeTimers();
  const { mode, configure, emit, stats, list, raw } = setup();
  await mode('concise');
  configure(ctx);
  list.mockRejectedValueOnce(new Error('offline'));
  await emit();
  expect(await stats()).toMatchObject({ incomplete: 1, bytes: null });
  let resolve!: (result: ReturnType<typeof point>[]) => void;
  list.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const pending = emit();
  await mode('off');
  resolve([point()]);
  await pending;
  expect(await stats()).toMatchObject({ measured: 0 });
  vi.advanceTimersByTime(32 * 86400000);
  expect(raw.prepare('SELECT * FROM samples').all()).toEqual([]);
});
it('requires a fresh approval for the right Project and stops tracking cleared sessions', async () => {
  const { mode, configure, emit, stats, h, rpc } = setup();
  await mode('concise');
  configure(ctx);
  await emit();
  const purge = (token?: string) => rpc('project', { projectId: 'p', op: 'purge', token });
  await expect(purge()).rejects.toThrow('Approval');
  await expect(purge(h.approve(purgeBinding(projects[1])))).rejects.toThrow('Approval');
  const token = h.approve(purgeBinding(projects[0]));
  await purge(token);
  await emit();
  await expect(purge(token)).rejects.toThrow('Approval');
  expect(await stats()).toMatchObject({ mode: 'concise', measured: 0 });
});
it('normalizes the two provider formats and rejects unknown or malformed counters', () => {
  expect(usage('claude-code', point())).toMatchObject({ fresh: 200, cached: 150, reasoning: null });
  expect(usage('other', point())).toBeNull();
  for (const row of [
    point(-1),
    point(1, 3),
    point(1, 200, 150, 1),
    point(1, Infinity),
    { ...point(), type: 'other' },
    { ...point(), payload: null },
  ])
    expect(usage('codex', row)).toBeNull();
  expect(usage('codex', { ...point(), payload: point().payload.event })?.fresh).toBe(50);
});

it('runs the packaged backend against real SQLite with CLI and scoped cleanup', async () => {
  const { mode, configure, emit, stats, tool, h, rpc, list } = setup(compiled);
  expect((await h.runCli(['--help'])).exitCode).toBe(0);
  expect((await h.runCli(['mode', 'invalid'], { projectId: 'p' })).exitCode).toBe(1);
  expect((await h.runCli(['on', '--project', 'p', '--json'])).exitCode).toBe(0);
  expect(await rpc('projects')).toHaveLength(2);
  expect(configure({})).toBeUndefined();
  expect(configure(ctx).instructions).toBe(rules.compact);
  expect(configure(ctx).instructions).toBe(rules.compact);
  const e = {
    threadId: 't',
    projectId: 'p',
    providerId: 'codex',
    invocationId: 'id',
    state: 'failed',
    outputBytes: 50,
    durationMs: 4,
  };
  tool(e);
  tool(e);
  await emit();
  expect(await stats()).toMatchObject({ measured: 1, bytes: 50, failed: 1 });
  list.mockResolvedValueOnce([point(2, 400)]);
  await emit();
  await expect(rpc('project', { projectId: 'p', op: 'purge' })).rejects.toThrow();
  await rpc('project', { projectId: 'p', op: 'purge', token: h.approve(purgeBinding(projects[0])) });
  expect(await stats()).toMatchObject({ measured: 0 });
  configure(ctx);
  await emit('thread.archived');
  await emit('thread.deleted');
  await mode('off');
  expect(configure(ctx)).toBeUndefined();
});

it('keeps fixed categories, late events and cancellation counts without persisting arbitrary tool names', async () => {
  const { configure, mode, tool, raw, emit, stats, h } = setup();
  const command = {
    threadId: 't',
    projectId: 'p',
    providerId: 'codex',
    invocationId: 'c',
    toolName: 'codex.command',
    state: 'succeeded',
    durationMs: 20,
    outputBytes: 250,
  };
  tool(command);
  await mode('compact');
  configure(ctx);
  tool(command);
  tool(command);
  await emit();
  tool({
    ...command,
    invocationId: 'b',
    toolName: 'codex.file_change',
    state: 'cancelled',
    outputBytes: undefined,
  });
  tool({ ...command, invocationId: 'd', toolName: 'private.name', state: 'failed', outputBytes: 0 });
  expect(await stats()).toMatchObject({
    tools: 3,
    cancelled: 1,
    failed: 1,
    bytes: 250,
    sized: 2,
    groups: [
      { category: 'commands', bytes: 250, tools: 1, durationMs: 20 },
      { category: 'other', bytes: 0, failed: 1 },
      { category: 'changes', bytes: null, sized: 0, cancelled: 1 },
    ],
  });
  expect(JSON.stringify(raw.prepare('SELECT * FROM samples').all())).not.toContain('private.name');
  expect(await stats('q')).toMatchObject({ groups: [] });
  await h.behavior.emitThreadEvent('thread.active', { thread });
  tool({ ...command, invocationId: 'e' });
  expect(await stats()).toMatchObject({ tools: 3 });
  await emit();
  expect(await stats()).toMatchObject({ tools: 4, bytes: 500 });
  await mode('off');
  tool({ ...command, invocationId: 'f' });
  await emit();
  expect(await stats()).toMatchObject({ tools: 4 });
});
it('retains legacy rows and bounds the whole store across Projects', async () => {
  const { raw, configure, mode, emit, stats } = setup();
  raw
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10000)
    INSERT INTO samples (project,thread,mode,version,observed,tools,bytes,sized,failed,duration)
    SELECT 'q','old-'||i,'concise',1,?,1,0,0,1,10 FROM n`,
    )
    .run(Date.now() - 1000);
  await mode('concise');
  configure(ctx);
  await emit();
  expect(await stats('q')).toMatchObject({
    incomplete: 9999,
    groups: [{ category: 'legacy', tools: 9999, bytes: null }],
  });
  expect(await stats()).toMatchObject({ measured: 1, groups: [] });
});

it('keeps the installed CLI catalog compact even with behavior disabled', async () => {
  const { renderPluginCommandsSkill } =
    await import('../../apps/server/src/plugins/plugin-commands-skill.js');
  const { h, configure } = setup();
  const cli = h.cli!;
  const snippet = renderPluginCommandsSkill([
    { pluginId: 'caveman', name: cli.name, summary: cli.summary, commands: cli.commands ?? [] },
  ]);
  const overhead = snippet.length - renderPluginCommandsSkill([]).length;
  expect(overhead).toBeGreaterThan(0);
  expect(overhead).toBeLessThan(400);
  expect(snippet).not.toContain(rules.concise);
  expect(configure(ctx)).toBeUndefined();
});

it.each([
  ['source', plugin],
  ['compiled', compiled],
])('routes scoped pipes through the %s server and clears captured output on opt-out', async (_, activate) => {
  const { mode, configure, h, raw, stats, rpc } = setup(activate);
  const run = (argv: string[], threadId = 't', projectId = 'p') => h.runCli(argv, { threadId, projectId });
  const pipe = (s: string) => ['compact', 'tests', '--zcc-stdin=gzip:' + gzipSync(s).toString('base64')];
  const original = 'PASS case\n'.repeat(400) + 'FAIL payment\nExpected 2 received 1\n';
  expect((await run(pipe(original))).exitCode).toBe(1);
  expect((await h.runCli(pipe(original), { projectId: 'p' })).exitCode).toBe(1);
  expect((await h.runCli(pipe(original), { projectId: 'unknown' })).exitCode).toBe(1);
  await mode('compact');
  configure(ctx);
  const answer = await run(pipe(original));
  expect(answer.exitCode).toBe(0);
  expect(answer.stdout).toContain('FAIL payment');
  const id = answer.stdout.match(/show ([a-f0-9-]+)/)![1];
  expect((await run(['show', id])).stdout).toBe(original);
  expect((await run(['show', id], 'other')).exitCode).toBe(1);
  expect((await h.runCli(['show', id], { projectId: 'p' })).exitCode).toBe(1);
  expect((await run(['show', id], 't', 'q')).exitCode).toBe(1);
  expect(await stats()).toMatchObject({
    compression: { calls: 1, compacted: 1, recoveredBytes: Buffer.byteLength(original) },
  });
  expect(JSON.stringify(raw.prepare('SELECT * FROM samples').all())).not.toContain('payment');
  expect(JSON.stringify(raw.prepare('SELECT * FROM preferences').all())).not.toContain('payment');
  await mode('concise');
  await mode('compact');
  expect((await run(['show', id])).exitCode).toBe(1);
  expect(await stats()).toMatchObject({ compression: { calls: 0 } });
  const scoped = JSON.parse((await run([...pipe(original), '--json'])).stdout);
  await rpc('project', { op: 'purge', projectId: 'p', token: h.approve(purgeBinding(projects[0])) });
  expect((await run(['show', scoped.reference])).exitCode).toBe(1);
  expect((await h.runCli(['compact', 'tests', '--zcc-stdin'], { projectId: 'p' })).stderr).toContain(
    'current Zana CLI',
  );
});
it('downgrades saved pilot modes without silently opting a Project into piping', async () => {
  const { raw, stats, configure } = setup();
  for (const legacy of ['balanced', 'light']) {
    raw.prepare('INSERT OR REPLACE INTO preferences(project,mode) VALUES (?,?)').run('p', legacy);
    expect(await stats()).toMatchObject({ mode: 'concise' });
    expect(configure(ctx)).toEqual({ instructions: 'Answer concisely.' });
  }
});
