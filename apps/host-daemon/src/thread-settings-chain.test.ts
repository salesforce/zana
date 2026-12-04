import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAgentRuntimeWithAdapters,
  createFakeAdapter,
  fakeProviderScriptPath
} from '@zana-ai/zcc-agent-runtime/test';
import type { ThreadSettingsUpdateResult } from '@zana-ai/zcc-contracts/host-rpc';
import { createAgentRuntimeAdapter } from './agent-runtime-adapter.js';
import { ThreadSerialChain } from './thread-serial-chain.js';

const options = {
  permissionMode: 'full',
  permissionScope: 'full',
  approvalReviewer: null,
  permissionEscalation: null,
  additionalWorkspaceWriteRoots: [],
  gitWritableRoots: []
} as const;

function appliedResult(revision: number): ThreadSettingsUpdateResult {
  return { status: 'applied', revision, effective: options, interrupted: false, cancelledRequestIds: [] };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('ThreadSerialChain', () => {
  it('runs one thread strictly in order, keeps other threads independent, and survives failures', async () => {
    const chain = new ThreadSerialChain();
    const log: string[] = [];
    const gate = deferred();
    const first = chain.run('a', async () => { log.push('a1:start'); await gate.promise; log.push('a1:end'); });
    const failing = chain.run('a', async () => { log.push('a2'); throw new Error('boom'); });
    const third = chain.run('a', async () => { log.push('a3'); return 3; });
    await chain.run('b', async () => { log.push('b1'); });
    expect(log).toEqual(['a1:start', 'b1']);
    expect(chain.isBusy('a')).toBe(true);
    gate.resolve();
    await first;
    await expect(failing).rejects.toThrow('boom');
    await expect(third).resolves.toBe(3);
    expect(log).toEqual(['a1:start', 'b1', 'a1:end', 'a2', 'a3']);
    await vi.waitFor(() => expect(chain.isBusy('a')).toBe(false));
    expect(chain.size).toBe(0);
  });

  it('stores results per revision, tracks stop epochs, and releases all per-thread state', () => {
    const chain = new ThreadSerialChain();
    expect(chain.getLastResult('t', 1)).toBeUndefined();
    chain.setLastResult('t', 1, { ok: true });
    expect(chain.getLastResult('t', 1)).toEqual({ ok: true });
    expect(chain.getLastResult('t', 2)).toBeUndefined();
    expect(chain.stopEpoch('t')).toBe(0);
    chain.markStop('t');
    chain.markStop('t');
    expect(chain.stopEpoch('t')).toBe(2);
    chain.release('t');
    expect(chain.stopEpoch('t')).toBe(0);
    expect(chain.getLastResult('t', 1)).toBeUndefined();
    expect(chain.size).toBe(0);
  });

  it('clear drops every entry', async () => {
    const chain = new ThreadSerialChain();
    const gate = deferred();
    const pending = chain.run('a', () => gate.promise);
    chain.markStop('a');
    chain.setLastResult('a', 1, {});
    chain.clear();
    expect(chain.size).toBe(0);
    gate.resolve();
    await pending;
  });
});

describe('host adapter per-thread chain and thread.settings.update', () => {
  let cwd: string;
  beforeEach(() => { cwd = mkdtempSync(join(tmpdir(), 'zcc-settings-chain-')); });
  afterEach(() => { rmSync(cwd, { recursive: true, force: true }); });

  async function started(useFakeAdapterSettings = false) {
    let runtime!: ReturnType<typeof createAgentRuntimeWithAdapters>;
    const adapter = createAgentRuntimeAdapter({ dataDir: cwd, emit: () => {}, createRuntime: opts => {
      runtime = createAgentRuntimeWithAdapters({ ...opts, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
      if (!useFakeAdapterSettings) {
        vi.spyOn(runtime, 'startThread').mockResolvedValue({ providerThreadId: 'prov-1' } as never);
      }
      return runtime;
    } });
    const threadId = randomUUID(), environmentId = randomUUID();
    await adapter.startWork({ threadId, environmentId, projectId: 'fixture', providerId: 'fake', input: [], cwd });
    return { adapter, runtime, threadId, environmentId };
  }

  const settings = (threadId: string, revision: number) => ({ threadId, revision, options });

  it('reports unsupported end to end when the bridge lacks threadSettings, never success', async () => {
    const { adapter, threadId } = await started(true);
    try {
      const result = await adapter.updateThreadSettings!(settings(threadId, 1));
      expect(result).toMatchObject({ status: 'unsupported' });
    } finally { await adapter.dispose(); }
  });

  it('passes fromMode and the full option set through to the runtime', async () => {
    const { adapter, runtime, threadId } = await started();
    const spy = vi.spyOn(runtime, 'updateThreadSettings').mockResolvedValue(appliedResult(2));
    try {
      await adapter.updateThreadSettings!({ ...settings(threadId, 2), fromMode: 'accept-edits' });
      expect(spy).toHaveBeenCalledWith({ threadId, revision: 2, fromMode: 'accept-edits', options });
      await adapter.updateThreadSettings!(settings(threadId, 3));
      expect(spy).toHaveBeenLastCalledWith({ threadId, revision: 3, options });
    } finally { await adapter.dispose(); }
  });

  it('serializes turn, settings and stop per thread in arrival order', async () => {
    const { adapter, runtime, threadId } = await started();
    const log: string[] = [];
    const turnGate = deferred();
    vi.spyOn(runtime, 'runTurn').mockImplementation(async () => { log.push('turn:start'); await turnGate.promise; log.push('turn:end'); });
    vi.spyOn(runtime, 'updateThreadSettings').mockImplementation(async ({ revision }) => { log.push(`settings:${revision}`); return appliedResult(revision); });
    vi.spyOn(runtime, 'stopThread').mockImplementation(async () => { log.push('stop'); return { providerCheckpointId: null }; });
    try {
      const turn = adapter.submitTurn({ threadId, input: [] });
      const first = adapter.updateThreadSettings!(settings(threadId, 1));
      const stop = adapter.stopWork({ threadId });
      await vi.waitFor(() => expect(log).toEqual(['turn:start']));
      // Nothing overtakes the in-flight turn start.
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(log).toEqual(['turn:start']);
      turnGate.resolve();
      await turn;
      await expect(first).resolves.toMatchObject({ status: 'failed', reason: 'stopped' });
      await stop;
      expect(log).toEqual(['turn:start', 'turn:end', 'stop']);
    } finally { await adapter.dispose(); }
  });

  it('runs settings queued behind a turn before a later turn when no stop intervenes', async () => {
    const { adapter, runtime, threadId } = await started();
    const log: string[] = [];
    const gate = deferred();
    vi.spyOn(runtime, 'runTurn').mockImplementation(async () => { log.push('turn'); if (log.length === 1) await gate.promise; });
    vi.spyOn(runtime, 'updateThreadSettings').mockImplementation(async ({ revision }) => { log.push(`settings:${revision}`); return appliedResult(revision); });
    try {
      const first = adapter.submitTurn({ threadId, input: [] });
      const change = adapter.updateThreadSettings!(settings(threadId, 1));
      const second = adapter.submitTurn({ threadId, input: [] });
      await vi.waitFor(() => expect(log).toEqual(['turn']));
      gate.resolve();
      await Promise.all([first, change, second]);
      expect(log).toEqual(['turn', 'settings:1', 'turn']);
    } finally { await adapter.dispose(); }
  });

  it('stop wins: a settings result that lands after a stop is failed with reason stopped', async () => {
    const { adapter, runtime, threadId } = await started();
    const inFlight = deferred<ThreadSettingsUpdateResult>();
    const started$ = deferred();
    vi.spyOn(runtime, 'updateThreadSettings').mockImplementation(() => { started$.resolve(); return inFlight.promise; });
    const stopSpy = vi.spyOn(runtime, 'stopThread').mockResolvedValue({ providerCheckpointId: null });
    try {
      const change = adapter.updateThreadSettings!(settings(threadId, 5));
      await started$.promise;
      const stop = adapter.stopWork({ threadId });
      expect(stopSpy).not.toHaveBeenCalled(); // stop waits for the in-flight settings call
      inFlight.resolve(appliedResult(5));
      await expect(change).resolves.toEqual({ status: 'failed', revision: 5, reason: 'stopped' });
      await stop;
      expect(stopSpy).toHaveBeenCalledOnce();
    } finally { await adapter.dispose(); }
  });

  it('stop wins: settings already queued when stop is requested never reach the bridge', async () => {
    const { adapter, runtime, threadId } = await started();
    const gate = deferred();
    vi.spyOn(runtime, 'runTurn').mockImplementation(() => gate.promise);
    const settingsSpy = vi.spyOn(runtime, 'updateThreadSettings').mockResolvedValue(appliedResult(1));
    vi.spyOn(runtime, 'stopThread').mockResolvedValue({ providerCheckpointId: null });
    try {
      const turn = adapter.submitTurn({ threadId, input: [] });
      const change = adapter.updateThreadSettings!(settings(threadId, 1));
      const stop = adapter.stopWork({ threadId });
      gate.resolve();
      await turn;
      await expect(change).resolves.toEqual({ status: 'failed', revision: 1, reason: 'stopped' });
      await stop;
      expect(settingsSpy).not.toHaveBeenCalled();
    } finally { await adapter.dispose(); }
  });

  it('is idempotent on (threadId, revision): a repeat returns the stored result without re-running', async () => {
    const { adapter, runtime, threadId } = await started();
    const spy = vi.spyOn(runtime, 'updateThreadSettings').mockImplementation(async ({ revision }) => appliedResult(revision));
    try {
      const [a, b] = await Promise.all([adapter.updateThreadSettings!(settings(threadId, 7)), adapter.updateThreadSettings!(settings(threadId, 7))]);
      expect(a).toEqual(b);
      expect(spy).toHaveBeenCalledTimes(1);
      await adapter.updateThreadSettings!(settings(threadId, 7));
      expect(spy).toHaveBeenCalledTimes(1);
      await adapter.updateThreadSettings!(settings(threadId, 8));
      expect(spy).toHaveBeenCalledTimes(2);
    } finally { await adapter.dispose(); }
  });

  it('pins a failed result when the bridge call throws so a repeat never re-runs the interrupt', async () => {
    const { adapter, runtime, threadId } = await started();
    const spy = vi.spyOn(runtime, 'updateThreadSettings').mockRejectedValueOnce(new Error('bridge died'));
    try {
      await expect(adapter.updateThreadSettings!(settings(threadId, 4))).rejects.toThrow('bridge died');
      await expect(adapter.updateThreadSettings!(settings(threadId, 4))).resolves.toEqual({
        status: 'failed', revision: 4, reason: 'unknown-outcome'
      });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally { await adapter.dispose(); }
  });

  it('releases the chain entry and stored result when the thread detaches', async () => {
    const { adapter, runtime, threadId, environmentId } = await started();
    const spy = vi.spyOn(runtime, 'updateThreadSettings').mockImplementation(async ({ revision }) => appliedResult(revision));
    vi.spyOn(runtime, 'stopThread').mockResolvedValue({ providerCheckpointId: null });
    try {
      await adapter.updateThreadSettings!(settings(threadId, 1));
      await adapter.stopWork({ threadId });
      await expect(adapter.updateThreadSettings!(settings(threadId, 1))).rejects.toMatchObject({ code: 'unknown_thread' });
      // Same id comes back (resume after stop): the old revision-1 result is gone, so it runs again.
      await adapter.startWork({ threadId, environmentId, projectId: 'fixture', providerId: 'fake', input: [], cwd });
      await adapter.updateThreadSettings!(settings(threadId, 1));
      expect(spy).toHaveBeenCalledTimes(2);
    } finally { await adapter.dispose(); }
  });

  it('keeps the chain entry when stopThread fails so a later stop can retry', async () => {
    const { adapter, runtime, threadId } = await started();
    const stop = vi.spyOn(runtime, 'stopThread').mockRejectedValueOnce(new Error('release failed')).mockResolvedValue({ providerCheckpointId: null });
    try {
      await expect(adapter.stopWork({ threadId })).rejects.toThrow('release failed');
      await adapter.stopWork({ threadId });
      expect(stop).toHaveBeenCalledTimes(2);
    } finally { await adapter.dispose(); }
  });
});
