import { ClaudeCliProvider } from '@zana-ai/zcc-llm';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConversationThread, openDatabase, upsertHost } from '@zana-ai/zcc-db';
import { createCommandRuntime, dispatchHostCommand } from '../../../host-daemon/src/command-dispatch.js';
import { HostRpcCommandSchema } from '@zana-ai/zcc-contracts/host-rpc';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PLUGIN_INTERACTION_MAX_TIMEOUT_MS } from '@zana-ai/zcc-domain/thread-runtime';
import { createPluginApprovalVerifier, signPluginApproval, type PluginToolApprovalScope } from '../http/plugin-approval-proof.js';
import { describe, expect, it, vi } from 'vitest';
import {
  createPluginApi,
  importServerFactory,
  jitiRequireIds,
  loadCreateJiti,
  resolveCreateJiti,
  validatePluginRequestInput
} from './plugin-api.js';

it('binds one SSH connection provider to its plugin generation and aborts it on disposal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-ssh-provider-'));
  const handle = createPluginApi('sample', dir);
  const provider = { owns: async () => true, prepare: async () => ({ status: 'ready' as const }) };
  try {
    expect(() => handle.api.sshConnections.register({} as never)).toThrow('Invalid');
    handle.api.sshConnections.register(provider);
    await expect(handle.sshConnection.provider!.prepare({ host: 'managed' }, handle.sshConnection.lifetime)).resolves.toEqual({ status: 'ready' });
    expect(() => handle.api.sshConnections.register(provider)).toThrow('already registered');
    await handle.dispose(); expect(handle.sshConnection.lifetime.aborted).toBe(true);
    expect(() => handle.api.sshConnections.register(provider)).toThrow('stale');
  } finally { await handle.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

it('reports declaration metadata without touching saved values', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-settings-metadata-'));
  const handle = createPluginApi('sample', dir);
  try {
    expect(handle.hasSettings).toBe(false);
    handle.api.settings.define({ token: { type: 'string', label: 'Token', secret: true } });
    expect(handle.hasSettings).toBe(true);
    handle.api.settings.define({}); expect(handle.hasSettings).toBe(false);
  } finally { await handle.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

it('lets an earlier settings handle read its stored value after the plugin redefines to nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-settings-legacy-'));
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ legacy: true }));
  const handle = createPluginApi('sample', dir);
  try {
    const legacy = handle.api.settings.define({ legacy: { type: 'boolean', label: 'Legacy', default: false } });
    handle.api.settings.define({});
    expect(handle.hasSettings).toBe(false);
    await expect(legacy.get()).resolves.toEqual({ legacy: true });
  } finally { await handle.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

it('serializes concurrent field saves and recovers after a failed atomic write', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-settings-writes-'));
  const handle = createPluginApi('sample', dir);
  handle.api.settings.define({ name: { type: 'string', label: 'Name' }, budget: { type: 'number', label: 'Budget' } });
  try {
    await Promise.all([handle.setSettings({ budget: 7 }), handle.setSettings({ name: 'Saved' })]);
    expect(handle.getSettings().values).toEqual({ budget: 7, name: 'Saved' });
    const path = join(dir, 'settings.json');
    rmSync(path); mkdirSync(path);
    await expect(handle.setSettings({ budget: 8 })).rejects.toThrow();
    rmSync(path, { recursive: true });
    await handle.setSettings({ budget: 9 });
    expect(handle.getSettings().values.budget).toBe(9);
  } finally { await handle.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

it('cancels queued settings writes when their plugin is disposed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-settings-stop-'));
  const handle = createPluginApi('sample', dir);
  handle.api.settings.define({ name: { type: 'string', label: 'Name' } });
  try {
    const write = handle.setSettings({ name: 'Late' });
    const disposed = handle.dispose();
    await expect(write).rejects.toThrow('stale');
    await disposed;
    expect(handle.getSettings().values.name).toBeUndefined();
  } finally { await handle.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

it('strict disposal awaits host teardown, isolates plugin cleanup errors, and rejects stale settings writes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-quiesce-'));
  const handle = createPluginApi('sample', dir); const order: string[] = [];
  try {
    handle.api.onDispose(() => { order.push('plugin'); throw Error('plugin cleanup'); });
    handle.onQuiesce(async () => { await Promise.resolve(); order.push('host'); });
    await handle.api.storage.kv.set('saved', 'value'); await handle.dispose({ strict: true });
    expect(order).toEqual(['plugin', 'host']); await handle.dispose({ strict: true }); expect(order).toHaveLength(2);
    await expect(handle.setSettings({ stale: 'write' })).rejects.toThrow('stale');
  } finally { await handle.dispose(); rmSync(dir, { recursive: true, force: true }); }
  const failed = createPluginApi('failed', dir); failed.onQuiesce(() => { throw Error('writer failed'); });
  await failed.dispose(); await expect(failed.dispose({ strict: true })).rejects.toThrow('could not be quiesced');
  rmSync(dir, { recursive: true, force: true });
});

describe('plugin requestInput validation', () => {
  it('defaults requireHuman to false and validates opt-in without coercion', () => {
    const base = { threadId: 't', rendererId: 'form', title: 'Confirm', payload: null };
    expect(validatePluginRequestInput(base).requireHuman).toBe(false);
    expect(validatePluginRequestInput({ ...base, requireHuman: true }).requireHuman).toBe(true);
    expect(validatePluginRequestInput({ ...base, requireHuman: 'native-sheet' }).requireHuman).toBe('native-sheet');
    expect(() => validatePluginRequestInput({ ...base, requireHuman: 'true' } as never)).toThrow('requireHuman must be boolean');
  });
  it('accepts a well-formed request and trims the title', () => {
    expect(validatePluginRequestInput({
      threadId: 'thr-1',
      rendererId: 'confirm_form',
      title: '  Confirm  ',
      payload: { ok: true }
    })).toMatchObject({
      threadId: 'thr-1',
      rendererId: 'confirm_form',
      title: 'Confirm',
      payload: { ok: true },
      timeoutMs: 10 * 60 * 1000
    });
  });

  it('rejects missing threadId, bad rendererId, empty title, and oversized payloads', () => {
    expect(() => validatePluginRequestInput({
      threadId: '',
      rendererId: 'form',
      title: 'Hi',
      payload: {}
    } as never)).toThrow(/threadId/);
    expect(() => validatePluginRequestInput({
      threadId: 'thr-1',
      rendererId: 'bad id',
      title: 'Hi',
      payload: {}
    })).toThrow(/rendererId/);
    expect(() => validatePluginRequestInput({
      threadId: 'thr-1',
      rendererId: 'form',
      title: '',
      payload: {}
    })).toThrow(/title/);
    expect(() => validatePluginRequestInput({
      threadId: 'thr-1',
      rendererId: 'form',
      title: 'Hi',
      payload: 'x'.repeat(65 * 1024)
    })).toThrow(/64 KiB/);
    expect(() => validatePluginRequestInput({
      threadId: 'thr-1',
      rendererId: 'form',
      title: 'Hi',
      payload: {},
      timeoutMs: 0
    })).toThrow(/timeoutMs/);
    expect(() => validatePluginRequestInput({
      threadId: 'thr-1',
      rendererId: 'form',
      title: 'x'.repeat(161),
      payload: {}
    })).toThrow(/title/);
  });

  it('defaults the timeout to ten minutes and accepts up to seven days', () => {
    const base = { threadId: 'thr-1', rendererId: 'form', title: 'Hi', payload: {} };
    expect(validatePluginRequestInput(base).timeoutMs).toBe(10 * 60 * 1000);
    expect(validatePluginRequestInput({ ...base, timeoutMs: 30 * 60 * 1000 }).timeoutMs).toBe(30 * 60 * 1000);
    expect(validatePluginRequestInput({ ...base, timeoutMs: 24 * 60 * 60 * 1000 }).timeoutMs).toBe(24 * 60 * 60 * 1000);
    expect(PLUGIN_INTERACTION_MAX_TIMEOUT_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(
      validatePluginRequestInput({ ...base, timeoutMs: PLUGIN_INTERACTION_MAX_TIMEOUT_MS }).timeoutMs
    ).toBe(PLUGIN_INTERACTION_MAX_TIMEOUT_MS);
  });

  it('keeps the seven-day cap inside the setTimeout range so the waiter timer cannot overflow', () => {
    // Node clamps a delay above 2^31-1 ms to 1 ms, which would expire the card at once.
    expect(PLUGIN_INTERACTION_MAX_TIMEOUT_MS).toBeLessThanOrEqual(2 ** 31 - 1);
  });

  it('rejects timeouts above seven days, fractions, negatives, and non-numbers', () => {
    const base = { threadId: 'thr-1', rendererId: 'form', title: 'Hi', payload: {} };
    const range = `between 1 and ${PLUGIN_INTERACTION_MAX_TIMEOUT_MS}`;
    for (const timeoutMs of [PLUGIN_INTERACTION_MAX_TIMEOUT_MS + 1, 1.5, -1, Number.NaN, '1000' as never]) {
      expect(() => validatePluginRequestInput({ ...base, timeoutMs })).toThrow(range);
    }
  });

  it('throws when requestInput has no backend', async () => {
    const handle = createPluginApi('ask-user', '/tmp');
    await expect(handle.api.ui.requestInput({
      threadId: 'thr-1',
      rendererId: 'form',
      title: 'Go',
      payload: {}
    })).rejects.toThrow(/not available/);
  });

  it('forwards a seven-day timeout to the interaction backend and rejects a longer one before it', async () => {
    const requestPluginInteraction = vi.fn(async () => ({ outcome: 'submitted' as const, value: null }));
    const handle = createPluginApi('ask-user', '/tmp', { requestPluginInteraction });
    const base = { threadId: 'thr-1', rendererId: 'form', title: 'Go', payload: {} };
    await handle.api.ui.requestInput({ ...base, timeoutMs: PLUGIN_INTERACTION_MAX_TIMEOUT_MS });
    expect(requestPluginInteraction).toHaveBeenCalledWith(
      expect.objectContaining({ pluginId: 'ask-user', timeoutMs: PLUGIN_INTERACTION_MAX_TIMEOUT_MS })
    );
    await expect(
      handle.api.ui.requestInput({ ...base, timeoutMs: PLUGIN_INTERACTION_MAX_TIMEOUT_MS + 1 })
    ).rejects.toThrow(/timeoutMs/);
    expect(requestPluginInteraction).toHaveBeenCalledTimes(1);
    await handle.dispose();
  });

  it('waits on the interaction backend and interrupts on dispose', async () => {
    const interrupted: string[] = [];
    const handle = createPluginApi('ask-user', '/tmp', {
      requestPluginInteraction: async () => ({ outcome: 'submitted', value: { ok: true } }),
      interruptPluginInteractions: (pluginId) => {
        interrupted.push(pluginId);
      }
    });
    await expect(handle.api.ui.requestInput({
      threadId: 'thr-1',
      rendererId: 'form',
      title: 'Go',
      payload: { n: 1 }
    })).resolves.toEqual({ outcome: 'submitted', value: { ok: true } });
    await handle.dispose();
    expect(interrupted).toEqual(['ask-user']);
  });

  it('consumes approvals only through the host verifier, for its own plugin id', async () => {
    const binding = { action: 'agent.publish', target: 'org', targetLabel: 'dev', subject: 'Help' };
    const bare = createPluginApi('salesforce', '/tmp');
    await expect(bare.api.ui.experimental_consumeApproval({ token: 't', binding })).resolves.toBe(false);
    const consumePluginApproval = vi.fn(({ token }: { token: string }) => token === 'good');
    const handle = createPluginApi('salesforce', '/tmp', { consumePluginApproval });
    await expect(handle.api.ui.experimental_consumeApproval({ token: 'good', binding })).resolves.toBe(true);
    await expect(handle.api.ui.experimental_consumeApproval({ token: 'bad', binding })).resolves.toBe(false);
    expect(consumePluginApproval).toHaveBeenCalledWith({ pluginId: 'salesforce', token: 'good', binding });
    for (const request of [null, 'good', { binding }, { token: 7, binding }]) {
      await expect(handle.api.ui.experimental_consumeApproval(request as never)).resolves.toBe(false);
    }
    expect(consumePluginApproval).toHaveBeenCalledTimes(2);
    await handle.dispose();
    await expect(handle.api.ui.experimental_consumeApproval({ token: 'good', binding })).rejects.toThrow();
  });
});

describe('server tool approvals', () => {
  const binding = { action: 'agent.activate', target: 'org', targetLabel: 'sandbox', subject: 'Agent', revision: 'sha-1' };
  const request = { binding, title: 'Activate Agent', timeoutMs: 50 };
  const ctx = (threadId = 't-1', overrides = {}) => ({ threadId, projectId: 'p-1', signal: new AbortController().signal, desktopPresentation: true, ...overrides });
  const setup = (ask?: (input: PluginToolApprovalScope) => Promise<any>) => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-tool-approval-'));
    const secret = 's'.repeat(40);
    const verify = createPluginApprovalVerifier(secret);
    const calls: PluginToolApprovalScope[] = [];
    const requestPluginToolApproval = vi.fn(async (input: PluginToolApprovalScope) => {
      calls.push(input);
      return ask ? ask(input) : { approved: true, token: signPluginApproval(secret, input.pluginId, input.request.binding), expiresAt: Date.now() + 300000 };
    });
    const handle = createPluginApi('approval-plugin', dir, { requestPluginToolApproval,
      consumePluginApproval: ({ pluginId, token, binding }) => verify(token, pluginId, binding) });
    const run = async (execute: () => any, context = ctx()) => {
      const name = `approval_${handle.agentTools.length}`;
      handle.api.agents.registerTool({ name, description: 'Approval test', parameters: { type: 'object' }, execute });
      return handle.agentTools.at(-1)!.execute({}, context);
    };
    const close = async () => { await handle.dispose(); rmSync(dir, { recursive: true, force: true }); };
    return { handle, run, close, calls, requestPluginToolApproval };
  };

  it('derives exact plugin/thread/invocation; consumes rebuilt binding once without exposing proof', async () => {
    const s = setup();
    try {
      const result = await s.run(async () => {
        const result = await s.handle.api.ui.requestToolApproval(request);
        if (!result.approved) throw new Error(result.reason);
        expect(await s.handle.api.ui.consumeApproval({ token: result.token, binding: { ...binding, revision: 'changed' } })).toBe(false);
        expect(await s.handle.api.ui.consumeApproval({ token: result.token, binding })).toBe(true);
        expect(await s.handle.api.ui.experimental_consumeApproval({ token: result.token, binding })).toBe(false);
        return { changed: true };
      });
      expect(result).toEqual({ changed: true });
      expect(s.calls[0]).toMatchObject({ pluginId: 'approval-plugin', projectId: 'p-1', request: {
        threadId: 't-1', invocationId: expect.any(String), binding: { ...binding, threadId: 't-1', invocationId: expect.any(String) }
      } });
    } finally { await s.close(); }
  });

  it('refuses RPC/outside invocation, headless, missing desktop context, malformed and forged scope', async () => {
    const s = setup();
    try {
      expect(await s.handle.api.ui.requestToolApproval(request)).toEqual({ approved: false, reason: 'unavailable' });
      for (const context of [ctx('t', { desktopPresentation: false }), ctx('t', { desktopPresentation: undefined }), ctx('', {}), ctx('t', { projectId: '' })]) {
        expect(await s.run(() => s.handle.api.ui.requestApproval(request), context)).toEqual({ approved: false, reason: 'unavailable' });
      }
      for (const value of [null, [], { ...request, binding: null }, { ...request, binding: [] }, { ...request, binding: undefined },
        { ...request, threadId: 'forged' }, { ...request, invocationId: 'forged' },
        { ...request, binding: { ...binding, threadId: 'forged' } }, { ...request, binding: { ...binding, invocationId: 'forged' } },
        { ...request, timeoutMs: 300001 }, { ...request, title: '' }]) {
        expect(await s.run(() => s.handle.api.ui.experimental_requestApproval(value as never))).toEqual({ approved: false, reason: 'invalid' });
      }
      expect(s.requestPluginToolApproval).not.toHaveBeenCalled();
    } finally { await s.close(); }
  });

  it('isolates concurrent invocations and refuses a proof in the next invocation', async () => {
    const s = setup();
    let token = '';
    try {
      await Promise.all(['t-1', 't-2'].map(thread => s.run(async () => {
        await Promise.resolve();
        const result = await s.handle.api.ui.requestToolApproval(request);
        if (result.approved) token = result.token;
      }, ctx(thread))));
      expect(s.calls.map(call => call.request.threadId).sort()).toEqual(['t-1', 't-2']);
      expect(new Set(s.calls.map(call => call.request.invocationId)).size).toBe(2);
      expect(await s.run(() => s.handle.api.ui.consumeApproval({ token, binding }))).toBe(false);
      expect(await s.handle.api.ui.consumeApproval({ token, binding: s.calls[1]!.request.binding })).toBe(false);
    } finally { await s.close(); }
  });

  it('bounds wait and fails closed on rejection, aborted invocation, disposal and stale async work', async () => {
    const failed = setup(async () => { throw new Error('offline'); });
    try { expect(await failed.run(() => failed.handle.api.ui.requestToolApproval(request))).toEqual({ approved: false, reason: 'unavailable' }); }
    finally { await failed.close(); }
    const s = setup(() => new Promise(() => {}));
    try {
      expect(await s.run(() => s.handle.api.ui.requestToolApproval({ ...request, timeoutMs: 5 }))).toEqual({ approved: false, reason: 'timeout' });
      const controller = new AbortController();
      const pending = s.run(() => s.handle.api.ui.requestToolApproval(request), ctx('t', { signal: controller.signal }));
      controller.abort();
      expect(await pending).toEqual({ approved: false, reason: 'cancelled' });
      let late!: () => Promise<any>;
      await s.run(async () => { late = () => s.handle.api.ui.requestToolApproval(request); });
      expect(await late()).toEqual({ approved: false, reason: 'unavailable' });
      const waiting = s.run(() => s.handle.api.ui.requestToolApproval(request));
      await s.handle.dispose();
      expect(await waiting).toEqual({ approved: false, reason: 'unavailable' });
      await expect(s.handle.api.ui.requestToolApproval(request)).rejects.toThrow('stale');
    } finally { await s.close(); }
  });
  it('does not forward approval after same-turn abort or trust malformed consume bindings', async () => {
    const s = setup();
    try {
      const controller = new AbortController();
      await s.run(async () => {
        const pending = s.handle.api.ui.requestToolApproval(request);
        controller.abort();
        expect(await pending).toEqual({ approved: false, reason: 'cancelled' });
      }, ctx('t', { signal: controller.signal }));
      expect(s.requestPluginToolApproval).not.toHaveBeenCalled();
      for (const raw of [null, [], { token: 't', binding: null }, { token: 't', binding: [] }]) {
        expect(await s.handle.api.ui.consumeApproval(raw as never)).toBe(false);
      }
      const host = createPluginApi('approval-plugin', '/tmp', { consumePluginApproval: () => { throw new Error('verifier offline'); } });
      try { expect(await host.api.ui.consumeApproval({ token: 't', binding })).toBe(false); }
      finally { await host.dispose(); }
    } finally { await s.close(); }
  });
  it('has no approval authority without host wiring and rejects a result exactly at deadline', async () => {
    const host = createPluginApi('approval-plugin', '/tmp');
    try {
      host.api.agents.registerTool({ name: 'approve', description: 'Ask', parameters: { type: 'object' }, execute: () => host.api.ui.requestToolApproval(request) });
      expect(await host.agentTools[0]!.execute({}, ctx())).toEqual({ approved: false, reason: 'unavailable' });
    } finally { await host.dispose(); }
    vi.useFakeTimers();
    const s = setup(async () => {
      vi.setSystemTime(Date.now() + request.timeoutMs);
      return { approved: true, token: 'late', expiresAt: Date.now() + 300000 };
    });
    try { expect(await s.run(() => s.handle.api.ui.requestToolApproval(request))).toEqual({ approved: false, reason: 'timeout' }); }
    finally { await s.close(); vi.useRealTimers(); }
  });
  it('revokes detached async context after invocation completion and on aborted consumption', async () => {
    const { AsyncLocalStorage } = await import('node:async_hooks');
    const s = setup();
    let later!: () => Promise<void>;
    try {
      const controller = new AbortController();
      await s.run(async () => {
        const result = await s.handle.api.ui.requestToolApproval(request);
        if (!result.approved) throw new Error(result.reason);
        const restore = AsyncLocalStorage.snapshot();
        later = () => restore(async () => {
          expect(await s.handle.api.ui.requestToolApproval(request)).toEqual({ approved: false, reason: 'unavailable' });
          expect(await s.handle.api.ui.consumeApproval({ token: result.token, binding })).toBe(false);
        });
        controller.abort();
        expect(await s.handle.api.ui.consumeApproval({ token: result.token, binding })).toBe(false);
      }, ctx('t', { signal: controller.signal }));
      await later();
      expect(s.requestPluginToolApproval).toHaveBeenCalledTimes(1);
    } finally { await s.close(); }
  });
});

describe('plugin realtime', () => {
  it('broadcasts a namespaced signal through product hub', async () => {
    const emit = vi.fn();
    const handle = createPluginApi('pr-monitor', '/tmp', {
      productContext: { hub: { emit } } as never
    });
    handle.api.realtime.publish('prs-changed', { count: 2 });
    expect(emit).toHaveBeenCalledWith('plugin-signal', {
      pluginId: 'pr-monitor',
      channel: 'prs-changed',
      payload: { count: 2 }
    });
    await handle.dispose();
  });
});

describe('plugin storage and settings', () => {
  it('only asks for the active plugin’s device key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-device-key-'));
    try {
      const key = new Uint8Array(32);
      const pluginDeviceKey = vi.fn(async () => key);
      const handle = createPluginApi('demo',dir,{ productContext:{pluginDeviceKey} as never });
      expect(await handle.api.storage.deviceKey()).toBe(key);
      expect(pluginDeviceKey).toHaveBeenCalledWith('demo');
      await handle.dispose();
      await expect(handle.api.storage.deviceKey()).rejects.toThrow();
      const other = createPluginApi('other',dir);
      await expect(other.api.storage.deviceKey()).rejects.toThrow('secure storage');
      await other.dispose();
    } finally { rmSync(dir,{recursive:true,force:true}); }
  });
  it('persists kv across api instances', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-kv-'));
    try {
      const handle = createPluginApi('kv', dir);
      await handle.api.storage.kv.set('n', 3);
      await handle.dispose();
      const again = createPluginApi('kv', dir);
      await expect(again.api.storage.kv.get('n')).resolves.toBe(3);
      await again.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists settings.define defaults and host writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-settings-'));
    try {
      const handle = createPluginApi('set', dir);
      const settings = handle.api.settings.define({
        token: { type: 'string', label: 'Token', default: 'x' }
      });
      expect(await settings.get()).toEqual({ token: 'x' });
      await handle.setSettings({ token: 'secret' });
      expect(await settings.get()).toEqual({ token: 'secret' });
      expect(handle.getSettings().values.token).toBe('secret');
      expect(handle.getSettings().descriptors.token?.label).toBe('Token');
      await handle.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('plugin CLI, HTTP, events, and sdk', () => {
  it('constructs a loopback URL only for a registered route using the current listener port', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-http-url-'));
    try {
      const origins = { serverPort: 0 };
      const handle = createPluginApi('demo', dir, { productContext: { origins } as never });
      handle.api.http.route('POST', '/events', () => ({ status: 202 }));
      expect(handle.api.http.localUrl?.('/events')).toBeNull();
      origins.serverPort = 40291;
      expect(handle.api.http.localUrl?.('/other')).toBeNull();
      expect(handle.api.http.localUrl?.('/events')).toBe('http://127.0.0.1:40291/api/v1/plugins/demo/http/events');
      await handle.dispose();
      expect(() => handle.api.http.localUrl?.('/events')).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects reserved and duplicate CLI names, then runs with the 1MiB cap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-cli-'));
    try {
      const handle = createPluginApi('hello', dir);
      expect(() =>
        handle.api.cli.register({
          name: 'plugin',
          summary: 'nope',
          run: async () => ({ exitCode: 0 })
        })
      ).toThrow(/reserved/);
      for (const [name, topLevel] of [['plugin', true], ['world', 'yes']] as const) {
        expect(() => handle.api.cli.register({
          name: 'hello', summary: 'Say hello',
          commands: [{ name, topLevel: topLevel as boolean, summary: 'hi', usage: 'zcc hello world' }],
          run: async () => ({ exitCode: 0 })
        })).toThrow(/reserved|boolean/);
      }
      handle.api.cli.register({
        name: 'hello',
        summary: 'Say hello',
        commands: [{ name: 'world', topLevel: true, summary: 'hi', usage: 'zcc hello world' }],
        run: async (argv) => ({ exitCode: 0, stdout: argv.join(' ') })
      });
      expect(handle.cli.registration?.commands?.[0]?.topLevel).toBe(true);
      expect(() =>
        handle.api.cli.register({
          name: 'other',
          summary: 'too late',
          run: async () => ({ exitCode: 0 })
        })
      ).toThrow(/already registered/);
      const { runPluginCli } = await import('./plugin-api.js');
      await expect(runPluginCli(handle, ['world'])).resolves.toMatchObject({
        exitCode: 0,
        stdout: 'world',
        stderr: ''
      });
      handle.cli.registration = {
        name: 'hello',
        summary: 'Say hello',
        run: async () => ({ exitCode: 0, stdout: 'x'.repeat(1024 * 1024 + 1) })
      };
      const capped = await runPluginCli(handle, []);
      expect(capped.error?.code).toBe('plugin_cli_output_too_large');
      expect(capped.stdout).toBe('');
      await handle.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('registers http routes, fans thread events, and stubs host/sdk unless spawn is wired', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-http-'));
    try {
      const spawnThread = vi.fn(async () => ({ id: 'thr-spawned' }));
      const handle = createPluginApi('demo', dir, { spawnThread });
      const admission = vi.fn(() => ({ action: 'proceed' as const }));
      handle.api.hooks.on(admission);
      expect(handle.dispatchAdmissionHandlers).toHaveLength(1);
      expect(handle.dispatchAdmissionHandlers[0]).toBe(admission);
      expect(() => handle.api.hooks.on(admission)).toThrow('only one dispatch admission handler');
      handle.api.http.route('GET', '/ping', () => ({ json: { ok: true } }));
      expect(handle.httpRoutes[0]?.path).toBe('/ping');
      handle.api.agents.registerTool({
        name: 'echo',
        description: 'Echo',
        parameters: { type: 'object', properties: {} },
        execute: async (input) => input
      });
      expect(handle.agentTools[0]?.name).toBe('echo');
      const seen: string[] = [];
      handle.api.events.on('thread.created', (event) => {
        seen.push(event.threadId);
      });
      await handle.emitThreadEvent({ name: 'thread.created', threadId: 'thr-1', projectId: 'p' });
      expect(seen).toEqual(['thr-1']);
      await expect(handle.api.sdk.threads.spawn({ projectId: 'p', prompt: 'hi' })).resolves.toEqual({
        id: 'thr-spawned'
      });
      expect(spawnThread).toHaveBeenCalledWith({ pluginId: 'demo', projectId: 'p', prompt: 'hi' });
      await handle.api.sdk.threads.spawn({ projectId: 'p', deferFirstTurn: true });
      expect(spawnThread).toHaveBeenLastCalledWith({ pluginId: 'demo', projectId: 'p', deferFirstTurn: true });
      await expect(handle.api.sdk.threads.spawn({ projectId: 'p' })).rejects.toThrow('prompt is required');
      await expect(handle.api.sdk.threads.spawn({ projectId: 'p', prompt: 'hi', deferFirstTurn: true })).rejects.toThrow('omit prompt');
      await expect(handle.api.sdk.threads.spawn({
        projectId: 'p',
        prompt: 'seeded',
        pluginMetadata: { ticket: 'W-1' }
      })).resolves.toEqual({ id: 'thr-spawned' });
      expect(spawnThread).toHaveBeenCalledWith({
        pluginId: 'demo',
        projectId: 'p',
        prompt: 'seeded',
        pluginMetadata: { ticket: 'W-1' }
      });
      await expect(handle.api.sdk.threads.spawn({
        projectId: 'p',
        prompt: 'work',
        visibility: 'hidden',
        environment: { kind: 'reuse', environmentId: '11111111-1111-4111-8111-111111111111' },
        title: 'Review · 1',
        model: 'opus',
        permissionMode: 'accept-edits'
      })).resolves.toEqual({ id: 'thr-spawned' });
      expect(spawnThread).toHaveBeenCalledWith({
        pluginId: 'demo',
        projectId: 'p',
        prompt: 'work',
        visibility: 'hidden',
        environment: { kind: 'reuse', environmentId: '11111111-1111-4111-8111-111111111111' },
        title: 'Review · 1',
        model: 'opus',
        permissionMode: 'accept-edits'
      });
      await expect(handle.api.host.experimental_call('keep-awake')).rejects.toThrow(/not available/);
      const bare = createPluginApi('bare', dir);
      await expect(bare.api.sdk.threads.spawn({ projectId: 'p', prompt: 'hi' })).rejects.toThrow(
        /not available/
      );
      await handle.dispose();
      await bare.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('forwards the project-default harness opt-in and rejects unknown harness modes', async () => {
    const spawnThread = vi.fn(async () => ({ id: 'thr-default' }));
    const handle = createPluginApi('demo', '/tmp', { spawnThread });
    try {
      await expect(handle.api.sdk.threads.spawn({ projectId: 'p', prompt: 'hi', harness: 'project-default' }))
        .resolves.toEqual({ id: 'thr-default' });
      expect(spawnThread).toHaveBeenLastCalledWith({ pluginId: 'demo', projectId: 'p', prompt: 'hi', harness: 'project-default' });
      await handle.api.sdk.threads.spawn({ projectId: 'p', prompt: 'hi', providerId: ' codex ', harness: 'project-default' });
      expect(spawnThread).toHaveBeenLastCalledWith({
        pluginId: 'demo', projectId: 'p', prompt: 'hi', providerId: 'codex', harness: 'project-default'
      });
      await handle.api.sdk.threads.spawn({ projectId: 'p', prompt: 'hi', harness: null as never });
      expect(spawnThread).toHaveBeenLastCalledWith({ pluginId: 'demo', projectId: 'p', prompt: 'hi' });
      spawnThread.mockClear();
      await expect(handle.api.sdk.threads.spawn({ projectId: 'p', prompt: 'hi', harness: 'first' as never }))
        .rejects.toThrow("unknown harness mode: first; expected 'project-default'");
      await expect(handle.api.sdk.threads.spawn({ projectId: 'p', prompt: 'hi', harness: 3 as never }))
        .rejects.toThrow('unknown harness mode: number');
      expect(spawnThread).not.toHaveBeenCalled();
    } finally {
      await handle.dispose();
    }
  });

  it('forwards worktree, host, and service tier choices after validating the environment', async () => {
    const spawnThread = vi.fn(async () => ({ id: 'thr-worker' }));
    const handle = createPluginApi('demo', '/tmp', { spawnThread });
    try {
      const args = {
        projectId: 'p',
        prompt: 'Implement the task',
        hostId: 'host-1',
        serviceTier: 'fast' as const,
        environment: { kind: 'worktree' as const, baseBranch: 'main' }
      };
      await expect(handle.api.sdk.threads.spawn(args)).resolves.toEqual({ id: 'thr-worker' });
      expect(spawnThread).toHaveBeenCalledWith({ pluginId: 'demo', ...args });
      spawnThread.mockClear();
      await expect(handle.api.sdk.threads.spawn({
        ...args,
        environment: { kind: 'reuse', environmentId: 'not-an-environment-id' }
      })).rejects.toThrow();
      expect(spawnThread).not.toHaveBeenCalled();
    } finally {
      await handle.dispose();
    }
  });

  it('requires a product runtime for host-backed task APIs', async () => {
    const handle = createPluginApi('demo', '/tmp');
    try {
      await expect(handle.api.sdk.system.defaultHost()).rejects.toThrow(/not available/);
      await expect(handle.api.sdk.files.write({ path: '/tmp/task-output', content: 'result' })).rejects.toThrow(/not available/);
      await expect(handle.api.sdk.environments.pullRequest({ environmentId: 'env-1' })).rejects.toThrow(/not available/);
    } finally {
      await handle.dispose();
    }
  });

  it('defaults plugin metadata namespaces to the calling plugin and rejects invalid ids', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-meta-sdk-'));
    try {
      const getPluginMetadata = vi.fn(async () => ({ ticket: 'W-1' }));
      const updatePluginMetadata = vi.fn(async () => ({ ticket: 'W-2' }));
      const handle = createPluginApi('notes', dir, { getPluginMetadata, updatePluginMetadata });
      await expect(handle.api.sdk.threads.getPluginMetadata({ threadId: 'thr-1' })).resolves.toEqual({
        ticket: 'W-1'
      });
      expect(getPluginMetadata).toHaveBeenCalledWith({ pluginId: 'notes', threadId: 'thr-1' });
      await expect(handle.api.sdk.threads.getPluginMetadata({
        threadId: 'thr-1',
        pluginId: 'other-plugin'
      })).resolves.toEqual({ ticket: 'W-1' });
      expect(getPluginMetadata).toHaveBeenCalledWith({ pluginId: 'other-plugin', threadId: 'thr-1' });
      await expect(handle.api.sdk.threads.getPluginMetadata({
        threadId: 'thr-1',
        pluginId: 'Not Valid'
      })).rejects.toThrow(/pluginId is invalid/);
      await expect(handle.api.sdk.threads.updatePluginMetadata({
        threadId: 'thr-1',
        set: { ticket: 'W-2' },
        remove: ['stale']
      })).resolves.toEqual({ ticket: 'W-2' });
      expect(updatePluginMetadata).toHaveBeenCalledWith({
        pluginId: 'notes',
        threadId: 'thr-1',
        set: { ticket: 'W-2' },
        remove: ['stale']
      });
      await expect(handle.api.sdk.threads.updatePluginMetadata({
        threadId: 'thr-1',
        set: { a: 1 },
        remove: ['a']
      })).rejects.toThrow(/overlap/);
      await handle.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sets only validated icons on registered projects, publishes changes, and stops on dispose', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-project-icon-'));
    try {
      const update = vi.fn(async (id: string) => id === 'p1' ? { id, icon: 'Cloud' } : null);
      const list = vi.fn(() => [{ id: 'p1', icon: 'Cloud' }]);
      const emit = vi.fn();
      const handle = createPluginApi('demo', dir, { productContext: { projects: { update, list }, hub: { emit } } as never });
      await handle.api.sdk.projects.setIcon({ projectId: ' p1 ', icon: 'Cloud' });
      expect(update).toHaveBeenCalledWith('p1', { icon: 'Cloud' });
      expect(emit).toHaveBeenCalledWith('projects:changed', [{ id: 'p1', icon: 'Cloud' }]);
      update.mockClear(); emit.mockClear();
      for (const args of [undefined, { projectId: '' }, { projectId: 'p1', icon: 'bad' }, { projectId: 'p1', icon: null }]) {
        await expect(handle.api.sdk.projects.setIcon(args as never)).rejects.toThrow();
      }
      expect(update).not.toHaveBeenCalled();
      await expect(handle.api.sdk.projects.setIcon({ projectId: 'unknown', icon: 'Cloud' })).rejects.toThrow('unrecognized projectId');
      expect(emit).not.toHaveBeenCalled();
      await handle.dispose();
      await expect(handle.api.sdk.projects.setIcon({ projectId: 'p1', icon: 'Cloud' })).rejects.toThrow();
      const bare = createPluginApi('bare', dir);
      await expect(bare.api.sdk.projects.setIcon({ projectId: 'p1', icon: 'Cloud' })).rejects.toThrow('not available');
      await bare.dispose();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('wires sdk.inbox.push and sdk.projects.list when callbacks are provided', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-sdk-inbox-'));
    try {
      const pushInbox = vi.fn(async () => ({ id: 'inb-1' }));
      const listProjects = vi.fn(async () => [{ id: 'p1', name: 'Alpha', path: '/tmp/a' }]);
      const handle = createPluginApi('demo', dir, { pushInbox, listProjects });
      await expect(handle.api.sdk.inbox.push({ projectId: 'p1', comments: 'hello' })).resolves.toEqual({
        id: 'inb-1'
      });
      expect(pushInbox).toHaveBeenCalledWith({ pluginId: 'demo', projectId: 'p1', comments: 'hello' });
      await handle.api.sdk.inbox.push({ projectId: 'p1', comments: 'Checks failed', offerAgentFix: true });
      expect(pushInbox).toHaveBeenLastCalledWith({ pluginId: 'demo', projectId: 'p1', comments: 'Checks failed', offerAgentFix: true });
      const priority = { projectId: 'p1', comments: 'Decision needed', notify: 'loud' as const, requestId: 'run-1' };
      await handle.api.sdk.inbox.push({ ...priority, pluginId: 'forged', dedupeKey: 'goal:fake' } as never);
      expect(pushInbox).toHaveBeenLastCalledWith({ ...priority, pluginId: 'demo' });
      for (const requestId of ['', 'a'.repeat(129), {}, 'bad id']) {
        await expect(handle.api.sdk.inbox.push({ ...priority, requestId } as never)).rejects.toThrow('requestId');
      }
      await expect(handle.api.sdk.inbox.push({ ...priority, notify: 'invalid' } as never)).rejects.toThrow('level');
      await expect(handle.api.sdk.projects.list()).resolves.toEqual([
        { id: 'p1', name: 'Alpha', path: '/tmp/a' }
      ]);
      await expect(handle.api.sdk.inbox.push({ projectId: '  ', comments: 'x' })).rejects.toThrow(
        /projectId/
      );
      await expect(handle.api.sdk.inbox.push({ projectId: 'p1', comments: '  ' })).rejects.toThrow(
        /comments/
      );
      const bare = createPluginApi('bare', dir);
      await expect(bare.api.sdk.inbox.push({ projectId: 'p', comments: 'hi' })).rejects.toThrow(
        /not available/
      );
      await expect(bare.api.sdk.projects.list()).rejects.toThrow(/not available/);
      await handle.dispose();
      await bare.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gates assistant and inbox reads on runtime availability and plugin lifetime', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-read-gates-'));
    const bare = createPluginApi('bare', dir);
    const calls = () => [bare.api.sdk.inbox.search({projectIds:['p1']}), bare.api.sdk.inbox.read({projectIds:['p1'],entryId:'r'}), bare.api.sdk.assistant.complete({instructions:'classify',prompt:'hello'})];
    try {
      await Promise.all(calls().map(call => expect(call).rejects.toThrow('not available')));
      await bare.dispose();
      await Promise.all(calls().map(call => expect(call).rejects.toThrow(/stale/)));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('cancels in-flight assistant processes when the plugin is disposed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-assistant-cancel-'));
    let signal: AbortSignal | undefined;
    const run = vi.spyOn(ClaudeCliProvider.prototype, 'run').mockImplementation(args => new Promise((_resolve,reject) => {signal=args.signal;signal!.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});}));
    const handle = createPluginApi('demo',dir,{productContext:{config:{getConfig:()=>({})}} as any});
    try {
      const pending = expect(handle.api.sdk.assistant.complete({instructions:'classify',prompt:'request'})).rejects.toThrow('aborted');
      await handle.dispose(); await pending; expect(signal?.aborted).toBe(true);
    } finally {run.mockRestore();rmSync(dir,{recursive:true,force:true});}
  });

  it('delegates inbox reads to main store and validates assistant input in the product runtime', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-inbox-reader-'));
    const ctx = {toProjects:()=>[{id:'p1',name:'Alpha'}],inbox:{read:vi.fn(async()=>({entries:[{id:'r',ts:1,projectId:'p1',subject:'Review',comments:'Findings',report:true}],hasMore:false}))},inboxRead:{getReadState:async()=>({readIds:{}})}};
    const handle = createPluginApi('demo', dir, {productContext:ctx as any});
    try {
      expect(await handle.api.sdk.inbox.search({projectIds:['p1']})).toMatchObject({entries:[{id:'r',subject:'Review'}]});
      expect(await handle.api.sdk.inbox.read({projectIds:['p1'],entryId:'r'})).toMatchObject({content:'Findings'});
      await expect(handle.api.sdk.assistant.complete({instructions:'',prompt:'invalid'})).rejects.toThrow();
    } finally {await handle.dispose();rmSync(dir,{recursive:true,force:true});}
  });

  it('wires sdk.library list/read/write through productContext', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-sdk-library-'));
    const db = openDatabase(join(dir, 'data/zcc.sqlite'));
    upsertHost(db, { id: 'host-1', name: 'Primary', hostKeyHash: 'hash', isPrimary: true });
    const projectPath = join(dir, 'alpha');
    mkdirSync(join(projectPath, '.zcc/library/findings'), { recursive: true });
    writeFileSync(join(projectPath, '.zcc/library/findings/auth.md'), '# Auth\n');
    const runtime = createCommandRuntime({ dataDir: join(dir, 'daemon') });
    try {
      const productContext = {
        db,
        hub: { emit: vi.fn() },
        dataDir: join(dir, 'data'),
        toProjects: () => [{
          id: 'p1',
          name: 'Alpha',
          path: projectPath,
          createdAt: 1,
          lastActiveAt: 1
        }],
        hostHub: {
          resolveHostId: (hostId?: string) => hostId ?? 'host-1',
          callHostOnlineRpc: async (input: { command: unknown }) => dispatchHostCommand(runtime, HostRpcCommandSchema.parse(input.command))
        }
      };
      const handle = createPluginApi('docs', dir, { productContext: productContext as never });
      await expect(handle.api.sdk.library.list({ projectId: 'p1' })).resolves.toEqual([
        expect.objectContaining({ relPath: 'findings/auth.md', scope: 'project', projectId: 'p1' })
      ]);
      await expect(handle.api.sdk.library.read({
        scope: 'project',
        relPath: 'findings/auth.md',
        projectId: 'p1'
      })).resolves.toEqual({ ok: true, content: '# Auth\n', sha256: createHash('sha256').update('# Auth\n').digest('hex') });
      await expect(handle.api.sdk.library.write({
        scope: 'project',
        relPath: 'findings/auth.md',
        projectId: 'p1',
        content: '# Next\n',
        expectedSha256: createHash('sha256').update('# Auth\n').digest('hex')
      })).resolves.toMatchObject({ ok: true, sha256: createHash('sha256').update('# Next\n').digest('hex') });
      const bare = createPluginApi('bare', dir);
      await expect(bare.api.sdk.library.list()).rejects.toThrow(/not available/);
      await expect(bare.api.sdk.files.readProject({ path: 'file.ts', source: { kind: 'workspace', projectId: 'p1', environmentId: null, threadId: null } })).rejects.toThrow(/not available/);
      await expect(bare.api.sdk.files.writeProject({ path: 'file.ts', source: { kind: 'workspace', projectId: 'p1', environmentId: null, threadId: null }, content: 'x', expectedSha256: null })).rejects.toThrow(/not available/);
      await handle.dispose();
      await bare.dispose();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('wires sdk.threads.get, events.list, and send when callbacks are provided', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-sdk-threads-'));
    try {
      const getThread = vi.fn(async () => ({
        id: 'thr-1',
        projectId: 'p1',
        hostId: 'h1',
        environmentId: 'e1',
        providerId: 'codex',
        status: 'idle'
      }));
      const listThreadEvents = vi.fn(async () => [{ seq: 1, type: 'turn/started', payload: {} }]);
      const postThreadMessage = vi.fn();
      const sendThread = vi.fn(async () => ({ id: 'thr-1' }));
      const archiveThread = vi.fn(async () => ({ id: 'thr-1' }));
      const forkThread = vi.fn(async () => ({ id: 'thr-2' }));
      const unarchiveThread = vi.fn(async () => ({ id: 'thr-1' }));
      const handle = createPluginApi('demo', dir, {
        getThread,
        listThreadEvents,
        sendThread, postThreadMessage,
        archiveThread,
        forkThread,
        unarchiveThread
      });
      await expect(handle.api.sdk.threads.get({ threadId: 'thr-1' })).resolves.toMatchObject({
        id: 'thr-1',
        providerId: 'codex'
      });
      await expect(handle.api.sdk.threads.events.list({ threadId: 'thr-1' })).resolves.toEqual([
        { seq: 1, type: 'turn/started', payload: {} }
      ]);
      await expect(handle.api.sdk.threads.send({ threadId: 'thr-1', prompt: 'continue' })).resolves.toEqual({
        id: 'thr-1'
      });
      await handle.api.sdk.threads.postMessage!({ threadId: ' thr-1 ', text: ' hello ' });
      expect(postThreadMessage).toHaveBeenCalledWith({ threadId: 'thr-1', pluginId: 'demo', text: 'hello' });
      await handle.api.sdk.threads.postMessageOnce!({ threadId: 'thr-1', text: 'hello', requestId: 'run-1' });
      expect(postThreadMessage).toHaveBeenLastCalledWith({ threadId: 'thr-1', pluginId: 'demo', text: 'hello', requestId: 'run-1' });
      for (const requestId of ['', 'key with spaces', 'x'.repeat(129)]) {
        await expect(handle.api.sdk.threads.postMessageOnce!({ threadId: 'thr-1', text: 'hello', requestId })).rejects.toThrow('requestId');
      }
      for (const args of [{ threadId: '', text: 'hi' }, { threadId: 'thr-1', text: ' ' }, { threadId: 'thr-1', text: 'x'.repeat(8001) }]) {
        await expect(handle.api.sdk.threads.postMessage!(args)).rejects.toThrow();
      }
      expect(sendThread).toHaveBeenCalledWith({
        pluginId: 'demo',
        threadId: 'thr-1',
        prompt: 'continue'
      });
      expect(handle.api.sdk.threads.messageSources).toBe(true);
      await handle.api.sdk.threads.send({
        threadId: 'thr-1', prompt: 'green', mode: 'steer-if-active', agentContext: '[Reply from bot Scout]',
        source: { kind: 'bot', label: 'Scout', color: '#3b82f6', threadId: 'bot-main', detail: 'replied', pluginId: 'forged' } as never
      });
      expect(sendThread).toHaveBeenLastCalledWith({
        pluginId: 'demo', threadId: 'thr-1', prompt: 'green', mode: 'steer-if-active', agentContext: '[Reply from bot Scout]',
        messageSource: { pluginId: 'demo', kind: 'bot', label: 'Scout', color: '#3b82f6', threadId: 'bot-main', detail: 'replied' }
      });
      await expect(handle.api.sdk.threads.archive({ threadId: 'thr-1' })).resolves.toEqual({ id: 'thr-1' });
      await expect(handle.api.sdk.threads.fork({ threadId: 'thr-1' })).resolves.toEqual({ id: 'thr-2' });
      await expect(handle.api.sdk.threads.unarchive({ threadId: 'thr-1' })).resolves.toEqual({ id: 'thr-1' });
      expect(archiveThread).toHaveBeenCalledWith({ pluginId: 'demo', threadId: 'thr-1' });
      expect(forkThread).toHaveBeenCalledWith({ pluginId: 'demo', threadId: 'thr-1' });
      expect(unarchiveThread).toHaveBeenCalledWith({ pluginId: 'demo', threadId: 'thr-1' });
      await expect(handle.api.sdk.threads.fork({
        sourceThreadId: 'thr-1',
        sourceSeqEnd: 4,
        visibility: 'hidden',
        agentContextSeed: [{ type: 'text', text: 'seed', mentions: [], visibility: 'agent-only' }]
      })).resolves.toEqual({ id: 'thr-2' });
      expect(forkThread).toHaveBeenCalledWith({
        pluginId: 'demo',
        threadId: 'thr-1',
        sourceSeqEnd: 4,
        visibility: 'hidden',
        agentContextSeed: [{ type: 'text', text: 'seed', mentions: [], visibility: 'agent-only' }]
      });
      const bare = createPluginApi('bare', dir);
      await expect(bare.api.sdk.threads.postMessage!({ threadId: 't', text: 'hi' })).rejects.toThrow('unavailable');
      await expect(bare.api.sdk.threads.get({ threadId: 'thr-1' })).rejects.toThrow(/not available/);
      await handle.dispose();
      await bare.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates newest-first cursors before a thread list callback and projects only recognized fields', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-list-cursor-'));
    const listThreads = vi.fn(async () => []);
    const handle = createPluginApi('reader', dir, { listThreads });
    try {
      const before = { createdAt: 10, id: 'thread' };
      for (const query of [
        { order: 'sideways' }, { before }, { before, order: 'asc' }, { before, order: 'desc', offset: 1 },
        { limit: NaN }, { offset: 1.5 }, { limit: '100' },
        ...[null, [], 'invalid', {}, { ...before, createdAt: -1 }, { ...before, createdAt: Number.MAX_SAFE_INTEGER + 1 },
          { ...before, id: '   ' }, { ...before, id: 'bad\nkey' }, { ...before, id: 'x'.repeat(257) }]
          .map(cursor => ({ order: 'desc', before: cursor }))
      ]) await expect(handle.api.sdk.threads.list(query as never)).rejects.toThrow();
      expect(listThreads).not.toHaveBeenCalled();
      await handle.api.sdk.threads.list({ order: 'desc', before: { ...before, ignored: 'value' }, pluginId: 'other' } as never);
      expect(listThreads).toHaveBeenCalledWith(expect.objectContaining({ pluginId: 'reader', order: 'desc', before }));
    } finally {
      await handle.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('wires sdk.threads.list and queuedMessages when callbacks are provided', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-sdk-list-'));
    try {
      const listThreads = vi.fn(async () => [{
        id: 'thr-h',
        projectId: 'p1',
        hostId: 'h1',
        environmentId: 'e1',
        providerId: 'codex',
        status: 'idle',
        originKind: 'fork' as const,
        originPluginId: 'demo',
        visibility: 'hidden' as const,
        archivedAt: null,
        createdAt: 1,
        parentThreadId: 'thr-1'
      }]);
      const listQueuedMessages = vi.fn(async () => [{ id: 'qm-1' }]);
      const createQueuedMessage = vi.fn(async () => ({ id: 'qm-2' }));
      const handle = createPluginApi('demo', dir, {
        listThreads,
        listQueuedMessages,
        createQueuedMessage
      });
      await expect(handle.api.sdk.threads.list({
        includeHidden: true,
        originKind: 'fork',
        originPluginId: 'demo',
        archived: false,
        limit: 100,
        offset: 0
      })).resolves.toHaveLength(1);
      expect(listThreads).toHaveBeenCalledWith({
        pluginId: 'demo',
        includeHidden: true,
        originKind: 'fork',
        originPluginId: 'demo',
        archived: false,
        limit: 100,
        offset: 0
      });
      await expect(handle.api.sdk.threads.queuedMessages.list({ threadId: 'thr-1' })).resolves.toEqual([
        { id: 'qm-1' }
      ]);
      await expect(handle.api.sdk.threads.queuedMessages.create({
        threadId: 'thr-1',
        input: [{ type: 'text', text: 'hi', mentions: [] }],
        senderThreadId: 'thr-h'
      })).resolves.toEqual({ id: 'qm-2' });
      expect(createQueuedMessage).toHaveBeenCalledWith({
        pluginId: 'demo',
        threadId: 'thr-1',
        input: [{ type: 'text', text: 'hi', mentions: [] }],
        senderThreadId: 'thr-h'
      });
      await handle.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('registers typed rpc, mention providers, configure, and named cron', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-api-deep-'));
    try {
      const handle = createPluginApi('deep', dir);
      handle.api.rpc.register({} as never, {
        ping: async () => 'pong'
      });
      handle.api.ui.registerMentionProvider({
        id: 'notes',
        label: 'Notes',
        search: (ctx) => [{ id: '1', label: typeof ctx === 'string' ? ctx : ctx.query || 'Note' }],
        resolve: (itemId) => ({ context: `note ${itemId}` })
      });
      expect(handle.mentionProviders).toHaveLength(1);
      expect(handle.mentionProviders[0]?.label).toBe('Notes');
      expect(handle.mentionProviders[0]?.triggers).toEqual(['@']);
      const search = handle.httpRoutes.find((route) => route.path === '/mentions/notes/search');
      expect(search).toBeDefined();
      await expect(
        search!.handler({
          method: 'POST',
          path: '/mentions/notes/search',
          query: {},
          body: { query: 'hi', trigger: '@', projectId: 'p1' }
        })
      ).resolves.toEqual({ json: { items: [{ id: '1', label: 'hi' }] } });
      expect(await handle.mentionProviders[0]!.resolve('1')).toEqual({ context: 'note 1' });
      expect(() =>
        handle.api.ui.registerMentionProvider({ id: 'bad', search: () => [] } as never)
      ).toThrow(/id, label, search, and resolve/);
      handle.api.agents.configure(() => ({ instructions: 'Be brief.' }));
      expect(handle.agentConfigurers).toHaveLength(1);
      expect(await handle.agentConfigurers[0]?.({})).toEqual({ instructions: 'Be brief.' });
      handle.api.background.schedule('tick', '* * * * *', () => undefined);
      await handle.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('registers conversation starters, replacing a repeated id and rejecting invalid ones', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-api-starters-'));
    try {
      const handle = createPluginApi('demo', dir);
      handle.api.ui.registerStarter({ id: 'reviews', title: 'Old', prompt: 'p' });
      handle.api.ui.registerStarter({ id: 'reviews', title: 'Catch up on my reviews', prompt: 'p', order: 5 });
      handle.api.ui.registerStarter({ id: 'meeting', title: 'Brief me', prompt: 'q' });
      expect(handle.starters.map(row => [row.id, row.title, row.order])).toEqual([
        ['reviews', 'Catch up on my reviews', 5],
        ['meeting', 'Brief me', 100]
      ]);
      expect(() => handle.api.ui.registerStarter({ id: 'bad id', title: 't', prompt: 'p' })).toThrow(/invalid starter id/);
      await handle.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('registers project tab availability with replace-by-tabId semantics', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-api-tabavail-'));
    try {
      const handle = createPluginApi('demo', dir);
      handle.api.ui.registerProjectTabAvailability({
        tabId: 'soql',
        evaluate: () => ({ available: true })
      });
      expect(handle.projectTabAvailability).toHaveLength(1);
      expect(handle.projectTabAvailability[0]).toMatchObject({ tabId: 'soql', pluginId: 'demo' });

      handle.api.ui.registerProjectTabAvailability({
        tabId: 'soql',
        evaluate: () => ({ available: false, reason: 'no org connected' })
      });
      expect(handle.projectTabAvailability).toHaveLength(1);
      expect(await handle.projectTabAvailability[0]!.evaluate({ projectId: 'p1' })).toEqual({
        available: false,
        reason: 'no org connected'
      });

      expect(() =>
        handle.api.ui.registerProjectTabAvailability({ tabId: '' } as never)
      ).toThrow(/tabId and evaluate/);
      await handle.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('named schedules persist last-fired minute and host entries register methods', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 7, 26, 12, 0, 0));
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-cron-'));
    const hostDir = mkdtempSync(join(tmpdir(), 'zcc-plugin-host-'));
    try {
      const job = vi.fn();
      const handle = createPluginApi('cron', dir);
      handle.api.background.schedule('tick', '* * * * *', job);
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(() => expect(job).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(job).toHaveBeenCalledTimes(1);
      await handle.dispose();

      const hostPath = join(hostDir, 'host.mjs');
      writeFileSync(
        hostPath,
        'export default function setup(api) { api.methods.register("ping", () => ({ ok: true })); }\n'
      );
      const hosted = createPluginApi('hosted', dir, { hostEntryPath: hostPath });
      await expect(hosted.api.host.experimental_call('ping')).resolves.toEqual({ ok: true });
      await expect(hosted.api.host.experimental_client().call('ping')).resolves.toEqual({ ok: true });
      await hosted.dispose();
    } finally {
      vi.useRealTimers();
      rmSync(dir, { recursive: true, force: true });
      rmSync(hostDir, { recursive: true, force: true });
    }
  });

  it('opens a per-plugin sqlite database via storage.database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-db-'));
    try {
      const handle = createPluginApi('dbdemo', dir);
      const database = handle.api.storage.database();
      database.runScript('CREATE TABLE items (id TEXT PRIMARY KEY, title TEXT);');
      database.prepare('INSERT INTO items (id, title) VALUES (?, ?)').run('1', 'Loop');
      expect(database.prepare('SELECT title FROM items WHERE id = ?').get('1')).toEqual({ title: 'Loop' });
      expect(handle.api.storage.database()).toBe(database);
      database.migrate([
        `CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT);
         CREATE TRIGGER notes_insert AFTER INSERT ON notes BEGIN
           UPDATE notes SET body = body || '!';
         END;`
      ]);
      database.prepare('INSERT INTO notes (id, body) VALUES (?, ?)').run('1', 'hi');
      expect(database.prepare('SELECT body FROM notes WHERE id = ?').get('1')).toEqual({ body: 'hi!' });
      const counted = database.transaction(() => {
        database.prepare('INSERT INTO items (id, title) VALUES (?, ?)').run('2', 'Two');
        return database.prepare('SELECT COUNT(*) AS count FROM items').get() as { count: number };
      });
      expect(counted.count).toBe(2);
      await handle.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('applies sqlite migrations once so ALTER ADD COLUMN survives reload', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-migrate-'));
    try {
      const handle = createPluginApi('migratedemo', dir);
      const statements = [
        'CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY);',
        'ALTER TABLE items ADD COLUMN title TEXT NOT NULL DEFAULT "";'
      ];
      handle.api.storage.database().migrate(statements);
      handle.api.storage.database().migrate(statements);
      handle.api.storage.database().prepare('INSERT INTO items (id, title) VALUES (?, ?)').run('1', 'Loop');
      expect(handle.api.storage.database().prepare('SELECT title FROM items WHERE id = ?').get('1')).toEqual({
        title: 'Loop'
      });
      await handle.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('adopts sqlite schemas that already applied ALTER ADD COLUMN without a migration book', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-migrate-adopt-'));
    try {
      const handle = createPluginApi('migrateadopt', dir);
      const database = handle.api.storage.database();
      database.runScript('CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY);');
      database.runScript('ALTER TABLE items ADD COLUMN title TEXT NOT NULL DEFAULT "";');
      const statements = [
        'CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY);',
        'ALTER TABLE items ADD COLUMN title TEXT NOT NULL DEFAULT "";'
      ];
      database.migrate(statements);
      database.migrate(statements);
      database.prepare('INSERT INTO items (id, title) VALUES (?, ?)').run('1', 'Adopted');
      expect(database.prepare('SELECT title FROM items WHERE id = ?').get('1')).toEqual({ title: 'Adopted' });
      await handle.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects changed migrations and rolls back invalid new statements', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-migrate-failure-'));
    const handle = createPluginApi('migration-failure', dir);
    try {
      const db = handle.api.storage.database();
      const first = 'CREATE TABLE items (id TEXT PRIMARY KEY);';
      db.migrate([first]);
      expect(() => db.migrate(['CREATE TABLE items (id INTEGER PRIMARY KEY);'])).toThrow('does not match');
      expect(() => db.migrate([first, 'CREATE TABLE extra (id TEXT);', 'invalid sql'])).toThrow();
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'extra'").all()).toEqual([]);
      expect(db.prepare('SELECT id FROM _zcc_migrations').all()).toEqual([{ id: 0 }]);
      db.migrate([first, 'CREATE TABLE extra (id TEXT);']);
      expect(db.prepare('SELECT id FROM _zcc_migrations ORDER BY id').all()).toEqual([{ id: 0 }, { id: 1 }]);
    } finally {
      await handle.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('resolveCreateJiti', () => {
  const create = ((id: string) => ({ import: async () => ({ id }) })) as ReturnType<typeof resolveCreateJiti>;

  it('accepts the named ESM export, CJS default, and default.createJiti shapes', () => {
    expect(resolveCreateJiti({ createJiti: create })).toBe(create);
    expect(resolveCreateJiti({ default: create })).toBe(create);
    expect(resolveCreateJiti({ default: { createJiti: create } })).toBe(create);
    const cjs = Object.assign(create, { createJiti: create });
    expect(resolveCreateJiti(cjs)).toBe(create);
  });

  it('rejects a module with no callable createJiti', () => {
    expect(() => resolveCreateJiti({})).toThrow(/unavailable/);
    expect(() => resolveCreateJiti(null)).toThrow(/unavailable/);
  });

  it('does not destructure createJiti from import("jiti")', () => {
    const source = readFileSync(new URL('./plugin-api.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/const \{ createJiti \} = await import\(['"]jiti['"]\)/);
    expect(source).toContain('resolveCreateJiti');
    expect(source).toContain('jitiRequireIds');
    expect(source).toContain("join(cwd, 'apps', 'server', 'package.json')");
  });

  it('fails when neither import nor require lookup yields createJiti', async () => {
    await expect(loadCreateJiti(async () => ({}), [], null)).rejects.toThrow(/unavailable/);
  });

  it('uses the bundled jiti module when dynamic import and require both miss', async () => {
    const createJiti = await loadCreateJiti(async () => ({}), []);
    expect(typeof createJiti).toBe('function');
  });

  it('finds jiti when createRequire(import.meta.url) is an Electron out/main bundle', async () => {
    const tmp = tmpdir();
    const bundleUrl = pathToFileURL(join(tmp, 'out', 'main', 'server-runtime.js')).href;
    expect(jitiRequireIds('/repo', bundleUrl)).toEqual([
      bundleUrl,
      pathToFileURL('/repo/package.json').href,
      pathToFileURL(join('/repo', 'apps', 'server', 'package.json')).href,
      pathToFileURL(join(tmp, 'package.json')).href
    ]);
    const createJiti = await loadCreateJiti(
      async () => {
        throw new Error('esm import missing in utility process');
      },
      jitiRequireIds(process.cwd(), bundleUrl),
      null
    );
    expect(typeof createJiti).toBe('function');
  });
});

describe('pty harness registration', () => {
  it('accepts a CLI Agent family declaration', () => {
    const handle = createPluginApi('harness-claude', '/tmp');
    const registered = handle.api.agents.experimental_registerPtyHarness({
      id: 'claude',
      displayName: 'Claude Code',
      profiles: [{ id: 'claude', label: 'Claude' }],
      alwaysEnabled: true
    });
    expect(registered.id).toBe('claude');
    expect(() => registered.unregister()).not.toThrow();
  });

  it('rejects a declaration without id or displayName', () => {
    const handle = createPluginApi('harness-claude', '/tmp');
    expect(() =>
      handle.api.agents.experimental_registerPtyHarness({
        id: '',
        displayName: 'Claude Code',
        profiles: []
      })
    ).toThrow(/id and displayName/);
  });
});

describe('importServerFactory', () => {
  it('loads a TypeScript factory when jiti only exposes a default export', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-ts-factory-'));
    const entry = join(dir, 'server.ts');
    writeFileSync(
      entry,
      'export default function plugin() { return; }\n'
    );
    try {
      const factory = await importServerFactory(entry);
      expect(typeof factory).toBe('function');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('plugin services', () => {
  it('provides an SDK to another plugin through a shared registry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-services-'));
    try {
      const { createPluginServicesRegistry } = await import('@zana-ai/zcc-plugin-sdk/server');
      const registry = createPluginServicesRegistry();
      const alpha = createPluginApi('alpha', join(dir, 'alpha'), { services: registry });
      const beta = createPluginApi('beta', join(dir, 'beta'), { services: registry });
      alpha.api.services.provide({ ping: () => 'ok' });
      expect(await beta.api.services.has('alpha')).toBe(true);
      expect(await beta.api.services.has('missing')).toBe(false);
      expect(await beta.api.services.use<{ ping: () => string }>('alpha').ping()).toBe('ok');
      await alpha.dispose();
      await expect(beta.api.services.use<{ ping: () => string }>('alpha').ping()).rejects.toThrow(
        /unavailable/
      );
      await beta.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('agents.registerTool', () => {
  it('converts zod parameters, rejects reserved names, and refuses duplicates', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-tools-'));
    try {
      const handle = createPluginApi('demo', dir);
      handle.api.agents.registerTool({
        name: 'echo_tool',
        description: 'Echo',
        parameters: { type: 'object', properties: { q: { type: 'string' } } },
        execute: async (input) => input
      });
      expect(handle.agentTools[0]?.inputSchema).toMatchObject({ type: 'object' });
      expect(handle.agentTools[0]?.parse({ q: 'hi' })).toEqual({ ok: true, value: { q: 'hi' } });
      expect(() => handle.api.agents.registerTool({
        name: 'echo_tool',
        description: 'Echo again',
        parameters: { type: 'object' },
        execute: async () => undefined
      })).toThrow(/already registered/);
      expect(() => handle.api.agents.registerTool({
        name: 'inbox_push',
        description: 'shadow',
        parameters: { type: 'object' },
        execute: async () => undefined
      })).toThrow(/built-in ZCC tool/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('routes plugin status calls to onPluginStatus and keeps core messages on onNeedsConfiguration', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-status-'));
    try {
      const reported: Array<string | null> = [];
      const core: string[] = [];
      const handle = createPluginApi('demo', dir, {
        onPluginStatus: (message) => reported.push(message),
        onNeedsConfiguration: (message) => core.push(message)
      });
      handle.api.status.needsConfiguration('Sign in');
      handle.api.status.configured();
      expect(reported).toEqual(['Sign in', null]);
      expect(core).toEqual([]);

      const legacy: string[] = [];
      const fallback = createPluginApi('demo', dir, { onNeedsConfiguration: (message) => legacy.push(message) });
      fallback.api.status.needsConfiguration('Old host');
      fallback.api.status.configured();
      expect(legacy).toEqual(['Old host']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('accepts inputSchema as a deprecated alias and skips a cross-plugin collision', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-tools-alias-'));
    try {
      const seen: string[] = [];
      const handle = createPluginApi('demo', dir, {
        isAgentToolNameTaken: (name) => (name === 'shared_tool' ? 'other' : undefined),
        onNeedsConfiguration: (message) => seen.push(message)
      });
      handle.api.agents.registerTool({
        name: 'legacy_echo',
        description: 'Echo',
        inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
        execute: async (input) => input
      });
      expect(handle.agentTools[0]?.name).toBe('legacy_echo');
      handle.api.agents.registerTool({
        name: 'shared_tool',
        description: 'Taken',
        parameters: { type: 'object' },
        execute: async () => undefined
      });
      expect(handle.agentTools.map((tool) => tool.name)).toEqual(['legacy_echo']);
      expect(seen[0]).toMatch(/already registered by plugin "other"/);
      expect(() => handle.api.agents.registerTool({
        name: 'no_schema',
        description: 'Missing schema',
        execute: async () => undefined
      })).toThrow(/parameters must be a zod schema or a JSON-schema object/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('sdk.capabilities', () => {
  it('reports native hook capabilities from host-wired Modern provider surfaces', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-sdk-capabilities-'));
    const db = openDatabase(join(dir, 'data/zcc.sqlite'));
    upsertHost(db, { id: 'h1', name: 'Primary', hostKeyHash: 'hash', isPrimary: true });
    const claudeThread = createConversationThread(db, {
      projectId: 'p1',
      hostId: 'h1',
      providerId: 'claude-code'
    });
    const cursorThread = createConversationThread(db, {
      projectId: 'p1',
      hostId: 'h1',
      providerId: 'acp-cursor'
    });
    try {
      const handle = createPluginApi('demo', dir, {
        productContext: { db, hub: { emit: vi.fn() }, cliAgentOps: { get: vi.fn(async (id) => id === 'control-session'
          ? { ok: true, value: { id, profile: 'codex', capabilitySurface: { surface: 'pty', harness: 'codex', headless: false, hookBase: true } } }
          : { ok: false }) }, terminalSessions: new Map([
          ['pty-session', { profile: 'shell', capabilitySurface: { surface: 'pty', harness: 'codex', headless: false, hookBase: true } }],
          ['legacy-session', { profile: 'codex' }]
        ]) } as never,
        hostCall: vi.fn(),
        upsertInteraction: vi.fn()
      });
      const claudeResult = await handle.api.sdk.capabilities.forThread({ threadId: claudeThread.id });
      expect(claudeResult.capabilities).toEqual(
        expect.arrayContaining([
          { id: 'message-admission', available: true },
          { id: 'lifecycle-delivery', available: true },
          { id: 'project-rpc', available: true },
          { id: 'interactions', available: true }
        ])
      );
      expect(claudeResult.capabilities.find(c => c.id === 'tool-before-native')).toEqual({ id: 'tool-before-native', available: true });
      expect(claudeResult.capabilities.find(c => c.id === 'tool-after-native')).toMatchObject({ available: false });

      const ptyResult = await handle.api.sdk.capabilities.forThread({ threadId: 'pty-session' });
      expect(ptyResult.capabilities.find(c => c.id === 'tool-before-native')).toMatchObject({ available: true });
      expect(ptyResult.capabilities.find(c => c.id === 'tool-after-native')).toMatchObject({ available: false });
      const legacyResult = await handle.api.sdk.capabilities.forThread({ threadId: 'legacy-session' });
      expect(legacyResult.capabilities.find(c => c.id === 'tool-before-native')).toMatchObject({ available: false });
      const controlResult = await handle.api.sdk.capabilities.forThread({ threadId: 'control-session' });
      expect(controlResult.capabilities.find(c => c.id === 'tool-before-native')).toMatchObject({ available: true });
      expect(controlResult.capabilities.find(c => c.id === 'interactions')).toMatchObject({ available: false });

      const wired = createPluginApi('demo', dir, {
        productContext: { db, hub: { emit: vi.fn() }, terminalSessions: new Map([
          ['pty-session', { profile: 'shell', capabilitySurface: { surface: 'pty', harness: 'codex', headless: false, hookBase: true } }]
        ]) } as never,
        hostCall: vi.fn(),
        requestPluginInteraction: vi.fn()
      });
      expect((await wired.api.sdk.capabilities.forThread({ threadId: 'pty-session' })).capabilities.find(c => c.id === 'interactions')).toMatchObject({ available: true });
      await wired.dispose();

      const cursorResult = await handle.api.sdk.capabilities.forThread({ threadId: cursorThread.id });
      const cursorNativeTool = cursorResult.capabilities.find((c) => c.id === 'tool-before-native');
      expect(cursorNativeTool).toMatchObject({ available: false });
      expect(cursorNativeTool?.reason).toMatch(/acp-cursor/);
      const squadThread = createConversationThread(db, { projectId: 'p1', hostId: 'h1', providerId: 'claude-code', originPluginId: 'host-modern-squad' });
      const squadResult = await handle.api.sdk.capabilities.forThread({ threadId: squadThread.id });
      expect(squadResult.capabilities.find(capability => capability.id === 'tool-before-native'))
        .toEqual({ id: 'tool-before-native', available: true });
      expect(squadResult.capabilities.find(capability => capability.id === 'tool-after-native'))
        .toMatchObject({ available: false, reason: expect.stringContaining('modern/claude-code') });

      const executionResult = await handle.api.sdk.capabilities.forExecution({ executionId: 'exec-1' });
      expect(executionResult.capabilities.find((c) => c.id === 'tool-before-native')).toMatchObject({ available: false });
      expect(executionResult.capabilities.find((c) => c.id === 'tool-after-native')).toMatchObject({ available: false });

      await expect(handle.api.sdk.capabilities.forThread({ threadId: '' })).rejects.toThrow(/threadId is required/);
      await expect(handle.api.sdk.capabilities.forExecution({ executionId: '' })).rejects.toThrow(/executionId is required/);
      await handle.dispose();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports project-rpc/interactions as unavailable when no host wiring is provided', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-sdk-capabilities-bare-'));
    try {
      const bare = createPluginApi('bare', dir);
      const result = await bare.api.sdk.capabilities.forExecution({ executionId: 'exec-1' });
      expect(result.capabilities).toEqual(
        expect.arrayContaining([
          { id: 'message-admission', available: false, reason: 'no thread resolved' },
          { id: 'lifecycle-delivery', available: false, reason: 'no thread resolved' },
          { id: 'project-rpc', available: false, reason: 'Project RPC host wiring unavailable' },
          { id: 'interactions', available: false, reason: 'no thread resolved' }
        ])
      );
      await bare.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('machine plugin host API', () => {
  it('routes schema-validated calls and lifetime notifications without local fallback', async () => {
    const { z } = await import('zod');
    const dir = mkdtempSync(join(tmpdir(), 'plugin-machine-api-'));
    const hostCall = vi.fn().mockResolvedValue('ok');
    const handle = createPluginApi('fixture', dir, { hostCall });
    try {
      const client = handle.api.host.experimental_client({ contract: { ping: { input: z.string(), output: z.string() } } });
      const signal = new AbortController().signal;
      expect(await client.call('ping', 'input', { hostId: 'b', signal, timeoutMs: 50 })).toBe('ok');
      expect(hostCall).toHaveBeenCalledExactlyOnceWith('ping', 'input', 'b', signal, 50);
      await expect(client.call('missing', null)).rejects.toThrow('Unknown');
      await expect(client.call('ping', 3)).rejects.toThrow('validation');
      hostCall.mockResolvedValue(4); await expect(client.call('ping', 'x')).rejects.toThrow('validation');
      const exit = vi.fn(), changed = vi.fn();
      const offExit = client.experimental_onWorkerExit(exit), offSignal = client.experimental_onSignal('changed', changed);
      const identity = { pluginId: 'fixture', generation: 'g1', hostId: 'b' };
      await handle.emitHostEvent({ ...identity, kind: 'plugin.host.worker-exited' });
      await handle.emitHostEvent({ ...identity, kind: 'plugin.host.signal', signal: 'changed', payload: 7 });
      expect(exit).toHaveBeenCalledExactlyOnceWith({ hostId: 'b' });
      expect(changed).toHaveBeenCalledExactlyOnceWith({ hostId: 'b', payload: 7 });
      offExit(); offSignal();
      await handle.emitHostEvent({ ...identity, kind: 'plugin.host.worker-exited' }); expect(exit).toHaveBeenCalledOnce();
      await handle.dispose(); await handle.emitHostEvent({ ...identity, kind: 'plugin.host.signal' });
      expect(() => client.experimental_onWorkerExit(exit)).toThrow('stale');
      const legacy = createPluginApi('compat', dir);
      await expect(legacy.api.host.experimental_client().call('ping', null, { hostId: 'b' })).rejects.toThrow('Selected');
      await legacy.dispose();
    } finally { await handle.dispose(); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('responsiveness lifecycle contracts', () => {
  it('retains a live service cleanup and accepts services without cleanup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plugin-live-service-'));
    const handle = createPluginApi('fixture', dir), stop = vi.fn();
    try {
      handle.api.background.service('live', () => stop);
      handle.api.background.service('empty', () => undefined);
      await Promise.resolve();
      expect(stop).not.toHaveBeenCalled();
      await handle.dispose();
      expect(stop).toHaveBeenCalledOnce();
    } finally { await handle.dispose(); rmSync(dir, { recursive: true, force: true }); }
  });

  it('lists and deletes persisted keys and delivers settings changes despite a rejected listener', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plugin-storage-lifecycle-'));
    const handle = createPluginApi('fixture', dir);
    try {
      await handle.api.storage.kv.set('a', 1); await handle.api.storage.kv.set('b', 2);
      expect(await handle.api.storage.kv.list()).toEqual(['a', 'b']);
      await handle.api.storage.kv.delete('a'); expect(await handle.api.storage.kv.list('b')).toEqual(['b']);
      const settings = handle.api.settings.define({ flag: { type: 'boolean', label: 'Flag', default: false } });
      const changed = vi.fn();
      settings.onChange(() => { throw Error('broken listener'); }); settings.onChange(changed);
      await handle.setSettings({ flag: true }); expect(changed).toHaveBeenCalledWith({ flag: true });
    } finally { await handle.dispose(); rmSync(dir, { recursive: true, force: true }); }
  });

  it('stops a background service that settles after disposal and contains startup failures', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plugin-late-service-'));
    const handle = createPluginApi('fixture', dir), late = Promise.withResolvers<() => void>(), stop = vi.fn();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      handle.api.background.service('late', () => late.promise);
      handle.api.background.service('failed', async () => { throw Error('startup failed'); });
      await Promise.resolve(); await Promise.resolve();
      await handle.dispose(); late.resolve(stop); await Promise.resolve();
      expect(stop).toHaveBeenCalledOnce(); expect(log).toHaveBeenCalled();
    } finally { await handle.dispose(); log.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });

  it('serializes scheduled jobs and suppresses duplicate named runs within a minute', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plugin-serial-schedule-'));
    const handle = createPluginApi('fixture', dir), pending = Promise.withResolvers<void>();
    const callbacks: Array<() => void> = [];
    const interval = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void) => { callbacks.push(fn); return 1 as never; }) as never);
    const clear = vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => {});
    const job = vi.fn(() => pending.promise), named = vi.fn(async () => {});
    try {
      handle.api.background.schedule('* * * * *', job);
      handle.api.background.schedule('named', '* * * * *', named);
      callbacks[0](); callbacks[0](); expect(job).toHaveBeenCalledOnce();
      pending.resolve(); await Promise.resolve(); await Promise.resolve();
      callbacks[1](); await vi.waitFor(() => expect(named).toHaveBeenCalledOnce());
      await vi.waitFor(() => { callbacks[1](); expect(named).toHaveBeenCalledOnce(); });
      await handle.dispose(); callbacks[0](); expect(job).toHaveBeenCalledOnce();
    } finally { await handle.dispose(); interval.mockRestore(); clear.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });

  it('bounds synchronous factory loops and asynchronous factory startup', async () => {
    const { runFactoryTimeBoxed } = await import('./plugin-api.js');
    await runFactoryTimeBoxed(() => undefined, {} as never, 50);
    await expect(runFactoryTimeBoxed(() => { while (true) {} }, {} as never, 10)).rejects.toThrow(/timed out/);
    await expect(runFactoryTimeBoxed(() => new Promise(() => {}), {} as never, 10)).rejects.toThrow(/timed out/);
  });
});
