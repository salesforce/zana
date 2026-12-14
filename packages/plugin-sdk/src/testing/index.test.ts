import { describe, expect, it, vi } from 'vitest';
import { createFakePluginHost, PluginContextStaleError } from './index.js';

describe('createFakePluginHost', () => {
  it('stubs thread interaction list/resolve and revokes them on dispose', async () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: 'relay' });
    expect(await zcc.sdk.threads.interactions.list({ threadId: 't1' })).toEqual([]);
    const args = { threadId: 't1', interactionId: 'i1', resolution: { decision: 'deny' as const },
      actor: { kind: 'plugin-relayed-human' as const, pluginId: 'relay', externalUser: 'tenant/user' } };
    await expect(zcc.sdk.threads.interactions.resolve(args)).rejects.toThrow('not stubbed');
    harness.sdk.stub('threads.interactions.list', () => [{ id: 'i1', status: 'pending' }]);
    harness.sdk.stub('threads.interactions.resolve', input => ({ id: 'i1', status: 'resolved', resolution: (input as typeof args).resolution }));
    expect(await zcc.sdk.threads.interactions.list({ threadId: 't1' })).toEqual([{ id: 'i1', status: 'pending' }]);
    expect(await zcc.sdk.threads.interactions.resolve(args)).toEqual({ id: 'i1', status: 'resolved', resolution: args.resolution });
    expect(harness.sdk.callsTo('threads.interactions.resolve')).toEqual([[args], [args]]);
    await harness.dispose();
    await expect(zcc.sdk.threads.interactions.list({ threadId: 't1' })).rejects.toThrow('stale');
    await expect(zcc.sdk.threads.interactions.resolve(args)).rejects.toThrow('stale');
  });
  it('records a single connection provider and revokes it on disposal', async () => {
    const { zcc, harness } = createFakePluginHost();
    const provider = { owns: () => true, prepare: async () => ({ status: 'ready' as const }) };
    expect(() => zcc.sshConnections.register({} as never)).toThrow('Invalid');
    zcc.sshConnections.register(provider); expect(harness.sshConnections.provider).toBe(provider);
    expect(() => zcc.sshConnections.register(provider)).toThrow('already registered');
    await harness.dispose(); expect(harness.sshConnections.signal.aborted).toBe(true); expect(harness.sshConnections.provider).toBeNull();
    expect(() => zcc.sshConnections.register(provider)).toThrow('stale');
  });
  it('records rpc, kv, settings, and realtime', async () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: 'notes' });
    zcc.rpc.method('echo', (args) => args);
    await zcc.storage.kv.set('k', { n: 1 });
    zcc.realtime.publish('tick', { ok: true });
    const settings = zcc.settings.define({
      token: { type: 'string', label: 'Token', default: 'x' }
    });
    expect(await settings.get()).toEqual({ token: 'x' });
    harness.setSettings({ token: 'secret' });
    expect(await settings.get()).toEqual({ token: 'secret' });
    expect(() => harness.setSettings({ token: true as never })).toThrow(/expected string/);
    await expect(harness.callRpc('echo', { a: 1 })).resolves.toEqual({ a: 1 });
    expect(zcc.storage.database().transaction(() => 3)).toBe(3);
    expect(await zcc.storage.kv.get('k')).toEqual({ n: 1 });
    expect(harness.published).toEqual([{ event: 'tick', payload: { ok: true } }]);
  });

  it('records provider and pty-harness registrations', () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: 'notes' });
    const provider = zcc.agents.experimental_registerProvider({
      id: 'pi',
      displayName: 'Pi',
      capabilities: {
        supportsServiceTier: false,
        fork: 'checkpoint',
        supportsThreadArchive: false,
        supportsThreadRename: false,
        permissionModes: ['full']
      }
    });
    const pty = zcc.agents.experimental_registerPtyHarness({
      id: 'claude',
      displayName: 'Claude Code',
      profiles: [{ id: 'claude', label: 'Claude' }]
    });
    expect(harness.providers[0]?.id).toBe('pi');
    expect(harness.ptyHarnesses[0]?.id).toBe('claude');
    provider.unregister();
    pty.unregister();
    expect(harness.providers).toEqual([]);
    expect(harness.ptyHarnesses).toEqual([]);
  });

  it('parses registerTool parameters before execute', async () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: 'notes' });
    zcc.agents.registerTool({
      name: 'echo_tool',
      description: 'Echo',
      parameters: { type: 'object', properties: { q: { type: 'string' } } },
      execute: async (input) => input
    });
    await expect(harness.callAgentTool('echo_tool', { q: 'hi' })).resolves.toEqual({ q: 'hi' });
    expect(() => zcc.agents.registerTool({
      name: 'inbox_push',
      description: 'shadow',
      parameters: { type: 'object' },
      execute: async () => undefined
    })).toThrow(/built-in ZCC tool/);
  });

  it('runs a registered CLI command', async () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: 'notes' });
    zcc.cli.register({
      name: 'notes',
      summary: 'Notes CLI',
      async run(argv) {
        return { exitCode: 0, stdout: argv.join(' ') };
      }
    });
    await expect(harness.runCli(['list'])).resolves.toEqual({
      exitCode: 0,
      stdout: 'list',
      stderr: ''
    });
  });

  it('accepts a harness approval once, for exactly its binding', async () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: 'release' });
    const binding = { action: 'agent.publish', target: 'org', targetLabel: 'dev', subject: 'Help', revision: 'abc' };
    await expect(zcc.ui.experimental_consumeApproval({ token: 'fake-approval-1', binding })).resolves.toBe(false);
    const token = harness.approve(binding);
    await expect(zcc.ui.experimental_consumeApproval({ token, binding: { ...binding, revision: 'abd' } })).resolves.toBe(false);
    await expect(zcc.ui.experimental_consumeApproval({ token, binding })).resolves.toBe(true);
    await expect(zcc.ui.experimental_consumeApproval({ token, binding })).resolves.toBe(false);
    await expect(zcc.ui.experimental_consumeApproval(null as never)).resolves.toBe(false);
    expect(harness.approve(binding)).not.toBe(token);
  });

  it('exports stable approval aliases, defaults to unavailable and keeps scoped proof identity', async () => {
    const binding = { action: 'agent.activate', target: 'org', targetLabel: 'dev', subject: 'Agent', threadId: 't', invocationId: 'i' };
    const request = { binding, title: 'Activate' };
    const bare = createFakePluginHost();
    expect(await bare.zcc.ui.requestToolApproval(request)).toEqual({ approved: false, reason: 'unavailable' });
    const ask = vi.fn(async () => ({ approved: false as const, reason: 'denied' as const }));
    const { zcc, harness } = createFakePluginHost({ requestToolApproval: ask });
    for (const fn of [zcc.ui.requestToolApproval, zcc.ui.requestApproval, zcc.ui.experimental_requestApproval]) {
      expect(await fn(request)).toEqual({ approved: false, reason: 'denied' });
    }
    expect(ask).toHaveBeenCalledTimes(3);
    const token = harness.approve(binding);
    expect(await zcc.ui.consumeApproval({ token, binding: { ...binding, invocationId: 'other' } })).toBe(false);
    expect(await zcc.ui.consumeApproval({ token, binding })).toBe(true);
    expect(await zcc.ui.experimental_consumeApproval({ token, binding })).toBe(false);
    await harness.dispose();
    await expect(zcc.ui.requestToolApproval(request)).rejects.toThrow('stale');
  });

  it('poisons the api after dispose', async () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: 'gone' });
    await harness.dispose();
    expect(() => zcc.rpc.method('x', () => null)).toThrow(PluginContextStaleError);
  });

  it('shares a services registry across fake hosts and unregisters on dispose', async () => {
    const { createPluginServicesRegistry } = await import('../plugin-services.js');
    const registry = createPluginServicesRegistry();
    const alpha = createFakePluginHost({ pluginId: 'alpha', services: registry });
    const beta = createFakePluginHost({ pluginId: 'beta', services: registry });
    alpha.zcc.services.provide({ ping: () => 'alpha' });
    expect(await beta.zcc.services.has('alpha')).toBe(true);
    expect(await beta.zcc.services.use<{ ping: () => string }>('alpha').ping()).toBe('alpha');
    await alpha.harness.dispose();
    await expect(beta.zcc.services.use<{ ping: () => string }>('alpha').ping()).rejects.toThrow(
      /unavailable/
    );
  });
});

describe('collectTestPluginApp', () => {
  it('collects slots from a definePluginApp export', async () => {
    const { collectTestPluginApp } = await import('./app.js');
    const { definePluginApp } = await import('../app.js');
    const set = collectTestPluginApp(
      definePluginApp((app) => {
        app.slots.navPanel({ id: 'main', title: 'Notes', icon: 'FileText', component: () => null });
      }),
      'notes'
    );
    expect(set.navPanels[0]?.title).toBe('Notes');
    expect(set.pluginId).toBe('notes');
  });
});

describe('createFakePluginHost sdk stubs', () => {
  it('records prompt history requests and permits overriding the empty default', async () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: 'history-reader' });
    const args = { scope: 'project' as const, projectId: 'p1' };
    await expect(zcc.sdk.experimental_promptHistory.list(args)).resolves.toEqual({ entries: [], nextCursor: null });
    harness.sdk.stub('experimental_promptHistory.list', () => ({ entries: [], nextCursor: 'older-page' }));
    await expect(zcc.sdk.experimental_promptHistory.list(args)).resolves.toEqual({ entries: [], nextCursor: 'older-page' });
    expect(harness.sdk.callsTo('experimental_promptHistory.list')).toEqual([[args], [args]]);
  });

  it('throws until inbox and projects callbacks are wired', async () => {
    const bare = createFakePluginHost({ pluginId: 'bare' });
    await expect(bare.zcc.sdk.inbox.push({ projectId: 'p', comments: 'x' })).rejects.toThrow(/not available/);
    await expect(bare.zcc.sdk.projects.list()).rejects.toThrow(/not available/);
    await expect(bare.zcc.sdk.projects.setIcon({ projectId: 'p1', icon: 'Cloud' })).rejects.toThrow(/not available/);
    const setProjectIcon = vi.fn(async () => undefined);
    const iconHost = createFakePluginHost({ setProjectIcon });
    await iconHost.zcc.sdk.projects.setIcon({ projectId: 'p1', icon: 'Cloud' });
    expect(setProjectIcon).toHaveBeenCalledWith({ projectId: 'p1', icon: 'Cloud' });
    const wired = createFakePluginHost({
      pluginId: 'wired',
      pushInbox: async (args) => ({ id: `inb:${args.projectId}` }),
      listProjects: async () => [{ id: 'p1', name: 'A' }]
    });
    await expect(wired.zcc.sdk.inbox.push({ projectId: 'p1', comments: 'hi' })).resolves.toEqual({
      id: 'inb:p1'
    });
    await expect(wired.zcc.sdk.projects.list()).resolves.toEqual([{ id: 'p1', name: 'A' }]);
  });

  it('throws until thread archive fork and unarchive callbacks are wired', async () => {
    const bare = createFakePluginHost({ pluginId: 'bare' });
    await expect(bare.zcc.sdk.threads.archive({ threadId: 't1' })).rejects.toThrow(/not available/);
    const wired = createFakePluginHost({
      pluginId: 'wired',
      archiveThread: async (args) => ({ id: args.threadId }),
      forkThread: async (args) => ({ id: `fork:${args.threadId}` }),
      unarchiveThread: async (args) => ({ id: args.threadId })
    });
    await expect(wired.zcc.sdk.threads.archive({ threadId: 't1' })).resolves.toEqual({ id: 't1' });
    await expect(wired.zcc.sdk.threads.fork({ threadId: 't1' })).resolves.toEqual({ id: 'fork:t1' });
    await expect(wired.zcc.sdk.threads.unarchive({ threadId: 't1' })).resolves.toEqual({ id: 't1' });
  });

  it('wires plugin metadata get and update when callbacks are provided', async () => {
    const bare = createFakePluginHost({ pluginId: 'bare' });
    await expect(bare.zcc.sdk.threads.getPluginMetadata({ threadId: 't1' })).rejects.toThrow(/not available/);
    const wired = createFakePluginHost({
      pluginId: 'wired',
      getPluginMetadata: async (args) => ({ pluginId: args.pluginId ?? 'wired', threadId: args.threadId }),
      updatePluginMetadata: async (args) => ({ ...(args.set ?? {}), threadId: args.threadId })
    });
    await expect(wired.zcc.sdk.threads.getPluginMetadata({ threadId: 't1' })).resolves.toEqual({
      pluginId: 'wired',
      threadId: 't1'
    });
    await expect(wired.zcc.sdk.threads.updatePluginMetadata({
      threadId: 't1',
      set: { ticket: 'W-1' }
    })).resolves.toEqual({ ticket: 'W-1', threadId: 't1' });
  });

  it('lists hidden forks and queued messages when callbacks are wired', async () => {
    const wired = createFakePluginHost({
      pluginId: 'wired',
      forkThread: async (args) => ({ id: `fork:${args.threadId}` }),
      listThreads: async () => [{
        id: 'thr-h',
        projectId: 'p1',
        hostId: 'h1',
        environmentId: 'e1',
        providerId: 'codex',
        status: 'idle',
        originKind: 'fork',
        originPluginId: 'wired',
        visibility: 'hidden',
        archivedAt: null,
        createdAt: 1,
        parentThreadId: 't1'
      }],
      listQueuedMessages: async () => [{ id: 'qm-1' }],
      createQueuedMessage: async () => ({ id: 'qm-2' })
    });
    await expect(wired.zcc.sdk.threads.fork({ sourceThreadId: 't1', visibility: 'hidden' })).resolves.toEqual({
      id: 'fork:t1'
    });
    await expect(wired.zcc.sdk.threads.list({ includeHidden: true })).resolves.toHaveLength(1);
    await expect(wired.zcc.sdk.threads.queuedMessages.list({ threadId: 't1' })).resolves.toEqual([{ id: 'qm-1' }]);
    await expect(wired.zcc.sdk.threads.queuedMessages.create({
      threadId: 't1',
      input: [],
      senderThreadId: 'thr-h'
    })).resolves.toEqual({ id: 'qm-2' });
  });

  it('wires stop, output, files, and environments when callbacks are provided', async () => {
    const wired = createFakePluginHost({
      pluginId: 'wired',
      stopThread: async () => ({ ok: true as const }),
      threadOutput: async () => ({ output: 'done' }),
      defaultExecutionOptions: async () => ({
        model: 'opus',
        reasoningLevel: 'medium',
        permissionMode: 'accept-edits'
      }),
      getEnvironment: async () => ({
        id: 'e1',
        projectId: 'p1',
        hostId: 'h1',
        path: '/tmp/ws'
      }),
      readWorkspaceFile: async () => ({
        content: 'export const meta = {}',
        contentEncoding: 'utf8' as const,
        sizeBytes: 22
      }),
      listProviders: async () => [{ id: 'claude-code', available: true }],
      loadProviderModels: async () => ({
        models: [],
        selectedOnlyModels: [],
        modelLoadError: null
      })
    });
    await expect(wired.zcc.sdk.threads.stop({ threadId: 't1' })).resolves.toEqual({ ok: true });
    await expect(wired.zcc.sdk.threads.output({ threadId: 't1' })).resolves.toEqual({ output: 'done' });
    await expect(wired.zcc.sdk.threads.defaultExecutionOptions({ threadId: 't1' })).resolves.toMatchObject({
      model: 'opus'
    });
    await expect(wired.zcc.sdk.environments.get({ environmentId: 'e1' })).resolves.toMatchObject({
      path: '/tmp/ws'
    });
    await expect(wired.zcc.sdk.files.read({
      hostId: 'h1',
      path: '/tmp/ws/.zcc/workflows/a.js',
      rootPath: '/tmp/ws'
    })).resolves.toMatchObject({ contentEncoding: 'utf8' });
    await expect(wired.zcc.sdk.providers.list()).resolves.toEqual([{ id: 'claude-code', available: true }]);
  });
});

it('records assistant and scoped inbox calls, with unavailable defaults', async () => {
  const { zcc, harness } = createFakePluginHost({ pluginId: 'reader' });
  expect(zcc.sdk.assistant.models).toEqual(['haiku', 'gpt-5.4-mini']);
  await expect(zcc.sdk.assistant.complete({ instructions: 'classify', prompt: 'hi' })).rejects.toThrow(/not available/);
  await expect(zcc.sdk.inbox.search({ projectIds: ['p1'] })).rejects.toThrow(/not available/);
  await expect(zcc.sdk.inbox.read({ projectIds: ['p1'], entryId: 'r' })).rejects.toThrow(/not available/);
  harness.sdk.stub('assistant.complete', () => ({ text: 'answer' }));
  harness.sdk.stub('inbox.search', () => ({ entries: [], hasMore: false }));
  harness.sdk.stub('inbox.read', () => ({ content: 'report', truncated: false }));
  expect(await zcc.sdk.assistant.complete({ instructions: 'classify', prompt: 'hi' })).toEqual({ text: 'answer' });
  expect(await zcc.sdk.inbox.search({ projectIds: ['p1'] })).toEqual({ entries: [], hasMore: false });
  expect(await zcc.sdk.inbox.read({ projectIds: ['p1'], entryId: 'r' })).toEqual({ content: 'report', truncated: false });
  expect(harness.sdk.callsTo('inbox.read')).toEqual([[{ projectIds: ['p1'], entryId: 'r' }], [{ projectIds: ['p1'], entryId: 'r' }]]);
});

describe('createFakePluginHost personas, teams, and admission/tool-policy hooks', () => {
  it('exposes registered personas and teams on the harness', () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: 'notes' });
    zcc.agents.registerPersonas([{ id: 'notes:reviewer', name: 'Reviewer' }]);
    zcc.agents.registerTeams([{ id: 'notes:squad', name: 'Squad', slots: [{ personaId: 'notes:reviewer' }] }]);
    expect(harness.registeredPersonas).toMatchObject([{ id: 'notes:reviewer' }]);
    expect(harness.registeredTeams).toMatchObject([{ id: 'notes:squad' }]);
  });

  it('invokes the registered dispatch-admission handler via the harness', async () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: 'notes' });
    expect(await harness.evaluateDispatchAdmission({
      dispatchId: 'd1',
      threadId: 't1',
      projectId: 'p1',
      generation: 1
    })).toBeNull();
    zcc.hooks.on(async (request) => ({
      action: 'wait',
      reason: `waiting on ${request.dispatchId}`,
      overrideable: true
    }));
    await expect(harness.evaluateDispatchAdmission({
      dispatchId: 'd1',
      threadId: 't1',
      projectId: 'p1',
      generation: 1
    })).resolves.toEqual({ action: 'wait', reason: 'waiting on d1', overrideable: true });
  });

  it('invokes the registered native-tool-policy handler via the harness', async () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: 'notes' });
    expect(await harness.evaluateToolPolicy({
      invocationId: 'i1',
      threadId: 't1',
      projectId: 'p1',
      providerId: 'claude-code',
      toolName: 'bash',
      input: {}
    })).toBeNull();
    zcc.hooks.onToolPolicy(async (request) => (
      request.toolName === 'bash' ? { action: 'deny', reason: 'no shells' } : { action: 'allow' }
    ));
    await expect(harness.evaluateToolPolicy({
      invocationId: 'i1',
      threadId: 't1',
      projectId: 'p1',
      providerId: 'claude-code',
      toolName: 'bash',
      input: {}
    })).resolves.toEqual({ action: 'deny', reason: 'no shells' });
});
});

describe('createFakePluginHost storage.backupDatabase', () => {
  it('validates, records metadata-only backups and honours abort', async () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: 'notes' });
    const backup = await zcc.storage.backupDatabase({ name: 'nightly' });
    expect(backup).toMatchObject({ backupId: 'fake-backup-1', name: 'nightly', path: '/fake-plugin-data/notes/backups/nightly.db' });
    expect(harness.backups).toEqual([backup]);
    await expect(zcc.storage.backupDatabase({ name: '../escape' })).rejects.toMatchObject({ code: 'invalid' });
    const controller = new AbortController(); controller.abort();
    await expect(zcc.storage.backupDatabase({ name: 'x', signal: controller.signal })).rejects.toMatchObject({ code: 'aborted' });
  });

  it('delegates to a supplied implementation', async () => {
    const real = vi.fn(async () => ({ backupId: 'b', name: 'n', path: '/p', bytes: 1, sha256: 'f'.repeat(64), createdAt: 1 }));
    const { zcc, harness } = createFakePluginHost({ backupDatabase: real });
    await expect(zcc.storage.backupDatabase({ name: 'n' })).resolves.toMatchObject({ backupId: 'b' });
    expect(real).toHaveBeenCalledWith({ name: 'n' });
    expect(harness.backups).toHaveLength(1);
  });
});
