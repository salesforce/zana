import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { describe, expect, it, vi } from 'vitest';
import { runCli } from './cli.js';
import { cronMatches } from './cron.js';
import { newRoutine } from './model.js';
import { configuration } from './owner-state.js';
import { evaluateProgram } from './program-routines.js';
import { BotService } from './service.js';
import { BotStore } from './store.js';
import { routineInfo } from './tools.js';

const at = Date.parse('2032-12-02T12:00:00Z');
const definition = { name: 'Check', kind: 'program', cron: '0 * * * *', timezone: 'UTC' };

async function world() {
  let now = at;
  const post = vi.fn(async (_args: { threadId: string, text: string, requestId?: string }) => {});
  const spawn = vi.fn(async (_args: unknown) => ({ id: 'hidden' }));
  const { zcc } = createFakePluginHost({
    pluginId: 'bots', spawnThread: spawn, postThreadMessage: post, postThreadMessageOnce: post,
    getThread: async ({ threadId }) => ({ id: threadId, projectId: 'p', hostId: 'local', providerId: 'codex', environmentId: null, status: 'idle' }),
    listProjects: async () => [{ id: 'p', name: 'Project' }]
  });
  const start = () => {
    const store = new BotStore(zcc.storage.kv, undefined, () => now);
    return { store, service: new BotService(zcc, store, cronMatches, () => now, zcc.storage.kv) };
  };
  const initial = start();
  await initial.store.create({ name: 'Scout', projectId: 'p' });
  return { ...initial, start, post, spawn, advance() { now += 3_600_000; } };
}

describe('Code Mode routines', () => {
  it('checks fixtures before saving and rejects unsafe actions and bad return types', async () => {
    const { service, store, post, spawn } = await world();
    for (const code of ['return tools.shell({})', 'return fetch("https://example.com")', 'return { wake:true }',
      'return { wake:"instructions" }', 'return { post: "x", wake:true }', 'return { post:" " }',
      'return { complete:1 }', 'return { action:"send" }', 'return []', 'store("x","x".repeat(4097))', 'return (']) {
      await expect(service.addRoutine('scout', { ...definition, code })).rejects.toThrow();
    }
    expect((await store.get('scout'))?.routines).toEqual([]);
    expect(post).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(() => newRoutine({ ...definition, cron: '*/10 * * * *', code: 'return null' }, 'r')).toThrow(/15/);
    expect(() => newRoutine({ ...definition, kind: 'agent', code: 'return null', prompt: 'x' }, 'r')).toThrow(/Code Mode/);
  });

  it('persists silent timer state across restart, completes once and resets on source changes', async () => {
    const w = await world();
    const code = 'const n = (load("n") ?? 0) + 1; store("n", n); return {complete:n===2}';
    const saved = await w.service.addRoutine('scout', { ...definition, code });
    expect(saved.routine.programState).toBeUndefined();
    expect(await w.service.tick()).toBe(1);
    const { store, service } = w.start();
    const current = async () => (await store.get('scout'))!.routines[0]!;
    expect(await current()).toMatchObject({ programState: { n: 1 }, enabled: true, runs: [{ status: 'quiet' }] });
    await service.updateRoutine('scout', 'check', { name: 'Watch' });
    w.advance();
    expect(await service.tick(at + 3_600_000)).toBe(1);
    expect(await current()).toMatchObject({ programState: { n: 2 }, enabled: false });
    expect(await service.tick(at + 7_200_000)).toBe(0);
    expect(w.spawn).not.toHaveBeenCalled();
    expect(w.post).not.toHaveBeenCalled();
    expect(routineInfo(await current())).not.toHaveProperty('programState');
    expect(routineInfo(await current())).not.toHaveProperty('code');
    expect(() => configuration((store.snapshot()[0]!))).toThrow(/desktop scheduling/);
    await service.updateRoutine('scout', 'check', { code: 'return null' });
    expect((await current()).programState).toBeUndefined();
    await expect(service.updateRoutine('scout', 'check', {code: 'return 2'})).rejects.toThrow();
    expect((await current()).code).toBe('return null');
  });

  it('posts a scoped snapshot without inference and recovers a lost acknowledgment using the same staged delivery', async () => {
    const w = await world();
    await w.store.setMainThread('scout', 'home');
    await w.store.addRoutine('scout', { name: 'Monitor', cron: '0 10 * * *', prompt: 'private', enabled: false });
    const code = 'const rows = await tools.routines({}); store("count", rows.length); return {post: rows.map(r=>r.name).join(","), complete:true}';
    await w.service.addRoutine('scout', { ...definition, code });
    w.post.mockRejectedValueOnce(new Error('lost ack'));
    await expect(w.service.runRoutine('scout', 'check')).rejects.toThrow('lost ack');
    expect(w.post.mock.calls[0][0]).toMatchObject({ text:'Monitor', threadId:'home' });
    const restarted = w.start();
    await expect(restarted.service.updateRoutine('scout', 'check', { code: 'return null' })).rejects.toThrow(/pending/);
    await restarted.service.tick();
    expect(w.post.mock.calls[1]).toEqual(w.post.mock.calls[0]);
    expect((await restarted.store.get('scout'))!.routines[1]).toMatchObject({ programState: {count:1}, enabled:false, runs:[{status:'posted'}] });
    expect(w.spawn).not.toHaveBeenCalled();
  });

  it('keeps topic snapshots separate, excludes itself and passes no execution credentials or prompts', async () => {
    const {store} = await world();
    const bot = (await store.get('scout'))!;
    const routine = {...newRoutine({...definition, code:'return {post: JSON.stringify(await tools.routines({}))}'}, 'own'), topicThreadId:'topic'};
    bot.routines = [routine, {...routine, id:'private', name:'Hidden', topicThreadId:'other'}, {...routine, id:'sibling', name:'Visible', prompt:'confidential'}];
    const result = await evaluateProgram(routine,{bot,at,dueAt:at});
    expect(JSON.parse(result.post!)).toEqual([{name:'Visible', enabled:true, status:'never', lastRunAt:null, lastPrices:null}]);
  });

  it('wakes only the authorized stored prompt through a claimed hidden routine', async () => {
    const w = await world();
    await w.service.addRoutine('scout', { ...definition, prompt:'Review failures.', code:'store("n",1); return {wake:true,complete:true}' });
    expect(w.spawn).not.toHaveBeenCalled();
    await w.service.tick();
    expect(w.spawn).toHaveBeenCalledTimes(1);
    expect(w.spawn.mock.calls[0][0]).toMatchObject({visibility:'hidden', pluginMetadata:{botRole:'routine',routineId:'check'}});
    expect(JSON.stringify(w.spawn.mock.calls[0][0])).toContain('Review failures.');
    expect(JSON.stringify(w.spawn.mock.calls[0][0])).not.toContain('store(');
    expect((await w.store.get('scout'))!.routines[0]).toMatchObject({programState:{n:1},enabled:false,runs:[{threadId:'hidden',status:'running'}]});
  });

  it('accepts CLI code, hides private snapshots and leaves state untouched when a later run fails', async () => {
    const w = await world();
    const cli = (...args: string[]) => runCli(w.service, args, {threadId:undefined});
    expect((await cli('routine','add','scout','--name','Check','--kind','program','--cron','0 * * * *','--code',
      'if(load("n")) throw Error("secret"); store("n", (await tools.clock()).now)')).exitCode).toBe(0);
    expect((await cli('routine','run','scout','check')).stdout).toContain('quietly');
    expect((await cli('routine','run','scout','check')).exitCode).toBe(1);
    const row = (await w.store.get('scout'))!.routines[0]!;
    expect(row.programState).toEqual({n:at});
    expect(row.runs?.[0].status).toBe('failed');
    expect(row.runs?.[0].error).not.toContain('secret');
    expect((await cli('show','scout','--json')).stdout).not.toContain('programState');
    expect(w.spawn).not.toHaveBeenCalled();
  });
});
