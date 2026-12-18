import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createEnvironment, updateEnvironmentStatus, upsertHost } from '@zana-ai/zcc-db';
import { startProductServer } from './product-server.js';
import { inspectRegistration } from './checkout-access.js';
import { AmbiguousHostError, HostUnavailableError } from './host-hub.js';
import { runCli } from '../../../../packages/cli/src/lib/run-cli.js';

it('persists preferences across restart and refuses stale, missing, or offline defaults without falling back', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'source-default-'));
  const start = () => startProductServer({ dataDir: join(dir, 'data'), origins: { serverPort: 0 } });
  let server = await start();
  try {
    const primary = upsertHost(server.ctx.db, { name: 'Laptop', hostKeyHash: '1'.repeat(64) });
    const other = upsertHost(server.ctx.db, { name: 'Linux', hostKeyHash: '2'.repeat(64), isPrimary: false });
    const project = await server.ctx.projects.add(dir);
    const original = 'original:' + project.id;
    const cli = async (action: string, ...args: string[]) => runCli(
      ['node', 'zcc', 'project', 'source', action, project.id, ...args, '--json'], { serverUrl: server.url });
    const read = async () => JSON.parse((await cli('list')).stdout);
    const ready = () => {
      server.ctx.hostHub.ensureHostSessionReady = vi.fn();
      server.ctx.hostHub.callHostOnlineRpc = vi.fn(async ({ command }) => ({
        directories: command.paths.map((path: string) => ({ path, requestedPath: path, status: 'ready',
          checkout: { origin: 'example.org/test', fingerprint: 'a'.repeat(64) } }))
      })) as any;
    };
    ready();
    expect(await read()).toMatchObject({ defaultSourceId: original, defaultMissing: false });
    const add = async () => JSON.parse((await cli('add', '--machine', other.id, '--path', '/src')).stdout).source;
    const extra = await add();
    expect((await cli('default', 'missing')).exitCode).not.toBe(0);
    expect((await cli('default', extra.id)).exitCode).toBe(0);
    await server.close();
    server = await start();
    expect(await read()).toMatchObject({ defaultSourceId: extra.id, defaultMissing: false });
    expect(server.ctx.toProjects().find(row => row.id === project.id)).toMatchObject({ path: project.path, defaultSourceId: extra.id });
    expect((await cli('default', extra.id)).exitCode).not.toBe(0);
    const post = (path: string, body: object) => fetch(server.url + 'api/v1/' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    expect((await post('projects/' + project.id + '/sources/default', { sourceId: extra.id, user: 'other' })).status).toBe(400);
    const offline = await post('terminals', { projectId: project.id, profile: 'shell' });
    expect(offline.status).not.toBe(201);
    expect((await post('threads', { projectId: project.id, hostId: null, input: ['check'] })).status).toBe(400);
    expect((await post('projects/' + project.id + '/environments', { workspace: { kind: 'unmanaged' }, hostId: 1 })).status).toBe(400);
    expect((await post('terminals', { projectId: project.id, profile: 'shell', projectSourceId: 'other' })).status).toBe(409);
    expect((await read()).defaultSourceId).toBe(extra.id);
    ready();
    expect((await cli('remove', extra.id)).exitCode).toBe(0);
    const replacement = await add();
    expect(replacement.id).not.toBe(extra.id);
    expect(await read()).toMatchObject({ defaultSourceId: extra.id, defaultMissing: true });
    expect((await post('terminals', { projectId: project.id, profile: 'shell' })).status).toBe(409);
    expect((await post('projects/' + project.id + '/environments', { workspace: { kind: 'unmanaged' } })).status).toBe(409);
    await expect(server.ctx.projects.setDefaultSource(project.id, extra.id, other.id, primary.id)).rejects.toThrow(/changed/);
    expect((await cli('default', original)).exitCode).toBe(0);
    expect(await read()).toMatchObject({ defaultSourceId: original, defaultMissing: false });
    expect(server.ctx.toProjects().find(row => row.id === project.id)?.defaultSourceId).toBeUndefined();
  } finally { await server.close(); rmSync(dir, { recursive: true, force: true }); }
});

it('pins default branch discovery to the original machine even when another checkout is connected', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'source-branches-'));
  const server = await startProductServer({ dataDir: join(dir, 'data'), origins: { serverPort: 0 } });
  try {
    const primary = upsertHost(server.ctx.db, { name: 'Primary', hostKeyHash: 'a'.repeat(64) });
    const remote = upsertHost(server.ctx.db, { name: 'Remote', hostKeyHash: 'b'.repeat(64), isPrimary: false });
    const project = await server.ctx.projects.add(dir);
    let primaryOnline = true;
    server.ctx.hostHub.resolveHostId = vi.fn((id?: string) => {
      if (id === primary.id && !primaryOnline) throw new HostUnavailableError('Primary offline');
      if (!id && primaryOnline) throw new AmbiguousHostError();
      return id ?? remote.id;
    });
    const rpc = vi.fn(async ({ command }: { command: { paths?: string[] } }) => command.paths
      ? { directories: command.paths.map(path => ({ requestedPath: path, path, status: 'ready',
        checkout: { origin: 'example.org/team/repo', fingerprint: 'b'.repeat(64) } })) }
      : { branches: ['main'], truncated: false });
    server.ctx.hostHub.ensureHostSessionReady = vi.fn() as any;
    server.ctx.hostHub.callHostOnlineRpc = rpc as any;
    const { path, binding } = await inspectRegistration(server.ctx, project, primary.id, remote.id, '/remote/checkout');
    await server.ctx.projects.addSource(project.id, { hostId: remote.id, path, binding }, primary.id);
    const branches = (hostId?: string) => fetch(`${server.url}api/v1/projects/${project.id}/branches${hostId ? `?hostId=${hostId}` : ''}`);
    expect((await branches()).status).toBe(200);
    expect(rpc).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: primary.id, command: expect.objectContaining({ workspacePath: project.path }) }));
    expect((await branches(remote.id)).status).toBe(200);
    expect(rpc).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: remote.id, command: expect.objectContaining({ workspacePath: '/remote/checkout' }) }));
    primaryOnline = false; rpc.mockClear();
    expect((await branches()).status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
    expect((await branches(remote.id)).status).toBe(200);
  } finally { await server.close(); rmSync(dir, { recursive: true, force: true }); }
});

it('registers canonical host paths and denies unknown, busy and canonical source mutations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'source-api-'));
  const server = await startProductServer({ dataDir: join(dir, 'data'), origins: { serverPort: 0 } });
  try {
    const primary = upsertHost(server.ctx.db, { name: 'Primary', hostKeyHash: 'a'.repeat(64) });
    const remote = upsertHost(server.ctx.db, { name: 'Remote', hostKeyHash: 'b'.repeat(64), isPrimary: false });
    const project = await server.ctx.projects.add(dir);
    const call = (method: string, suffix = '', body?: unknown) => fetch(`${server.url}api/v1/projects/${project.id}/sources${suffix}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    server.ctx.hostHub.ensureHostSessionReady = vi.fn() as any;
    const rpc = vi.fn(async ({ hostId, command }: { hostId: string; command: { paths: string[] } }) => ({
      directories: [{ requestedPath: command.paths[0], path: hostId === primary.id ? command.paths[0] : '/canonical/remote/repo',
        status: 'ready', checkout: { origin: 'example.org/team/repo', fingerprint: 'b'.repeat(64) } }]
    }));
    server.ctx.hostHub.callHostOnlineRpc = rpc as any;
    expect((await call('POST', '', { hostId: randomUUID(), path: '/repo' })).status).toBe(404);
    expect((await call('POST', '', { hostId: remote.id, path: '../repo' })).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
    const created = await call('POST', '', { hostId: remote.id, path: '/symlink/repo' });
    expect(created.status).toBe(201);
    const { project: updated, source: registered } = await created.json();
    expect(registered).toEqual(updated.sources[0]);
    const duplicate = await call('POST', '', { hostId: remote.id, path: '/symlink/repo' });
    expect((await duplicate.json()).source).toEqual(registered);
    expect(updated.path).toBe(project.path);
    expect(updated.sources[0]).toMatchObject({ hostId: remote.id, path: '/canonical/remote/repo' });
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ hostId: remote.id, command: {
      type: 'host.inspect_directories', checkoutIdentity: true, paths: ['/symlink/repo']
    } }));
    expect((await (await call('GET')).json()).sources).toHaveLength(2);
    const source = updated.sources[0];
    server.ctx.terminalSessions.set('active', { id: 'active', projectId: project.id, hostId: remote.id, status: 'running', title: 'Active', profile: 'shell', cwd: '/canonical/remote/repo', createdAt: Date.now() });
    expect((await call('DELETE', `/${source.id}`)).status).toBe(409);
    server.ctx.terminalSessions.delete('active');
    const setup = createEnvironment(server.ctx.db, { projectId: project.id, hostId: remote.id, status: 'provisioning' });
    expect((await call('DELETE', `/${source.id}`)).status).toBe(409);
    updateEnvironmentStatus(server.ctx.db, setup.id, 'failed');
    expect((await call('DELETE', `/${source.id}`)).status).toBe(200);
    expect((await call('DELETE', `/${source.id}`)).status).toBe(404);
    expect((await call('DELETE', `/original:${project.id}`)).status).toBe(409);
    expect((await call('POST', '', { hostId: primary.id, path: '/different' })).status).toBe(409);
    rpc.mockRejectedValueOnce(new Error('offline'));
    expect((await call('POST', '', { hostId: remote.id, path: '/repo' })).status).toBe(409);
    expect((await call('PATCH')).status).toBe(405);
    const cli = (...args: string[]) => runCli(['node', 'zcc', 'project', 'source', args[0], project.id, ...args.slice(1), '--json'], { serverUrl: server.url });
    const invalid = await fetch(`${server.url}api/v1/threads`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: project.id, projectSourceId: 'stale', input: 'task' })
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ code: 'invalid-source' });
    const added = await cli('add', '--machine', remote.id, '--path', '/symlink/repo');
    expect(added.exitCode, added.stderr).toBe(0);
    const checkout = JSON.parse(added.stdout).source;
    expect(checkout).toMatchObject({ hostId: remote.id, path: '/canonical/remote/repo' });
    expect(JSON.parse((await cli('list')).stdout).sources).toContainEqual(checkout);
    const removed = await cli('remove', checkout.id);
    expect(removed.exitCode, removed.stderr).toBe(0);
    expect(JSON.parse(removed.stdout)).toEqual({ projectId: project.id, removed: checkout.id });
    expect(JSON.parse((await cli('list')).stdout).sources).toHaveLength(1);
  } finally { await server.close(); rmSync(dir, { recursive: true, force: true }); }
});

it('binds manual review to both folders and refuses stale, unverified and withdrawn registrations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'source-review-'));
  const server = await startProductServer({ dataDir: join(dir, 'data'), origins: { serverPort: 0 } });
  const { ctx } = server;
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    const primary = upsertHost(ctx.db, { name: 'Primary', hostKeyHash: 'a'.repeat(64) });
    const remote = upsertHost(ctx.db, { name: 'Remote', hostKeyHash: 'b'.repeat(64), isPrimary: false });
    const project = await ctx.projects.add(dir);
    const endpoint = server.url + 'api/v1/projects/' + project.id + '/sources';
    const register = (reviewToken?: string, agent = false) => fetch(endpoint, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(agent ? { 'x-zcc-caller-session-id': 'caller' } : {}) },
      body: JSON.stringify({ hostId: remote.id, path: '/repo', reviewToken })
    });
    ctx.hostHub.ensureHostSessionReady = vi.fn() as any;
    let fingerprint = 'a'.repeat(64);
    let candidate: string | null = 'example.org/team/fork';
    let redirect = false;
    ctx.hostHub.callHostOnlineRpc = vi.fn(async ({ hostId, command }) => ({
      directories: [{ requestedPath: command.paths[0], path: redirect ? '/changed' : command.paths[0], status: 'ready',
        checkout: { origin: hostId === primary.id ? 'example.org/team/repo' : candidate, fingerprint } }]
    })) as any;
    const verify = () => ctx.verifyCheckout(project.id, remote.id);
    const first = await register();
    expect(first.status).toBe(409);
    const { review } = await first.json();
    expect(review).toMatchObject({ original: 'example.org/team/repo', candidate, path: '/repo' });
    expect((await register('malformed')).status).toBe(400);
    expect((await register(review.token, true)).status).toBe(409);
    fingerprint = 'b'.repeat(64);
    candidate = null;
    const retry = await register(review.token);
    expect(retry.status).toBe(409);
    const updated = (await retry.json()).review;
    expect(updated.token).not.toBe(review.token);
    expect((await (await fetch(endpoint)).json()).sources).toHaveLength(1);
    candidate = 'example.org/team/repo';
    expect((await register(updated.token)).status).toBe(409);
    candidate = null;
    const confirmed = await register(updated.token);
    expect(confirmed.status).toBe(201);
    const { source } = await confirmed.json();
    const audit = log.mock.calls.map(([line]) => String(line)).filter(line => line.includes('project.checkout'));
    expect(audit.map(line => JSON.parse(line).status)).toContain(409);
    expect(JSON.parse(audit.at(-1)!)).toMatchObject({ action: 'register', status: 201, machine: expect.stringMatching(/^[a-f0-9]{24}$/) });
    for (const secret of [remote.id, updated.token, project.id, '/repo', 'example.org']) expect(audit.join()).not.toContain(secret);
    expect(source.verification).toBe('reviewed');
    await expect(verify()).resolves.toBeUndefined();
    redirect = true;
    await expect(verify()).rejects.toMatchObject({ code: 'checkout-unavailable' });
    redirect = false;
    fingerprint = 'c'.repeat(64);
    await expect(verify()).rejects.toMatchObject({ code: 'checkout-changed' });
    const options = await fetch(server.url + 'api/v1/system/execution-options?projectId=' + project.id + '&hostId=' + remote.id);
    expect(options.status).toBe(409);
    expect((await options.json()).code).toBe('checkout-unavailable');
    fingerprint = 'b'.repeat(64);
    await expect(ctx.verifyCheckout(project.id, remote.id, null)).rejects.toMatchObject({ code: 'checkout-changed' });
    await expect(ctx.verifyCheckout(project.id, remote.id, source.id)).resolves.toBeUndefined();
    await expect(ctx.verifyCheckout(project.id, primary.id, source.id)).rejects.toMatchObject({ code: 'checkout-changed' });
    upsertHost(ctx.db, { id: remote.id, name: 'Replacement', hostKeyHash: 'c'.repeat(64) });
    await expect(verify()).rejects.toMatchObject({ code: 'checkout-changed' });
    await ctx.projects.removeSource(project.id, source.id);
    await ctx.projects.addSource(project.id, { hostId: remote.id, path: '/repo' }, primary.id);
    await expect(verify()).rejects.toMatchObject({ code: 'checkout-unverified' });
    upsertHost(ctx.db, { id: remote.id, name: 'Forwarder', hostKeyHash: 'c'.repeat(64), enrollmentCapability: 'peer.forward' });
    expect((await register()).status).toBe(404);
    expect((await (await fetch(endpoint)).json()).sources).toHaveLength(1);
    expect(ctx.toProjects().find(row => row.id === project.id)?.sources).toEqual([]);
    await expect(verify()).rejects.toMatchObject({ code: 'checkout-unverified' });
  } finally { log.mockRestore(); await server.close(); rmSync(dir, { recursive: true, force: true }); }
});
