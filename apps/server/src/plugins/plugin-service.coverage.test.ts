import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realpathSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { buildPluginHost } from '@zana-ai/zcc-plugin-build';
import { openDatabase, upsertHost } from '@zana-ai/zcc-db';
import { createPluginService } from './plugin-service.js';
import { PluginHostArtifactRegistry } from './plugin-host-artifact-registry.js';

const dirs: string[] = [];
const services: ReturnType<typeof createPluginService>[] = [];
const databases: ReturnType<typeof openDatabase>[] = [];
const directory = () => { const path = mkdtempSync(join(tmpdir(), 'zcc-plugin-service-coverage-')); dirs.push(path); return path; };
afterEach(() => {
  services.splice(0).forEach(service => service.stop());
  databases.splice(0).forEach(db => db.close());
  dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
});

it('only forwards roots inspected on the registered execution machine for Project host calls', async () => {
  const pluginDir = join(directory(), 'scoped');
  mkdirSync(pluginDir);
  writeFileSync(join(pluginDir, 'package.json'), JSON.stringify({
    name: 'zcc-plugin-scoped', version: '0.1.0',
    engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
    zcc: { name: 'Scoped', description: 'Scoped host calls', branding: { icon: 'Puzzle' }, server: './server.mjs', host: './host.ts' }
  }));
  writeFileSync(join(pluginDir, 'server.mjs'), `export default function(zcc) {
    zcc.rpc.method('callProject', request => zcc.host.projectCall(request));
    zcc.rpc.method('callDevice', async hostId => (await zcc.host.experimental_client()).call('read', null, { hostId }));
  }`);
  writeFileSync(join(pluginDir, 'host.ts'), `export default function(api) { api.methods.register('read', () => 'read'); }`);
  await buildPluginHost(pluginDir, '1.0.0');
  const hostArtifacts = new PluginHostArtifactRegistry();
  const db = openDatabase(join(directory(), 'db.sqlite'));
  databases.push(db);
  const primary = upsertHost(db, { name: 'Primary', hostKeyHash: 'local' }).id;
  const remote = upsertHost(db, { name: 'Remote', hostKeyHash: 'remote' }).id;
  const projectRoot = directory();
  const projects = [
    { id: 'registered', path: projectRoot, sources: [{ id: 'mapped', hostId: remote, path: '/remote/mapped' }] },
    { id: 'unavailable', path: join(projectRoot, 'missing') },
    { id: 'ssh', path: '/local/metadata', hostId: remote, remote: { host: 'box', remotePath: '/remote/ssh' } }
  ];
  const callHostOnlineRpc = vi.fn(async ({ command }: { command: { type: string; paths?: string[] } }) => {
    if (command.type !== 'host.inspect_directories') return { output: { source: 'host' } };
    const requestedPath = command.paths![0]!;
    const path = requestedPath.startsWith('/remote/') ? '/canonical' + requestedPath
      : requestedPath === projectRoot ? realpathSync(projectRoot) : null;
    return { directories: [{ requestedPath, path, status: path ? 'ready' : 'missing' }] };
  });
  const ctx = {
    db, projects: { list: () => projects }, toProjects: () => projects,
    config: { getConfig: () => ({}) },
    hostHub: { resolveHostId: (id: string) => id, callHostOnlineRpc, connectedHostIds: () => [] }
  };
  const service = createPluginService({ dataDir: directory(), bundledRoot: directory(), pluginHostArtifacts: hostArtifacts, productContext: ctx as never });
  services.push(service);
  await service.install(pluginDir);
  await expect(service.callRpc('scoped', 'callProject', { projectId: 'forged', method: 'read' })).rejects.toThrow('unrecognized projectId');
  expect(callHostOnlineRpc).not.toHaveBeenCalled();
  await expect(service.callRpc('scoped', 'callProject', { projectId: 'unavailable', method: 'read' })).rejects.toThrow('project root is unavailable');
  expect(callHostOnlineRpc).toHaveBeenCalledTimes(1);
  expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({ hostId: primary, command: { type: 'host.inspect_directories', paths: [join(projectRoot, 'missing')] } }));
  await expect(service.callRpc('scoped', 'callProject', { projectId: 'registered', method: 'read' })).resolves.toEqual({ result: { source: 'host' } });
  expect(callHostOnlineRpc).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: primary, command: expect.objectContaining({ projectRoot: realpathSync(projectRoot) }) }));
  for (const [projectId, expected] of [['registered', '/remote/mapped'], ['ssh', '/remote/ssh']]) {
    callHostOnlineRpc.mockClear();
    await service.callRpc('scoped', 'callProject', { projectId, hostId: remote, method: 'read', projectRoot: '/forged' });
    expect(callHostOnlineRpc).toHaveBeenCalledTimes(2);
    expect(callHostOnlineRpc).toHaveBeenNthCalledWith(1, expect.objectContaining({ hostId: remote, command: { type: 'host.inspect_directories', paths: [expected] } }));
    expect(callHostOnlineRpc).toHaveBeenNthCalledWith(2, expect.objectContaining({ hostId: remote, command: expect.objectContaining({ type: 'plugin.host.call', projectRoot: '/canonical' + expected }) }));
  }
  await expect(service.callRpc('scoped', 'callProject', { projectId: '', method: 'read' })).rejects.toThrow('invalid project host call');
  callHostOnlineRpc.mockClear();
  await expect(service.callRpc('scoped', 'callDevice', primary)).resolves.toEqual({ source: 'host' });
  expect(callHostOnlineRpc).toHaveBeenCalledTimes(1);
  expect(callHostOnlineRpc).toHaveBeenCalledWith(expect.objectContaining({
    hostId: primary, command: expect.objectContaining({ type: 'plugin.host.call' })
  }));
  expect(callHostOnlineRpc.mock.calls[0]?.[0].command).not.toHaveProperty('projectRoot');
});

it('returns registered availability reasons and proceeds when admission plugins have no veto', async () => {
  const pluginDir = join(directory(), 'availability');
  mkdirSync(pluginDir);
  writeFileSync(join(pluginDir, 'package.json'), JSON.stringify({
    name: 'zcc-plugin-availability', version: '0.1.0',
    engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
    zcc: { name: 'Availability', description: 'Tab availability', branding: { icon: 'Puzzle' }, server: './server.mjs', toolPolicy: true }
  }));
  writeFileSync(join(pluginDir, 'server.mjs'), `export default function(zcc) {
    zcc.ui.registerProjectTabAvailability({ tabId: 'main', evaluate: ({ projectId }) => ({ available: projectId === 'yes', reason: 'configured' }) });
    zcc.hooks.on(() => ({ action: 'proceed' }));
    zcc.hooks.onToolPolicy(() => ({ action: 'allow' }));
  }`);
  const service = createPluginService({ dataDir: directory(), bundledRoot: directory() });
  services.push(service);
  await service.install(pluginDir);
  await expect(service.evaluateProjectTabAvailability({ pluginId: 'availability', tabId: 'main', projectId: 'yes' }))
    .resolves.toEqual({ available: true, reason: 'configured' });
  await expect(service.evaluateProjectTabAvailability({ pluginId: 'availability', tabId: 'main', projectId: 'no' }))
    .resolves.toEqual({ available: false, reason: 'configured' });
  await expect(service.admitDispatch({ dispatchId: 'd', threadId: 't', projectId: 'p', generation: 1 }))
    .resolves.toEqual({ action: 'proceed' });
  await expect(service.decideToolPolicy({ invocationId: 'i', threadId: 't', projectId: 'p', providerId: 'codex', toolName: 'Read', input: {} }))
    .resolves.toEqual({ action: 'allow' });
});
