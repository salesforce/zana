import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { getConversationThread, getEnvironment, upsertHost, type ZccDatabase } from '@zana-ai/zcc-db';
import { peerHost } from './peer.js';

type Rpc = (call: { hostId: string; command: Record<string, string> }) => Promise<unknown>;
interface FixtureServer {
  url: string;
  close(): Promise<void>;
  ctx: {
    db: ZccDatabase;
    machineProjectSync?: { dispose(): Promise<void> };
    projects: { add(path: string, options: { hostId: string }): Promise<{ id: string }> };
    pluginHostArtifacts: { get(id: string): unknown };
    hostHub: { connectedHostIds(): string[]; resolveHostId(id: string): string; ensureHostSessionReady(id: string): unknown; callHostOnlineRpc: Rpc };
  };
}

it.skipIf(process.platform === 'win32')('runs two peers through isolated product routes and cleans one without touching the other', async () => {
  const { startProductServer } = await vi.importActual<{
    startProductServer(input: { dataDir: string; origins: { serverPort: number } }): Promise<FixtureServer>
  }>('../../../apps/server/src/http/product-server.js');
  const { registerThreadProvider } = await vi.importActual<{
    registerThreadProvider(plugin: string, options: object): { unregister(): void }
  }>('../../../apps/server/src/services/threads/thread-provider-catalog.js');
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'peer-test-')));
  const dataDir = join(home, 'data');
  const checkout = join(home, 'zana-projects/example/demo');
  mkdirSync(checkout, { recursive: true });
  const local = fetch;
  let allowed = '';
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (!allowed || !url.startsWith(allowed)) throw new Error('Unexpected network request');
    return local(url, init);
  });
  onTestFinished(() => { vi.unstubAllGlobals(); rmSync(home, { recursive: true, force: true }); });
  const server = await startProductServer({ dataDir, origins: { serverPort: 0 } });
  onTestFinished(() => server.close());
  allowed = server.url;
  const { db, projects, hostHub } = server.ctx;
  await server.ctx.machineProjectSync?.dispose();
  upsertHost(db, { name: 'primary', hostKeyHash: 'a'.repeat(64), isPrimary: true });
  const hostId = upsertHost(db, { name: 'dedicated', hostKeyHash: 'b'.repeat(64), isPrimary: false, homeDir: home }).id;
  const projectId = (await projects.add(checkout, { hostId })).id;
  const registration = registerThreadProvider('peer-test', {
    id: 'codex', displayName: 'Fixture', icon: 'fixture.svg', composerActions: [],
    capabilities: { supportsServiceTier: false, fork: 'tip', supportsManualCompaction: false,
      supportsThreadArchive: false, supportsThreadRename: false, permissionModes: ['accept-edits'] }
  });
  onTestFinished(() => registration.unregister());
  vi.spyOn(hostHub, 'connectedHostIds').mockReturnValue([hostId]);
  vi.spyOn(hostHub, 'resolveHostId').mockImplementation(requested => {
    if (requested !== hostId) throw new Error('Unexpected host');
    return hostId;
  });
  vi.spyOn(hostHub, 'ensureHostSessionReady').mockReturnValue({ hostId });
  vi.spyOn(server.ctx.pluginHostArtifacts, 'get').mockReturnValue({ digest: 'd'.repeat(64), byteLength: 1 });
  const calls: Array<Record<string, string>> = [];
  const branches = new Map<string, string>();
  const headSha = 'c'.repeat(40);
  let terminalsAvailable = true;
  let modified = false;
  let refuseStop = false;
  const rpc = async ({ hostId: target, command }: { hostId: string; command: Record<string, string> }) => {
    if (target !== hostId) throw new Error('Unexpected host');
    calls.push(command);
    switch (command.type) {
      case 'project.clone_default_path': return { path: '/dev/shm/zana-remote-host/checkouts/zcc' };
      case 'environment.provision':
        expect(command.baseBranch).toBe('zana');
        branches.set(command.targetPath, command.branchName);
        return { path: command.targetPath, branchName: command.branchName, isGitRepo: true, isWorktree: true };
      case 'workspace.status': {
        const branchName = branches.get(command.workspacePath);
        return { path: command.workspacePath, branchName, isGitRepo: true, isWorktree: true, dirty: false, filesTruncated: false,
          files: [], operation: { kind: 'none' }, untracked: { state: 'fresh' }, checkout: { kind: 'branch', branchName, headSha } };
      }
      case 'workspace.diffFiles': return { files: modified ? [{ path: 'new.txt', binary: true }] : [], truncated: false, mergeBaseRef: headSha, shortstat: '' };
      case 'thread.start': return { providerThreadId: randomUUID() };
      case 'thread.lease.renew': return { threadId: command.threadId, expiresAt: command.expiresAt };
      case 'terminal.start':
        if (!terminalsAvailable) throw Object.assign(new Error('Unavailable'), { code: 'unsupported' });
        return { sessionId: command.sessionId, started: true };
      case 'terminal.input': return { sessionId: command.sessionId, accepted: true };
      case 'host.read_file': return { content: command.root, encoding: 'utf8' };
      case 'thread.stop':
        if (refuseStop) throw new Error('Host unavailable');
        return {};
      case 'environment.destroy':
        expect(command.cleanWorktree).toEqual({ branch: branches.get(command.workspacePath), baseBranch: 'zana' });
        return {};
      case 'terminal.stop': return {};
      default: throw new Error('Unexpected host operation');
    }
  };
  vi.spyOn(hostHub, 'callHostOnlineRpc').mockImplementation(rpc);
  const config = { port: Number(new URL(server.url).port), hostId, projectId };
  const peers = peerHost(config);
  const signal = AbortSignal.timeout(10_000);
  const first = randomUUID(), second = randomUUID();
  const lease = { key: 'c'.repeat(64), expiresAt: Date.now() + 50_000 };
  const keyHash = createHash('sha256').update(lease.key).digest('hex');
  const [left, right] = await Promise.all([first, second].map(id => peers.start(id, 'Review docs', 'codex', signal, lease)));
  expect(left.terminalId).toBeTruthy();
  expect(left.terminalId).not.toBe(right.terminalId);
  const firstEnv = getConversationThread(db, first)!.environmentId!;
  const secondEnv = getConversationThread(db, second)!.environmentId!;
  expect(firstEnv).not.toBe(secondEnv);
  for (const [id, environmentId] of [[first, firstEnv], [second, secondEnv]]) {
    const cwd = getEnvironment(db, environmentId)!.path;
    expect(calls).toContainEqual(expect.objectContaining({ type: 'thread.start', threadId: id, environmentId, cwd, permissionMode: 'accept-edits' }));
    expect(calls).toContainEqual(expect.objectContaining({ type: 'terminal.start', root: cwd, cwd, leaseOwner: { threadId: id, keyHash } }));
    expect(calls).toContainEqual(expect.objectContaining({ type: 'thread.start', threadId: id, executionLease: { keyHash, expiresAt: lease.expiresAt } }));
    expect(await peers.read(id, 'src/hello world.ts', signal)).toBe(cwd);
  }
  const recovered = peerHost(config);
  await recovered.input(first, 'pwd', signal, lease.key);
  expect(calls.filter(command => command.type === 'terminal.input')).toEqual([{ type: 'terminal.input', sessionId: left.terminalId, data: 'pwd\r', leaseOwner: { threadId: first, keyHash } }]);
  await recovered.renew(first, lease, signal);
  expect(calls).toContainEqual({ type: 'thread.lease.renew', threadId: first, environmentId: firstEnv, keyHash, expiresAt: lease.expiresAt });
  const renew = `${server.url}api/v1/threads/${first}/execution-lease`;
  const json = { 'content-type': 'application/json' };
  for (const [header, value] of [['origin', 'https://example.invalid'], ['authorization', 'Bearer invalid'], ['x-forwarded-for', '127.0.0.1']]) {
    expect((await local(renew, { method: 'POST', body: JSON.stringify(lease), headers: { ...json, [header]: value } })).status).toBe(403);
  }
  expect((await local(renew, { method: 'POST', headers: json, body: JSON.stringify({ ...lease, expiresAt: Date.now() + 90_000 }) })).status).toBe(409);
  expect(await recovered.output(second, signal)).toBe('');
  modified = true;
  await expect(recovered.stop(first, signal)).rejects.toThrow('preserve work');
  expect(getConversationThread(db, first)?.archivedAt).toBeNull();
  expect(getEnvironment(db, firstEnv)?.status).toBe('ready');
  expect(await recovered.read(first, 'new.txt', signal)).toBe(getEnvironment(db, firstEnv)?.path);
  modified = false;
  refuseStop = true;
  await expect(recovered.stop(first, signal)).rejects.toThrow('do not release');
  expect(getConversationThread(db, first)?.archivedAt).toBeNull();
  refuseStop = false;
  await recovered.stop(first, signal);
  await recovered.stop(first, signal);
  expect(getEnvironment(db, firstEnv)?.status).toBe('destroyed');
  expect(getConversationThread(db, first)?.archivedAt).toBeTruthy();
  expect(getEnvironment(db, secondEnv)?.status).toBe('ready');
  expect(await recovered.inspect(second, signal)).toEqual(right);
  expect(calls.filter(command => command.type === 'terminal.stop')).toEqual([{ type: 'terminal.stop', sessionId: left.terminalId }]);
  await peers.stop(second, signal);
  expect(getEnvironment(db, secondEnv)?.status).toBe('destroyed');
  terminalsAvailable = false;
  const third = randomUUID();
  expect(await peers.start(third, 'Review', 'codex', signal, lease)).toEqual({ id: third, status: 'running' });
  await expect(peers.input(third, 'pwd', signal, lease.key)).rejects.toThrow();
  await peers.stop(third, signal);
});
