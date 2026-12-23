import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '@zana-ai/zcc-db';
import type { CliAgentEvent } from '@zana-ai/zcc-plugin-sdk/server';
import type { ProductHttpContext } from '../http/product-context.js';
import { createCliAgentFanout } from '../services/cli-agents/cli-agent-fanout.js';
import { createCliAgentFeed } from '../services/cli-agents/cli-agent-feed.js';
import { createCliAgentStateCache } from '../services/cli-agents/cli-agent-state-cache.js';
import { clampCliAgentLimit, pluginCliAgentStatus } from '../services/cli-agents/cli-agent-records.js';
import { createPluginCliAgents } from './plugin-cli-agents.js';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'zcc-cli-agents-')));
const db = openDatabase(join(dir, 'test.sqlite'));
afterAll(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise(r => setTimeout(r, 0)); };
const session = (id: string, extra: Record<string, unknown> = {}) => ({ id, projectId: 'p', profile: 'claude', status: 'running', pid: 1, createdAt: Number(id.replace(/\D/g, '')) || 1, ...extra });

function setup(sessions: Array<Record<string, unknown>> = [], opts: { listError?: boolean; noOps?: boolean } = {}) {
  const cache = createCliAgentStateCache();
  const fanout = createCliAgentFanout();
  const listeners: Array<(p: unknown) => void> = [];
  const hub = { subscribe: (_t: string, l: (p: unknown) => void) => { listeners.push(l); return () => undefined; } };
  const ops = {
    list: vi.fn(async () => (opts.listError ? { ok: false, message: 'down' } : { ok: true, value: sessions })),
    get: vi.fn(async (id: string) => { const s = sessions.find(x => x.id === id); return s ? { ok: true, value: s } : { ok: false, code: 'NOT_FOUND', message: 'no' }; })
  };
  const ctx = { cliAgentOps: opts.noOps ? undefined : ops, cliAgentState: cache, cliAgentFanout: fanout, db, toProjects: () => [] } as unknown as ProductHttpContext;
  const feed = createCliAgentFeed({ hub: hub as never, cache, fanout, lookup: async () => null, recordOf: s => ({ id: String(s.id), projectId: String(s.projectId), profile: 'claude', status: 'running' }) });
  (ctx as { cliAgentFeed: unknown }).cliAgentFeed = feed;
  let stale = false;
  const hooks: Array<() => void> = [];
  const api = createPluginCliAgents({
    pluginId: 'plug', context: () => ctx, isStale: () => stale,
    assertLive: () => { if (stale) throw new Error('stale'); },
    addDisposeHook: hook => { hooks.push(hook); return () => { const i = hooks.indexOf(hook); if (i >= 0) hooks.splice(i, 1); }; }
  });
  return { api, ops, cache, fanout, hooks, stale: () => { stale = true; }, feed };
}

describe('plugin cliAgents', () => {
  it('narrows status and clamps limit', () => {
    expect(pluginCliAgentStatus({ status: 'exited' })).toBe('exited');
    expect(pluginCliAgentStatus({ status: 'working', pid: 3 })).toBe('running');
    expect(pluginCliAgentStatus({ status: 'working' })).toBe('starting');
    expect([clampCliAgentLimit(undefined), clampCliAgentLimit(0), clampCliAgentLimit(5.9), clampCliAgentLimit(99999)]).toEqual([200, 200, 5, 1000]);
  });

  it('lists newest first with limit and project filter, populates cached state', async () => {
    const t = setup([session('a1', { createdAt: 1 }), session('a2', { createdAt: 3 }), session('a3', { createdAt: 2, projectId: 'q' })]);
    t.cache.applyStatus('a2', 'working', 1);
    const all = await t.api.list();
    expect(all.map(a => a.id)).toEqual(['a2', 'a3', 'a1']);
    expect(all[0]).toMatchObject({ status: 'running', state: 'working', stateSource: 'tracked' });
    expect((await t.api.list({ projectId: 'p', limit: 1 })).map(a => a.id)).toEqual(['a2']);
  });

  it('list is empty without a desktop and throws on a failing read', async () => {
    expect(await setup([], { noOps: true }).api.list()).toEqual([]);
    expect(await setup([], { noOps: true }).api.get('x')).toBeNull();
    await expect(setup([], { listError: true }).api.list()).rejects.toThrow('down');
  });

  it('get returns a record or null, and rethrows other errors', async () => {
    const t = setup([session('a1')]);
    expect((await t.api.get('a1'))?.id).toBe('a1');
    expect(await t.api.get('nope')).toBeNull();
    expect(await t.api.get('')).toBeNull();
    t.ops.get.mockResolvedValueOnce({ ok: false, code: 'INTERNAL', message: 'broke' } as never);
    await expect(t.api.get('a1')).rejects.toThrow('broke');
  });

  it('honours abort and stale generations', async () => {
    const t = setup([session('a1')]);
    const ac = new AbortController(); ac.abort();
    await expect(t.api.list({ signal: ac.signal })).rejects.toThrow();
    await expect(t.api.get('a1', { signal: ac.signal })).rejects.toThrow();
    t.stale();
    await expect(t.api.list()).rejects.toThrow('stale');
    await expect(t.api.get('a1')).rejects.toThrow('stale');
    expect(() => t.api.subscribe({ onEvent: () => undefined, onError: () => undefined })).toThrow('stale');
  });

  it('validates subscribe arguments', () => {
    const t = setup();
    expect(() => t.api.subscribe({} as never)).toThrow('onEvent and onError');
    expect(() => t.api.subscribe({ onEvent: () => undefined, onError: () => undefined, projectId: 3 as never })).toThrow('projectId');
  });

  it('subscribe delivers snapshot first then deltas, and dispose stops delivery and frees the hook', async () => {
    const t = setup([session('a1'), session('a2', { projectId: 'q' })]);
    const events: CliAgentEvent[] = [];
    const sub = t.api.subscribe({ projectId: 'p', onEvent: e => { events.push(e); }, onError: () => undefined });
    expect(t.hooks).toHaveLength(1);
    await flush();
    t.cache.applyStatus('a1', 'working', 1);
    await flush();
    expect(events.map(e => e.type)).toEqual(['snapshot', 'state']);
    expect(events.map(e => e.seq)).toEqual([1, 2]);
    expect(events[0]!.agent.id).toBe('a1');
    sub.dispose(); sub.dispose();
    expect(t.hooks).toHaveLength(0);
    expect(t.fanout.size()).toBe(0);
    t.cache.applyStatus('a1', 'idle', 2);
    await flush();
    expect(events).toHaveLength(2);
  });

  it('reports a failed initial read through onError and drops callbacks once stale', async () => {
    const t = setup([], { listError: true });
    const errors: Error[] = [];
    t.api.subscribe({ onEvent: () => undefined, onError: e => errors.push(e) });
    await flush();
    expect(errors.map(e => e.message)).toEqual(['down']);
    const s2 = setup([session('a1')]);
    const seen = vi.fn();
    s2.api.subscribe({ onEvent: seen, onError: seen });
    s2.stale();
    await flush();
    expect(seen).not.toHaveBeenCalled();
  });

  it('the 33rd subscription throws', () => {
    const t = setup();
    for (let i = 0; i < 32; i++) t.api.subscribe({ onEvent: () => undefined, onError: () => undefined });
    expect(() => t.api.subscribe({ onEvent: () => undefined, onError: () => undefined })).toThrow('at most 32');
    for (const hook of [...t.hooks]) hook();
    expect(t.fanout.size()).toBe(0);
  });
});
