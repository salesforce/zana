import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createCommandRuntime, dispatchHostCommand, type ThreadWorkInput } from './command-dispatch.js';
import { HostCommandError } from './host-command-error.js';
import { MachineEnvironment } from './machine-environment.js';
import { handleHostRpcRequest } from './command-router.js';
import type { PromptInput } from '@zana-ai/zcc-domain/thread-runtime';
import { HOST_RPC_PROTOCOL_VERSION } from '@zana-ai/zcc-contracts/host-rpc';
import { hostDaemonOnlineRpcResponseMessageSchema, parseHostDaemonCommandResultForCommand } from '@zana-ai/zcc-host-daemon-contract';

function prompt(...chunks: string[]): PromptInput[] {
  return chunks.map((text) => ({ type: 'text' as const, text, mentions: [] }));
}

const installedClaude = {
  providers: [{
    family: 'claude',
    label: 'Claude Code',
    binary: process.execPath,
    enabled: true,
    alwaysEnabled: true,
    installed: true,
    installHint: 'install claude'
  }]
};

describe('host command dispatch', () => {
  it('inspects and registers machine folders through RPC and retains their identity after restart', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'zcc-catalogue-dispatch-')));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const folder = join(root, 'project'); mkdirSync(folder);
    const dataDir = join(root, 'data');
    const runtime = createCommandRuntime({ dataDir });
    await expect(dispatchHostCommand(runtime, { type: 'host.inspect_directories', paths: [folder, join(root, 'missing')] }))
      .resolves.toEqual({ directories: [
        { requestedPath: folder, path: folder, status: 'ready' },
        { requestedPath: join(root, 'missing'), path: null, status: 'missing' }
      ] });
    const command = { type: 'project.catalogue.register' as const, projects: [{ path: folder, name: 'My project' }] };
    const registered = await dispatchHostCommand(runtime, command) as { projects: Array<{ id: string; path: string; name: string }> };
    expect(registered.projects).toEqual([{ id: expect.any(String), path: folder, name: 'My project' }]);
    await expect(dispatchHostCommand(runtime, command)).resolves.toEqual(registered);
    const restarted = createCommandRuntime({ dataDir });
    await expect(dispatchHostCommand(restarted, { type: 'project.catalogue.list', offset: 0, limit: 100 }))
      .resolves.toMatchObject({ projects: registered.projects, nextOffset: null });
    await expect(dispatchHostCommand(restarted, { type: 'project.catalogue.register', projects: [{ path: join(root, 'missing') }] }))
      .rejects.toThrow('Project folder is unavailable');
  });

  it('publishes successful clones in the machine catalogue and preserves them when another clone fails', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'zcc-clone-catalogue-dispatch-')));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const source = join(root, 'source.git');
    expect(spawnSync('git', ['init', '--bare', source]).status).toBe(0);
    const runtime = createCommandRuntime({ dataDir: join(root, 'data') });
    const command = { type: 'project.clone' as const, remoteUrl: source, projectSlug: 'cloned' };
    const cloned = await dispatchHostCommand(runtime, command) as { path: string };
    expect(cloned.path).toBe(join(root, 'data', 'checkouts', 'cloned'));
    const catalogue = await dispatchHostCommand(runtime, { type: 'project.catalogue.list', offset: 0, limit: 100 });
    expect(catalogue).toMatchObject({ projects: [{ path: cloned.path, name: 'cloned' }] });
    await expect(dispatchHostCommand(runtime, command)).rejects.toMatchObject({ code: 'clone_target_exists' });
    await expect(dispatchHostCommand(runtime, { type: 'project.catalogue.list', offset: 0, limit: 100 })).resolves.toEqual(catalogue);
  });

  it('dispatches native skill discovery with author restrictions and rejects an unconfined relative cwd', async () => {
    const project = mkdtempSync(join(tmpdir(), 'zcc-native-dispatch-'));
    onTestFinished(() => rmSync(project, { recursive: true, force: true }));
    const root = join(project, '.fixture/skills/review');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'SKILL.md'), '---\nname: review\nuser-invocable: false\ndisable-model-invocation: true\n---\nReview');
    const runtime = createCommandRuntime({});
    const command = { type: 'host.list_commands' as const, providerId: 'fixture', cwd: project,
      nativeSkillRoots: { project: ['.fixture/skills'] } };
    await expect(dispatchHostCommand(runtime, command)).resolves.toMatchObject({
      commands: [{ name: 'review', source: 'skill', origin: 'project', userInvocable: false,
        disableModelInvocation: true, filePath: join(root, 'SKILL.md') }], diagnostics: []
    });
    await expect(dispatchHostCommand(runtime, { ...command, cwd: 'relative/path' })).rejects.toThrow('cwd must be absolute');
  });
  it('dispatches host.mcp_catalogue to the bounded catalogue builder (entries + notes only)', async () => {
    const runtime = createCommandRuntime({});
    const result = (await dispatchHostCommand(runtime, { type: 'host.mcp_catalogue' })) as { entries: unknown[]; notes: unknown[] };
    expect(Array.isArray(result.entries)).toBe(true);
    expect(Array.isArray(result.notes)).toBe(true);
    expect(Object.keys(result).sort()).toEqual(['entries', 'notes']);
  });
  it('rejects a missing unmanaged path without crashing', async () => {
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude
    });
    await expect(dispatchHostCommand(runtime, {
      type: 'environment.provision',
      environmentId: randomUUID(),
      workspaceProvisionType: 'unmanaged',
      path: join(tmpdir(), 'zcc-missing-env', randomUUID())
    })).rejects.toMatchObject({ code: 'path_not_found' });
    expect(runtime.lanes.size).toBe(0);
  });

  it('restores a workspace for concurrent fork starts on a fresh host runtime', async () => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'zcc-fork-restore-')));
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
    const startWork = vi.fn(async (_input: ThreadWorkInput) => ({ providerThreadId: 'new-session' }));
    const runtime = createCommandRuntime({ startWork, verifyProviders: async () => installedClaude });
    const environmentId = randomUUID();
    const start = {
      type: 'thread.start' as const, threadId: randomUUID(), environmentId,
      projectId: 'proj-1', providerId: 'claude', providerThreadId: 'source-session', cwd, input: prompt('continue')
    };
    await expect(dispatchHostCommand(runtime, start)).rejects.toMatchObject({ code: 'environment_not_ready' });
    const existingEnvironment = { path: cwd, workspaceProvisionType: 'managed-worktree' as const };
    const restored = { ...start, existingEnvironment };
    const sibling = { ...restored, threadId: randomUUID() };
    await expect(Promise.all([dispatchHostCommand(runtime, restored), dispatchHostCommand(runtime, sibling)]))
      .resolves.toEqual([expect.objectContaining({ threadId: start.threadId, providerThreadId: 'new-session' }),
        expect.objectContaining({ threadId: sibling.threadId, providerThreadId: 'new-session' })]);
    expect(runtime.environments.get(environmentId)).toEqual(existingEnvironment);
    expect(runtime.lanes.size).toBe(0);
    expect(startWork).toHaveBeenCalledTimes(2);
    expect(startWork).toHaveBeenCalledWith(expect.objectContaining({ cwd, providerThreadId: 'source-session' }));
    expect(startWork.mock.calls[0][0]).not.toHaveProperty('existingEnvironment');
    await expect(dispatchHostCommand(runtime, { ...restored, threadId: randomUUID(), cwd: tmpdir() }))
      .rejects.toMatchObject({ code: 'cwd-escape' });
  });

  it('rejects a missing, redirected, or non-directory persisted workspace', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'zcc-fork-missing-')));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const link = join(root, 'redirected');
    symlinkSync(root, link, 'junction');
    const file = join(root, 'file');
    writeFileSync(file, '');
    const startWork = vi.fn();
    const runtime = createCommandRuntime({ startWork, verifyProviders: async () => installedClaude });
    const environmentId = randomUUID();
    for (const path of [join(root, 'missing'), link, file, '.']) {
      await expect(dispatchHostCommand(runtime, {
        type: 'thread.start', threadId: randomUUID(), environmentId, projectId: 'proj-1', providerId: 'claude',
        input: prompt('continue'), existingEnvironment: { path, workspaceProvisionType: 'unmanaged' }
      })).rejects.toMatchObject({ code: 'environment_not_ready' });
    }
    expect(startWork).not.toHaveBeenCalled();
    expect(runtime.environments.has(environmentId)).toBe(false);
    expect(runtime.lanes.size).toBe(0);
  });

  it('forwards peer packets only to independently resolved local app and fails closed without it', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      const response = new Response('{"ok":true}', { status: 200 });
      Object.defineProperty(response, 'url', { value: url });
      return response;
    });
    const runtime = createCommandRuntime({ resolveLocalPeerApp: () => 18780, peerForwardFetch: fetchFn as typeof fetch });
    const command = {
      protocolVersion: 2 as const, pairId: 'pair-a', senderId: 'peer-a', recipientId: 'peer-b',
      pluginId: 'plugin-a', scope: 'opaque-repo-1', route: '/api/v1/peer/plugin-a/handshake', httpMethod: 'POST' as const,
      payloadHash: createHash('sha256').update('{}').digest('hex'), signature: 'a'.repeat(43),
      nonce: 'b'.repeat(16), issuedAt: Date.now(), epoch: 1,
      type: 'peer.forward' as const, method: 'handshake', body: '{}', timeoutMs: 1_000
    };
    onTestFinished(() => runtime.peerForwarder!.close());
    const { type: _type, method: _method, body: _body, timeoutMs: _timeout, ...envelope } = command;
    await expect(dispatchHostCommand(runtime, command)).resolves.toEqual({ status: 200, body: '{"ok":true}' });
    expect(fetchFn).toHaveBeenCalledWith('http://127.0.0.1:18780/api/v1/peer/plugin-a/handshake', expect.objectContaining({
      method: 'POST', body: '{}', redirect: 'error', credentials: 'omit', headers: {
        'content-type': 'application/json', 'x-zcc-peer-envelope': Buffer.from(JSON.stringify(envelope)).toString('base64url')
      }
    }));
    await expect(dispatchHostCommand(createCommandRuntime({ peerForwardFetch: fetchFn as typeof fetch }), command))
      .rejects.toMatchObject({ code: 'peer_app_unavailable' });
    await expect(dispatchHostCommand(runtime, { ...command, method: '../escape' })).rejects.toMatchObject({ code: 'invalid_request' });
    for (const patch of [{ protocolVersion: 1 }, { recipientId: command.senderId }, { pluginId: 'plugin-b' },
      { method: 'apply' }, { route: '/api/v1/peer/plugin-b/handshake' }, { envelope }, { scope: undefined }]) {
      await expect(dispatchHostCommand(runtime, { ...command, ...patch })).rejects.toMatchObject({ code: 'invalid_request' });
    }
    runtime.peerForwarder!.close();
    await expect(dispatchHostCommand(runtime, command)).rejects.toMatchObject({ code: 'peer_forward_closed' });
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it('fails closed for peer.forward without a forwarder and rejects peer.control on the dispatch path', async () => {
    const runtime = createCommandRuntime({});
    delete (runtime as { peerForwarder?: unknown }).peerForwarder;
    await expect(dispatchHostCommand(runtime, { type: 'peer.forward' } as never))
      .rejects.toMatchObject({ code: 'peer_app_unavailable' });
    await expect(dispatchHostCommand(runtime, { type: 'peer.control' } as never))
      .rejects.toMatchObject({ code: 'capability_denied' });
  });

  it('starts a thread after unmanaged provision when the provider CLI is present', async () => {
    const project = mkdtempSync(join(tmpdir(), 'zcc-thread-proj-'));
    const startedWork: Array<{ cwd: string; input: PromptInput[]; providerId: string }> = [];
    const resizedWork: Array<{ threadId: string; cols: number; rows: number }> = [];
    const writtenWork: Array<{ threadId: string; data: string }> = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      startWork: async (input) => {
        startedWork.push({ cwd: input.cwd, input: input.input, providerId: input.providerId });
      },
      resizeWork: async (input) => {
        resizedWork.push(input);
      },
      writeWork: async (input) => {
        writtenWork.push(input);
      }
    });
    const environmentId = randomUUID();
    const threadId = randomUUID();
    const provisioned = await dispatchHostCommand(runtime, {
      type: 'environment.provision',
      environmentId,
      workspaceProvisionType: 'unmanaged',
      path: project
    }) as { path: string; isGitRepo: boolean; transcript: unknown[] };
    expect(provisioned.path).toBeTruthy();
    expect(provisioned.isGitRepo).toBe(false);
    expect(Array.isArray(provisioned.transcript)).toBe(true);
    expect(runtime.lanes.size).toBe(0);
    const started = await dispatchHostCommand(runtime, {
      type: 'thread.start',
      threadId,
      environmentId,
      projectId: 'proj-1',
      providerId: 'claude',
      input: prompt('hello')
    }) as { started: boolean };
    expect(started.started).toBe(true);
    expect(startedWork).toEqual([{
      cwd: provisioned.path,
      input: prompt('hello'),
      providerId: 'claude'
    }]);
    const resized = await dispatchHostCommand(runtime, {
      type: 'thread.resize',
      threadId,
      cols: 120,
      rows: 40
    }) as { resized: boolean };
    expect(resized.resized).toBe(true);
    expect(resizedWork).toEqual([{ threadId, cols: 120, rows: 40 }]);
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.input',
      threadId,
      data: '\x03'
    })).resolves.toMatchObject({ accepted: true });
    expect(writtenWork).toEqual([{ threadId, data: '\x03' }]);
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.stop',
      threadId
    })).resolves.toMatchObject({ stopped: true });
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.resize',
      threadId: randomUUID(),
      cols: 80,
      rows: 24
    })).rejects.toMatchObject({ code: 'unknown_thread' });
  });

  it('starts a shell thread with an empty prompt', async () => {
    const project = mkdtempSync(join(tmpdir(), 'zcc-thread-shell-'));
    const startedWork: Array<{ providerId: string; input: PromptInput[] }> = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      startWork: async (input) => {
        startedWork.push({ providerId: input.providerId, input: input.input });
      }
    });
    const environmentId = randomUUID();
    await dispatchHostCommand(runtime, {
      type: 'environment.provision',
      environmentId,
      workspaceProvisionType: 'unmanaged',
      path: project
    });
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.start',
      threadId: randomUUID(),
      environmentId,
      projectId: 'proj-1',
      providerId: 'shell',
      input: []
    })).resolves.toMatchObject({ started: true });
    expect(startedWork).toEqual([{ providerId: 'shell', input: [] }]);
  });

  it('forwards clientRequestId from thread.start into startWork', async () => {
    const project = mkdtempSync(join(tmpdir(), 'zcc-thread-creq-'));
    const startedWork: Array<{ clientRequestId?: string }> = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      startWork: async (input) => {
        startedWork.push({ clientRequestId: input.clientRequestId });
      }
    });
    const environmentId = randomUUID();
    await dispatchHostCommand(runtime, {
      type: 'environment.provision',
      environmentId,
      workspaceProvisionType: 'unmanaged',
      path: project
    });
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.start',
      threadId: randomUUID(),
      environmentId,
      projectId: 'proj-1',
      providerId: 'claude',
      input: prompt('/plan inspect'),
      clientRequestId: 'creq_23456789ab'
    })).resolves.toMatchObject({ started: true });
    expect(startedWork).toEqual([{ clientRequestId: 'creq_23456789ab' }]);
  });

  it.each([true, false])('returns the provider-reported sessionRestorable=%s from thread.start', async (reported) => {
    const project = mkdtempSync(join(tmpdir(), 'zcc-thread-restorable-'));
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      startWork: async () => ({ providerThreadId: 'prov-1', sessionRestorable: reported })
    });
    const environmentId = randomUUID();
    await dispatchHostCommand(runtime, { type: 'environment.provision', environmentId, workspaceProvisionType: 'unmanaged', path: project });
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.start', threadId: randomUUID(), environmentId, projectId: 'proj-1', providerId: 'claude', input: prompt('hi')
    })).resolves.toEqual({ threadId: expect.any(String), started: true, providerThreadId: 'prov-1', sessionRestorable: reported });
  });

  it('omits sessionRestorable from thread.start when the runtime does not report it', async () => {
    const project = mkdtempSync(join(tmpdir(), 'zcc-thread-norestorable-'));
    const runtime = createCommandRuntime({ verifyProviders: async () => installedClaude, startWork: async () => ({ providerThreadId: 'prov-1' }) });
    const environmentId = randomUUID();
    await dispatchHostCommand(runtime, { type: 'environment.provision', environmentId, workspaceProvisionType: 'unmanaged', path: project });
    const result = await dispatchHostCommand(runtime, {
      type: 'thread.start', threadId: randomUUID(), environmentId, projectId: 'proj-1', providerId: 'claude', input: prompt('hi')
    });
    expect(result).not.toHaveProperty('sessionRestorable');
  });

  it('forwards remote reconnect fields into startWork', async () => {
    const project = mkdtempSync(join(tmpdir(), 'zcc-thread-remote-'));
    const started: Array<{ remote?: unknown; reconnectTmuxId?: string }> = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      startWork: async (input) => {
        started.push({ remote: input.remote, reconnectTmuxId: input.reconnectTmuxId });
      }
    });
    const environmentId = randomUUID();
    const threadId = randomUUID();
    await dispatchHostCommand(runtime, {
      type: 'environment.provision',
      environmentId,
      workspaceProvisionType: 'unmanaged',
      path: project
    });
    await dispatchHostCommand(runtime, {
      type: 'thread.start',
      threadId,
      environmentId,
      projectId: 'proj-1',
      providerId: 'claude',
      input: [],
      remote: { host: 'box.example', user: 'me', remotePath: '/src' },
      reconnectTmuxId: threadId,
      resume: true
    });
    expect(started).toEqual([{
      remote: { host: 'box.example', user: 'me', remotePath: '/src' },
      reconnectTmuxId: threadId
    }]);
  });

  it('forwards remoteToolProxy into startWork without spawning ssh -t', async () => {
    const project = mkdtempSync(join(tmpdir(), 'zcc-thread-proxy-'));
    const started: Array<{ remoteToolProxy?: boolean; remote?: unknown; cwd: string }> = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      startWork: async (input) => {
        started.push({
          remoteToolProxy: input.remoteToolProxy,
          remote: input.remote,
          cwd: input.cwd
        });
      }
    });
    const environmentId = randomUUID();
    await dispatchHostCommand(runtime, {
      type: 'environment.provision',
      environmentId,
      workspaceProvisionType: 'unmanaged',
      path: project
    });
    await dispatchHostCommand(runtime, {
      type: 'thread.start',
      threadId: randomUUID(),
      environmentId,
      projectId: 'proj-1',
      providerId: 'claude',
      input: prompt('hello'),
      cwd: project,
      remote: { host: 'box.example', user: 'me', remotePath: '/src' },
      remoteToolProxy: true
    });
    expect(started).toHaveLength(1);
    expect(started[0]?.remoteToolProxy).toBe(true);
    expect(started[0]?.remote).toEqual({ host: 'box.example', user: 'me', remotePath: '/src' });
    expect(started[0]?.cwd).toBe(realpathSync(project));
  });

  it('lists a seeded library file and rejects a path escape', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zcc-lib-root-'));
    writeFileSync(join(root, 'note.md'), '# hello\n');
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude
    });
    const listed = await dispatchHostCommand(runtime, {
      type: 'host.list_files',
      roots: [root]
    }) as { files: Array<{ relPath: string }> };
    expect(listed.files.some((file) => file.relPath === 'note.md')).toBe(true);
    await expect(dispatchHostCommand(runtime, {
      type: 'host.read_file',
      root,
      relPath: '../secret'
    })).rejects.toBeInstanceOf(HostCommandError);
  });

  it('rejects a shared range read after the registered root becomes a link to another directory', async () => {
    const temp = realpathSync(mkdtempSync(join(tmpdir(), 'zcc-pinned-root-')));
    onTestFinished(() => rmSync(temp, { recursive: true, force: true }));
    const root = join(temp, 'registered');
    const other = join(temp, 'other');
    mkdirSync(root);
    mkdirSync(other);
    writeFileSync(join(root, 'a'), 'ok');
    writeFileSync(join(other, 'a'), 'private');
    const runtime = createCommandRuntime({ verifyProviders: async () => installedClaude });
    const read = () => dispatchHostCommand(runtime, {
      type: 'host.read_file', root, relPath: 'a',
      byteRange: { offset: 0, length: 8, requireCanonicalRoot: true }
    });
    await expect(read()).resolves.toMatchObject({ content: 'b2s=', totalBytes: 2 });
    rmSync(root, { recursive: true });
    symlinkSync(other, root, 'junction');
    await expect(read()).rejects.toBeInstanceOf(HostCommandError);
  });

  it('reads text as utf8 and images and PDFs as base64', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zcc-read-file-'));
    writeFileSync(join(root, 'note.md'), '# hello\n');
    writeFileSync(join(root, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude
    });
    await expect(dispatchHostCommand(runtime, {
      type: 'host.read_file',
      root,
      relPath: 'note.md'
    })).resolves.toEqual({ content: '# hello\n', encoding: 'utf8' });
    const image = await dispatchHostCommand(runtime, {
      type: 'host.read_file',
      root,
      relPath: 'shot.png'
    }) as { content: string; encoding: string };
    expect(image.encoding).toBe('base64');
    expect(Buffer.from(image.content, 'base64')).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
    const pdfBytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from([0xff, 0x80, 0x00, 0xfe])]);
    writeFileSync(join(root, 'report.PDF'), pdfBytes);
    const pdf = await dispatchHostCommand(runtime, { type: 'host.read_file', root, relPath: 'report.PDF' }) as { content: string; encoding: string };
    expect(pdf.encoding).toBe('base64');
    expect(Buffer.from(pdf.content, 'base64')).toEqual(pdfBytes);
    const ranged = await dispatchHostCommand(runtime, {
      type: 'host.read_file', root, relPath: 'shot.png', byteRange: { offset: 1, length: 3 }
    });
    expect(ranged).toEqual({ content: Buffer.from([0x50, 0x4e, 0x47]).toString('base64'), encoding: 'base64', totalBytes: 6 });
    await expect(dispatchHostCommand(runtime, {
      type: 'host.read_file', root, relPath: '../outside.mp4', byteRange: { offset: 0, length: 1 }
    })).rejects.toBeInstanceOf(HostCommandError);
  });

  it('lists a single directory and skips denied names', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zcc-listdir-'));
    writeFileSync(join(root, 'note.md'), '# hello\n');
    mkdirSync(join(root, 'apps'));
    mkdirSync(join(root, 'node_modules'));
    writeFileSync(join(root, 'node_modules', 'secret'), 'nope');
    writeFileSync(join(root, 'apps', 'index.ts'), 'export {}\n');
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude
    });
    const listed = await dispatchHostCommand(runtime, {
      type: 'host.list_dir',
      root,
      relPath: ''
    }) as { entries: Array<{ name: string; kind: string }> };
    expect(listed.entries.map((entry) => entry.name).sort()).toEqual(['apps', 'note.md']);
    const nested = await dispatchHostCommand(runtime, {
      type: 'host.list_dir',
      root,
      relPath: 'apps'
    }) as { entries: Array<{ name: string }> };
    expect(nested.entries.map((entry) => entry.name)).toEqual(['index.ts']);
    await expect(dispatchHostCommand(runtime, {
      type: 'host.list_dir',
      root,
      relPath: '../secret'
    })).rejects.toBeInstanceOf(HostCommandError);
  });

  it('answers codex.voice.status through the router and both result schemas', async () => {
    const codexHome = mkdtempSync(join(tmpdir(), 'zcc-voice-status-dispatch-'));
    onTestFinished(() => rmSync(codexHome, { recursive: true, force: true }));
    vi.stubEnv('CODEX_HOME', codexHome);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const runtime = createCommandRuntime({ verifyProviders: async () => installedClaude });
    const ask = (requestId: string) => handleHostRpcRequest(runtime, {
      type: 'host-rpc.request',
      protocolVersion: HOST_RPC_PROTOCOL_VERSION,
      requestId,
      command: { type: 'codex.voice.status' }
    });

    vi.stubEnv('OPENAI_API_KEY', '');
    const missing = await ask('missing');
    expect(missing).toMatchObject({ ok: true, commandType: 'codex.voice.status', result: { state: 'missing' } });

    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    const ready = await ask('ready');
    expect(ready).toMatchObject({ ok: true, commandType: 'codex.voice.status', result: { state: 'ready' } });
    // The same result must satisfy the daemon-protocol session union.
    const sessionMessage = (result: unknown) => hostDaemonOnlineRpcResponseMessageSchema.safeParse({
      type: 'host-rpc.response', requestId: 'ready', commandType: 'codex.voice.status', ok: true, result
    }).success;
    expect(sessionMessage(ready.ok ? ready.result : null)).toBe(true);
    expect(sessionMessage({ state: 'bogus' })).toBe(false);

    // The daemon-protocol result union must accept exactly what the router emits.
    for (const state of ['ready', 'missing', 'unverified']) {
      expect(parseHostDaemonCommandResultForCommand({ type: 'codex.voice.status' }, { state })).toEqual({ state });
    }
    expect(() => parseHostDaemonCommandResultForCommand({ type: 'codex.voice.status' }, { state: 'bogus' })).toThrow();
  });

  it('rejects an unknown command type before dispatch', async () => {
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude
    });
    const response = await handleHostRpcRequest(runtime, {
      type: 'host-rpc.request',
      protocolVersion: HOST_RPC_PROTOCOL_VERSION,
      requestId: 'r1',
      command: { type: 'not.a.command' }
    });
    expect(response.ok).toBe(false);
    if (!response.ok) expect(response.error.code).toBe('unknown_command');
  });

  it('writes, browses, and probes host paths through dispatch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zcc-host-fs-dispatch-'));
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude
    });
    const written = await dispatchHostCommand(runtime, {
      type: 'host.write_file',
      path: join(root, 'note.txt'),
      rootPath: root,
      content: 'hello',
      contentEncoding: 'utf8',
      createParents: false
    }) as { outcome: string; sizeBytes: number };
    expect(written).toMatchObject({ outcome: 'written', sizeBytes: 5 });
    await expect(dispatchHostCommand(runtime, {
      type: 'host.mkdir',
      path: join(root, 'apps'),
      rootPath: root,
      recursive: false
    })).resolves.toEqual({ ok: true });
    const listed = await dispatchHostCommand(runtime, {
      type: 'host.browse_directory',
      path: root
    }) as { entries: Array<{ name: string }> };
    expect(listed.entries.map((entry) => entry.name).sort()).toEqual(['apps', 'note.txt']);
    const existence = await dispatchHostCommand(runtime, {
      type: 'host.paths_exist',
      paths: [join(root, 'note.txt'), join(root, 'missing.txt')]
    }) as { existence: Record<string, boolean> };
    expect(existence.existence[join(root, 'note.txt')]).toBe(true);
    expect(existence.existence[join(root, 'missing.txt')]).toBe(false);
    const searched = await dispatchHostCommand(runtime, {
      type: 'host.list_paths',
      path: root,
      query: 'note',
      limit: 20,
      includeFiles: true,
      includeDirectories: true
    }) as { paths: Array<{ path: string; kind: string }>; truncated: boolean };
    expect(searched.truncated).toBe(false);
    expect(searched.paths.some((entry) => entry.path === 'note.txt' && entry.kind === 'file')).toBe(true);
    const read = await dispatchHostCommand(runtime, {
      type: 'host.read_path',
      path: join(root, 'note.txt'),
      rootPath: root
    }) as { content: string; contentEncoding: string; sizeBytes: number };
    expect(read).toMatchObject({ content: 'hello', contentEncoding: 'utf8', sizeBytes: 5 });
    const metadata = await dispatchHostCommand(runtime, {
      type: 'host.file_metadata',
      path: join(root, 'note.txt'),
      rootPath: root
    }) as { sizeBytes: number };
    expect(metadata.sizeBytes).toBe(5);
  });

  it('rewinds, renames, archives, and clears a thread goal through dispatch', async () => {
    const project = mkdtempSync(join(tmpdir(), 'zcc-thread-lifecycle-'));
    const rewound: string[] = [];
    const discarded: string[] = [];
    const renamed: string[] = [];
    const archived: string[] = [];
    const unarchived: string[] = [];
    const cleared: string[] = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      prepareRewind: async (input) => {
        rewound.push(input.leaseId);
        return { providerThreadId: 'fork-1' };
      },
      discardRewind: async (input) => {
        discarded.push(input.leaseId);
      },
      renameWork: async (input) => {
        renamed.push(input.title);
      },
      archiveWork: async (input) => {
        archived.push(input.providerThreadId);
      },
      unarchiveWork: async (input) => {
        unarchived.push(input.providerThreadId);
      },
      clearGoal: async (input) => {
        cleared.push(input.threadId);
        return { cleared: true };
      }
    });
    const environmentId = randomUUID();
    const threadId = randomUUID();
    await dispatchHostCommand(runtime, {
      type: 'environment.provision',
      environmentId,
      workspaceProvisionType: 'unmanaged',
      path: project
    });
    await dispatchHostCommand(runtime, {
      type: 'thread.start',
      threadId,
      environmentId,
      projectId: 'p1',
      providerId: 'claude',
      input: prompt('hello')
    });
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.rewind.prepare',
      threadId,
      environmentId,
      leaseId: 'lease-1',
      projectId: 'p1',
      providerId: 'claude',
      sourceProviderThreadId: 'pt-1',
      retainThroughProviderCheckpoint: 'cp-1'
    })).resolves.toMatchObject({
      prepared: true,
      providerThreadId: 'fork-1'
    });
    expect(rewound).toEqual(['lease-1']);
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.rewind.discard',
      threadId,
      environmentId,
      leaseId: 'lease-1'
    })).resolves.toEqual({ leaseId: 'lease-1', discarded: true });
    expect(discarded).toEqual(['lease-1']);
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.rename',
      threadId,
      environmentId,
      title: 'New title'
    })).resolves.toEqual({ threadId, renamed: true });
    expect(renamed).toEqual(['New title']);
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.archive',
      threadId,
      environmentId,
      providerId: 'claude',
      providerThreadId: 'pt-1'
    })).resolves.toEqual({ threadId, archived: true });
    expect(archived).toEqual(['pt-1']);
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.unarchive',
      threadId,
      environmentId,
      providerId: 'claude',
      providerThreadId: 'pt-1'
    })).resolves.toEqual({ threadId, unarchived: true });
    expect(unarchived).toEqual(['pt-1']);
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.goal.clear',
      threadId,
      environmentId
    })).resolves.toEqual({ threadId, cleared: true });
    expect(cleared).toEqual([threadId]);
    await expect(dispatchHostCommand(runtime, {
      type: 'host.write_file',
      path: join(project, '..', 'escape.txt'),
      rootPath: project,
      content: 'nope',
      contentEncoding: 'utf8',
      createParents: false
    })).rejects.toBeInstanceOf(HostCommandError);
  });

  it('rejects rewind when the environment is not provisioned', async () => {
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      prepareRewind: async () => ({ providerThreadId: 'fork-1' })
    });
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.rewind.prepare',
      threadId: randomUUID(),
      environmentId: randomUUID(),
      leaseId: 'lease-1',
      projectId: 'p1',
      providerId: 'claude',
      sourceProviderThreadId: 'pt-1',
      retainThroughProviderCheckpoint: 'cp-1'
    })).rejects.toMatchObject({ code: 'environment_not_ready' });
  });

  it('stops one background task only for a known thread and forwards the item id', async () => {
    const calls: Array<{ threadId: string; itemId: string }> = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      stopBackgroundTask: async (input) => {
        calls.push(input);
        return input.itemId === 'item-bg-1';
      }
    });
    const threadId = randomUUID();
    const missingId = randomUUID();
    runtime.threads.set(threadId, { environmentId: randomUUID(), providerId: 'claude' });
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.background.stop', threadId: missingId, itemId: 'item-bg-1'
    })).resolves.toEqual({ threadId: missingId, stopped: false });
    expect(calls).toEqual([]);
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.background.stop', threadId, itemId: 'item-bg-1'
    })).resolves.toEqual({ threadId, stopped: true });
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.background.stop', threadId, itemId: 'item-other'
    })).resolves.toEqual({ threadId, stopped: false });
    expect(calls).toEqual([{ threadId, itemId: 'item-bg-1' }, { threadId, itemId: 'item-other' }]);
    expect(runtime.threads.has(threadId)).toBe(true);
  });

  it('forwards a thread retain hold to the runtime and tolerates a runtime without one', async () => {
    const calls: Array<{ threadId: string; retainUntilMs: number }> = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      retainThread: async (input) => { calls.push(input); }
    });
    const threadId = randomUUID();
    await expect(dispatchHostCommand(runtime, { type: 'thread.retain', threadId, retainUntilMs: 123 }))
      .resolves.toEqual({ threadId, retainUntilMs: 123 });
    expect(calls).toEqual([{ threadId, retainUntilMs: 123 }]);
    const bare = createCommandRuntime({ verifyProviders: async () => installedClaude });
    await expect(dispatchHostCommand(bare, { type: 'thread.retain', threadId, retainUntilMs: 0 }))
      .resolves.toEqual({ threadId, retainUntilMs: 0 });
  });

  it('reports a background stop as not stopped when the runtime cannot stop tasks', async () => {
    const runtime = createCommandRuntime({ verifyProviders: async () => installedClaude });
    const threadId = randomUUID();
    runtime.threads.set(threadId, { environmentId: randomUUID(), providerId: 'claude' });
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.background.stop', threadId, itemId: 'item-bg-1'
    })).resolves.toEqual({ threadId, stopped: false });
  });

  it('keeps stale plans live and requires a resume after confirmed cancellation', async () => {
    const stopped: string[] = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      cancelPlan: async (input) => {
        if (input.expectedTurnId !== 'turn-plan-1') return false;
        stopped.push(input.threadId);
        return true;
      }
    });
    const threadId = randomUUID();
    const missingId = randomUUID();
    runtime.threads.set(threadId, { environmentId: randomUUID(), providerId: 'claude' });
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.plan.cancel',
      threadId: missingId,
      expectedTurnId: 'turn-plan-1'
    })).resolves.toMatchObject({ threadId: missingId, cancelled: false });
    await expect(dispatchHostCommand(runtime, { type: 'thread.plan.cancel', threadId, expectedTurnId: 'stale-turn' })).resolves.toMatchObject({ cancelled: false });
    expect(runtime.threads.has(threadId)).toBe(true);
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.plan.cancel',
      threadId,
      expectedTurnId: 'turn-plan-1'
    })).resolves.toMatchObject({ threadId, cancelled: true });
    await expect(dispatchHostCommand(runtime, { type: 'thread.plan.cancel', threadId, expectedTurnId: 'stale-turn' })).resolves.toMatchObject({ cancelled: false });
    expect(stopped).toEqual([threadId]);
    expect(runtime.threads.has(threadId)).toBe(false);
    await expect(dispatchHostCommand(runtime, {
      type: 'thread.stop',
      threadId
    })).resolves.toMatchObject({ stopped: true });
    expect(runtime.threads.has(threadId)).toBe(false);
  });

  it('delivers interactive.resolve through the runtime registry', async () => {
    const delivered: Array<{ interactionId: string }> = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      deliverInteractiveResolve: (input) => {
        delivered.push({ interactionId: input.interactionId });
      }
    });
    const threadId = randomUUID();
    await expect(dispatchHostCommand(runtime, {
      type: 'interactive.resolve',
      threadId,
      interactionId: 'pint_1',
      providerId: 'claude-code',
      providerThreadId: 'prov-1',
      providerRequestId: 'req-1',
      resolution: { decision: 'deny' }
    })).resolves.toEqual({ interactionId: 'pint_1', delivered: true });
    expect(delivered).toEqual([{ interactionId: 'pint_1' }]);
  });

  it('provisions a managed worktree, reports status, and destroys it', async () => {
    const source = mkdtempSync(join(tmpdir(), 'zcc-wt-src-'));
    git(source, ['init', '-b', 'main']);
    git(source, ['config', 'user.name', 'Test']);
    git(source, ['config', 'user.email', 'test@example.com']);
    writeFileSync(join(source, 'README.md'), 'hello\n');
    git(source, ['add', '.']);
    git(source, ['commit', '-m', 'init']);
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-wt-data-'));
    const environmentId = randomUUID();
    const targetPath = join(dataDir, 'worktrees', environmentId, 'repo');
    const runtime = createCommandRuntime({
      dataDir,
      verifyProviders: async () => installedClaude
    });
    const provisioned = await dispatchHostCommand(runtime, {
      type: 'environment.provision',
      environmentId,
      workspaceProvisionType: 'managed-worktree',
      sourcePath: source,
      targetPath,
      branchName: `zcc/task-${environmentId}`,
      baseBranch: 'main',
      setupTimeoutMs: 15_000
    }) as { path: string; isWorktree: boolean; branchName: string | null };
    expect(provisioned.path.endsWith(`/worktrees/${environmentId}/repo`) || provisioned.path.includes(`/worktrees/${environmentId}/`)).toBe(true);
    expect(provisioned.isWorktree).toBe(true);
    expect(provisioned.branchName).toBe(`zcc/task-${environmentId}`);
    const status = await dispatchHostCommand(runtime, {
      type: 'workspace.status',
      workspacePath: targetPath,
      workspaceProvisionType: 'managed-worktree'
    }) as { dirty: boolean; branchName: string | null };
    expect(status.branchName).toBe(`zcc/task-${environmentId}`);
    const guarded = {
      type: 'environment.destroy',
      environmentId,
      workspacePath: provisioned.path,
      workspaceProvisionType: 'managed-worktree',
      cleanWorktree: { branch: `zcc/task-${environmentId}`, baseBranch: 'main' }
    } as const;
    await expect(dispatchHostCommand(runtime, { ...guarded, workspacePath: source })).rejects.toThrow('identity');
    await expect(dispatchHostCommand(runtime, { ...guarded, cleanWorktree: { ...guarded.cleanWorktree, branch: 'other' } })).rejects.toThrow('branch changed');
    writeFileSync(join(provisioned.path, 'late.txt'), 'keep me');
    await expect(dispatchHostCommand(runtime, guarded)).rejects.toThrow();
    git(provisioned.path, ['add', 'late.txt']);
    git(provisioned.path, ['commit', '-m', 'late edit']);
    await expect(dispatchHostCommand(runtime, guarded)).rejects.toThrow();
    git(source, ['merge', '--ff-only', guarded.cleanWorktree.branch]);
    const destroyed = await dispatchHostCommand(runtime, guarded) as { destroyed: boolean };
    expect(destroyed.destroyed).toBe(true);
  });

  it('places a personal workspace under the host data dir when the requested path is foreign', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-personal-data-'));
    const environmentId = randomUUID();
    const runtime = createCommandRuntime({
      dataDir,
      verifyProviders: async () => installedClaude
    });
    const provisioned = await dispatchHostCommand(runtime, {
      type: 'environment.provision',
      environmentId,
      workspaceProvisionType: 'personal',
      targetPath: join('/Users/me/.zcc/personal-workspaces', environmentId)
    }) as { path: string };
    expect(provisioned.path).toBe(realpathSync(join(dataDir, 'personal-workspaces', environmentId)));
  });

  it('keeps a personal workspace that already lives under the host data dir', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-personal-keep-'));
    const environmentId = randomUUID();
    const targetPath = join(dataDir, 'personal-workspaces', environmentId);
    const runtime = createCommandRuntime({
      dataDir,
      verifyProviders: async () => installedClaude
    });
    const provisioned = await dispatchHostCommand(runtime, {
      type: 'environment.provision',
      environmentId,
      workspaceProvisionType: 'personal',
      targetPath
    }) as { path: string };
    expect(provisioned.path).toBe(realpathSync(targetPath));
  });

  const posixOnly = process.platform === 'win32' ? it.skip : it;

  posixOnly('reaps leftover processes when destroying a personal workspace', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-personal-reap-'));
    const environmentId = randomUUID();
    const runtime = createCommandRuntime({
      dataDir,
      verifyProviders: async () => installedClaude
    });
    const provisioned = await dispatchHostCommand(runtime, {
      type: 'environment.provision',
      environmentId,
      workspaceProvisionType: 'personal',
      targetPath: join(dataDir, 'personal-workspaces', environmentId)
    }) as { path: string };
    const child = spawn('sleep', ['300'], { cwd: provisioned.path, detached: true, stdio: 'ignore' });
    child.unref();
    const pid = child.pid ?? 0;
    expect(pid).toBeGreaterThan(0);
    const listed = await dispatchHostCommand(runtime, {
      type: 'workspace.processes.list',
      workspacePath: provisioned.path,
      workspaceProvisionType: 'personal'
    }) as { processes: Array<{ pid: number; command: string }>; supported: boolean };
    expect(listed.supported).toBe(true);
    expect(listed.processes.map((row) => row.pid)).toContain(pid);
    await dispatchHostCommand(runtime, {
      type: 'environment.destroy',
      environmentId,
      workspacePath: provisioned.path,
      workspaceProvisionType: 'personal'
    });
    const deadline = Date.now() + 5000;
    while (true) {
      try {
        process.kill(pid, 0);
      } catch {
        break;
      }
      if (Date.now() > deadline) throw new Error(`pid ${pid} still alive`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }, 15_000);

  posixOnly('does not reap unmanaged checkout processes on destroy', async () => {
    const target = mkdtempSync(join(tmpdir(), 'zcc-unmanaged-keep-'));
    const child = spawn('sleep', ['300'], { cwd: target, detached: true, stdio: 'ignore' });
    child.unref();
    onTestFinished(() => {
      child.kill('SIGKILL');
      rmSync(target, { recursive: true, force: true });
    });
    const pid = child.pid ?? 0;
    const runtime = createCommandRuntime({ verifyProviders: async () => installedClaude });
    await dispatchHostCommand(runtime, {
      type: 'environment.destroy',
      environmentId: randomUUID(),
      workspacePath: target,
      workspaceProvisionType: 'unmanaged'
    });
    expect(() => process.kill(pid, 0)).not.toThrow();
    const ignored = await dispatchHostCommand(runtime, {
      type: 'workspace.processes.kill',
      workspacePath: join(target, 'missing-sibling'),
      workspaceProvisionType: 'unmanaged',
      pids: [pid]
    }) as { killed: Array<{ pid: number }> };
    expect(ignored.killed).toEqual([]);
    expect(() => process.kill(pid, 0)).not.toThrow();
    const killed = await dispatchHostCommand(runtime, {
      type: 'workspace.processes.kill',
      workspacePath: target,
      workspaceProvisionType: 'unmanaged',
      pids: [pid]
    }) as { killed: Array<{ pid: number }> };
    expect(killed.killed.map((row) => row.pid)).toContain(pid);
    // macOS runs several whole-machine lsof scans here. A busy full-suite run
    // needs more headroom than the isolated test; retain every confinement assertion.
  }, process.platform === 'darwin' ? 60_000 : 15_000);

  it('fails PR actions closed when gh is missing', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'zcc-no-gh-'));
    const previous = process.env.PATH;
    process.env.PATH = empty;
    try {
      const runtime = createCommandRuntime({ verifyProviders: async () => installedClaude });
      await expect(dispatchHostCommand(runtime, {
        type: 'workspace.pull_request_ready',
        workspacePath: tmpdir(),
        workspaceProvisionType: 'unmanaged'
      })).rejects.toMatchObject({ code: 'gh_missing' });
    } finally {
      process.env.PATH = previous;
    }
  });

  it('requires a live matching environment and submit adapter for strict steering', async () => {
    const submitTurn = vi.fn(async () => undefined);
    const runtime = createCommandRuntime({ submitTurn });
    const command = { type: 'turn.submit' as const, threadId: randomUUID(), environmentId: randomUUID(), input: prompt('course correct'),
      clientRequestId: 'creq_strctsteer', mode: 'steer-strict' as const, expectedTurnId: 'turn-1' };
    await expect(dispatchHostCommand(runtime, command)).rejects.toMatchObject({ code: 'stale_turn' });
    runtime.threads.set(command.threadId, { environmentId: command.environmentId, providerId: 'test' });
    for (const patch of [{ expectedTurnId: undefined }, { clientRequestId: undefined }, { environmentId: randomUUID() }]) {
      await expect(dispatchHostCommand(runtime, { ...command, ...patch })).rejects.toMatchObject({ code: 'stale_turn' });
    }
    expect(submitTurn).not.toHaveBeenCalled();
    await expect(dispatchHostCommand(runtime, command)).resolves.toMatchObject({ accepted: true });
    expect(submitTurn).toHaveBeenCalledWith(expect.objectContaining({ mode: 'steer-strict', expectedTurnId: 'turn-1' }));
  });

  it('lazily resumes a missing thread runtime before turn.submit', async () => {
    const project = mkdtempSync(join(tmpdir(), 'zcc-lazy-resume-'));
    const resumed: Array<{ threadId: string; providerThreadId: string }> = [];
    const submitted: Array<{
      input: PromptInput[];
      clientRequestId?: string;
      permissionMode?: string;
      permissionEscalation?: string;
    }> = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      resumeWork: async (input) => {
        resumed.push({ threadId: input.threadId, providerThreadId: input.providerThreadId });
      },
      submitTurn: async (input) => {
        submitted.push({
          input: input.input,
          clientRequestId: input.clientRequestId,
          permissionMode: input.permissionMode,
          permissionEscalation: input.permissionEscalation
        });
      }
    });
    const environmentId = randomUUID();
    await dispatchHostCommand(runtime, {
      type: 'environment.provision',
      environmentId,
      workspaceProvisionType: 'unmanaged',
      path: project
    });
    const threadId = randomUUID();
    await expect(dispatchHostCommand(runtime, {
      type: 'turn.submit',
      threadId,
      environmentId,
      input: prompt('hello again')
    })).rejects.toMatchObject({ code: 'unknown_thread' });
    expect(resumed).toEqual([]);
    await expect(dispatchHostCommand(runtime, {
      type: 'turn.submit',
      threadId,
      environmentId,
      input: prompt('hello again'),
      clientRequestId: 'creq_23456789ab',
      permissionEscalation: 'ask',
      resume: {
        projectId: 'proj-1',
        providerId: 'claude',
        providerThreadId: 'prov-1',
        cwd: project,
        permissionMode: 'accept-edits'
      }
    })).resolves.toMatchObject({ accepted: true });
    expect(resumed).toEqual([{ threadId, providerThreadId: 'prov-1' }]);
    expect(submitted).toEqual([{
      input: prompt('hello again'),
      clientRequestId: 'creq_23456789ab',
      permissionMode: 'accept-edits',
      permissionEscalation: 'ask'
    }]);
    expect(runtime.threads.has(threadId)).toBe(true);
  });

  it.each([false, true])('applies current execution options before lazy resume (override=%s)', async (override) => {
    const project = mkdtempSync(join(tmpdir(), 'zcc-resume-options-'));
    const resumed: unknown[] = [];
    const runtime = createCommandRuntime({ resumeWork: async (input) => { resumed.push(input); } });
    const stored = {
      model: 'stored-model', reasoningLevel: 'low' as const, acpMode: 'agent',
      serviceTier: 'fast' as const,
      providerOptions: { retained: true, executable: 'old' }
    };
    const current = {
      model: 'selected-model', reasoningLevel: 'high' as const, acpMode: 'plan',
      serviceTier: 'default' as const,
      claudeCodePermissionMode: 'plan' as const, providerOptions: { executable: 'new' }
    };
    try {
      await dispatchHostCommand(runtime, {
        type: 'turn.submit', threadId: randomUUID(), environmentId: randomUUID(), input: prompt('continue'),
        resume: { projectId: 'project', providerId: 'provider', providerThreadId: 'native-id', cwd: project, ...stored },
        ...(override ? current : {})
      });
      expect(resumed).toEqual([expect.objectContaining(override
        ? { ...current, providerOptions: { retained: true, executable: 'new' } }
        : stored)]);
    } finally { rmSync(project, { recursive: true, force: true }); }
  });

  it('forwards plugin dynamicTools from thread.start and thread.resume', async () => {
    const project = mkdtempSync(join(tmpdir(), 'zcc-thread-tools-'));
    const started: Array<{ dynamicTools?: Array<{ name: string }>; instructions?: string }> = [];
    const resumed: Array<{
      dynamicTools?: Array<{ name: string }>;
      instructions?: string;
      sessionKind?: 'automated';
    }> = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      startWork: async (input) => {
        started.push({ dynamicTools: input.dynamicTools, instructions: input.instructions });
      },
      resumeWork: async (input) => {
        resumed.push({
          dynamicTools: input.dynamicTools,
          instructions: input.instructions,
          sessionKind: input.sessionKind
        });
      }
    });
    const environmentId = randomUUID();
    await dispatchHostCommand(runtime, {
      type: 'environment.provision',
      environmentId,
      workspaceProvisionType: 'unmanaged',
      path: project
    });
    const threadId = randomUUID();
    const dynamicTools = [{
      name: 'sf_soql',
      description: 'SOQL',
      inputSchema: { type: 'object' }
    }];
    await dispatchHostCommand(runtime, {
      type: 'thread.start',
      threadId,
      environmentId,
      projectId: 'proj-1',
      providerId: 'claude',
      input: prompt('hello'),
      dynamicTools,
      instructions: 'Use sf_soql.'
    });
    await dispatchHostCommand(runtime, {
      type: 'thread.stop',
      threadId
    });
    await dispatchHostCommand(runtime, {
      type: 'thread.resume',
      threadId,
      environmentId,
      projectId: 'proj-1',
      providerId: 'claude',
      providerThreadId: 'prov-1',
      cwd: project,
      dynamicTools,
      instructions: 'Use sf_soql.',
      sessionKind: 'automated'
    });
    expect(started).toEqual([{ dynamicTools, instructions: 'Use sf_soql.' }]);
    expect(resumed).toEqual([{
      dynamicTools,
      instructions: 'Use sf_soql.',
      sessionKind: 'automated'
    }]);
  });

  it('resumes an automated thread when runtime has no resume hook', async () => {
    const project = mkdtempSync(join(tmpdir(), 'zcc-thread-resume-'));
    const runtime = createCommandRuntime({ resumeWork: undefined });
    const environmentId = randomUUID();
    try {
      await dispatchHostCommand(runtime, {
        type: 'environment.provision',
        environmentId,
        workspaceProvisionType: 'unmanaged',
        path: project
      });
      await expect(dispatchHostCommand(runtime, {
        type: 'thread.resume',
        threadId: randomUUID(),
        environmentId,
        projectId: 'proj-1',
        providerId: 'claude',
        providerThreadId: 'prov-1',
        cwd: project,
        sessionKind: 'automated'
      })).resolves.toMatchObject({ resumed: true });
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });

  describe('thread.resume requireNativeLoad', () => {
    async function resumeWith(
      resumeWork: ((input: { requireNativeLoad?: true }) => Promise<unknown>) | undefined,
      requireNativeLoad: true | undefined,
      providerThreadId = 'prov-1'
    ) {
      const project = mkdtempSync(join(tmpdir(), 'zcc-thread-strict-'));
      const seen: Array<true | undefined> = [];
      const runtime = createCommandRuntime({
        resumeWork: resumeWork
          ? (async (input: { requireNativeLoad?: true }) => {
            seen.push(input.requireNativeLoad);
            return resumeWork(input);
          }) as never
          : undefined
      });
      const environmentId = randomUUID();
      try {
        await dispatchHostCommand(runtime, {
          type: 'environment.provision',
          environmentId,
          workspaceProvisionType: 'unmanaged',
          path: project
        });
        const result = await dispatchHostCommand(runtime, {
          type: 'thread.resume',
          threadId: randomUUID(),
          environmentId,
          projectId: 'proj-1',
          providerId: 'claude',
          providerThreadId,
          cwd: project,
          ...(requireNativeLoad ? { requireNativeLoad } : {})
        });
        return { result, seen };
      } finally {
        rmSync(project, { recursive: true, force: true });
      }
    }

    it('passes the flag through and surfaces nativeLoaded and providerThreadId', async () => {
      const { result, seen } = await resumeWith(
        async () => ({ providerThreadId: 'prov-1', nativeLoaded: true }),
        true
      );
      expect(seen).toEqual([true]);
      expect(result).toMatchObject({ resumed: true, providerThreadId: 'prov-1', nativeLoaded: true });
    });

    it('reports nativeLoaded false when the runtime does not confirm a load', async () => {
      const missing = await resumeWith(async () => ({ providerThreadId: 'prov-1' }), true);
      expect(missing.result).toMatchObject({ nativeLoaded: false });
      const voided = await resumeWith(async () => undefined, true);
      expect(voided.result).toMatchObject({ providerThreadId: 'prov-1', nativeLoaded: false });
      const noHook = await resumeWith(undefined, true);
      expect(noHook.result).toMatchObject({ nativeLoaded: false });
    });

    it('omits providerThreadId when neither the command nor the runtime supplies one', async () => {
      const { result } = await resumeWith(async () => undefined, true, '');
      expect(result).toMatchObject({ resumed: true, nativeLoaded: false });
      expect(result).not.toHaveProperty('providerThreadId');
    });

    it('does not send the flag or report nativeLoaded for an ordinary resume', async () => {
      const { result, seen } = await resumeWith(
        async () => ({ providerThreadId: 'prov-2', nativeLoaded: true }),
        undefined
      );
      expect(seen).toEqual([undefined]);
      expect(result).not.toHaveProperty('nativeLoaded');
    });
  });

  it('starts and drives a confined terminal session', async () => {
    const project = mkdtempSync(join(tmpdir(), 'zcc-term-'));
    const started: Array<{ cwd: string; cols: number; rows: number; command?: string }> = [];
    const written: string[] = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      startTerminal: async (input) => {
        started.push({ cwd: input.cwd, cols: input.cols, rows: input.rows, command: input.command });
        return { pid: 9 };
      },
      writeTerminal: async (input) => {
        written.push(input.data);
      }
    });
    const sessionId = randomUUID();
    await expect(dispatchHostCommand(runtime, {
      type: 'terminal.start',
      sessionId,
      root: project,
      cwd: project,
      cols: 100,
      rows: 30,
      command: 'npm run dev'
    })).resolves.toMatchObject({ started: true, pid: 9 });
    expect(started).toEqual([{ cwd: realpathSync(project), cols: 100, rows: 30, command: 'npm run dev' }]);
    await expect(dispatchHostCommand(runtime, {
      type: 'terminal.input',
      sessionId,
      data: 'echo hi\n'
    })).resolves.toMatchObject({ accepted: true });
    expect(written).toEqual(['echo hi\n']);
    await expect(dispatchHostCommand(runtime, {
      type: 'terminal.resize',
      sessionId,
      cols: 120,
      rows: 40
    })).resolves.toMatchObject({ resized: true });
    await expect(dispatchHostCommand(runtime, {
      type: 'terminal.stop',
      sessionId
    })).resolves.toMatchObject({ stopped: true });
    await expect(dispatchHostCommand(runtime, {
      type: 'terminal.input',
      sessionId,
      data: 'nope'
    })).rejects.toMatchObject({ code: 'unknown_terminal' });
  });

  it('lists provider models through the injected runtime', async () => {
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      listModels: async ({ providerId }) => ({
        models: [{
          id: `${providerId}-model`,
          model: `${providerId}-model`,
          displayName: 'Live Model',
          description: 'from host',
          supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Medium' }],
          defaultReasoningEffort: 'medium',
          isDefault: true
        }],
        selectedOnlyModels: []
      })
    });
    const listed = await dispatchHostCommand(runtime, {
      type: 'provider.list_models',
      providerId: 'codex',
      bridgeLaunch: {
        pluginId: 'provider-codex',
        source: { kind: 'daemon-bundled', id: 'codex' },
        capabilities: {
          supportsServiceTier: true,
          permissionModes: ['full'],
          supportsThreadArchive: false,
          supportsThreadRename: true,
          fork: 'checkpoint'
        }
      }
    });
    expect(listed).toMatchObject({ models: [{ displayName: 'Live Model' }] });
  });

  it('passes the lazy flag to the runtime only when set', async () => {
    const seen: Array<{ lazy?: boolean }> = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      listModels: async (input) => {
        seen.push({ ...(input.lazy === undefined ? {} : { lazy: input.lazy }) });
        return { models: [], selectedOnlyModels: [], detail: 'basic' };
      }
    });
    const base = {
      type: 'provider.list_models' as const,
      providerId: 'codex',
      bridgeLaunch: {
        pluginId: 'provider-codex',
        source: { kind: 'daemon-bundled' as const, id: 'codex' },
        capabilities: {
          supportsServiceTier: true,
          permissionModes: ['full'],
          supportsThreadArchive: false,
          supportsThreadRename: true,
          fork: 'checkpoint' as const
        }
      }
    };
    const lazyResult = await dispatchHostCommand(runtime, { ...base, lazy: true });
    await dispatchHostCommand(runtime, base);
    expect(seen).toEqual([{ lazy: true }, {}]);
    expect(lazyResult).toMatchObject({ detail: 'basic' });
  });

  it('reports provider health through the injected runtime', async () => {
    const seen: Array<{ providerId: string }> = [];
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      providerHealth: async ({ providerId }) => {
        seen.push({ providerId });
        return {
          supported: true,
          health: { status: 'not_installed' }
        };
      }
    });
    const health = await dispatchHostCommand(runtime, {
      type: 'provider.health',
      providerId: 'acp-opencode',
      bridgeLaunch: {
        pluginId: 'provider-acp',
        source: { kind: 'daemon-bundled', id: 'acp-opencode' },
        capabilities: {
          supportsServiceTier: true,
          permissionModes: ['full'],
          supportsThreadArchive: false,
          supportsThreadRename: false,
          fork: 'tip'
        }
      }
    });
    expect(seen).toEqual([{ providerId: 'acp-opencode' }]);
    expect(health).toEqual({ supported: true, health: { status: 'not_installed' } });
  });

  it('rejects provider.health when the host has no health runtime', async () => {
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude
    });
    await expect(dispatchHostCommand(runtime, {
      type: 'provider.health',
      providerId: 'acp-opencode',
      bridgeLaunch: {
        pluginId: 'provider-acp',
        source: { kind: 'daemon-bundled', id: 'acp-opencode' },
        capabilities: {
          supportsServiceTier: true,
          permissionModes: ['full'],
          supportsThreadArchive: false,
          supportsThreadRename: false,
          fork: 'tip'
        }
      }
    })).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('dispatches peer_daemon.status through injectable SSH', async () => {
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      peerSsh: {
        async run() {
          return { code: 0, stdout: 'connected\n', stderr: '' };
        },
        async pipeFile() {
          return { code: 0, stdout: '', stderr: '' };
        }
      }
    });
    await expect(dispatchHostCommand(runtime, {
      type: 'peer_daemon.status',
      remote: { host: 'devbox' },
      serverHost: 'machine.example.com'
    })).resolves.toEqual({ state: 'connected' });
  });

  it('dispatches Connect installation without sending the code to legacy enrollment', async () => {
    const run = vi.fn(async () => ({ code: 0, stdout: 'Connected', stderr: '' }));
    const runtime = createCommandRuntime({ peerSsh: { run, pipeFile: vi.fn() } });
    await expect(dispatchHostCommand(runtime, {
      type: 'peer_daemon.install', remote: { host: 'devbox' },
      connect: { accountUrl: 'https://account.example', serverId: '11111111-1111-4111-8111-111111111111', code: 'ABCD-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD' }
    })).resolves.toEqual({ ok: true, log: 'Connected' });
    expect(run).toHaveBeenCalledWith({ host: 'devbox' }, expect.stringContaining('/api/connect/host-installer'), expect.any(Number));
  });

  it('dispatches a repair install with one-join replacement consent through to the install script', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dispatch-replace-')), artifact = join(dir, 'host.tgz');
    writeFileSync(artifact, 'artifact');
    try {
      const commands: string[] = [];
      const run = vi.fn(async (_remote: unknown, command: string) => { commands.push(command); return { code: 0, stdout: '', stderr: '' }; });
      const runtime = createCommandRuntime({ peerSsh: { run, pipeFile: vi.fn(async () => ({ code: 0, stdout: '', stderr: '' })) } });
      const command = { type: 'peer_daemon.install' as const, remote: { host: 'devbox' }, joinCode: 'zcde_x', hostId: '11111111-1111-4111-8111-111111111111',
        serverUrl: 'https://machine.example.com', artifactPath: artifact };
      await dispatchHostCommand(runtime, { ...command, replaceEnrollment: true });
      expect(commands.at(-1)).toContain('export ZCC_HOST_REPLACE_ENROLLMENT=1');
      await dispatchHostCommand(runtime, command);
      expect(commands.at(-1)).not.toContain('ZCC_HOST_REPLACE_ENROLLMENT');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('dispatches peer_daemon.logs through injectable SSH', async () => {
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      peerSsh: {
        async run() {
          return { code: 0, stdout: '--- host-daemon.log ---\njoined\n', stderr: '' };
        },
        async pipeFile() {
          return { code: 0, stdout: '', stderr: '' };
        }
      }
    });
    await expect(dispatchHostCommand(runtime, {
      type: 'peer_daemon.logs',
      remote: { host: 'devbox' },
      serverHost: 'machine.example.com'
    })).resolves.toEqual({ log: '--- host-daemon.log ---\njoined' });
  });

  it('reopens a peer SSH tunnel through the owned tunnel set', async () => {
    const tunnel = vi.fn(async () => {});
    const ssh = { run: async () => ({ code: 0, stdout: '', stderr: '' }), pipeFile: async () => ({ code: 0, stdout: '', stderr: '' }) };
    const runtime = createCommandRuntime({ verifyProviders: async () => installedClaude, peerSsh: { ...ssh, tunnel } });
    const command = { type: 'peer_tunnel.open' as const, remote: { host: 'devbox', user: 'me' }, localPort: 43210, remotePort: 28888 };
    await expect(dispatchHostCommand(runtime, command)).resolves.toEqual({ ok: true });
    expect(tunnel).toHaveBeenCalledWith({ host: 'devbox', user: 'me' }, 43210, 28888);
    const withoutTunnels = createCommandRuntime({ verifyProviders: async () => installedClaude, peerSsh: ssh });
    await expect(dispatchHostCommand(withoutTunnels, command)).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('closes a peer SSH tunnel by identity and reports whether one ran', async () => {
    const untunnelAll = vi.fn(() => true);
    const ssh = { run: async () => ({ code: 0, stdout: '', stderr: '' }), pipeFile: async () => ({ code: 0, stdout: '', stderr: '' }) };
    const runtime = createCommandRuntime({ verifyProviders: async () => installedClaude, peerSsh: { ...ssh, untunnelAll } });
    const command = { type: 'peer_tunnel.close' as const, remote: { host: 'devbox', user: 'me' } };
    await expect(dispatchHostCommand(runtime, command)).resolves.toEqual({ ok: true, closed: true });
    expect(untunnelAll).toHaveBeenCalledWith({ host: 'devbox', user: 'me' });
    const withoutTunnels = createCommandRuntime({ verifyProviders: async () => installedClaude, peerSsh: ssh });
    await expect(dispatchHostCommand(withoutTunnels, command)).resolves.toEqual({ ok: true, closed: false });
  });

  it('dispatches desktop.browser commands through the loopback broker', async () => {
    const runtime = createCommandRuntime({
      verifyProviders: async () => installedClaude,
      desktopBrowserBroker: {
        request: async (command) => {
          if (command.type === 'desktop.browser.list_instances') {
            return { instances: [{ instanceId: 'window-1', generation: 'g1', label: 'ZCC window 1' }] };
          }
          throw new Error(command.type);
        }
      } as never
    });
    await expect(dispatchHostCommand(runtime, { type: 'desktop.browser.list_instances' }))
      .resolves.toEqual({
        instances: [{ instanceId: 'window-1', generation: 'g1', label: 'ZCC window 1' }]
      });
    const missing = createCommandRuntime({ verifyProviders: async () => installedClaude });
    await expect(dispatchHostCommand(missing, { type: 'desktop.browser.list_instances' }))
      .rejects.toMatchObject({ code: 'unknown_command' });
  });
});

function git(cwd: string, args: string[]): void {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(result.stderr || `git ${args.join(' ')} failed`);
  }
}

it('does not retain ownership after fast terminal exit or failed spawn', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zcc-fast-term-'));
  try {
    const sessionId = randomUUID();
    const runtime = createCommandRuntime({ startTerminal: async () => {
      runtime.emit({ terminalId: sessionId, kind: 'terminal.exited', payload: { exitCode: 0 } });
      return { pid: 8 };
    } });
    const command = { type: 'terminal.start' as const, sessionId, root, cwd: root };
    await dispatchHostCommand(runtime, command);
    expect(runtime.terminals.size).toBe(0);
    await dispatchHostCommand(runtime, { type: 'terminal.stop', sessionId });
    runtime.startTerminal = async () => { throw new Error('spawn failed'); };
    await expect(dispatchHostCommand(runtime, command)).rejects.toThrow('spawn failed');
    expect(runtime.terminals.size).toBe(0);
    runtime.startTerminal = undefined;
    await expect(dispatchHostCommand(runtime, command)).rejects.toMatchObject({ code: 'unsupported' });
    runtime.startTerminal = async () => ({ pid: 9 });
    await dispatchHostCommand(runtime, command);
    await expect(dispatchHostCommand(runtime, command)).rejects.toMatchObject({ code: 'terminal_exists' });
    for (let i = 0; i < 128; i++) runtime.terminals.set(String(i), { cwd: root });
    await expect(dispatchHostCommand(runtime, { ...command, sessionId: randomUUID() })).rejects.toMatchObject({ code: 'terminal_limit' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('reserves CLI ownership before spawn, cleans failures and rejects unsupported, escaping and duplicate launches', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zcc-cli-dispatch-'));
  try {
    const sessionId = randomUUID();
    const runtime = createCommandRuntime({ startCliTerminal: async input => {
      expect(runtime.terminals.has(input.grant.sessionId)).toBe(true);
      runtime.emit({ terminalId: sessionId, kind: 'terminal.exited', payload: { exitCode: 0 } });
      return { pid: 8 };
    } });
    const command = { type: 'terminal.start_cli' as const, grant: { sessionId, projectId: 'p', credential: 'a'.repeat(64) },
      root, cwd: root, cols: 80, rows: 24, profile: 'claude' as const, config: {} };
    expect(await dispatchHostCommand(runtime, command)).toEqual({ sessionId, started: true, pid: 8 });
    expect(runtime.terminals.size).toBe(0);
    runtime.startCliTerminal = async () => { throw new Error('CLI spawn failed'); };
    await expect(dispatchHostCommand(runtime, command)).rejects.toThrow('CLI spawn failed');
    expect(runtime.terminals.size).toBe(0);
    runtime.startCliTerminal = undefined;
    await expect(dispatchHostCommand(runtime, command)).rejects.toMatchObject({ code: 'unsupported' });
    runtime.startCliTerminal = async () => ({});
    await expect(dispatchHostCommand(runtime, { ...command, cwd: tmpdir() })).rejects.toMatchObject({ code: 'cwd-escape' });
    await dispatchHostCommand(runtime, command);
    await expect(dispatchHostCommand(runtime, command)).rejects.toMatchObject({ code: 'terminal_exists' });
    for (let i = 0; i < 128; i++) runtime.terminals.set(String(i), { cwd: root });
    await expect(dispatchHostCommand(runtime, { ...command, grant: { ...command.grant, sessionId: randomUUID() } })).rejects.toMatchObject({ code: 'terminal_limit' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('applies host.environment.replace through the machine environment and answers with names only', async () => {
  const target: NodeJS.ProcessEnv = {};
  const machineEnvironment = new MachineEnvironment(target);
  const runtime = createCommandRuntime({ machineEnvironment });
  const secret = 'ghp_dispatch_secret_value';
  const result = await dispatchHostCommand(runtime, { type: 'host.environment.replace', entries: [{ name: 'GH_TOKEN', value: secret }] });
  expect(result).toEqual({ applied: ['GH_TOKEN'], skipped: [] });
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(target.GH_TOKEN).toBe(secret);
  await dispatchHostCommand(runtime, { type: 'host.environment.replace', entries: [] });
  expect(target.GH_TOKEN).toBeUndefined();
});

it('rejects host.environment.replace when the daemon has no machine environment', async () => {
  const runtime = createCommandRuntime({});
  await expect(dispatchHostCommand(runtime, { type: 'host.environment.replace', entries: [] }))
    .rejects.toMatchObject({ code: 'unsupported' });
});
