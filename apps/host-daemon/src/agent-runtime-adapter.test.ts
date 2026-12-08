import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostEventEnvelope } from '@zana-ai/zcc-contracts/host-rpc';
import {
  createAgentRuntimeWithAdapters,
  createFakeAdapter,
  fakeProviderScriptPath
} from '@zana-ai/zcc-agent-runtime/test';
import {
  createAgentRuntimeAdapter,
  isAutomatedThreadStart,
  isIsolatedAutomatedStart,
  mapRuntimeThreadEvent,
  mergeSessionTooling,
  resolveRuntimeBridgeLaunch,
  threadExecutionOptions
} from './agent-runtime-adapter.js';
import type { PromptInput, ThreadEvent } from '@zana-ai/zcc-domain/thread-runtime';

function prompt(...chunks: string[]): PromptInput[] {
  return chunks.map((text) => ({ type: 'text' as const, text, mentions: [] }));
}

describe('agent runtime thread adapter', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'zcc-agent-rt-'));
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it('reports preparing, live, completed and failed work and removes stopped work from reconnect inventory', async () => {
    const threadId = randomUUID(), environmentId = randomUUID();
    let finish!: (value: { providerThreadId: string }) => void;
    let runtime!: ReturnType<typeof createAgentRuntimeWithAdapters>;
    let runtimeOptions!: Parameters<typeof createAgentRuntimeWithAdapters>[0];
    const adapter = createAgentRuntimeAdapter({ dataDir: cwd, emit: () => {}, createRuntime: options => {
      runtimeOptions = options;
      runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
      vi.spyOn(runtime, 'startThread').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
      return runtime;
    } });
    const status = () => adapter.getRuntimeSnapshot!().threads.find(thread => thread.threadId === threadId)?.status;
    const starting = adapter.startWork({ threadId, environmentId, projectId: 'fixture', providerId: 'fake', input: [], cwd });
    try {
      expect(status()).toBe('active');
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
      finish({ providerThreadId: 'provider-thread' }); await starting;
      expect(status()).toBe('idle');
      expect(runtimeOptions.additionalWorkspaceWriteRoots).toEqual([join(cwd, 'thread-storage')]);
      const live = vi.spyOn(runtime, 'getLiveThreadIds').mockReturnValue([threadId]);
      expect(status()).toBe('active');
      live.mockReturnValue([]);
      runtimeOptions.onEvent({ type: 'turn/completed', threadId, scope: { kind: 'turn', turnId: 'failed' }, providerThreadId: null, status: 'failed' });
      expect(status()).toBe('error');
      vi.spyOn(runtime, 'runTurn').mockRejectedValueOnce(new Error('provider failed'));
      await expect(adapter.submitTurn({ threadId, input: [] })).rejects.toThrow('provider failed');
      expect(status()).toBe('error');
      vi.spyOn(runtime, 'stopThread').mockResolvedValue(undefined);
      await adapter.stopWork({ threadId });
      expect(adapter.getRuntimeSnapshot!()).toEqual({ threads: [], loadedEnvironments: [environmentId] });
    } finally { adapter.dispose(); }
  });

  it.each(['start', 'resume'] as const)('reports %s preparation failure instead of resurrecting work on reconnect', async method => {
    const adapter = createAgentRuntimeAdapter({ dataDir: cwd, emit: () => {}, createRuntime: options => {
      const runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
      vi.spyOn(runtime, method === 'start' ? 'startThread' : 'resumeThread').mockRejectedValue(new Error('launch failed'));
      return runtime;
    } });
    const input = { threadId: randomUUID(), environmentId: randomUUID(), projectId: 'fixture', providerId: 'fake', input: [], providerThreadId: 'provider-thread', cwd };
    try {
      await expect(method === 'start' ? adapter.startWork(input) : adapter.resumeWork(input)).rejects.toThrow('launch failed');
      expect(adapter.getRuntimeSnapshot!().threads).toEqual([{ threadId: input.threadId, status: 'error' }]);
    } finally { adapter.dispose(); }
  });

  it.each([
    { reported: true, expected: { sessionRestorable: true } },
    { reported: false, expected: { sessionRestorable: false } },
    { reported: undefined, expected: {} }
  ])('passes through startWork sessionRestorable=$reported only when reported', async ({ reported, expected }) => {
    const adapter = createAgentRuntimeAdapter({ dataDir: cwd, emit: () => {}, createRuntime: options => {
      const runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
      vi.spyOn(runtime, 'startThread').mockResolvedValue({
        providerThreadId: 'prov-start', ...(reported === undefined ? {} : { sessionRestorable: reported })
      } as never);
      return runtime;
    } });
    try {
      const result = await adapter.startWork({ threadId: randomUUID(), environmentId: randomUUID(), projectId: 'p1', providerId: 'fake', input: [], cwd });
      expect(result).toEqual({ providerThreadId: 'prov-start', ...expected });
    } finally { adapter.dispose(); }
  });

  it.each([
    { name: 'strict and loaded', strict: true, loaded: true, expected: { nativeLoaded: true } },
    { name: 'strict but runtime does not confirm', strict: true, loaded: undefined, expected: { nativeLoaded: false } },
    { name: 'strict and not loaded', strict: true, loaded: false, expected: { nativeLoaded: false } },
    { name: 'ordinary resume ignores a reported load', strict: false, loaded: true, expected: {} }
  ])('resumeWork $name', async ({ strict, loaded, expected }) => {
    let resumeThread!: ReturnType<typeof vi.spyOn>;
    const adapter = createAgentRuntimeAdapter({ dataDir: cwd, emit: () => {}, createRuntime: options => {
      const runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
      resumeThread = vi.spyOn(runtime, 'resumeThread').mockResolvedValue({
        providerThreadId: 'prov-resume', ...(loaded === undefined ? {} : { nativeLoaded: loaded })
      } as never);
      return runtime;
    } });
    try {
      const result = await adapter.resumeWork({
        threadId: randomUUID(), environmentId: randomUUID(), projectId: 'p1', providerId: 'fake', providerThreadId: 'prov-resume', cwd,
        ...(strict ? { requireNativeLoad: true as const } : {})
      });
      expect(result).toEqual({ providerThreadId: 'prov-resume', ...expected });
      const forwarded = resumeThread.mock.calls[0]![0] as { requireNativeLoad?: true };
      if (strict) expect(forwarded.requireNativeLoad).toBe(true);
      else expect(forwarded).not.toHaveProperty('requireNativeLoad');
    } finally { adapter.dispose(); }
  });

  it('carries validated plugin MCP servers and drops malformed ones', () => {
    const server = { name: 'plugin_a_one', type: 'stdio', command: 'node', args: ['x.js'], env: { TOKEN: 's3cret' } };
    expect(mergeSessionTooling({ remoteProxy: false, mcpServers: [server, { name: 'bad', type: 'stdio' }, 5] }))
      .toEqual({ mcpServers: [server] });
    expect(mergeSessionTooling({ remoteProxy: false, mcpServers: [{ name: 'bad', type: 'stdio' }] })).toEqual({});
    const remote = mergeSessionTooling({ remoteProxy: true, mcpServers: [server] });
    expect(remote.mcpServers).toEqual([server]);
    expect(remote.disallowedTools).toBeDefined();
  });

  it('merges plugin tools with remote proxy tooling', () => {
    expect(mergeSessionTooling({
      remoteProxy: false,
      dynamicTools: [{ name: 'sf_soql', description: 'SOQL', inputSchema: {} }],
      instructions: 'Use sf_soql.'
    })).toEqual({
      dynamicTools: [{ name: 'sf_soql', description: 'SOQL', inputSchema: {} }],
      instructions: 'Use sf_soql.'
    });
    expect(mergeSessionTooling({ remoteProxy: false })).toEqual({});
    const remote = mergeSessionTooling({
      remoteProxy: true,
      dynamicTools: [{ name: 'sf_soql', description: 'SOQL', inputSchema: {} }],
      instructions: 'Use Salesforce tools.'
    });
    expect(remote.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'Read']));
    expect(remote.dynamicTools?.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['remote_exec', 'sf_soql'])
    );
    expect(remote.instructions).toMatch(/remote_read/);
    expect(remote.instructions).toMatch(/Use Salesforce tools/);
  });

  it('starts a thread through AgentRuntime without PtyManager', async () => {
    const events: HostEventEnvelope[] = [];
    const adapter = createAgentRuntimeAdapter({
      emit: (event) => events.push(event),
      dataDir: cwd,
      createRuntime: (options) =>
        createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        })
    });
    const threadId = randomUUID();
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd
    });
    expect(events.some((event) => event.threadId === threadId)).toBe(true);
    await adapter.stopWork({ threadId });
    adapter.dispose();
  });

  it.each(['start', 'resume'] as const)('releases the provider session when a stop lands while the %s is still constructing it', async method => {
    // Live suites stop a thread milliseconds after spawning it. The runtime
    // does not know the thread until construction registers it, so a stop
    // forwarded immediately fails and the session it was meant to end lives on.
    const threadId = randomUUID(), environmentId = randomUUID();
    let finish!: (value: { providerThreadId: string }) => void;
    let runtime!: ReturnType<typeof createAgentRuntimeWithAdapters>;
    let constructed = false;
    const stopped: boolean[] = [];
    const adapter = createAgentRuntimeAdapter({ dataDir: cwd, emit: () => {}, createRuntime: options => {
      runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
      vi.spyOn(runtime, method === 'start' ? 'startThread' : 'resumeThread').mockImplementation(
        () => new Promise(resolve => { finish = value => { constructed = true; resolve(value); }; })
      );
      vi.spyOn(runtime, 'stopThread').mockImplementation(async () => {
        if (!constructed) throw new Error(`No provider associated with thread "${threadId}"`);
        stopped.push(true);
        return { providerCheckpointId: null };
      });
      return runtime;
    } });
    const input = { threadId, environmentId, projectId: 'fixture', providerId: 'fake', input: [], providerThreadId: 'provider-thread', cwd };
    const constructing = method === 'start' ? adapter.startWork(input) : adapter.resumeWork(input);
    const settled = constructing.then(() => 'resolved', (error: Error) => error.message);
    try {
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
      await expect(adapter.stopWork({ threadId })).resolves.toBeUndefined();
      expect(stopped).toEqual([]);
      finish({ providerThreadId: 'provider-thread' });
      await expect(settled).resolves.toBe('thread was stopped while it was starting');
      expect(stopped).toEqual([true]);
      expect(adapter.getRuntimeSnapshot!().threads).toEqual([]);
    } finally { adapter.dispose(); }
  });

  it('releases a stopped-while-starting thread whose construction then fails', async () => {
    const threadId = randomUUID();
    let fail!: (error: Error) => void;
    const stopThread = vi.fn(async () => { throw new Error(`No provider associated with thread "${threadId}"`); });
    const adapter = createAgentRuntimeAdapter({ dataDir: cwd, emit: () => {}, createRuntime: options => {
      const runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
      vi.spyOn(runtime, 'startThread').mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
      vi.spyOn(runtime, 'stopThread').mockImplementation(stopThread);
      return runtime;
    } });
    const starting = adapter.startWork({ threadId, environmentId: randomUUID(), projectId: 'fixture', providerId: 'fake', input: [], cwd });
    const settled = starting.then(() => 'resolved', (error: Error) => error.message);
    try {
      await vi.waitFor(() => expect(fail).toBeTypeOf('function'));
      await adapter.stopWork({ threadId });
      fail(new Error('launch failed'));
      await expect(settled).resolves.toBe('launch failed');
      expect(stopThread).toHaveBeenCalledTimes(1);
      expect(adapter.getRuntimeSnapshot!().threads).toEqual([]);
    } finally { adapter.dispose(); }
  });

  it('logs a failed release of a stopped-while-starting thread and keeps it for a retry', async () => {
    const threadId = randomUUID();
    let finish!: (value: { providerThreadId: string }) => void;
    const stopThread = vi.fn()
      .mockRejectedValueOnce(new Error('provider did not answer'))
      .mockResolvedValue({ providerCheckpointId: null });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const adapter = createAgentRuntimeAdapter({ dataDir: cwd, emit: () => {}, createRuntime: options => {
      const runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
      vi.spyOn(runtime, 'startThread').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
      vi.spyOn(runtime, 'stopThread').mockImplementation(stopThread);
      return runtime;
    } });
    const starting = adapter.startWork({ threadId, environmentId: randomUUID(), projectId: 'fixture', providerId: 'fake', input: [], cwd });
    const settled = starting.then(() => 'resolved', (error: Error) => error.message);
    try {
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
      await adapter.stopWork({ threadId });
      finish({ providerThreadId: 'provider-thread' });
      await expect(settled).resolves.toBe('thread was stopped while it was starting');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`could not release stopped thread ${threadId}`), expect.any(Error));
      expect(adapter.getRuntimeSnapshot!().threads.map(thread => thread.threadId)).toEqual([threadId]);
      await adapter.stopWork({ threadId });
      expect(stopThread).toHaveBeenCalledTimes(2);
      expect(adapter.getRuntimeSnapshot!().threads).toEqual([]);
    } finally { adapter.dispose(); warn.mockRestore(); }
  });

  it('uses an empty catalog for an unattended start', async () => {
    const root = join(cwd, 'skills-generated', 'demo');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'SKILL.md'), 'demo');
    let runtime!: ReturnType<typeof createAgentRuntimeWithAdapters>;
    let capturedSkillRoots: Array<{ skills?: unknown[] }> = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: options => {
        runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
        vi.spyOn(runtime, 'startThread').mockImplementation(async input => {
          capturedSkillRoots = input.skillRoots;
          return { providerThreadId: 'provider-thread' };
        });
        return runtime;
      }
    });
    try {
      await adapter.startWork({ threadId: randomUUID(), environmentId: randomUUID(), projectId: 'p1', providerId: 'fake', input: prompt('hello'), cwd, headless: true });
      expect(capturedSkillRoots.flatMap(root => root.skills ?? [])).toEqual([]);
    } finally { adapter.dispose(); }
  });

  it('waits for every runtime to shut down before disposal completes', async () => {
    let releaseShutdown!: () => void;
    const shutdown = new Promise<void>(resolve => { releaseShutdown = resolve; });
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: options => {
        const runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
        vi.spyOn(runtime, 'shutdown').mockReturnValue(shutdown);
        return runtime;
      }
    });
    await adapter.startWork({ threadId: randomUUID(), environmentId: randomUUID(), projectId: 'p1', providerId: 'fake', input: prompt('hello'), cwd });
    const disposing = adapter.dispose();
    let settled = false;
    void disposing.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    releaseShutdown();
    await expect(disposing).resolves.toBeUndefined();
  });

  it('cancels only the expected live plan and keeps the thread usable', async () => {
    let active = 'plan-turn';
    let stopThread: ReturnType<typeof vi.spyOn>;
    let runTurn: ReturnType<typeof vi.spyOn>;
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined, dataDir: cwd,
      createRuntime: options => {
        const runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
        vi.spyOn(runtime, 'getActiveTurnId').mockImplementation(() => active || null);
        stopThread = vi.spyOn(runtime, 'stopThread').mockImplementation(async () => { active = ''; });
        runTurn = vi.spyOn(runtime, 'runTurn');
        return runtime;
      },
    });
    const threadId = randomUUID();
    await adapter.startWork({ threadId, environmentId: randomUUID(), projectId: 'p1', providerId: 'fake', input: prompt('hello'), cwd });
    expect(await adapter.cancelPlan!({ threadId: 'unknown', expectedTurnId: 'plan-turn' })).toBe(false);
    expect(await adapter.cancelPlan!({ threadId, expectedTurnId: 'stale' })).toBe(false);
    expect(stopThread!).not.toHaveBeenCalled();
    expect(await adapter.cancelPlan!({ threadId, expectedTurnId: 'plan-turn' })).toBe(true);
    expect(stopThread!).toHaveBeenCalledOnce();
    await adapter.resumeWork({ threadId, environmentId: randomUUID(), projectId: 'p1', providerId: 'fake', providerThreadId: 'prov-1', cwd });
    await adapter.submitTurn({ threadId, input: prompt('continue') });
    expect(runTurn!).toHaveBeenCalled();
    active = 'unconfirmed'; stopThread!.mockImplementation(async () => undefined);
    expect(await adapter.cancelPlan!({ threadId, expectedTurnId: 'unconfirmed' })).toBe(false);
    adapter.dispose();
  });

  it('stops a background task only for a known thread and returns the runtime verdict', async () => {
    let stopBackgroundTask: ReturnType<typeof vi.spyOn>;
    let stopped = true;
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined, dataDir: cwd,
      createRuntime: options => {
        const runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
        stopBackgroundTask = vi.spyOn(runtime, 'stopBackgroundTask').mockImplementation(async () => ({ stopped }));
        return runtime;
      },
    });
    const threadId = randomUUID();
    await adapter.startWork({ threadId, environmentId: randomUUID(), projectId: 'p1', providerId: 'fake', input: prompt('hello'), cwd });
    expect(await adapter.stopBackgroundTask!({ threadId: 'unknown', itemId: 'item-1' })).toBe(false);
    expect(stopBackgroundTask!).not.toHaveBeenCalled();
    expect(await adapter.stopBackgroundTask!({ threadId, itemId: 'item-1' })).toBe(true);
    expect(stopBackgroundTask!).toHaveBeenCalledWith({ threadId, itemId: 'item-1' });
    stopped = false;
    expect(await adapter.stopBackgroundTask!({ threadId, itemId: 'item-1' })).toBe(false);
    adapter.dispose();
  });

  it('feeds a self-expiring hold predicate into the idle sweep', async () => {
    let seen: ((threadId: string, nowMs: number) => boolean) | undefined;
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined, dataDir: cwd,
      createRuntime: options => {
        const runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
        vi.spyOn(runtime, 'reapIdleProviderSessions').mockImplementation(async (args) => { seen = args.isThreadHeld; return { reapedSessions: [] }; });
        return runtime;
      },
    });
    const threadId = randomUUID();
    await adapter.startWork({ threadId, environmentId: randomUUID(), projectId: 'p1', providerId: 'fake', input: prompt('hello'), cwd });
    const sweep = () => adapter.reapIdleProviderSessions({ idleForMs: 1, nowMs: Date.now(), providerSessionReapingEnabled: true });
    const now = Date.now();
    await sweep();
    expect(seen!(threadId, now)).toBe(false);
    await adapter.retainThread!({ threadId, retainUntilMs: now + 60_000 });
    expect(seen!(threadId, now)).toBe(true);
    expect(seen!(randomUUID(), now)).toBe(false);
    // Past its timestamp the hold lapses with no release message.
    expect(seen!(threadId, now + 60_001)).toBe(false);
    expect(seen!(threadId, now)).toBe(false);
    // An explicit clear (0) or an already-past timestamp removes a live hold.
    await adapter.retainThread!({ threadId, retainUntilMs: now + 60_000 });
    await adapter.retainThread!({ threadId, retainUntilMs: 0 });
    expect(seen!(threadId, now)).toBe(false);
    adapter.dispose();
  });

  it('forwards command mentions into AgentRuntime instead of wiping them', async () => {
    let startThread: ReturnType<typeof vi.spyOn>;
    let runTurn: ReturnType<typeof vi.spyOn>;
    let steerTurn: ReturnType<typeof vi.spyOn>;
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        startThread = vi.spyOn(runtime, 'startThread');
        runTurn = vi.spyOn(runtime, 'runTurn');
        steerTurn = vi.spyOn(runtime, 'steerTurn');
        return runtime;
      }
    });
    const threadId = randomUUID();
    const planInput: PromptInput[] = [{
      type: 'text',
      text: '/plan inspect',
      mentions: [{
        start: 0,
        end: 5,
        resource: {
          kind: 'command',
          trigger: '/',
          name: 'plan',
          source: 'command',
          origin: 'builtin',
          label: 'plan',
          argumentHint: null
        }
      }]
    }];
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: planInput,
      cwd
    });
    await adapter.submitTurn({ threadId, input: planInput });
    adapter.dispose();
    expect(startThread!.mock.calls[0]?.[0]).toMatchObject({ input: planInput });
    const followUp = [...runTurn!.mock.calls, ...steerTurn!.mock.calls]
      .map((call) => call[0])
      .find((args) => args?.input);
    expect(followUp?.input).toEqual(planInput);
  });

  it('applies Settings provider-bridge recording to process env before start', async () => {
    const { resetProviderBridgeRecordDirEnvSync } = await import('./provider-bridge-record-env.js');
    const previous = process.env.ZCC_PROVIDER_BRIDGE_RECORD_DIR;
    delete process.env.ZCC_PROVIDER_BRIDGE_RECORD_DIR;
    resetProviderBridgeRecordDirEnvSync();
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      loadConfig: () => ({
        version: 1,
        theme: 'dark',
        shell: '/bin/zsh',
        claudeBinary: 'claude',
        fontSize: 13,
        lastProjectId: null,
        providerBridgeRecordingEnabled: true
      }),
      createRuntime: (options) =>
        createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        })
    });
    const threadId = randomUUID();
    try {
      await adapter.startWork({
        threadId,
        environmentId: randomUUID(),
        projectId: 'p1',
        providerId: 'fake',
        input: prompt('hello'),
        cwd
      });
      expect(process.env.ZCC_PROVIDER_BRIDGE_RECORD_DIR).toBe(
        join(cwd, 'provider-recordings', 'raw')
      );
      await adapter.stopWork({ threadId });
    } finally {
      adapter.dispose();
      resetProviderBridgeRecordDirEnvSync();
      if (previous === undefined) delete process.env.ZCC_PROVIDER_BRIDGE_RECORD_DIR;
      else process.env.ZCC_PROVIDER_BRIDGE_RECORD_DIR = previous;
    }
  });

  it('runs a follow-up turn on the same AgentRuntime', async () => {
    const events: HostEventEnvelope[] = [];
    const adapter = createAgentRuntimeAdapter({
      emit: (event) => events.push(event),
      dataDir: cwd,
      createRuntime: (options) =>
        createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        })
    });
    const threadId = randomUUID();
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd
    });
    await adapter.submitTurn({ threadId, input: prompt('follow up') });
    await adapter.stopWork({ threadId });
    adapter.dispose();
    expect(events.some((event) => event.kind === 'turn.completed' || event.kind === 'thread.event')).toBe(true);
  });

  it('passes model and reasoningLevel through startThread and runTurn', async () => {
    let startThread: ReturnType<typeof vi.spyOn>;
    let runTurn: ReturnType<typeof vi.spyOn>;
    let steerTurn: ReturnType<typeof vi.spyOn>;
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        startThread = vi.spyOn(runtime, 'startThread');
        runTurn = vi.spyOn(runtime, 'runTurn');
        steerTurn = vi.spyOn(runtime, 'steerTurn');
        return runtime;
      }
    });
    const threadId = randomUUID();
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd,
      model: 'claude-sonnet-5',
      reasoningLevel: 'high'
    });
    await adapter.submitTurn({
      threadId,
      input: prompt('follow up'),
      model: 'claude-sonnet-5',
      reasoningLevel: 'xhigh'
    });
    adapter.dispose();
    expect(startThread!.mock.calls[0]?.[0]).toMatchObject({
      options: { model: 'claude-sonnet-5', reasoningLevel: 'high' }
    });
    const followUp = [...runTurn!.mock.calls, ...steerTurn!.mock.calls]
      .map((call) => call[0])
      .find((args) => args?.options?.reasoningLevel === 'xhigh');
    expect(followUp).toMatchObject({
      options: { model: 'claude-sonnet-5', reasoningLevel: 'xhigh' }
    });
  });

  it('sends a valid full policy on follow-up even when submit asks to escalate', async () => {
    const turned: Array<{ permissionMode?: string; permissionEscalation?: string | null }> = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        return {
          ...runtime,
          runTurn: async (input) => {
            turned.push(input.options);
            return runtime.runTurn(input);
          },
          // A follow-up racing the still-active initial turn steers instead of
          // running a fresh turn (a CI-timing window); both carry the same
          // options, so capture either path.
          steerTurn: async (input) => {
            turned.push(input.options);
            return runtime.steerTurn(input);
          }
        };
      }
    });
    const threadId = randomUUID();
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd
    });
    await adapter.submitTurn({
      threadId,
      input: prompt('follow up'),
      permissionEscalation: 'ask'
    });
    adapter.dispose();
    expect(turned[0]).toMatchObject({
      permissionMode: 'full',
      permissionEscalation: null
    });
  });

  it('keeps accept-edits deny escalation on follow-up turns', async () => {
    let runTurn: ReturnType<typeof vi.spyOn>;
    let steerTurn: ReturnType<typeof vi.spyOn>;
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        runTurn = vi.spyOn(runtime, 'runTurn');
        steerTurn = vi.spyOn(runtime, 'steerTurn');
        return runtime;
      }
    });
    const threadId = randomUUID();
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd,
      permissionMode: 'accept-edits'
    });
    await adapter.submitTurn({
      threadId,
      input: prompt('follow up'),
      permissionMode: 'accept-edits',
      permissionEscalation: 'deny'
    });
    adapter.dispose();
    const followUp = [...runTurn!.mock.calls, ...steerTurn!.mock.calls]
      .map((call) => call[0])
      .find((args) => args?.options?.permissionEscalation === 'deny');
    expect(followUp).toMatchObject({
      options: {
        permissionMode: 'accept-edits',
        permissionEscalation: 'deny'
      }
    });
  });

  it('passes a checkpoint fork through startThread', async () => {
    const forks: Array<{ sourceProviderThreadId: string; sourceProviderCheckpointId?: string }> = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        return {
          ...runtime,
          startThread: async (input) => {
            if (input.fork) forks.push(input.fork);
            return runtime.startThread(input);
          }
        };
      }
    });
    const threadId = randomUUID();
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('from checkpoint'),
      cwd,
      providerThreadId: 'prov-source',
      providerCheckpointId: 'cp-9'
    });
    adapter.dispose();
    expect(forks).toEqual([{
      sourceProviderThreadId: 'prov-source',
      sourceProviderCheckpointId: 'cp-9'
    }]);
  });

  it('forwards clientRequestId into startThread and runTurn', async () => {
    const started: (string | undefined)[] = [];
    const turned: string[] = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        return {
          ...runtime,
          startThread: async (input) => {
            started.push(input.clientRequestId);
            return runtime.startThread(input);
          },
          runTurn: async (input) => {
            turned.push(input.clientRequestId);
            return runtime.runTurn(input);
          },
          // A follow-up racing the still-active initial turn steers instead of
          // running a fresh turn (a CI-timing window); both carry the same
          // clientRequestId, so capture either path.
          steerTurn: async (input) => {
            turned.push(input.clientRequestId);
            return runtime.steerTurn(input);
          }
        };
      }
    });
    const threadId = randomUUID();
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd,
      clientRequestId: 'creq_23456789ab'
    });
    await adapter.submitTurn({
      threadId,
      input: prompt('follow up'),
      clientRequestId: 'creq_23456789ac'
    });
    adapter.dispose();
    expect(started).toEqual(['creq_23456789ab']);
    expect(turned).toEqual(['creq_23456789ac']);
  });

  it('steers an active turn instead of runTurn when mode is steer', async () => {
    const steered: string[] = [];
    const turned: string[] = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        return {
          ...runtime,
          getActiveTurnId: () => 'turn-live',
          steerTurn: async (input: { input: Array<{ type: string; text: string }> }) => {
            steered.push(input.input[0]?.text ?? '');
          },
          runTurn: async (input: { input: Array<{ type: string; text: string }> }) => {
            turned.push(input.input[0]?.text ?? '');
          }
        };
      }
    });
    const threadId = randomUUID();
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd
    });
    await adapter.submitTurn({
      threadId,
      input: prompt('nudge'),
      mode: 'steer'
    });
    await adapter.submitTurn({
      threadId,
      input: prompt('next'),
      mode: 'auto'
    });
    adapter.dispose();
    expect(steered).toEqual(['nudge', 'next']);
    expect(turned).toEqual([]);
  });

  it('starts a new Auto turn when no turn is active', async () => {
    const steered: string[] = [];
    const turned: string[] = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        return {
          ...runtime,
          getActiveTurnId: () => null,
          steerTurn: async (input: { input: Array<{ type: string; text: string }> }) => {
            steered.push(input.input[0]?.text ?? '');
          },
          runTurn: async (input: { input: Array<{ type: string; text: string }> }) => {
            turned.push(input.input[0]?.text ?? '');
          }
        };
      }
    });
    const threadId = randomUUID();
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd
    });
    await adapter.submitTurn({
      threadId,
      input: prompt('next'),
      mode: 'auto'
    });
    adapter.dispose();
    expect(steered).toEqual([]);
    expect(turned).toEqual(['next']);
  });

  it('returns from startWork before a delayed fake turn completes', async () => {
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) =>
        createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        })
    });
    const threadId = randomUUID();
    const startedAt = Date.now();
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('delay:3000 keep this turn alive'),
      cwd,
      clientRequestId: 'creq_23456789ab'
    });
    expect(Date.now() - startedAt).toBeLessThan(2000);
    adapter.dispose();
  });

  it('steers a live delayed fake turn and accepts the Auto follow-up', async () => {
    const events: HostEventEnvelope[] = [];
    const adapter = createAgentRuntimeAdapter({
      emit: (event) => events.push(event),
      dataDir: cwd,
      createRuntime: (options) =>
        createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        })
    });
    const threadId = randomUUID();
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('delay:2000 keep this turn alive'),
      cwd,
      clientRequestId: 'creq_23456789ab'
    });
    await vi.waitFor(() => {
      expect(events.some((event) => {
        const payload = event.payload as { type?: string } | undefined;
        return payload?.type === 'turn/started';
      })).toBe(true);
    });
    await adapter.submitTurn({
      threadId,
      input: prompt('Is it done ?'),
      mode: 'auto',
      clientRequestId: 'creq_23456789ac'
    });
    expect(events.some((event) => {
      const payload = event.payload as { type?: string; clientRequestId?: string } | undefined;
      return payload?.type === 'turn/input/accepted' && payload.clientRequestId === 'creq_23456789ac';
    })).toBe(true);
    adapter.dispose();
  });

  it('accepts two Auto follow-ups while a delayed fake turn is live', async () => {
    const events: HostEventEnvelope[] = [];
    const adapter = createAgentRuntimeAdapter({
      emit: (event) => events.push(event),
      dataDir: cwd,
      createRuntime: (options) =>
        createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        })
    });
    const threadId = randomUUID();
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('delay:2000 keep this turn alive'),
      cwd,
      clientRequestId: 'creq_23456789ab'
    });
    await vi.waitFor(() => {
      expect(events.some((event) => {
        const payload = event.payload as { type?: string } | undefined;
        return payload?.type === 'turn/started';
      })).toBe(true);
    });
    await Promise.all([
      adapter.submitTurn({
        threadId,
        input: prompt('Is it done ?'),
        mode: 'auto',
        clientRequestId: 'creq_23456789ac'
      }),
      adapter.submitTurn({
        threadId,
        input: prompt('Is it done yet?'),
        mode: 'auto',
        clientRequestId: 'creq_23456789ad'
      })
    ]);
    const accepted = events.flatMap((event) => {
      const payload = event.payload as { type?: string; clientRequestId?: string } | undefined;
      return payload?.type === 'turn/input/accepted' && payload.clientRequestId
        ? [payload.clientRequestId]
        : [];
    });
    expect(accepted).toEqual(expect.arrayContaining(['creq_23456789ac', 'creq_23456789ad']));
    adapter.dispose();
  });

  it('resumes a thread through AgentRuntime', async () => {
    const events: HostEventEnvelope[] = [];
    const adapter = createAgentRuntimeAdapter({
      emit: (event) => events.push(event),
      dataDir: cwd,
      createRuntime: (options) =>
        createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        })
    });
    const threadId = randomUUID();
    const started = await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd
    });
    await adapter.stopWork({ threadId });
    if (started?.providerThreadId) {
      await adapter.resumeWork({
        threadId,
        environmentId: randomUUID(),
        projectId: 'p1',
        providerId: 'fake',
        providerThreadId: started.providerThreadId,
        cwd
      });
    }
    adapter.dispose();
    expect(events.length).toBeGreaterThan(0);
  });

  it('reuses one AgentRuntime for threads in the same environment', async () => {
    const created: string[] = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        created.push(options.workspacePath);
        return createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
      }
    });
    const environmentId = randomUUID();
    const otherCwd = join(cwd, 'other');
    mkdirSync(otherCwd, { recursive: true });
    await adapter.startWork({
      threadId: randomUUID(),
      environmentId,
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('one'),
      cwd
    });
    await adapter.startWork({
      threadId: randomUUID(),
      environmentId,
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('two'),
      cwd: otherCwd
    });
    adapter.dispose();
    expect(created).toEqual([cwd]);
  });

  it('denies native fs/shell tools and attaches remote dynamic tools without ssh -t', async () => {
    const started: Array<{
      disallowedTools?: readonly string[];
      instructions?: string;
      dynamicTools?: Array<{ name: string }>;
    }> = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        return {
          ...runtime,
          startThread: async (input) => {
            started.push({
              disallowedTools: input.disallowedTools,
              instructions: input.instructions,
              dynamicTools: input.dynamicTools
            });
            return runtime.startThread(input);
          }
        };
      }
    });
    await adapter.startWork({
      threadId: randomUUID(),
      environmentId: randomUUID(),
      projectId: 'p-ssh',
      providerId: 'fake',
      input: prompt('inspect remote'),
      cwd,
      remote: { host: 'devbox', user: 'me', remotePath: '/src' },
      remoteToolProxy: true
    });
    adapter.dispose();
    expect(started[0]?.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'Read', 'Write']));
    expect(started[0]?.instructions).toMatch(/remote_read/);
    expect(started[0]?.dynamicTools?.map((tool) => tool.name)).toContain('remote_exec');
  });

  it('attaches plugin dynamicTools on start and resume', async () => {
    const started: Array<{ dynamicTools?: Array<{ name: string }>; instructions?: string }> = [];
    const resumed: Array<{ dynamicTools?: Array<{ name: string }>; instructions?: string }> = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        return {
          ...runtime,
          startThread: async (input) => {
            started.push({ dynamicTools: input.dynamicTools, instructions: input.instructions });
            return runtime.startThread(input);
          },
          resumeThread: async (input) => {
            resumed.push({ dynamicTools: input.dynamicTools, instructions: input.instructions });
            return runtime.resumeThread(input);
          }
        };
      }
    });
    const threadId = randomUUID();
    const environmentId = randomUUID();
    const pluginTool = {
      name: 'sf_soql',
      description: 'Run SOQL',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } } }
    };
    await adapter.startWork({
      threadId,
      environmentId,
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd,
      dynamicTools: [pluginTool],
      instructions: 'Use sf_soql.'
    });
    await adapter.resumeWork({
      threadId,
      environmentId,
      projectId: 'p1',
      providerId: 'fake',
      providerThreadId: 'prov-1',
      cwd,
      dynamicTools: [pluginTool],
      instructions: 'Use sf_soql.'
    });
    adapter.dispose();
    expect(started[0]).toEqual({
      dynamicTools: [pluginTool],
      instructions: 'Use sf_soql.'
    });
    expect(resumed[0]).toEqual({
      dynamicTools: [pluginTool],
      instructions: 'Use sf_soql.'
    });
  });

  it('merges plugin tools after remote proxy tools', async () => {
    const started: Array<{ dynamicTools?: Array<{ name: string }>; instructions?: string }> = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        return {
          ...runtime,
          startThread: async (input) => {
            started.push({ dynamicTools: input.dynamicTools, instructions: input.instructions });
            return runtime.startThread(input);
          }
        };
      }
    });
    await adapter.startWork({
      threadId: randomUUID(),
      environmentId: randomUUID(),
      projectId: 'p-ssh',
      providerId: 'fake',
      input: prompt('inspect remote'),
      cwd,
      remote: { host: 'devbox', user: 'me', remotePath: '/src' },
      remoteToolProxy: true,
      dynamicTools: [{ name: 'sf_soql', description: 'SOQL', inputSchema: {} }],
      instructions: 'Use Salesforce tools.'
    });
    adapter.dispose();
    expect(started[0]?.dynamicTools?.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['remote_exec', 'sf_soql'])
    );
    expect(started[0]?.instructions).toMatch(/remote_read/);
    expect(started[0]?.instructions).toMatch(/Use Salesforce tools/);
  });

  it('dispatches non-remote tool calls through onPluginToolCall', async () => {
    let onToolCall: ((request: {
      threadId: string;
      tool: string;
      arguments?: unknown;
      providerThreadId: string;
      turnId: string;
      callId: string;
      requestId: string;
    }) => Promise<{ success: boolean; contentItems: Array<{ type: 'inputText'; text: string }> }>) | undefined;
    const pluginCalls: string[] = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      onPluginToolCall: async (request) => {
        pluginCalls.push(request.tool);
        return {
          success: true,
          contentItems: [{ type: 'inputText', text: `ran ${request.tool}` }]
        };
      },
      createRuntime: (options) => {
        onToolCall = options.onToolCall as typeof onToolCall;
        return createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
      }
    });
    const threadId = randomUUID();
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd
    });
    await expect(onToolCall!({
      requestId: '1',
      threadId,
      providerThreadId: 'prov-1',
      turnId: 'turn-1',
      callId: 'call-1',
      tool: 'sf_soql',
      arguments: { query: 'SELECT Id FROM Account' }
    })).resolves.toEqual({
      success: true,
      contentItems: [{ type: 'inputText', text: 'ran sf_soql' }]
    });
    expect(pluginCalls).toEqual(['sf_soql']);
    adapter.dispose();
  });

  it('maps onPluginToolCall throws to an unsuccessful tool result', async () => {
    let onToolCall: ((request: {
      threadId: string;
      tool: string;
      arguments?: unknown;
      providerThreadId: string;
      turnId: string;
      callId: string;
      requestId: string;
    }) => Promise<{ success: boolean; contentItems: Array<{ type: 'inputText'; text: string }> }>) | undefined;
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      onPluginToolCall: async () => {
        throw new Error('host offline');
      },
      createRuntime: (options) => {
        onToolCall = options.onToolCall as typeof onToolCall;
        return createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
      }
    });
    const threadId = randomUUID();
    await adapter.startWork({
      threadId,
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd
    });
    await expect(onToolCall!({
      requestId: '1',
      threadId,
      providerThreadId: 'prov-1',
      turnId: 'turn-1',
      callId: 'call-1',
      tool: 'sf_apex'
    })).resolves.toMatchObject({
      success: false,
      contentItems: [{ type: 'inputText', text: expect.stringContaining('host offline') }]
    });
    adapter.dispose();
  });

  it('does not deny native tools when remoteToolProxy is off', async () => {
    const started: Array<{ disallowedTools?: readonly string[] }> = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        return {
          ...runtime,
          startThread: async (input) => {
            started.push({ disallowedTools: input.disallowedTools });
            return runtime.startThread(input);
          }
        };
      }
    });
    await adapter.startWork({
      threadId: randomUUID(),
      environmentId: randomUUID(),
      projectId: 'p-ssh',
      providerId: 'fake',
      input: prompt('hello'),
      cwd,
      remote: { host: 'devbox' }
    });
    adapter.dispose();
    expect(started[0]?.disallowedTools).toBeUndefined();
  });

  it('passes a packed bridge bundle dir into AgentRuntime', async () => {
    const seen: Array<{ bridgeBundleDir?: string }> = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      bridgeBundleDir: '/tmp/zcc-packed-bridges',
      createRuntime: (options) => {
        seen.push({ bridgeBundleDir: options.bridgeBundleDir });
        return createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
      }
    });
    await adapter.startWork({
      threadId: randomUUID(),
      environmentId: randomUUID(),
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd
    });
    expect(seen).toEqual([{ bridgeBundleDir: '/tmp/zcc-packed-bridges' }]);
    adapter.dispose();
  });

  it('uses the current host native binary for ACP health, models, start and resume', async () => {
    let binary = '/host/bin/opencode';
    const captured: Record<string, unknown>[] = [];
    const bridgeLaunch = {
      pluginId: 'provider-fixture', source: { kind: 'daemon-bundled' as const, id: 'fake' },
      capabilities: { supportsServiceTier: false, permissionModes: ['full'], supportsThreadArchive: false, supportsThreadRename: false, fork: 'tip' }
    };
    const adapter = createAgentRuntimeAdapter({
      dataDir: cwd, emit: () => {},
      loadConfig: () => ({ version: 1, theme: 'dark', shell: '/bin/zsh', claudeBinary: 'claude', fontSize: 13, lastProjectId: null,
        harnesses: { byId: { opencode: { binary } } } }),
      createRuntime: options => {
        const runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
        vi.spyOn(runtime, 'providerHealth').mockImplementation(async input => { captured.push(input); return { supported: false }; });
        vi.spyOn(runtime, 'listModels').mockImplementation(async input => { captured.push(input); return { models: [], selectedOnlyModels: [], ...(input.lazy ? { detail: 'basic' as const } : {}) }; });
        vi.spyOn(runtime, 'startThread').mockImplementation(async input => { captured.push(input); return { providerThreadId: 'provider-thread' }; });
        vi.spyOn(runtime, 'resumeThread').mockImplementation(async input => { captured.push(input); return { providerThreadId: 'provider-resumed' }; });
        return runtime;
      }
    });
    try {
      await adapter.providerHealth({ providerId: 'acp-opencode', bridgeLaunch, cwd });
      await adapter.listModels({ providerId: 'acp-opencode', bridgeLaunch, cwd });
      expect(captured.at(-1)).not.toHaveProperty('lazy');
      const lazyListed = await adapter.listModels({ providerId: 'acp-opencode', bridgeLaunch, cwd, lazy: true });
      expect(captured.pop()).toMatchObject({ lazy: true });
      expect(lazyListed.detail).toBe('basic');
      await adapter.startWork({ providerId: 'acp-opencode', bridgeLaunch, cwd, threadId: 'thread-one', environmentId: 'env-one', projectId: 'project', input: [] });
      await adapter.resumeWork({ providerId: 'acp-opencode', bridgeLaunch, cwd, threadId: 'thread-two', environmentId: 'env-one', projectId: 'project', providerThreadId: 'provider-thread' });
      expect(captured).toHaveLength(4);
      for (const input of captured) expect(input.acpLaunchSpec).toMatchObject({ command: binary, args: ['acp'] });
      binary = '/host/updated/opencode';
      await adapter.providerHealth({ providerId: 'acp-opencode', bridgeLaunch, cwd });
      expect(captured.at(-1)?.acpLaunchSpec).toMatchObject({ command: binary });
      expect(captured[0]?.acpLaunchSpec).toMatchObject({ command: '/host/bin/opencode' });
      const declaration = { displayName: 'Explicit', command: '/declaration/bin/custom', args: ['serve'], env: { MODE: 'custom' } };
      await adapter.providerHealth({ providerId: 'acp-opencode', bridgeLaunch: { ...bridgeLaunch, providerOptions: { acpLaunchSpec: declaration } }, cwd });
      expect(captured.at(-1)?.acpLaunchSpec).toEqual(declaration);
      const explicit = { ...declaration, command: '/command/bin/custom' };
      await adapter.startWork({ providerId: 'acp-opencode', bridgeLaunch: { ...bridgeLaunch, providerOptions: { acpLaunchSpec: declaration } },
        providerOptions: { acpLaunchSpec: explicit }, cwd, threadId: 'thread-three', environmentId: 'env-one', projectId: 'project', input: [] });
      expect(captured.at(-1)?.acpLaunchSpec).toEqual(explicit);
    } finally { adapter.dispose(); }
  });

  it('fills a declared executable variable from the configured binary at each launch', async () => {
    let config: Record<string, unknown> = { version: 1, theme: 'dark', shell: '/bin/zsh', claudeBinary: '/opt/claude/bin/claude', fontSize: 13, lastProjectId: null };
    const captured: Record<string, unknown>[] = [];
    const bridgeLaunch = {
      pluginId: 'provider-fixture', source: { kind: 'daemon-bundled' as const, id: 'fake' },
      envPassthrough: ['ZCC_CLAUDE_CODE_EXECUTABLE'],
      capabilities: { supportsServiceTier: false, permissionModes: ['full'], supportsThreadArchive: false, supportsThreadRename: false, fork: 'tip' }
    };
    const adapter = createAgentRuntimeAdapter({
      dataDir: cwd, emit: () => {},
      loadConfig: () => config as never,
      createRuntime: options => {
        const runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
        vi.spyOn(runtime, 'providerHealth').mockImplementation(async input => { captured.push(input.bridgeLaunch as never); return { supported: false }; });
        return runtime;
      }
    });
    try {
      await adapter.providerHealth({ providerId: 'claude-like', bridgeLaunch, cwd });
      expect(captured.at(-1)).toMatchObject({ envPassthroughDefaults: { ZCC_CLAUDE_CODE_EXECUTABLE: '/opt/claude/bin/claude' } });
      config = { ...config, harnesses: { byId: { claude: { binary: '/canonical/claude' } } } };
      await adapter.providerHealth({ providerId: 'claude-like', bridgeLaunch, cwd });
      expect(captured.at(-1)).toMatchObject({ envPassthroughDefaults: { ZCC_CLAUDE_CODE_EXECUTABLE: '/canonical/claude' } });
      config = { ...config, harnesses: undefined, claudeBinary: 'claude' };
      await adapter.providerHealth({ providerId: 'claude-like', bridgeLaunch, cwd });
      expect(captured.at(-1)).not.toHaveProperty('envPassthroughDefaults');
    } finally { adapter.dispose(); }
  });

  it('forwards automated session admission through starts, forks, and resumes', async () => {
    const captured: Record<string, unknown>[] = [];
    const adapter = createAgentRuntimeAdapter({
      dataDir: cwd,
      emit: () => {},
      createRuntime: options => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        vi.spyOn(runtime, 'startThread').mockImplementation(async input => {
          captured.push(input);
          return { providerThreadId: 'provider-thread' };
        });
        vi.spyOn(runtime, 'resumeThread').mockImplementation(async input => {
          captured.push(input);
          return { providerThreadId: 'provider-resumed' };
        });
        return runtime;
      }
    });
    try {
      const shared = {
        providerId: 'fake',
        cwd,
        environmentId: 'env-one',
        projectId: 'project'
      };
      await adapter.startWork({ ...shared, threadId: 'thread-start', input: [], headless: true });
      await adapter.startWork({ ...shared, threadId: 'thread-fork', input: [], scheduled: true, providerThreadId: 'source-thread' });
      await adapter.resumeWork({ ...shared, threadId: 'thread-resume', providerThreadId: 'provider-thread', sessionKind: 'automated' });

      expect(captured).toHaveLength(3);
      for (const input of captured) expect(input.sessionKind).toBe('automated');
    } finally {
      adapter.dispose();
    }
  });

  it('omits sessionKind for an automated start that opted out via useUserConfig', async () => {
    const captured: Record<string, unknown>[] = [];
    const adapter = createAgentRuntimeAdapter({
      dataDir: cwd,
      emit: () => {},
      createRuntime: options => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        vi.spyOn(runtime, 'startThread').mockImplementation(async input => {
          captured.push(input);
          return { providerThreadId: 'provider-thread' };
        });
        return runtime;
      }
    });
    try {
      const shared = { providerId: 'fake', cwd, environmentId: 'env-one', projectId: 'project', input: [] };
      await adapter.startWork({ ...shared, threadId: 'thread-optout', scheduled: true, headless: true, useUserConfig: true });
      await adapter.startWork({ ...shared, threadId: 'thread-default', scheduled: true, headless: true });
      expect(captured).toHaveLength(2);
      expect(captured[0]).not.toHaveProperty('sessionKind');
      expect(captured[1]!.sessionKind).toBe('automated');
    } finally {
      adapter.dispose();
    }
  });

  it('lists fake provider models through AgentRuntime', async () => {
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) =>
        createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        })
    });
    const listed = await adapter.listModels({
      providerId: 'fake',
      bridgeLaunch: {
        pluginId: 'provider-fake',
        source: { kind: 'daemon-bundled', id: 'fake' },
        capabilities: {
          supportsServiceTier: false,
          permissionModes: ['full'],
          supportsThreadArchive: false,
          supportsThreadRename: false,
          fork: 'checkpoint'
        }
      }
    });
    expect(listed.models.length).toBeGreaterThan(0);
    expect(listed.models[0]?.model).toBeTruthy();
    adapter.dispose();
  });

  it.each([
    { healthFails: false, cleanupFails: false },
    { healthFails: true, cleanupFails: false },
    { healthFails: false, cleanupFails: true },
    { healthFails: true, cleanupFails: true }
  ])('releases one-shot health runtimes without hiding the outcome: %j', async ({ healthFails, cleanupFails }) => {
    const shutdowns: ReturnType<typeof vi.fn>[] = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: options => {
        const runtime = createAgentRuntimeWithAdapters({ ...options, adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath }) });
        vi.spyOn(runtime, 'providerHealth').mockImplementation(async () => {
          if (healthFails) throw new Error('actionable health failure');
          return { supported: false };
        });
        const shutdown = vi.spyOn(runtime, 'shutdown').mockImplementation(async () => {
          if (cleanupFails) throw new Error('cleanup failed');
        });
        shutdowns.push(shutdown);
        return runtime;
      }
    });
    const input = {
      providerId: 'fake', cwd,
      bridgeLaunch: {
        pluginId: 'provider-fake', source: { kind: 'daemon-bundled' as const, id: 'fake' },
        capabilities: { supportsServiceTier: false, permissionModes: ['full'], supportsThreadArchive: false, supportsThreadRename: false, fork: 'checkpoint' }
      }
    };
    try {
      for (let check = 0; check < 2; check += 1) {
        if (healthFails) await expect(adapter.providerHealth(input)).rejects.toThrow('actionable health failure');
        else await expect(adapter.providerHealth(input)).resolves.toEqual({ supported: false });
      }
      expect(shutdowns).toHaveLength(2);
      for (const shutdown of shutdowns) expect(shutdown).toHaveBeenCalledTimes(1);
      expect(adapter.listLoadedEnvironments()).toEqual([]);
    } finally { adapter.dispose(); }
    // Completed health checks are no longer retained in the dispose tracker.
    for (const shutdown of shutdowns) expect(shutdown).toHaveBeenCalledTimes(1);
  });

  it('reports unsupported health for the fake provider through AgentRuntime', async () => {
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) =>
        createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        })
    });
    const health = await adapter.providerHealth({
      providerId: 'fake',
      bridgeLaunch: {
        pluginId: 'provider-fake',
        source: { kind: 'daemon-bundled', id: 'fake' },
        capabilities: {
          supportsServiceTier: false,
          permissionModes: ['full'],
          supportsThreadArchive: false,
          supportsThreadRename: false,
          fork: 'checkpoint'
        }
      }
    });
    expect(health).toEqual({ supported: false });
    expect(adapter.getRuntimeSnapshot!()).toEqual({ threads: [], loadedEnvironments: [] });
    expect(adapter.listLoadedEnvironments()).toEqual([]);
    adapter.dispose();
  });

  it('resolves an artifact launch to the cached host.js path, not a laptop source path', async () => {
    const bytes = new Uint8Array(Buffer.from('export default "cached";\n'));
    const digest = (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex');
    const fetchPluginHostArtifact = vi.fn(async () => bytes);
    const launch = {
      pluginId: 'provider-acp',
      source: { kind: 'artifact' as const, digest, byteLength: bytes.byteLength },
      envPassthrough: ['ZCC_TEST_PROVIDER_COMMAND'],
      capabilities: {
        supportsServiceTier: true,
        permissionModes: ['full'],
        supportsThreadArchive: false,
        supportsThreadRename: false,
        fork: 'tip'
      }
    };
    const first = await resolveRuntimeBridgeLaunch({
      launch,
      daemonDataDir: cwd,
      fetchPluginHostArtifact
    });
    expect(first.source.kind).toBe('artifact');
    expect(first.envPassthrough).toEqual(['ZCC_TEST_PROVIDER_COMMAND']);
    if (first.source.kind === 'artifact') {
      expect(first.source.artifactPath).toBe(
        join(cwd, 'plugin-host-artifacts', 'provider-acp', digest, 'host.mjs')
      );
      expect(first.source.artifactPath).not.toMatch(/bridge\.ts$/u);
    }
    expect(fetchPluginHostArtifact).toHaveBeenCalledTimes(1);
    await resolveRuntimeBridgeLaunch({
      launch,
      daemonDataDir: cwd,
      fetchPluginHostArtifact
    });
    expect(fetchPluginHostArtifact).toHaveBeenCalledTimes(1);
  });

  it('refuses an artifact launch when fetch is not configured', async () => {
    await expect(
      resolveRuntimeBridgeLaunch({
        launch: {
          pluginId: 'provider-acp',
          source: {
            kind: 'artifact',
            digest: 'ab'.repeat(32),
            byteLength: 12
          },
          capabilities: {
            supportsServiceTier: true,
            permissionModes: ['full'],
            supportsThreadArchive: false,
            supportsThreadRename: false,
            fork: 'tip'
          }
        },
        daemonDataDir: cwd
      })
    ).rejects.toThrow(/fetch is not configured/u);
  });

  it('renames, archives, and prepares a rewind through AgentRuntime', async () => {
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) =>
        createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        })
    });
    const environmentId = randomUUID();
    const threadId = randomUUID();
    const started = await adapter.startWork({
      threadId,
      environmentId,
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd
    });
    await adapter.renameWork({ threadId, title: 'Renamed' });
    await adapter.clearGoal({ threadId });
    const providerThreadId = started?.providerThreadId ?? 'pt-1';
    const prepared = await adapter.prepareRewind({
      threadId,
      environmentId,
      leaseId: 'lease-1',
      projectId: 'p1',
      providerId: 'fake',
      sourceProviderThreadId: providerThreadId,
      retainThroughProviderCheckpoint: 'cp-1',
      cwd
    });
    expect(prepared.providerThreadId).toBeTruthy();
    await adapter.discardRewind({ leaseId: 'lease-1', environmentId });
    await adapter.stopWork({ threadId });
    adapter.dispose();
  });

  it('forwards archive and unarchive to AgentRuntime', async () => {
    const archived: string[] = [];
    const unarchived: string[] = [];
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        const runtime = createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
        return {
          ...runtime,
          archiveThread: async (input) => {
            archived.push(input.providerThreadId);
          },
          unarchiveThread: async (input) => {
            unarchived.push(input.providerThreadId);
          }
        };
      }
    });
    const environmentId = randomUUID();
    await adapter.archiveWork({
      threadId: randomUUID(),
      environmentId,
      providerId: 'fake',
      providerThreadId: 'pt-1',
      cwd
    });
    await adapter.unarchiveWork({
      threadId: randomUUID(),
      environmentId,
      providerId: 'fake',
      providerThreadId: 'pt-1',
      cwd
    });
    expect(archived).toEqual(['pt-1']);
    expect(unarchived).toEqual(['pt-1']);
    adapter.dispose();
  });

  it('replaces an idle environment runtime when the skill catalog changes', async () => {
    let created = 0;
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        created += 1;
        return createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
      }
    });
    const environmentId = randomUUID();
    const threadId = randomUUID();
    await adapter.startWork({
      threadId,
      environmentId,
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd
    });
    await adapter.stopWork({ threadId });
    expect(created).toBe(1);
    mkdirSync(join(cwd, 'skills-generated', 'hello'), { recursive: true });
    writeFileSync(
      join(cwd, 'skills-generated', 'hello', 'SKILL.md'),
      '---\ndescription: Hi\n---\n'
    );
    await adapter.refreshSkillCatalog();
    expect(adapter.listLoadedEnvironments()).toEqual([]);
    await adapter.startWork({
      threadId: randomUUID(),
      environmentId,
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd
    });
    expect(created).toBe(2);
    adapter.dispose();
  });

  it('keeps a busy environment runtime when the skill catalog changes', async () => {
    let created = 0;
    const adapter = createAgentRuntimeAdapter({
      emit: () => undefined,
      dataDir: cwd,
      createRuntime: (options) => {
        created += 1;
        return createAgentRuntimeWithAdapters({
          ...options,
          adapterFactory: () => createFakeAdapter({ scriptPath: fakeProviderScriptPath })
        });
      }
    });
    const environmentId = randomUUID();
    await adapter.startWork({
      threadId: randomUUID(),
      environmentId,
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('hello'),
      cwd
    });
    mkdirSync(join(cwd, 'skills-generated', 'hello'), { recursive: true });
    writeFileSync(
      join(cwd, 'skills-generated', 'hello', 'SKILL.md'),
      '---\ndescription: Hi\n---\n'
    );
    await adapter.refreshSkillCatalog();
    expect(adapter.listLoadedEnvironments()).toEqual([environmentId]);
    await adapter.startWork({
      threadId: randomUUID(),
      environmentId,
      projectId: 'p1',
      providerId: 'fake',
      input: prompt('second'),
      cwd
    });
    expect(created).toBe(1);
    adapter.dispose();
  });
});

describe('threadExecutionOptions', () => {
  it('preserves the selected service tier', () => {
    expect(threadExecutionOptions({ serviceTier: 'fast' }).serviceTier).toBe('fast');
    expect(threadExecutionOptions({ serviceTier: 'default' }).serviceTier).toBe('default');
  });
  it('builds a valid permission policy for accept-edits and auto', () => {
    expect(threadExecutionOptions({ permissionMode: 'accept-edits' })).toMatchObject({
      permissionMode: 'accept-edits',
      permissionScope: 'workspace',
      approvalReviewer: 'user',
      permissionEscalation: 'ask'
    });
    expect(threadExecutionOptions({ permissionMode: 'auto' })).toMatchObject({
      permissionMode: 'auto',
      permissionScope: 'workspace',
      approvalReviewer: 'automatic',
      permissionEscalation: 'ask'
    });
    expect(threadExecutionOptions({})).toMatchObject({
      permissionMode: 'full',
      permissionScope: 'full',
      approvalReviewer: null,
      permissionEscalation: null
    });
  });

  it('does not overlay ask/deny onto a full permission policy', () => {
    expect(threadExecutionOptions({ permissionEscalation: 'ask' })).toMatchObject({
      permissionMode: 'full',
      permissionEscalation: null
    });
    expect(threadExecutionOptions({
      permissionMode: 'full',
      permissionEscalation: 'deny'
    })).toMatchObject({
      permissionMode: 'full',
      approvalReviewer: null,
      permissionEscalation: null
    });
  });

  it('applies ask/deny escalation only for accept-edits and auto', () => {
    expect(threadExecutionOptions({
      permissionMode: 'accept-edits',
      permissionEscalation: 'deny'
    })).toMatchObject({
      permissionMode: 'accept-edits',
      permissionEscalation: 'deny'
    });
    expect(threadExecutionOptions({
      permissionMode: 'auto',
      permissionEscalation: 'deny'
    })).toMatchObject({
      permissionMode: 'auto',
      permissionEscalation: 'deny'
    });
  });

  it('passes model and reasoningLevel into runtime options', () => {
    expect(threadExecutionOptions({
      model: 'claude-sonnet-5',
      reasoningLevel: 'high'
    })).toMatchObject({
      model: 'claude-sonnet-5',
      reasoningLevel: 'high'
    });
  });
});

describe('mapRuntimeThreadEvent', () => {
  const threadId = '11111111-1111-4111-8111-111111111111';
  const scope = { kind: 'turn' as const, turnId: 'turn-1' };

  it('keeps retrying provider errors in-flight instead of failing the turn', () => {
    const event = {
      type: 'provider/error',
      threadId,
      providerThreadId: '',
      scope,
      message: 'Provider error',
      detail: 'Claude Code API retry 5/10 after 9168ms: HTTP 401 authentication_failed',
      willRetry: true,
      errorInfo: {
        category: 'unauthorized',
        providerCode: 'authentication_failed',
        httpStatusCode: 401
      }
    } as ThreadEvent;
    expect(mapRuntimeThreadEvent(event)).toEqual({
      threadId,
      kind: 'thread.event',
      payload: event
    });
  });

  it('keeps reconnecting system errors in-flight', () => {
    const event = {
      type: 'system/error',
      threadId,
      providerThreadId: '',
      scope,
      message: 'stream disconnected',
      reconnectAttempt: 3,
      reconnectTotal: 5
    } as ThreadEvent;
    expect(mapRuntimeThreadEvent(event).kind).toBe('thread.event');
  });

  it('maps a terminal provider error as turn.failed', () => {
    const event = {
      type: 'provider/error',
      threadId,
      providerThreadId: '',
      scope,
      message: 'Provider error',
      willRetry: false,
      errorInfo: {
        category: 'unauthorized',
        providerCode: 'authentication_failed',
        httpStatusCode: 401
      }
    } as ThreadEvent;
    expect(mapRuntimeThreadEvent(event).kind).toBe('turn.failed');
  });

  it('maps turn completion as turn.completed', () => {
    const event = {
      type: 'turn/completed',
      threadId,
      providerThreadId: '',
      scope,
      status: 'completed'
    } as ThreadEvent;
    expect(mapRuntimeThreadEvent(event).kind).toBe('turn.completed');
  });
});

describe('isIsolatedAutomatedStart', () => {
  it('is isolated for automated starts by default', () => {
    expect(isIsolatedAutomatedStart({ scheduled: true })).toBe(true);
    expect(isIsolatedAutomatedStart({ headless: true, useUserConfig: false })).toBe(true);
  });

  it('opt-out drops isolation; interactive stays non-automated', () => {
    expect(isIsolatedAutomatedStart({ scheduled: true, useUserConfig: true })).toBe(false);
    expect(isIsolatedAutomatedStart({ useUserConfig: true })).toBe(false);
    expect(isIsolatedAutomatedStart({})).toBe(false);
  });
});

describe('isAutomatedThreadStart', () => {
  it('is true for headless, scheduled, or autonomous starts', () => {
    expect(isAutomatedThreadStart({ headless: true })).toBe(true);
    expect(isAutomatedThreadStart({ scheduled: true })).toBe(true);
    expect(isAutomatedThreadStart({ autonomous: true })).toBe(true);
  });

  it('is false for interactive starts', () => {
    expect(isAutomatedThreadStart({})).toBe(false);
    expect(isAutomatedThreadStart({ headless: false, scheduled: false, autonomous: false })).toBe(false);
  });
});
