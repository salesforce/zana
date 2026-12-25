import { describe, it, expect, vi } from 'vitest';
import { LlmService, RunGate, fillTemplate, DEFAULT_MAX_CONCURRENT_RUNS, DEFAULT_MAX_QUEUED_RUNS } from './llm-service.js';
import type { LlmProvider, LlmRunRequest } from './provider.js';
import type { LlmPromptEntry, LlmProviderId, LlmRunResult } from '@zana-ai/zcc-domain/llm';

const entry = (over: Partial<LlmPromptEntry> = {}): LlmPromptEntry => ({
  id: 'test',
  label: 'Test',
  systemPrompt: 'sys',
  userTemplate: 'Hello {{name}}',
  provider: 'claude-cli',
  ...over
});

/** A fake provider that records the request and returns a canned result. */
function fakeProvider(
  result: Partial<LlmRunResult> = {},
  capture?: (req: LlmRunRequest) => void
): LlmProvider {
  return {
    id: 'claude-cli',
    run: vi.fn(async (req: LlmRunRequest) => {
      capture?.(req);
      return {
        ok: true,
        text: 'ok',
        provider: 'claude-cli' as const,
        ms: 1,
        ...result
      };
    })
  };
}

describe('fillTemplate', () => {
  it('fills known placeholders and tolerates whitespace', () => {
    expect(fillTemplate('Hi {{name}} / {{ name }}', { name: 'Ada' })).toBe('Hi Ada / Ada');
  });

  it('leaves unknown placeholders untouched', () => {
    expect(fillTemplate('Hi {{missing}}', { name: 'Ada' })).toBe('Hi {{missing}}');
  });
});

describe('LlmService.run', () => {
  it('fills the template and forwards entry config to the provider', async () => {
    let seen: LlmRunRequest | null = null;
    const provider = fakeProvider({ text: 'World' }, (r) => (seen = r));
    const svc = new LlmService(new Map([['claude-cli', provider]]));

    const r = await svc.run(entry({ model: 'haiku', maxOutputChars: 10, timeoutMs: 5_000 }), {
      name: 'World'
    });

    expect(r.ok).toBe(true);
    expect(r.text).toBe('World');
    expect(seen).toMatchObject({
      system: 'sys',
      user: 'Hello World',
      model: 'haiku',
      maxOutputChars: 10,
      timeoutMs: 5_000
    });
  });

  it('forwards the tool opt-in and separates its request identity', async () => {
    const provider = fakeProvider();
    const svc = new LlmService(new Map([['claude-cli', provider]]));
    const prompt = entry();
    await Promise.all([
      svc.run(prompt, {}, 'same'),
      svc.run({ ...prompt, allowTools: true }, {}, 'same'),
    ]);
    expect(provider.run).toHaveBeenCalledTimes(2);
    expect(provider.run).toHaveBeenCalledWith(expect.objectContaining({ allowTools: true }));
  });

  it('returns an ok:false result when the provider is missing', async () => {
    const svc = new LlmService(new Map());
    const r = await svc.run(entry({ provider: 'openai' }), {});
    expect(r.ok).toBe(false);
    expect(r.error).toContain('openai');
  });

  it('de-dupes concurrent calls sharing a dedupeKey', async () => {
    const provider = fakeProvider();
    const svc = new LlmService(new Map([['claude-cli', provider]]));

    const [a, b] = await Promise.all([
      svc.run(entry(), { name: 'x' }, 'sess-1'),
      svc.run(entry(), { name: 'x' }, 'sess-1')
    ]);

    expect(a).toBe(b); // same promise result
    expect(provider.run).toHaveBeenCalledTimes(1);
  });

  it('runs separately for different dedupe keys', async () => {
    const provider = fakeProvider();
    const svc = new LlmService(new Map([['claude-cli', provider]]));
    await Promise.all([
      svc.run(entry(), {}, 'sess-1'),
      svc.run(entry(), {}, 'sess-2')
    ]);
    expect(provider.run).toHaveBeenCalledTimes(2);
  });

  it('does not join concurrent calls with the same caller key but different request input', async () => {
    const provider = fakeProvider();
    const svc = new LlmService(new Map([['claude-cli', provider]]));
    await Promise.all([
      svc.run(entry(), { name: 'first' }, 'scope'),
      svc.run(entry(), { name: 'second' }, 'scope')
    ]);
    expect(provider.run).toHaveBeenCalledTimes(2);
  });

  it('does not join pre-invalidation in-flight work', async () => {
    const resolves: Array<(result: LlmRunResult) => void> = [];
    const provider: LlmProvider = {
      id: 'claude-cli',
      run: vi.fn(() => new Promise<LlmRunResult>((done) => { resolves.push(done); }))
    };
    const svc = new LlmService(new Map([['claude-cli', provider]]));
    const oldCall = svc.run(entry(), { name: 'x' }, 'scope');
    svc.invalidateProviderIdentity();
    const newCall = svc.run(entry(), { name: 'x' }, 'scope');
    expect(provider.run).toHaveBeenCalledTimes(2);
    resolves[0]!({ ok: true, text: 'old', provider: 'claude-cli', ms: 1 });
    resolves[1]!({ ok: true, text: 'new', provider: 'claude-cli', ms: 1 });
    await Promise.all([oldCall, newCall]);
  });
});

describe('LlmService.providerStatuses', () => {
  const withConfigured = (id: LlmProvider['id'], configured: boolean): LlmProvider => ({
    id,
    run: vi.fn(async () => ({ ok: true, text: '', provider: id, ms: 0 })),
    isConfigured: () => configured
  });

  it('includes a provider that omits isConfigured (always-configured, like claude-cli)', async () => {
    const svc = new LlmService(new Map([['claude-cli', fakeProvider()]]));
    expect(await svc.providerStatuses()).toEqual([{ id: 'claude-cli', available: true }]);
  });

  it('reports a key-gated provider without a key as unavailable', async () => {
    const svc = new LlmService(
      new Map<LlmProvider['id'], LlmProvider>([
        ['claude-cli', fakeProvider()],
        ['openai', withConfigured('openai', true)],
        ['gemini', withConfigured('gemini', false)]
      ])
    );
    expect(await svc.providerStatuses()).toEqual([
      { id: 'claude-cli', available: true },
      { id: 'openai', available: true },
      { id: 'gemini', available: false, reason: 'no-api-key' }
    ]);
  });

  it('prefers an async status and reports a failing check as unavailable', async () => {
    const codex = { ...withConfigured('codex', true), status: vi.fn(async () => ({ available: true, reason: 'unverified' as const })) };
    const svc = new LlmService(new Map<LlmProvider['id'], LlmProvider>([['codex', codex]]));
    expect(await svc.providerStatuses()).toEqual([{ id: 'codex', available: true, reason: 'unverified' }]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    codex.status.mockRejectedValueOnce(new Error('offline'));
    expect(await svc.providerStatuses()).toEqual([{ id: 'codex', available: false }]);
    expect(warn).toHaveBeenCalledWith('[llm] codex status check failed: offline');
    warn.mockRestore();
  });
});

describe('LlmService run concurrency cap', () => {
  type Deferred = { req: LlmRunRequest; settle: (r?: Partial<LlmRunResult>) => void; fail: (e: Error) => void };

  /** Provider whose runs stay open until the test settles them. */
  function gatedProvider() {
    const open: Deferred[] = [];
    let started = 0;
    let maxActive = 0;
    let active = 0;
    const provider: LlmProvider = {
      id: 'claude-cli',
      run: (req: LlmRunRequest) => {
        started++;
        active++;
        maxActive = Math.max(maxActive, active);
        return new Promise<LlmRunResult>((resolve, reject) => {
          open.push({
            req,
            settle: (r = {}) => {
              active--;
              resolve({ ok: true, text: 'ok', provider: 'claude-cli', ms: 1, ...r });
            },
            fail: (e) => {
              active--;
              reject(e);
            }
          });
        });
      }
    };
    return { provider, open, stats: () => ({ started, maxActive }) };
  }

  const service = (provider: LlmProvider, gate: RunGate) =>
    new LlmService(new Map([['claude-cli', provider]]), undefined, gate);
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('defaults are 2 in flight and 20 queued', () => {
    expect(DEFAULT_MAX_CONCURRENT_RUNS).toBe(2);
    expect(DEFAULT_MAX_QUEUED_RUNS).toBe(20);
  });

  it('never exceeds the limit under N parallel runs and drains the queue in order', async () => {
    const g = gatedProvider();
    const svc = service(g.provider, new RunGate(2, 20));
    const results = Array.from({ length: 7 }, (_, i) => svc.run(entry(), { name: `n${i}` }));
    await tick();
    expect(g.stats()).toEqual({ started: 2, maxActive: 2 });
    for (let done = 0; done < 7; done++) {
      g.open.shift()!.settle();
      await tick();
      expect(g.stats().maxActive).toBeLessThanOrEqual(2);
    }
    const all = await Promise.all(results);
    expect(all.every((r) => r.ok)).toBe(true);
    expect(g.stats().started).toBe(7);
  });

  it('resolves ok:false without spawning when the queue is full', async () => {
    const g = gatedProvider();
    const svc = service(g.provider, new RunGate(1, 2));
    const accepted = [0, 1, 2].map((i) => svc.run(entry(), { name: `a${i}` })); // 1 running + 2 queued
    const overflow = await svc.run(entry({ model: 'haiku' }), { name: 'overflow' });
    expect(overflow).toMatchObject({ ok: false, error: 'llm run queue full', provider: 'claude-cli', model: 'haiku', ms: 0 });
    await tick();
    expect(g.stats().started).toBe(1);
    for (let i = 0; i < 3; i++) { g.open.shift()!.settle(); await tick(); }
    await Promise.all(accepted);
    expect(g.stats().started).toBe(3);
  });

  it('releases the slot when a run settles ok:false (timeout/abort resolve that way)', async () => {
    const g = gatedProvider();
    const svc = service(g.provider, new RunGate(1, 5));
    const first = svc.run(entry(), { name: 'a' });
    const second = svc.run(entry(), { name: 'b' });
    await tick();
    expect(g.stats().started).toBe(1);
    g.open.shift()!.settle({ ok: false, text: '', error: 'timed out after 1ms' });
    expect(await first).toMatchObject({ ok: false });
    await tick();
    expect(g.stats().started).toBe(2);
    g.open.shift()!.settle();
    await expect(second).resolves.toMatchObject({ ok: true });
  });

  it('releases the slot when the provider rejects', async () => {
    const g = gatedProvider();
    const svc = service(g.provider, new RunGate(1, 5));
    const first = svc.run(entry(), { name: 'a' });
    const second = svc.run(entry(), { name: 'b' });
    await tick();
    g.open.shift()!.fail(new Error('boom'));
    await expect(first).rejects.toThrow('boom');
    await tick();
    expect(g.stats().started).toBe(2);
    g.open.shift()!.settle();
    await expect(second).resolves.toMatchObject({ ok: true });
  });

  it('dedupe still joins one call: a joined duplicate takes no extra slot', async () => {
    const g = gatedProvider();
    const svc = service(g.provider, new RunGate(1, 5));
    const a = svc.run(entry(), { name: 'same' }, 'k');
    const b = svc.run(entry(), { name: 'same' }, 'k');
    expect(b).toBe(a);
    await tick();
    g.open.shift()!.settle();
    await a;
    expect(g.stats().started).toBe(1);
  });

  it('default gates are per provider: saturated claude-cli does not block openai', async () => {
    const cli = gatedProvider();
    const http = { id: 'openai' as const, run: vi.fn(async () => ({ ok: true, text: 'ok', provider: 'openai' as const, ms: 1 })) };
    const svc = new LlmService(new Map<LlmProviderId, LlmProvider>([['claude-cli', cli.provider], ['openai', http]]));
    const held = Array.from({ length: DEFAULT_MAX_CONCURRENT_RUNS + 1 }, (_, i) => svc.run(entry(), { name: `c${i}` }));
    await tick();
    expect(cli.stats().started).toBe(DEFAULT_MAX_CONCURRENT_RUNS);
    await expect(svc.run(entry({ provider: 'openai' }), { name: 'h' })).resolves.toMatchObject({ ok: true });
    for (let i = 0; i < held.length; i++) { cli.open.shift()!.settle(); await tick(); }
    await Promise.all(held);
  });

  it('RunGate release is idempotent', async () => {
    const gate = new RunGate(1, 1);
    const release = (await gate.acquire())!;
    release();
    release();
    const r1 = await gate.acquire();
    expect(r1).not.toBeNull();
    const r2p = gate.acquire(); // queued, not granted a second slot by the double release
    let granted = false;
    void r2p.then(() => { granted = true; });
    await tick();
    expect(granted).toBe(false);
    r1!();
    expect(await r2p).not.toBeNull();
  });
});
