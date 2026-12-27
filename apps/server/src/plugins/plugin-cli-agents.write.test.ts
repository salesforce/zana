import { describe, expect, it, vi } from 'vitest';
import type { PluginCliAgentGrant } from '@zana-ai/zcc-domain';
import type { ProductHttpContext } from '../http/product-context.js';
import { createCliAgentWriteLimiter, INSERT_PER_SESSION_PER_MIN } from './plugin-cli-agent-limits.js';
import { cliAgentsGrantGate, createPluginCliAgents, pluginCliAgentWritesEnabled } from './plugin-cli-agents.js';

type Op = ReturnType<typeof vi.fn>;
function setup(opts: { grants?: PluginCliAgentGrant[] | 'unset'; enabled?: (() => boolean) | 'unset'; insert?: Op | null; submit?: Op | null; stale?: boolean } = {}) {
  const t = { now: 5_000 };
  const limiter = createCliAgentWriteLimiter(() => t.now);
  const insertText = opts.insert === null ? undefined : opts.insert ?? vi.fn(async () => ({ ok: true, value: { inserted: true, draftWasPending: true } }));
  const submitText = opts.submit === null ? undefined : opts.submit ?? vi.fn(async () => ({ ok: true, value: { submitted: true } }));
  const ctx = { cliAgentOps: { insertText, submitText } } as unknown as ProductHttpContext;
  const gate = opts.grants === 'unset' ? undefined : cliAgentsGrantGate(new Set(opts.grants ?? ['insert', 'submit']));
  const api = createPluginCliAgents({
    pluginId: 'plug', context: () => ctx, isStale: () => opts.stale === true,
    assertLive: () => { if (opts.stale) throw new Error('stale'); },
    addDisposeHook: () => () => undefined,
    authorizeCliAgents: gate, writesEnabled: opts.enabled === 'unset' ? undefined : opts.enabled ?? (() => true), limiter
  });
  return { api, insertText, submitText, limiter, t };
}
const rejection = async (promise: Promise<unknown>) => promise.then(() => { throw new Error('expected rejection'); }, (e: Error & Record<string, unknown>) => e);
const args = { projectId: 'p1' };

describe('permission gate (check 1)', () => {
  it('denies when the gate is unset, for both methods, without touching the host', async () => {
    const t = setup({ grants: 'unset' });
    const a = await rejection(t.api.insertText('s', 'hi', args));
    expect(a).toMatchObject({ code: 'PERMISSION_DENIED', message: 'cliAgents.insertText denied: manifest does not declare zcc.cliAgents "insert"' });
    const b = await rejection(t.api.submitText('s', 'hi', args));
    expect(b).toMatchObject({ code: 'PERMISSION_DENIED', message: 'cliAgents.submitText denied: manifest does not declare zcc.cliAgents "submit"' });
    expect(t.insertText).not.toHaveBeenCalled();
    expect(t.submitText).not.toHaveBeenCalled();
  });

  it('denies each token the manifest left out and allows the one it declared', async () => {
    const insertOnly = setup({ grants: ['insert'] });
    expect(await insertOnly.api.insertText('s', 'hi', args)).toEqual({ inserted: true, draftWasPending: true });
    expect(await rejection(insertOnly.api.submitText('s', 'hi', args))).toMatchObject({ code: 'PERMISSION_DENIED' });
    const none = setup({ grants: [] });
    expect(await rejection(none.api.insertText('s', 'hi', args))).toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('wraps a gate that throws a plain error', async () => {
    const api = createPluginCliAgents({
      pluginId: 'plug', context: () => ({}) as ProductHttpContext, isStale: () => false, assertLive: () => undefined, addDisposeHook: () => () => undefined,
      authorizeCliAgents: () => { throw new Error('nope'); }, writesEnabled: () => true
    });
    expect(await rejection(api.insertText('s', 'hi', args))).toMatchObject({ code: 'PERMISSION_DENIED', message: 'nope' });
    const bare = createPluginCliAgents({
      pluginId: 'plug', context: () => ({}) as ProductHttpContext, isStale: () => false, assertLive: () => undefined, addDisposeHook: () => () => undefined,
      authorizeCliAgents: () => { throw 'plain'; }, writesEnabled: () => true
    });
    expect(await rejection(bare.insertText('s', 'hi', args))).toMatchObject({ code: 'PERMISSION_DENIED', message: 'cliAgents.insertText denied' });
  });

  it('kill switch turns declared writes into PERMISSION_DENIED and canSubmit false, live', async () => {
    let on = true;
    const t = setup({ enabled: () => on });
    expect(t.api.canSubmit()).toBe(true);
    await t.api.insertText('s', 'hi', args);
    on = false;
    expect(await rejection(t.api.insertText('s', 'hi', args))).toMatchObject({ code: 'PERMISSION_DENIED', message: 'cliAgents.insertText denied: disabled by the pluginCliAgentWrites setting' });
    expect(await rejection(t.api.submitText('s', 'hi', args))).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(t.api.canSubmit()).toBe(false);
    expect(t.insertText).toHaveBeenCalledTimes(1);
  });

  it('fails closed when the kill-switch callback is omitted', async () => {
    const t = setup({ enabled: 'unset' });
    expect(await rejection(t.api.insertText('s', 'hi', args))).toMatchObject({ code: 'PERMISSION_DENIED', message: 'cliAgents.insertText denied: disabled by the pluginCliAgentWrites setting' });
    expect(await rejection(t.api.submitText('s', 'hi', args))).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(t.api.canSubmit()).toBe(false);
    expect(t.insertText).not.toHaveBeenCalled();
  });

  it('pluginCliAgentWritesEnabled reads config and the env, env winning', () => {
    expect(pluginCliAgentWritesEnabled(undefined, {})).toBe(true);
    expect(pluginCliAgentWritesEnabled({ pluginCliAgentWrites: 'enabled' }, {})).toBe(true);
    expect(pluginCliAgentWritesEnabled({ pluginCliAgentWrites: 'off' }, {})).toBe(false);
    expect(pluginCliAgentWritesEnabled({ pluginCliAgentWrites: 'enabled' }, { ZCC_PLUGIN_CLI_AGENT_WRITES: ' OFF ' })).toBe(false);
  });

  it('checks permission before argument shape', async () => {
    const t = setup({ grants: [] });
    expect(await rejection(t.api.insertText('', 5 as never, {} as never))).toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});

describe('arguments (check 2) and availability', () => {
  it('rejects a bad id, text or projectId as BAD_ARGS before any host call or rate charge', async () => {
    const t = setup();
    expect(await rejection(t.api.insertText('', 'x', args))).toMatchObject({ code: 'BAD_ARGS' });
    expect(await rejection(t.api.insertText('s', 5 as never, args))).toMatchObject({ code: 'BAD_ARGS' });
    expect(await rejection(t.api.insertText('s', 'x', undefined as never))).toMatchObject({ code: 'BAD_ARGS' });
    expect(await rejection(t.api.submitText('s', 'x', { projectId: '' }))).toMatchObject({ code: 'BAD_ARGS' });
    expect(t.insertText).not.toHaveBeenCalled();
    expect(t.limiter.size().plugins).toBe(0);
  });

  it('is UNAVAILABLE when the desktop ops are missing, and canSubmit says so', async () => {
    const t = setup({ insert: null, submit: null });
    expect(await rejection(t.api.insertText('s', 'x', args))).toMatchObject({ code: 'UNAVAILABLE' });
    expect(await rejection(t.api.submitText('s', 'x', args))).toMatchObject({ code: 'UNAVAILABLE' });
    expect(t.api.canSubmit()).toBe(false);
  });

  it('canSubmit is false without the submit grant or when stale or when no context exists', () => {
    expect(setup({ grants: ['insert'] }).api.canSubmit()).toBe(false);
    expect(setup({ stale: true }).api.canSubmit()).toBe(false);
    const api = createPluginCliAgents({ pluginId: 'p', context: () => { throw new Error('no ctx'); }, isStale: () => false, assertLive: () => undefined, addDisposeHook: () => () => undefined, authorizeCliAgents: () => undefined, writesEnabled: () => true });
    expect(api.canSubmit()).toBe(false);
  });

  it('rejects a stale plugin before anything else', async () => {
    await expect(setup({ stale: true }).api.insertText('s', 'x', args)).rejects.toThrow('stale');
  });
});

describe('host call and result mapping', () => {
  it('passes session, project, advisory pluginId and the exact text', async () => {
    const t = setup();
    await t.api.insertText('sess', 'hello', { projectId: 'proj' });
    await t.api.submitText('sess', 'go', { projectId: 'proj' });
    expect(t.insertText).toHaveBeenCalledWith({ sessionId: 'sess', projectId: 'proj', pluginId: 'plug', text: 'hello' });
    expect(t.submitText).toHaveBeenCalledWith({ sessionId: 'sess', projectId: 'proj', pluginId: 'plug', text: 'go' });
  });

  it('insert reports draftWasPending false when main omits it', async () => {
    const t = setup({ insert: vi.fn(async () => ({ ok: true, value: { inserted: true } })) });
    expect(await t.api.insertText('s', 'x', args)).toEqual({ inserted: true, draftWasPending: false });
  });

  it('maps typed failures with whitelisted details and never echoes text', async () => {
    const fail = (code: string, message: string, details?: Record<string, unknown>) => vi.fn(async () => ({ ok: false, code, message, ...(details ? { details } : {}) }));
    const secret = 'SECRET-TEXT';
    const cases: Array<[string, Record<string, unknown> | undefined, Record<string, unknown>]> = [
      ['INVALID_TEXT', { index: 3, codepoint: 7, reason: 'leading_char', text: secret }, { index: 3, codepoint: 7, reason: 'leading_char' }],
      ['RECONNECTING', { retryAfterMs: 1500 }, { retryAfterMs: 1500 }],
      ['AGENT_BUSY', { reason: 'harness_unsupported' }, { reason: 'harness_unsupported' }],
      ['TEXT_TOO_LONG', { max: 16000, length: 20000 }, { max: 16000, length: 20000 }],
      ['NOT_FOUND', undefined, {}],
      ['DRAFT_PENDING', undefined, {}],
      ['HOST_UNSUPPORTED', undefined, {}],
      ['APPROVAL_DENIED', undefined, {}],
      ['APPROVAL_TIMEOUT', undefined, {}]
    ];
    for (const [code, details, expected] of cases) {
      const t = setup({ insert: fail(code, `failed ${code}`, details) });
      const error = await rejection(t.api.insertText('s', secret, args));
      expect(error).toMatchObject({ code, ...expected });
      expect(error.message).not.toContain(secret);
      expect(error).not.toHaveProperty('text');
    }
  });

  it('turns an unknown code, a disconnected host and a thrown op into UNAVAILABLE with fixed messages', async () => {
    expect(await rejection(setup({ insert: vi.fn(async () => ({ ok: false, code: 'weird', message: 'x' })) }).api.insertText('s', 'x', args))).toMatchObject({ code: 'UNAVAILABLE', message: 'cliAgents.insertText failed: unexpected host response' });
    expect(await rejection(setup({ insert: vi.fn(async () => 'garbage') }).api.insertText('s', 'x', args))).toMatchObject({ code: 'UNAVAILABLE', message: 'cliAgents.insertText failed: unexpected host response' });
    const thrown = await rejection(setup({ insert: vi.fn(async () => { throw new Error('socket closed SECRET-PROMPT'); }) }).api.insertText('s', 'x', args));
    expect(thrown).toMatchObject({ code: 'UNAVAILABLE', message: 'cliAgents.insertText failed: host call failed' });
    expect(thrown.message).not.toContain('SECRET-PROMPT');
    expect(await rejection(setup({ insert: vi.fn(async () => { throw 'str'; }) }).api.insertText('s', 'x', args))).toMatchObject({ code: 'UNAVAILABLE', message: 'cliAgents.insertText failed: host call failed' });
  });

  it('truncates a long host message and defaults an empty one', async () => {
    const long = await rejection(setup({ insert: vi.fn(async () => ({ ok: false, code: 'WRITE_FAILED', message: 'x'.repeat(500) })) }).api.insertText('s', 'x', args));
    expect(long.message.length).toBeLessThanOrEqual(243);
    const empty = await rejection(setup({ insert: vi.fn(async () => ({ ok: false, code: 'WRITE_FAILED', message: '' })) }).api.insertText('s', 'x', args));
    expect(empty.message).toBe('cliAgents.insertText failed');
  });
});

describe('rate limits (check 7) with the fake clock', () => {
  it('refuses the 31st insert in a minute with RATE_LIMITED{retryAfterMs} and recovers at 60 s', async () => {
    const t = setup();
    for (let i = 0; i < INSERT_PER_SESSION_PER_MIN; i++) await t.api.insertText('s', 'x', args);
    const error = await rejection(t.api.insertText('s', 'x', args));
    expect(error).toMatchObject({ code: 'RATE_LIMITED', retryAfterMs: 60_000 });
    expect(t.insertText).toHaveBeenCalledTimes(INSERT_PER_SESSION_PER_MIN);
    t.t.now += 60_000;
    await t.api.insertText('s', 'x', args);
  });

  it('refunds the slot when main refuses before writing (steps 3-6)', async () => {
    const t = setup({ insert: vi.fn(async () => ({ ok: false, code: 'AGENT_BUSY', message: 'busy', details: { reason: 'working' } })) });
    for (let i = 0; i < INSERT_PER_SESSION_PER_MIN + 5; i++) expect(await rejection(t.api.insertText('s', 'x', args))).toMatchObject({ code: 'AGENT_BUSY' });
  });

  it('keeps the slot charged after a write failure', async () => {
    const failing = setup({ insert: vi.fn(async () => ({ ok: false, code: 'WRITE_FAILED', message: 'w' })) });
    for (let i = 0; i < INSERT_PER_SESSION_PER_MIN; i++) expect(await rejection(failing.api.insertText('s', 'x', args))).toMatchObject({ code: 'WRITE_FAILED' });
    expect(await rejection(failing.api.insertText('s', 'x', args))).toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('does not refund a thrown host call or an unrecognized code', async () => {
    for (const insert of [vi.fn(async () => { throw new Error('boom'); }), vi.fn(async () => ({ ok: false, code: 'weird', message: 'x' })), vi.fn(async () => ({ ok: false, code: 'UNAVAILABLE', message: 'x' }))]) {
      const t = setup({ insert });
      for (let i = 0; i < INSERT_PER_SESSION_PER_MIN; i++) expect(await rejection(t.api.insertText('s', 'x', args))).toMatchObject({ code: 'UNAVAILABLE' });
      expect(await rejection(t.api.insertText('s', 'x', args))).toMatchObject({ code: 'RATE_LIMITED' });
    }
  });

  it('NOT_FOUND (wrong projectId for a live session) does not wipe the session budget or another plugin', async () => {
    const t = setup();
    for (let i = 0; i < INSERT_PER_SESSION_PER_MIN - 1; i++) await t.api.insertText('s', 'x', args);
    const other = t.limiter.acquireInsert('other', 's');
    expect(other.ok).toBe(true);
    t.insertText.mockImplementationOnce(async () => ({ ok: false, code: 'NOT_FOUND', message: 'n' }));
    await rejection(t.api.insertText('s', 'x', { projectId: 'wrong' }));
    await t.api.insertText('s', 'x', args); // 30th real insert fills the budget
    expect(await rejection(t.api.insertText('s', 'x', args))).toMatchObject({ code: 'RATE_LIMITED' });
    expect(t.limiter.size().plugins).toBe(2);
  });

  it('allows one open sheet per plugin: a second concurrent submit is APPROVAL_BUSY, and the slot frees after', async () => {
    let release!: (value: unknown) => void;
    const pending = new Promise((resolve) => { release = resolve; });
    const submit = vi.fn(() => pending);
    const t = setup({ submit });
    const first = t.api.submitText('s', 'go', args);
    const second = await rejection(t.api.submitText('s2', 'go', args));
    expect(second).toMatchObject({ code: 'APPROVAL_BUSY', retryAfterMs: 2000 });
    release({ ok: true, value: { submitted: true } });
    expect(await first).toEqual({ submitted: true });
    expect(await t.api.submitText('s', 'again', args)).toEqual({ submitted: true });
  });

  it('caps sheets at 5 a minute, counting denied sheets, but not busy or unavailable refusals', async () => {
    const denied = setup({ submit: vi.fn(async () => ({ ok: false, code: 'APPROVAL_DENIED', message: 'no' })) });
    for (let i = 0; i < 5; i++) expect(await rejection(denied.api.submitText('s', 'go', args))).toMatchObject({ code: 'APPROVAL_DENIED' });
    expect(await rejection(denied.api.submitText('s', 'go', args))).toMatchObject({ code: 'RATE_LIMITED' });
    const unavailable = setup({ submit: vi.fn(async () => ({ ok: false, code: 'APPROVAL_UNAVAILABLE', message: 'no window' })) });
    for (let i = 0; i < 8; i++) expect(await rejection(unavailable.api.submitText('s', 'go', args))).toMatchObject({ code: 'APPROVAL_UNAVAILABLE' });
  });

  it('closes the sheet slot but keeps the charge when the host call throws', async () => {
    const t = setup({ submit: vi.fn(async () => { throw new Error('boom'); }) });
    for (let i = 0; i < 5; i++) expect(await rejection(t.api.submitText('s', 'go', args))).toMatchObject({ code: 'UNAVAILABLE' });
    expect(await rejection(t.api.submitText('s', 'go', args))).toMatchObject({ code: 'RATE_LIMITED' });
  });
});
