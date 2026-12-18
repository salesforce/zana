import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getConversationThread, setConversationProviderThreadId, updateConversationThreadStatus, upsertHost } from '@zana-ai/zcc-db';
import { runCli } from '../../../../packages/cli/src/lib/run-cli.js';
import { registerThreadProvider } from '../services/threads/thread-provider-catalog.js';
import { startProductServer } from './product-server.js';
import { inspectRegistration } from './checkout-access.js';
import { startCheckoutGateway } from './checkout-gateway.js';

const alice = randomUUID(), bob = randomUUID(), outsider = randomUUID();
const key = (id: string) => 'zrw_' + createHash('sha256').update(id).digest('hex');
const hash = (id: string) => createHash('sha256').update(key(id)).digest('hex');
const binding = { projectId: randomUUID(), audience: randomUUID(), revision: 'a'.repeat(64) };
const people = [alice, bob, outsider].map((grantId, i) => ({
  userId: 'user' + i, grantId, scope: grantId === bob ? 'review' : 'run', name: 'Teammate' + i
}));
let dir: string, url: string, policyFile: string, clientFile: string, port: number;
let server: Awaited<ReturnType<typeof startProductServer>>;
let gateway: ReturnType<typeof startCheckoutGateway>;
let policy: typeof binding & { localProject: string; locations: Array<{ sourceId: string; hostId: string; label: string; readers: string[]; runners: string[] }> };
let revoked = false;
let mismatch = false;
let calls: string[];
let release: () => void;
let onRead: () => void, onProvision: () => void;
let first: string, second: string;
const save = () => writeFileSync(policyFile, JSON.stringify(policy), { mode: 0o600 });
const login = (grantId: string) => writeFileSync(clientFile, JSON.stringify({
  project: 'demo', port, grants: [{ target: 'checkout', secret: key(grantId) }]
}), { mode: 0o600 });
const cli = (...args: string[]) => runCli(['node', 'zcc', 'project', 'shared', ...args, '--json'], { serverUrl: 'http://127.0.0.1:1' });
const post = (id: string, body: object, headers = {}) => fetch(url, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key(id), ...headers },
  body: JSON.stringify({ clientProject: 'demo', input: body })
});
const transport = vi.fn(async (request: string | URL | Request, options?: RequestInit) => {
  const data = JSON.parse(String(options?.body));
  const who = people.find(person => hash(person.grantId) === data.hash);
  if (!who || revoked) return new Response(null, { status: 403 });
  return Response.json({ ...binding, userId: who.userId, grantId: who.grantId, scope: who.scope,
    people, clientProject: 'demo', expires: Date.now() + 100000,
    ...(mismatch ? { audience: randomUUID() } : {}) });
});

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'shared-checkout-')));
  policyFile = join(dir, 'checkout-sharing.json');
  clientFile = join(dir, 'client.json');
  vi.stubEnv('ZANA_CHECKOUT_CLIENT', clientFile);
  revoked = mismatch = false;
  calls = [];
  onRead = onProvision = () => {};
  transport.mockClear();
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  port = (probe.address() as { port: number }).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  url = 'http://127.0.0.1:' + port + '/checkout';
  server = await startProductServer({ dataDir: dir, origins: { serverPort: 0 } });
  const { ctx } = server;
  ctx.config.setConfig({ autoRenameTabs: false });
  const primary = upsertHost(ctx.db, { name: 'original', hostKeyHash: 'a'.repeat(64) });
  const project = await ctx.projects.add(dir);
  ctx.hostHub.ensureHostSessionReady = vi.fn() as any;
  ctx.hostHub.resolveHostId = vi.fn((id: string) => id) as any;
  ctx.hostHub.callHostOnlineRpc = vi.fn(async ({ hostId, command }) => {
    calls.push(command.type);
    if (command.type === 'host.inspect_directories') return { directories: command.paths.map((path: string) => ({
      path, requestedPath: path, status: 'ready', checkout: { origin: 'example.org/demo', fingerprint: 'b'.repeat(64) }
    })) };
    if (command.type === 'host.read_file') {
      expect(command.byteRange).toEqual({ offset: 0, length: 262144, requireCanonicalRoot: true });
      onRead();
      const bytes = command.relPath === 'binary' ? Buffer.from([0, 1]) :
        command.relPath === 'invalid' ? Buffer.from([255]) :
        command.relPath === 'limit' ? Buffer.alloc(262144, 65) : Buffer.from('machine-' + hostId);
      const totalBytes = command.relPath === 'large' ? 262145 : command.relPath === 'short' ? bytes.length + 1 : bytes.length;
      return { encoding: 'base64', content: bytes.toString('base64'), totalBytes };
    }
    if (command.type === 'environment.provision') { onProvision(); return { path: '/same', isGitRepo: true, isWorktree: false }; }
    if (command.type === 'thread.start') return { providerThreadId: 'native' };
    if (command.type === 'thread.resume') return { providerThreadId: 'native', nativeLoaded: true };
    return {};
  }) as any;
  const locations = [];
  for (const label of ['north', 'south']) {
    const host = upsertHost(ctx.db, { name: label, hostKeyHash: (label === 'north' ? 'c' : 'd').repeat(64), isPrimary: false });
    const checked = await inspectRegistration(ctx, project, primary.id, host.id, '/same');
    const saved = await ctx.projects.addSource(project.id, { hostId: host.id, path: '/same', binding: checked.binding, verification: 'matched' }, primary.id);
    locations.push({ label, hostId: host.id, sourceId: saved.sources!.at(-1)!.id,
      readers: label === 'north' ? [alice] : [bob], runners: [alice, bob] });
  }
  [first, second] = locations.map(item => item.sourceId);
  policy = { ...binding, ...{ origin: 'https://connect.example.org', port, provider: 'checkout-test' }, localProject: project.id, locations };
  release = registerThreadProvider('fixture', { id: 'checkout-test', displayName: 'Test', composerActions: [],
    capabilities: { supportsServiceTier: true, fork: 'tip', supportsManualCompaction: false,
      supportsThreadArchive: false, supportsThreadRename: false, permissionModes: ['accept-edits'] } }).unregister;
  ctx.pluginHostArtifacts.set('fixture', { path: '/tmp/host.js', digest: 'a'.repeat(64), byteLength: 12, generation: 'g1' });
  login(alice);
  save();
  gateway = startCheckoutGateway(ctx, transport as typeof fetch);
  calls = [];
});

afterEach(async () => {
  await gateway?.close();
  release();
  await server.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('limits list and read independently on two machines with identical paths', async () => {
  const result = await cli('list');
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ defaultSourceId: null, defaultUnavailable: false, locations: [
    { sourceId: first, label: 'north', read: true, run: true },
    { sourceId: second, label: 'south', read: false, run: true }
  ] });
  expect(transport).toHaveBeenCalledWith('https://connect.example.org/api/connect/collaboration/work-check/',
    expect.objectContaining({ redirect: 'error', body: JSON.stringify({ ...binding, hash: hash(alice) }) }));
  expect(JSON.parse((await cli('read', first, 'README.md')).stdout).content).toBe('machine-' + policy.locations[0].hostId);
  expect((await cli('read', second, 'README.md')).exitCode).toBe(5);
  login(bob);
  expect(JSON.parse((await cli('list')).stdout)).toEqual({ defaultSourceId: null, defaultUnavailable: false,
    locations: [{ sourceId: second, label: 'south', read: true, run: false }] });
  expect((await cli('read', first, 'README.md')).exitCode).toBe(5);
  expect(JSON.parse((await cli('read', second, 'README.md')).stdout).content).toBe('machine-' + policy.locations[1].hostId);
  expect((await cli('spawn', second, 'run')).exitCode).toBe(5);
  expect(await (await post(outsider, { action: 'list' })).json()).toEqual({ defaultSourceId: null, defaultUnavailable: false, locations: [] });
  expect(calls).not.toContain('thread.start');
});

it('never accepts owner routes, arbitrary scopes, spoofed identities or registration edits', async () => {
  expect((await fetch(url.replace('/checkout', '/api/v1/projects'))).status).toBe(403);
  for (const body of [{ action: 'list', userId: alice }, { action: 'add', path: '/tmp' },
    { action: 'remove', sourceId: first }, { action: 'spawn', sourceId: first, prompt: 'go', provider: 'custom' }]) {
    expect((await post(alice, body)).status).toBe(403);
  }
  for (const path of ['../outside', '/etc/passwd', '.git/config', 'a/.env', 'a\\..\\b', 'node_modules/package']) {
    expect((await cli('read', first, path)).exitCode).toBe(5);
  }
  expect((await post(alice, { action: 'list' }, { origin: 'https://other.example.org' })).status).toBe(403);
  expect((await post('unknown', { action: 'list' })).status).toBe(403);
  mismatch = true;
  expect((await cli('list')).exitCode).toBe(5);
  expect(calls).toEqual([]);
});

it('allows complete UTF-8 files up to the limit and denies truncated or binary responses', async () => {
  for (const file of ['binary', 'invalid', 'large', 'short']) {
    expect((await cli('read', first, file)).exitCode).toBe(5);
  }
  const result = JSON.parse((await cli('read', first, 'limit')).stdout);
  expect(result.content).toHaveLength(262144);
  expect(result.sha256).toBe(createHash('sha256').update('A'.repeat(262144)).digest('hex'));
});

it('rechecks Connect and local permission changes after reading before returning content', async () => {
  onRead = () => { revoked = true; };
  expect((await cli('read', first, 'file')).exitCode).toBe(5);
  revoked = false;
  onRead = () => { policy.locations[0].readers = []; save(); };
  expect((await cli('read', first, 'file')).exitCode).toBe(5);
  expect((await cli('read', first, 'file')).exitCode).toBe(5);
  expect(calls.filter(type => type === 'host.read_file')).toHaveLength(2);
  unlinkSync(policyFile);
  expect((await cli('list')).exitCode).toBe(5);
});

it('revokes access during setup before the provider receives the prompt', async () => {
  onProvision = () => { revoked = true; };
  expect((await cli('spawn', first, 'check build')).exitCode).toBe(5);
  expect(calls).toContain('environment.provision');
  expect(calls).not.toContain('thread.start');
});

it('isolates personal defaults, blocks stale grants, and pins the resolved registration on spawn', async () => {
  expect((await cli('spawn', '--default', 'check')).exitCode).toBe(5);
  expect((await cli('default', first)).exitCode).toBe(0);
  login(bob);
  expect((await cli('default', second)).exitCode).toBe(5);
  login(outsider);
  policy.locations[1].runners.push(outsider);
  save();
  expect(JSON.parse((await cli('list')).stdout).defaultSourceId).toBeNull();
  expect((await cli('default', first)).exitCode).toBe(5);
  expect((await cli('default', second)).exitCode).toBe(0);
  expect(JSON.parse((await cli('list')).stdout).defaultSourceId).toBe(second);
  login(alice);
  expect(JSON.parse((await cli('list')).stdout).defaultSourceId).toBe(first);
  expect(server.ctx.toProjects().find(p => p.id === policy.localProject)?.defaultSourceId).toBeUndefined();
  const run = await cli('spawn', '--default', 'check');
  expect(run.exitCode, run.stderr).toBe(0);
  const id = JSON.parse(run.stdout).threadId;
  expect(getConversationThread(server.ctx.db, id)?.projectSourceId).toBe(first);
  policy.locations[0].runners = [];
  save();
  expect(JSON.parse((await cli('list')).stdout)).toMatchObject({ defaultSourceId: null, defaultUnavailable: true });
  expect((await cli('spawn', '--default', 'stop')).exitCode).toBe(5);
  expect(calls.filter(type => type === 'thread.start')).toHaveLength(1);
  expect((await cli('default', second)).exitCode).toBe(0);
  expect(getConversationThread(server.ctx.db, id)?.projectSourceId).toBe(first);
});

it('uses the owner default for a new Thread, preserves explicit targets and blocks removal', async () => {
  const { ctx } = server;
  const projectId = policy.localProject;
  const change = (sourceId: string) => runCli(['node','zcc','project','source','default',projectId,sourceId,'--json'], { serverUrl: server.url });
  const launch = async (extra = {}) => {
    const response = await fetch(server.url + 'api/v1/threads', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, providerId: 'checkout-test', title: 'test', input: ['check'], ...extra })
    });
    return { status: response.status, body: await response.json() };
  };
  expect((await change(first)).exitCode).toBe(0);
  const implicit = await launch();
  expect(implicit.status, JSON.stringify(implicit.body)).toBe(201);
  const ownerThread = getConversationThread(ctx.db, implicit.body.thread.id);
  expect(ownerThread).toMatchObject({ hostId: policy.locations[0].hostId, projectSourceId: first });
  expect((await change(second)).exitCode).toBe(0);
  const explicit = await launch({ hostId: policy.locations[0].hostId });
  expect(explicit.status, JSON.stringify(explicit.body)).toBe(201);
  expect(getConversationThread(ctx.db, explicit.body.thread.id)?.projectSourceId).toBe(first);
  await ctx.projects.removeSource(projectId, second);
  expect(await launch()).toMatchObject({ status: 409, body: { code: 'default-checkout-unavailable' } });
  const reused = await launch({ environment: { kind: 'reuse', environmentId: ownerThread!.environmentId } });
  expect(reused.status, JSON.stringify(reused.body)).toBe(201);
  expect(getConversationThread(ctx.db, reused.body.thread.id)?.hostId).toBe(ownerThread?.hostId);
  expect(getConversationThread(ctx.db, ownerThread!.id)?.projectSourceId).toBe(first);
  expect(JSON.parse((await cli('list')).stdout).defaultSourceId).toBeNull();
});

it('pins an admitted thread to the same work grant, source and native session', async () => {
  const result = await cli('spawn', first, 'check build');
  expect(result.exitCode, result.stderr).toBe(0);
  const { threadId } = JSON.parse(result.stdout);
  expect(getConversationThread(server.ctx.db, threadId)?.projectSourceId).toBe(first);
  expect(calls).toContain('thread.start');
  expect((await cli('status', first, threadId)).exitCode).toBe(0);
  expect((await cli('resume', first, threadId)).exitCode).toBe(5);
  updateConversationThreadStatus(server.ctx.db, threadId, 'idle');
  setConversationProviderThreadId(server.ctx.db, threadId, 'native');
  policy.locations[0].runners.push(outsider);
  save();
  login(outsider);
  expect((await cli('resume', first, threadId)).exitCode).toBe(5);
  login(alice);
  expect((await cli('resume', second, threadId)).exitCode).toBe(5);
  expect((await cli('resume', first, threadId)).exitCode).toBe(0);
  expect(calls.filter(type => type === 'thread.resume')).toHaveLength(1);
  revoked = true;
  expect((await cli('status', first, threadId)).exitCode).toBe(5);
});

it('requires a dedicated login and an explicit tunnel port before sending credentials', async () => {
  for (const config of [
    { project: 'demo', grants: [{ target: 'checkout', secret: key(alice) }] },
    { project: 'demo', port, grants: [{ target: 'different', secret: key(alice) }] }
  ]) {
    writeFileSync(clientFile, JSON.stringify(config));
    expect((await cli('list')).exitCode).toBe(2);
  }
  expect(transport).not.toHaveBeenCalled();
});

it('keeps removed registrations hidden and refuses insecure client or server files', async () => {
  await server.ctx.projects.removeSource(policy.localProject, first);
  expect(JSON.parse((await cli('list')).stdout).locations.map((row: any) => row.sourceId)).toEqual([second]);
  expect((await cli('read', first, 'a')).exitCode).toBe(5);
  chmodSync(policyFile, 0o644);
  expect((await cli('list')).exitCode).toBe(5);
  expect(startCheckoutGateway(server.ctx)).toBeUndefined();
  chmodSync(clientFile, 0o644);
  expect((await cli('list')).exitCode).toBe(1);
  vi.stubEnv('ZANA_CHECKOUT_CLIENT', '');
  expect((await cli('list')).exitCode).toBe(2);
  expect((await cli('read', 'bad', 'a')).exitCode).toBe(2);
});

it('uses the actual Connect work session and loses access when the manager revokes it', async () => {
  const { createHmac } = await import('node:crypto');
  const { openConnectDatabase } = await import('../../../../website/connect/database.mjs');
  const { createRegistry } = await import('../../../../website/connect/registry.mjs');
  const { createConnectApi } = await import('../../../../website/connect/http.mjs');
  const db = await openConnectDatabase(':memory:', { production: false });
  try {
    await db.migrate();
    await db.query('CREATE TABLE users(id TEXT PRIMARY KEY, github_login TEXT)');
    await db.query('CREATE TABLE sessions(id TEXT PRIMARY KEY, user_id TEXT, expires_at BIGINT)');
    for (const user of ['owner', 'operator']) {
      await db.query('INSERT INTO users VALUES($1,$1)', [user]);
      await db.query('INSERT INTO sessions VALUES($1,$1,$2)', [user, Date.now() + 60000]);
    }
    const origin = 'https://connect.example.org';
    const registry = createRegistry(db, { domain: 'connect.example.org', accountUrl: origin });
    const sessionSecret = 'fixture-only';
    const api = createConnectApi({ db, registry, sessionSecret });
    const call = async (user: string, action: string, input: object) => {
      const signed = createHmac('sha256', sessionSecret).update(user).digest('base64url');
      const result = await api.dispatch(new Request(origin + '/api/connect/collaboration/' + action, {
        method: 'POST', headers: { origin, cookie: 'zcc_session=' + user + '.' + signed, 'content-type': 'application/json' },
        body: JSON.stringify(input)
      }));
      expect(result.ok, action).toBe(true);
      return result.json();
    };
    const { id: orgId } = await call('owner', 'org-create', { name: 'Engineering' });
    const { id: projectId } = await call('owner', 'project-create', { orgId, name: 'App', visibility: 'private' });
    const { id: invitationId } = await call('owner', 'invite', { orgId, userId: 'operator', role: 'operator' });
    await call('operator', 'respond', { invitationId, accept: true });
    await call('owner', 'grant', { projectId, userId: 'operator' });
    const target = { ...binding, projectId };
    const { id: grantId } = await call('owner', 'work-grant', { ...target, userId: 'operator', scope: 'run' });
    const { token } = await call('operator', 'work-login', { ...target, clientProject: 'demo' });
    await gateway!.close();
    policy.projectId = projectId;
    policy.locations[0].readers = [grantId];
    save();
    gateway = startCheckoutGateway(server.ctx, (url, options) => api.dispatch(new Request(url, options)));
    const configure = (project: string) => writeFileSync(clientFile, JSON.stringify({ project, port, grants: [{ target: 'checkout', secret: token }] }));
    configure('another-project');
    expect((await cli('list')).exitCode).toBe(5);
    configure('demo');
    expect((await cli('read', first, 'README.md')).exitCode).toBe(0);
    await call('owner', 'work-revoke', { ...target, grantId });
    expect((await cli('read', first, 'README.md')).exitCode).toBe(5);
    expect(calls.filter(type => type === 'host.read_file')).toHaveLength(1);
  } finally { await db.close(); }
}, 30000);
