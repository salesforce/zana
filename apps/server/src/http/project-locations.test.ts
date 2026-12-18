import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createEnvironment, getEnvironment, updateEnvironmentStatus, upsertHost } from '@zana-ai/zcc-db';
import { runCli } from '../../../../packages/cli/src/lib/run-cli.js';
import { startProductServer, type ProductServer } from './product-server.js';
import { HostUnavailableError } from './host-hub.js';
import { inspectRegistration } from './checkout-access.js';

let server: ProductServer;
let dir: string, project: string, primary: string, secondary: string, source: string;
let offline: boolean, redirected: boolean, changed: boolean;
const files = new Map<string, string>();
const changes: string[] = [];
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const cli = (...args: string[]) => runCli(['node', 'zcc', ...args, '--json'], { serverUrl: server.url });
const json = async (...args: string[]) => {
  const result = await cli(...args);
  expect(result.exitCode, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
};
const api = (path: string, body?: unknown, method = body ? 'POST' : 'GET') =>
  fetch(server.url + 'api/v1/' + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const projectApi = (suffix: string, body?: unknown, method?: string) => api('projects/' + project + '/' + suffix, body, method);
const attach = (folder: string, hostId = secondary) => projectApi('environments', { hostId, folder });
async function register() {
  const { ctx } = server;
  const saved = ctx.toProjects().find(row => row.id === project)!;
  const { binding } = await inspectRegistration(ctx, saved, primary, secondary, dir);
  const next = await ctx.projects.addSource(project, { hostId: secondary, path: dir, verification: 'matched', binding }, primary);
  return next.sources![0].id;
}

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'project-location-')));
  server = await startProductServer({ dataDir: join(dir, '.data'), origins: { serverPort: 0 } });
  const { ctx } = server;
  primary = upsertHost(ctx.db, { name: 'A', hostKeyHash: '1'.repeat(64) }).id;
  secondary = upsertHost(ctx.db, { name: 'B', hostKeyHash: '2'.repeat(64), isPrimary: false }).id;
  project = (await ctx.projects.add(dir)).id;
  offline = redirected = changed = false;
  changes.length = 0;
  files.clear();
  for (const folder of ['red', 'blue']) mkdirSync(join(dir, folder));
  ctx.hostHub.ensureHostSessionReady = vi.fn((id: string) => {
    if (offline && id === secondary) throw new HostUnavailableError();
  }) as any;
  ctx.hostHub.resolveHostId = vi.fn((id: string) => { ctx.hostHub.ensureHostSessionReady(id); return id; });
  ctx.hostHub.callHostOnlineRpc = vi.fn(async ({ hostId, command: c }) => {
    if (c.type === 'host.inspect_directories') return { directories: c.paths.map((path: string) => ({
      requestedPath: path, path: redirected && path !== dir ? '/outside' : path, status: 'ready',
      checkout: { origin: 'example.org/repo', fingerprint: hash(changed && path !== dir ? 'changed' : path) }
    })) };
    const key = hostId + ':' + (c.root ?? c.rootPath ?? c.workspacePath ?? c.path);
    if (c.type === 'host.read_file') return { content: files.get(key) ?? key, encoding: 'utf8' };
    if (c.type === 'host.write_file') {
      if (hash(files.get(key) ?? key) !== c.expectedSha256) return { outcome: 'conflict' };
      files.set(key, c.content); changes.push(key);
      return { outcome: 'written', sha256: hash(c.content) };
    }
    if (c.type === 'host.list_branches') return { branches: [key], truncated: false };
    if (c.type === 'host.list_paths') return { paths: [{ name: key, path: 'VERSION', kind: 'file' }], truncated: false };
    if (c.type === 'environment.provision') return { path: c.path, isGitRepo: false, isWorktree: false };
    throw new Error('Unexpected command ' + c.type);
  }) as any;
  source = await register();
});
afterEach(async () => { await server.close(); rmSync(dir, { force: true, recursive: true }); });

it('routes CLI discovery, reads and revision-checked saves across equal paths on two machines and two folders', async () => {
  const ids = new Set<string>();
  for (const hostId of [primary, secondary]) {
    const sourceId = hostId === primary ? 'original:' + project : source;
    const host = ['--host', hostId];
    const rootRead = await json('project', 'content', project, 'VERSION', ...host);
    expect(rootRead.content).toBe(hostId + ':' + dir);
    for (const folder of ['red', 'blue']) {
      const root = join(dir, folder), key = hostId + ':' + root;
      const result = await attach(folder, hostId);
      expect(result.status, await result.clone().text()).toBe(201);
      const environmentId = (await result.json()).environment.id;
      ids.add(environmentId);
      expect((await (await attach(folder, hostId)).json()).environment.id).toBe(environmentId);
      const target = ['--environment', environmentId];
      const location = { projectId: project, sourceId, hostId, environmentId, root };
      const read = await json('project', 'content', project, 'VERSION', ...target);
      expect(read).toMatchObject({ location, content: key, sha256: hash(key) });
      expect(await json('project', 'paths', project, ...target, ...host, '--query', 'VER')).toMatchObject({ location, paths: [{ name: key }] });
      expect(await json('project', 'branches', project, ...target)).toMatchObject({ location, branches: [key] });
      const write = ['project', 'write', project, 'VERSION', ...target, '--source', sourceId, '--sha256', read.sha256, '--text', 'saved'];
      expect(await json(...write)).toMatchObject({ ok: true, location });
      expect((await cli(...write)).exitCode).not.toBe(0);
      expect((await json('project', 'content', project, 'VERSION', ...target)).content).toBe('saved');
      expect((await json('project', 'content', project, 'VERSION', ...host)).content).toBe(hostId + ':' + dir);
      const reuse = await projectApi('environments', { hostId, workspace: { kind: 'reuse', environmentId } });
      expect((await reuse.json()).environment).toMatchObject({ id: environmentId, hostId, path: root });
    }
  }
  expect(ids.size).toBe(4);
  expect(new Set(changes).size).toBe(4);
  expect((await json('project', 'content', project, 'VERSION')).location.hostId).toBe(primary);
});

it('refuses conflicting, missing, foreign, stale and offline selectors before dispatch', async () => {
  const env = (await (await attach('red')).json()).environment;
  const suffix = 'environmentId=' + env.id;
  const foreign = createEnvironment(server.ctx.db, { projectId: 'other', hostId: primary, path: dir, status: 'ready' });
  for (const arg of ['host=secondary', 'environment=red', 'folder=red', 'sourceId=old', 'hostId=', 'hostId=x&hostId=y', 'environmentId=', 'environmentId=x&environmentId=y']) {
    expect((await projectApi('paths?' + arg)).status).toBe(400);
  }
  for (const arg of [suffix + '&hostId=' + primary, 'environmentId=' + foreign.id, 'environmentId=' + randomUUID()]) {
    expect((await projectApi('branches?' + arg)).status).toBe(409);
  }
  for (const path of ['../escape', '/absolute', 'a%5Cb', '.git/config', 'a&path=b']) {
    expect((await projectApi('files/content?path=' + path)).status).toBe(400);
  }
  const edit = { sourceId: 'wrong', path: 'VERSION', expectedSha256: hash('test'), content: 'bad' };
  expect((await projectApi('files/content?' + suffix, edit, 'PUT')).status).toBe(409);
  expect((await projectApi('files/content', edit, 'PUT')).status).toBe(409);
  expect((await projectApi('files/content?' + suffix, { ...edit, sourceId: source, expectedSha256: '' }, 'PUT')).status).toBe(400);
  expect((await projectApi('environments', { hostId: primary, workspace: { kind: 'reuse', environmentId: env.id } })).status).toBe(404);
  expect((await api('terminals', { projectId: project, workspace: { kind: 'reuse', environmentId: env.id }, isolateScratch: true })).status).toBe(400);
  expect((await api('threads', { projectId: project, environmentId: env.id })).status).toBe(400);
  offline = true;
  expect((await projectApi('paths?' + suffix)).status).toBe(503);
  expect((await projectApi('branches')).status).toBe(200);
  offline = false;
  changed = true;
  expect((await projectApi('files/content?path=VERSION&' + suffix)).status).toBe(409);
  expect((await api('environments/' + env.id + '/status')).status).toBe(409);
  expect((await attach('red')).status).toBe(409);
  changed = false;
  expect((await projectApi('sources/' + source, undefined, 'DELETE')).status).toBe(200);
  expect((await projectApi('paths?' + suffix)).status).toBe(409);
  expect(await register()).not.toBe(source);
  expect((await projectApi('paths?' + suffix)).status).toBe(409);
  expect((await projectApi('environments', { workspace: { kind: 'reuse', environmentId: env.id } })).status).toBe(409);
  expect(getEnvironment(server.ctx.db, env.id)).toMatchObject({ path: env.path, status: 'destroyed' });
  const replacement = (await (await attach('red')).json()).environment;
  expect(replacement.id).not.toBe(env.id);
  expect((await projectApi('branches?environmentId=' + replacement.id)).status).toBe(200);
  expect((await projectApi('branches?' + suffix)).status).toBe(409);
  expect(changes).toEqual([]);
});

it('preserves local attachments through a desktop credential rotation while rejecting replaced folders and remote registrations', async () => {
  const local = createEnvironment(server.ctx.db, { projectId: project, hostId: primary, path: join(dir, 'red'), status: 'ready' });
  expect((await (await attach('red', primary)).json()).environment.id).toBe(local.id);
  const remote = (await (await attach('red')).json()).environment;
  upsertHost(server.ctx.db, { id: primary, name: 'A', hostKeyHash: '3'.repeat(64), isPrimary: true });
  upsertHost(server.ctx.db, { id: secondary, name: 'B', hostKeyHash: '4'.repeat(64), isPrimary: false });
  expect((await (await attach('red', primary)).json()).environment.id).toBe(local.id);
  expect((await projectApi('paths?environmentId=' + local.id)).status).toBe(200);
  expect((await projectApi('paths?environmentId=' + remote.id)).status).toBe(409);
  changed = true;
  expect((await projectApi('paths?environmentId=' + local.id)).status).toBe(409);
});

it('restricts attachments to canonical subdirectories and refuses competing owners and unusable environments', async () => {
  symlinkSync(dir, join(dir, 'link'), 'junction');
  for (const path of ['.', '..', 'a/../b', '/tmp', '.git', 'a\\b', 'node_modules/x', '']) {
    expect((await attach(path)).status).toBe(400);
  }
  expect((await attach('link', primary)).status).toBe(409);
  redirected = true;
  expect((await attach('red')).status).toBe(409);
  redirected = false;
  const busy = createEnvironment(server.ctx.db, { projectId: project, hostId: primary, path: join(dir, 'red'), status: 'provisioning' });
  expect((await attach('red', primary)).status).toBe(409);
  updateEnvironmentStatus(server.ctx.db, busy.id, 'failed');
  expect((await projectApi('paths?environmentId=' + busy.id)).status).toBe(409);
  createEnvironment(server.ctx.db, { projectId: 'other', hostId: primary, path: join(dir, 'blue'), managed: true, status: 'ready' });
  expect((await attach('blue', primary)).status).toBe(409);
  expect((await projectApi('environments', { folder: 'red', hostId: primary, workspace: { kind: 'personal' } })).status).toBe(400);
  expect((await api('projects/missing/environments', { folder: 'red', hostId: primary })).status).toBe(409);
});
