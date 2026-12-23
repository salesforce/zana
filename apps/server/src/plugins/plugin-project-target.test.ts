import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { destroyHost, openDatabase, updateHostDefaultWorkspacePath, upsertHost } from '@zana-ai/zcc-db';
import type { Project } from '@zana-ai/zcc-domain/project';
import { expect, it, onTestFinished, vi } from 'vitest';
import { resolvePluginProjectTarget } from './plugin-project-target.js';

function fixture(withPrimary = true) {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-checkout-'));
  const db = openDatabase(join(dir, 'db.sqlite'));
  onTestFinished(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  if (withPrimary) upsertHost(db, { id: 'primary', name: 'Main', hostKeyHash: 'one', isPrimary: true });
  upsertHost(db, { id: 'remote', name: 'Build', hostKeyHash: 'two', isPrimary: false, homeDir: '/home/dev' });
  const project: Project = {
    id: 'p', name: 'Project', path: '/local', createdAt: 1, lastActiveAt: 1,
    sources: [{ id: 's', hostId: 'remote', path: '/mapped', createdAt: 1 }]
  };
  const config = { remoteDefaultPath: '' };
  const resolveHostId = vi.fn((hostId: string) => hostId);
  const inspect = vi.fn(async ({ command }: { command: { paths: string[] } }) => ({
    directories: [{ requestedPath: command.paths[0], path: '/canonical', status: 'ready' }]
  }));
  const ctx = { db, toProjects: () => [project], config: { getConfig: () => config },
    hostHub: { resolveHostId, callHostOnlineRpc: inspect } };
  const resolve = (id?: string) => resolvePluginProjectTarget(ctx as never, 'p', id);
  return { db, project, config, resolveHostId, inspect, resolve };
}

it('chooses the SSH Project, machine, then configured default without falling back to HOME', async () => {
  const { db, project, config, resolve, inspect } = fixture();
  project.remote = { host: 'dev-box', remotePath: '/explicit' };
  project.hostId = 'remote';
  updateHostDefaultWorkspacePath(db, 'remote', '/machine');
  config.remoteDefaultPath = '/global';
  await expect(resolve()).resolves.toEqual({ hostId: 'remote', projectRoot: '/canonical' });
  delete project.remote.remotePath;
  await resolve();
  updateHostDefaultWorkspacePath(db, 'remote', null);
  await resolve();
  config.remoteDefaultPath = '';
  await expect(resolve()).rejects.toThrow('Register an absolute checkout');
  project.remote.remotePath = '/another ';
  await expect(resolve()).rejects.toThrow('root is unavailable');
  project.remote.remotePath = '\n';
  config.remoteDefaultPath = '/other';
  await expect(resolve()).rejects.toThrow('root is unavailable');
  expect(inspect.mock.calls.map(([request]) => request.command.paths)).toEqual([['/explicit'], ['/machine'], ['/global']]);
});

it('refuses unbound SSH, mismatched SSH, duplicate mappings, unknown and non-execution machines before probing', async () => {
  const { db, project, inspect, resolve } = fixture();
  project.remote = { host: 'dev-box', remotePath: '/ssh' };
  await expect(resolve()).rejects.toThrow('registered execution machine');
  await expect(resolve('remote')).rejects.toThrow('not bound');
  project.hostId = 'remote';
  await expect(resolve('primary')).rejects.toThrow('not bound');
  delete project.remote;
  delete project.hostId;
  project.sources!.push({ id: 's2', hostId: 'remote', path: '/other', createdAt: 2 });
  await expect(resolve('remote')).rejects.toThrow('one registered checkout');
  project.sources = [];
  project.quickAgent = true;
  await expect(resolve('remote')).rejects.toThrow('one registered checkout');
  await expect(resolve('unknown')).rejects.toThrow('not registered');
  await expect(resolve('')).rejects.toThrow('registered execution machine');
  await expect(resolve('remote\n')).rejects.toThrow('registered execution machine');
  upsertHost(db, { id: 'link', name: 'Link', hostKeyHash: 'three', enrollmentCapability: 'peer.forward' });
  project.hostId = 'link';
  await expect(resolve()).rejects.toThrow('not registered');
  destroyHost(db, 'remote');
  await expect(resolve('remote')).rejects.toThrow('not registered');
  expect(inspect).not.toHaveBeenCalled();
});

it('does not select the last connected host when an original Project loses its primary', async () => {
  const { resolve, inspect } = fixture(false);
  await expect(resolve()).rejects.toThrow('registered execution machine');
  expect(inspect).not.toHaveBeenCalled();
  await expect(resolve('remote')).resolves.toEqual({ hostId: 'remote', projectRoot: '/canonical' });
});

it('rejects substitutions and an offline machine and never probes an unrelated host', async () => {
  const { resolve, inspect, resolveHostId } = fixture();
  resolveHostId.mockReturnValueOnce('primary');
  await expect(resolve('remote')).rejects.toThrow('root is unavailable');
  resolveHostId.mockImplementationOnce(() => { throw new Error('offline'); });
  await expect(resolve()).rejects.toThrow('offline');
  expect(resolveHostId).toHaveBeenLastCalledWith('primary');
  expect(inspect).not.toHaveBeenCalled();
  inspect.mockRejectedValueOnce(new Error('disconnected'));
  await expect(resolve('remote')).rejects.toThrow('disconnected');
});

it('validates requested paths, including Windows drives, before sending a single directory probe', async () => {
  const { project, inspect, resolve } = fixture();
  for (const path of ['../repo', 'C:repo', '\\repo', '/bad\npath', '/tmp/\u007f', '']) {
    project.path = path;
    await expect(resolve()).rejects.toThrow('root is unavailable');
  }
  expect(inspect).not.toHaveBeenCalled();
  project.path = 'C:\\repo';
  await resolve();
  expect(inspect.mock.calls[0]![0].command.paths).toEqual(['C:\\repo']);
});

it('refuses ambiguous, inaccessible, missing, mismatched and noncanonical inspection results', async () => {
  const { inspect, resolve } = fixture();
  const ready = { requestedPath: '/mapped', path: '/canonical', status: 'ready' };
  for (const directories of [[], [ready, ready], [{ ...ready, requestedPath: '/other' }],
    ...['missing', 'inaccessible', 'not-directory'].map(status => [{ ...ready, status }]),
    ...[null, '../elsewhere', '/bad\0path'].map(path => [{ ...ready, path }])]) {
    inspect.mockResolvedValueOnce({ directories } as never);
    await expect(resolve('remote')).rejects.toThrow('root is unavailable');
  }
});

it('refuses a new source registration, changed default or host rebinding while a probe is in flight', async () => {
  const { project, resolve, config } = fixture();
  const mapped = resolve('remote');
  project.sources![0]!.id = 'replaced';
  await expect(mapped).rejects.toThrow('root is unavailable');
  const local = resolve();
  project.hostId = 'remote';
  await expect(local).rejects.toThrow('root is unavailable');
  project.remote = { host: 'dev-box' };
  config.remoteDefaultPath = '/original';
  const remote = resolve();
  config.remoteDefaultPath = '/replacement';
  await expect(remote).rejects.toThrow('root is unavailable');
});
