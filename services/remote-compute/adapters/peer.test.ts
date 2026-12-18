import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { PeerWorkPreservedError, peerHost } from './peer.js';

afterEach(() => vi.unstubAllGlobals());

const hostId = randomUUID(), projectId = randomUUID(), id = randomUUID(), environmentId = randomUUID(), terminalId = randomUUID();
const binding = { port: 17321, hostId, projectId };
const key = 'b'.repeat(64);
const lease = () => ({ key, expiresAt: Date.now() + 55_000 });
const signal = new AbortController().signal;
const threadPath = `threads/${id}`;
const shellPath = `terminals/${terminalId}`;
const envPath = `environments/${environmentId}`;
const projectPath = `projects/${projectId}/environments`;
const cwd = `/dev/shm/zana-remote-host/worktrees/${environmentId}/demo`;
const headSha = 'c'.repeat(40);
const secret = `zrw_${'a'.repeat(64)}`;

function fixture() {
  const nonce = randomUUID();
  const project = { id: projectId, hostId, path: '/home/cloud/zana-projects/org/demo' };
  const host = { id: hostId, status: 'connected', homeDir: '/home/cloud', type: 'persistent', isPrimary: false, canRepairViaSsh: false };
  const activity = { activeBackgroundAgentCount: 0, activeBackgroundCommandCount: 0, activeWorkflowCount: 0, activePlanModeCount: 0, activeGoalCount: 0 };
  const thread = { id, hostId, projectId, providerId: 'codex', environmentId, cwd, branchName: `zcc/peer-${nonce}-${environmentId}`,
    status: 'active', title: `Remote peer ${id} ${nonce}`, isWorktree: true, archivedAt: null as number | null,
    originPluginId: 'sdk', parentThreadId: null, hasPendingInteraction: false, hasPendingPeerReview: false, activity };
  const environment = { id: environmentId, hostId, projectId, managed: true, isWorktree: true, status: 'ready',
    workspaceProvisionType: 'managed-worktree', path: cwd, branchName: thread.branchName };
  const session = { id: terminalId, hostId, projectId, workspaceEnvironmentId: environmentId, title: thread.title, profile: 'shell', cwd, status: 'running' };
  const clean = { path: cwd, isGitRepo: true, isWorktree: true, dirty: false, filesTruncated: false, files: [], operation: { kind: 'none' },
    untracked: { state: 'fresh' }, branchName: thread.branchName, checkout: { kind: 'branch', branchName: thread.branchName, headSha } };
  const diff = { outcome: 'available', files: [], initialPatches: [], mergeBaseRef: headSha, truncated: false };
  const file = { path: 'README.md', relPath: 'README.md', content: 'Hello', encoding: 'utf8', contentType: null };
  const output = { text: '\x1b[32mOK\x1b[0m\r\n', startOffset: 1, endOffset: 14, truncated: true };
  const writes: string[] = [];
  const routes: Record<string, unknown> = {
    'execution-leases': { version: 1, maxSeconds: 60 },
    [`hosts/${hostId}`]: host, projects: { projects: [project] }, [threadPath]: { thread }, [projectPath]: { environments: [environment] },
    terminals: { sessions: [session] }, [shellPath]: { session }, [`${shellPath}/output?tailBytes=32768`]: output,
    [`${threadPath}/host-files/content?path=README.md`]: file, [`${threadPath}/child-summary`]: { total: 0 },
    [`${envPath}/status`]: clean, [`${envPath}/diff/files?${new URLSearchParams({ target: JSON.stringify({ type: 'all', mergeBaseBranch: 'refs/heads/zana' }) })}`]: diff,
    [`POST ${shellPath}/input`]: { ok: true },
    [`POST ${shellPath}/close`]: () => { session.status = 'exited'; return { ok: true }; },
    [`POST ${threadPath}/stop`]: () => { thread.status = 'idle'; return { ok: true, hostReleased: true, thread }; },
    [`POST ${threadPath}/archive`]: () => { thread.archivedAt = Date.now(); return { ok: true, threadId: id }; },
    [`DELETE ${envPath}`]: () => { routes[projectPath] = { environments: [] }; return { ok: true, environmentId }; }
  };
  const request = vi.fn(async (url: string, init: RequestInit) => {
    const prefix = `http://127.0.0.1:${binding.port}/api/v1/`;
    if (!url.startsWith(prefix)) throw new Error('Wrong origin');
    const route = url.slice(prefix.length);
    const key = init.method === 'GET' ? route : `${init.method} ${route}`;
    if (route.endsWith('/stop') || route.endsWith('/archive') || init.method === 'DELETE') {
      expect(init.headers).toHaveProperty('x-zcc-guarded-cleanup', '1');
    }
    if (init.method !== 'GET') writes.push(key);
    const handler = routes[key];
    const value = typeof handler === 'function' ? handler(JSON.parse(String(init.body ?? 'null'))) : handler;
    if (value === undefined) throw new Error('Unexpected request');
    return value instanceof Response ? value : Response.json(value);
  });
  vi.stubGlobal('fetch', request);
  const peers = peerHost(binding);
  return { host, project, thread, environment, session, clean, diff, file, output, routes, writes, request, peers };
}

it('rejects arbitrary origins, credentials, agent selection, prompts and path-shaped identifiers before making requests', async () => {
  const { peers, request } = fixture();
  for (const patch of [{ port: 1 }, { port: '8080' }, { port: 65536 }, { hostId: 'primary' }, { projectId: '../escape' }, { token: secret }]) {
    expect(() => peerHost({ ...binding, ...patch } as typeof binding)).toThrow('Peer verification failed');
  }
  await expect(peers.start(id, 'test', 'claude-yolo', signal, lease())).rejects.toMatchObject({ cleanupRequired: false });
  await expect(peers.start(id, secret, 'codex', signal, lease())).rejects.toMatchObject({ cleanupRequired: false });
  await expect(peers.start('../bad', 'test', 'codex', signal, lease())).rejects.toMatchObject({ cleanupRequired: false });
  await expect(peers.stop(id, AbortSignal.abort())).rejects.toThrow('do not release');
  expect(request).not.toHaveBeenCalled();
});

it.each([
  ['host', { isPrimary: true }], ['host', { id: randomUUID() }], ['host', { status: 'disconnected' }], ['host', { sshHost: 'other' }],
  ['project', { hostId: randomUUID() }], ['project', { path: '/tmp/demo' }], ['project', { remote: {} }], ['project', { quickAgent: true }],
  ['thread', { id: randomUUID() }], ['thread', { hostId: randomUUID() }], ['thread', { projectId: randomUUID() }],
  ['thread', { providerId: 'fake' }], ['thread', { permissionMode: 'full' }], ['thread', { originPluginId: 'other' }],
  ['thread', { title: `Remote peer ${id} ${randomUUID()}` }], ['thread', { cwd: '/tmp/demo' }], ['thread', { status: 'unknown' }],
  ['environment', { path: '/home/cloud/zana-projects/org/demo' }], ['environment', { managed: false }],
  ['environment', { isWorktree: false }], ['environment', { hostId: randomUUID() }], ['environment', { branchName: 'other' }]
] as const)('denies a mismatched %s %j without side effects', async (kind, patch) => {
  const state = fixture();
  Object.assign(state[kind], patch);
  await expect(state.peers.read(id, 'README.md', signal)).rejects.toThrow();
  await expect(state.peers.stop(id, signal)).rejects.toThrow();
  expect(state.writes).toEqual([]);
});

it('rejects multi-project and multi-source machines and unexpected response sizes', async () => {
  const { peers, routes, project, writes } = fixture();
  for (const extra of [{ ...project, id: randomUUID() }, { ...project, id: 'other', hostId: null, sources: [{ hostId }] }]) {
    routes.projects = { projects: [project, extra] };
    await expect(peers.inspect(id, signal)).rejects.toThrow();
  }
  routes.projects = { projects: [project], padding: ' '.repeat(4 * 1024 * 1024) };
  await expect(peers.inspect(id, signal)).rejects.toThrow();
  expect(writes).toEqual([]);
});

it('refuses old servers before dispatch and never accepts a missing or mismatched lease acknowledgement', async () => {
  const { peers, routes, writes } = fixture();
  routes['execution-leases'] = { version: 0 };
  await expect(peers.start(id, 'test', 'codex', signal, lease())).rejects.toMatchObject({ cleanupRequired: false });
  expect(writes).toEqual([]);
  const renewal = lease();
  const path = `POST ${threadPath}/execution-lease`;
  for (const reply of [{}, { threadId: randomUUID(), expiresAt: renewal.expiresAt }, { threadId: id, expiresAt: renewal.expiresAt + 1 }]) {
    routes[path] = { ok: true, ...reply };
    await expect(peers.renew(id, renewal, signal)).rejects.toThrow('Peer lease not confirmed');
  }
  routes[path] = { ok: true, threadId: id, expiresAt: renewal.expiresAt };
  await peers.renew(id, renewal, signal);
  await expect(peers.renew(id, { key, expiresAt: 0 }, signal)).rejects.toThrow();
  expect(writes).toEqual(Array(4).fill(path));
});

it('never adopts an existing id or compensates a lost launch against a different launch nonce', async () => {
  const { peers, routes, writes, thread } = fixture();
  await expect(peers.start(id, 'review', 'codex', signal, lease())).rejects.toMatchObject({ cleanupRequired: false });
  expect(writes).toEqual([]);
  routes[threadPath] = Response.json({ error: 'unknown-thread' }, { status: 404 });
  routes['POST threads'] = () => { routes[threadPath] = { thread }; throw new Error(secret); };
  await expect(peers.start(id, 'review', 'codex', signal, lease())).rejects.toMatchObject({ cleanupRequired: true, message: expect.not.stringContaining(secret) });
  expect(writes).toEqual(['POST threads']);
});

it('recovers a lost terminal acknowledgement by exact launch, even after cancellation', async () => {
  const { peers, routes, writes, request, thread, environment, session, clean } = fixture();
  const controller = new AbortController();
  routes[threadPath] = Response.json({ error: 'unknown-thread' }, { status: 404 });
  routes['POST threads'] = (body: { title: string; environment: { branchSlug: string } }) => {
    thread.title = session.title = body.title;
    thread.branchName = environment.branchName = clean.branchName = clean.checkout.branchName = `zcc/${body.environment.branchSlug}-${environmentId}`;
    routes[threadPath] = { thread };
    return Response.json({ ok: true, thread }, { status: 201 });
  };
  routes['POST terminals'] = () => { controller.abort(); throw new Error(secret); };
  await expect(peers.start(id, 'review', 'codex', controller.signal, lease())).rejects.toMatchObject({ cleanupRequired: false });
  expect(writes).toEqual(['POST threads', 'POST terminals', `POST ${shellPath}/close`, `POST ${threadPath}/stop`, `POST ${threadPath}/archive`, `DELETE ${envPath}`]);
  for (const [, init] of request.mock.calls) {
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', headers: { 'content-type': 'application/json' } });
    expect(init.headers).not.toHaveProperty('authorization');
  }
});

it('separates pending, background work, failed and completed states and only returns safe assistant text', async () => {
  const { peers, thread, environment, routes } = fixture();
  const inspect = () => peers.inspect(id, signal);
  thread.hasPendingInteraction = true;
  expect((await inspect()).status).toBe('waiting');
  thread.hasPendingInteraction = false;
  thread.status = 'error';
  environment.status = 'failed';
  expect((await inspect()).status).toBe('failed');
  environment.status = 'ready';
  thread.status = 'idle';
  thread.activity.activeBackgroundAgentCount = 1;
  expect((await inspect()).status).toBe('running');
  thread.activity.activeBackgroundAgentCount = 0;
  const items = [{ role: 'user', preview: 'private' }];
  routes[`${threadPath}/conversation-outline`] = { items };
  expect((await inspect()).status).toBe('failed');
  items.push({ role: 'assistant', preview: 'Done' });
  expect(await inspect()).toEqual({ id, status: 'succeeded', summary: 'Done', terminalId });
  items.push({ role: 'assistant', preview: secret });
  expect(await inspect()).not.toHaveProperty('summary');
  items.push({ role: 'bad', preview: secret });
  await expect(inspect()).rejects.toThrow('Cannot verify peer status');
});

it('confines reads to relative non-sensitive text files with exact returned paths', async () => {
  const { peers, file, request } = fixture();
  for (const path of ['/etc/passwd', '../a', 'a/../b', 'a//b', 'file://a', 'C:\\file', '.git/config', 'a/.env', 'dev/key.pem', 'auth.json', 'a%2fb', 'a\0b']) {
    await expect(peers.read(id, path, signal)).rejects.toThrow();
  }
  expect(request).not.toHaveBeenCalled();
  expect(await peers.read(id, file.path, signal)).toBe('Hello');
  const original = { ...file };
  for (const patch of [{ relPath: 'other' }, { path: '/tmp/file' }, { encoding: 'base64' }, { content: secret }, { content: 'a\0b' }, { content: 'é'.repeat(140000) }]) {
    Object.assign(file, original, patch);
    await expect(peers.read(id, original.path, signal)).rejects.toThrow('Peer file unavailable');
  }
});

it('restricts input to one bounded command, validates acknowledgements and strips terminal control codes', async () => {
  const { peers, request, routes, output } = fixture();
  for (const text of ['env', 'cat /etc/passwd', 'ls ..', 'pwd; env', 'echo $(pwd)', 'pwd\n', 'ls\rpwd', 'echo ' + 'x'.repeat(2048), `echo ${secret}`]) {
    await expect(peers.input(id, text, signal, key)).rejects.toThrow();
  }
  expect(request).not.toHaveBeenCalled();
  await peers.input(id, 'git status --short', signal, key);
  expect(request.mock.calls.at(-1)?.[1].body).toBe(JSON.stringify({ data: 'git status --short\r', leaseOwner: { threadId: id, key } }));
  routes[`POST ${shellPath}/input`] = { ok: 'true' };
  await expect(peers.input(id, 'pwd', signal, key)).rejects.toThrow();
  expect(await peers.output(id, signal)).toBe('OK\n');
  output.endOffset++;
  await expect(peers.output(id, signal)).rejects.toThrow();
  output.text = secret;
  output.endOffset = output.startOffset + secret.length;
  await expect(peers.output(id, signal)).rejects.toThrow();
});

it('never touches a foreign, reused, ambiguous or substituted shell', async () => {
  const { peers, routes, session, writes } = fixture();
  for (const patch of [{ workspaceEnvironmentId: randomUUID() }, { hostId: randomUUID() }, { projectId: randomUUID() }, { title: 'other' },
    { profile: 'codex' }, { cwd: '/tmp/other' }, { launchCommand: 'pwd' }, { id: '../bad' }]) {
    routes.terminals = { sessions: [{ ...session, ...patch }] };
    await expect(peers.stop(id, signal)).rejects.toThrow();
    await expect(peers.output(id, signal)).rejects.toThrow();
  }
  routes.terminals = { sessions: [session, session] };
  await expect(peers.input(id, 'pwd', signal, key)).rejects.toThrow();
  routes.terminals = { sessions: [session] };
  routes[shellPath] = { session: { ...session, id: randomUUID() } };
  await expect(peers.input(id, 'pwd', signal, key)).rejects.toThrow();
  await expect(peers.stop(id, signal)).rejects.toThrow('do not release');
  expect(writes).toEqual([]);
});

it.each([{ dirty: true }, { untracked: { state: 'pending' } }, { filesTruncated: true }, { path: '/tmp' }, { operation: { kind: 'merge' } }])(
  'stops the runtime but preserves uncertain or dirty work: %j', async patch => {
    const { peers, clean, writes } = fixture();
    Object.assign(clean, patch);
    await expect(peers.stop(id, signal)).rejects.toBeInstanceOf(PeerWorkPreservedError);
    expect(writes).toEqual([`POST ${shellPath}/close`, `POST ${threadPath}/stop`]);
  });

it('preserves unmerged commits, rejects incomplete destruction and recovers an archived peer', async () => {
  const { peers, diff, routes, writes } = fixture();
  diff.mergeBaseRef = 'a'.repeat(40);
  await expect(peers.stop(id, signal)).rejects.toThrow('preserve work');
  expect(writes).not.toContain(`POST ${threadPath}/archive`);
  diff.mergeBaseRef = headSha;
  const destroy = `DELETE ${envPath}`;
  const remove = routes[destroy];
  routes[destroy] = { ok: true, environmentId };
  await expect(peers.stop(id, signal)).rejects.toThrow('do not release');
  routes[destroy] = remove;
  writes.length = 0;
  await peerHost(binding).stop(id, signal);
  expect(writes).toEqual([destroy]);
});

it('preserves edits made between stop and archive rather than deleting the checkout', async () => {
  const { peers, routes, writes, thread, clean } = fixture();
  routes[`POST ${threadPath}/archive`] = () => {
    thread.archivedAt = Date.now();
    Object.assign(clean, { dirty: true });
    return { ok: true, threadId: id };
  };
  await expect(peers.stop(id, signal)).rejects.toBeInstanceOf(PeerWorkPreservedError);
  expect(writes).not.toContain(`DELETE ${envPath}`);
});

it('does not treat pending stop, unexpected children or missing proof as cleanup', async () => {
  const { peers, routes, writes, thread } = fixture();
  routes[`POST ${shellPath}/close`] = { ok: true };
  await expect(peers.stop(id, signal)).rejects.toThrow('do not release');
  routes.terminals = { sessions: [] };
  routes[`POST ${threadPath}/stop`] = { ok: true, hostReleased: true, thread: { ...thread, status: 'stopping' } };
  await expect(peers.stop(id, signal)).rejects.toThrow('do not release');
  routes[`POST ${threadPath}/stop`] = { ok: true, thread: { ...thread, status: 'idle' } };
  await expect(peers.stop(id, signal)).rejects.toThrow('do not release');
  routes[`POST ${threadPath}/stop`] = { ok: true, hostReleased: true, thread: { ...thread, status: 'idle' } };
  routes[`${threadPath}/child-summary`] = { total: 1 };
  await expect(peers.stop(id, signal)).rejects.toThrow('do not release');
  routes[threadPath] = Response.json({ error: 'unknown-thread' }, { status: 404 });
  await expect(peers.stop(id, signal)).rejects.toThrow('do not release');
  expect(writes).not.toContain(`POST ${threadPath}/archive`);
});
