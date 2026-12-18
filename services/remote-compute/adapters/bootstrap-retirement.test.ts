import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { retireMachine } from './bootstrap.js';

afterEach(() => vi.unstubAllGlobals());

const host = randomUUID(), project = randomUUID(), id = randomUUID();
const cwd = '/home/cloud/zana-projects/example/demo';
const instance = { instanceId: randomUUID(), connectMachines: true, sharedProductServices: true, projectSources: true };
const machine = { id: host, type: 'persistent', isPrimary: false, canRepairViaSsh: false, status: 'disconnected', homeDir: '/home/cloud' };
const binding = { id: project, path: cwd, hostId: host };
const environment = { projectId: project, hostId: host, path: cwd, managed: false, isWorktree: false, workspaceProvisionType: 'unmanaged', status: 'ready' };
const activity = { activeBackgroundCommandCount: 0, activeBackgroundAgentCount: 0, activeWorkflowCount: 0, activePlanModeCount: 0, activeGoalCount: 0 };
const thread = {
  id, hostId: host, projectId: project, cwd, title: `Remote work ${id.slice(0, 8)}`, originPluginId: 'sdk', isWorktree: false,
  status: 'idle', hasPendingInteraction: false, hasPendingPeerReview: false, activity
};
const workload = { activeThreads: 0, terminals: 0, truncated: false };
const performance = { hostId: host, connected: false, workload };
const path = `hosts/${host}`;
const history = 'threads/history?archived=active&offset=';
const missing = () => Response.json({ error: 'host not found' }, { status: 404 });

function fixture() {
  const controller = new AbortController();
  const input = { host, project, cwd, port: 9123, signal: controller.signal };
  const routes: Record<string, unknown> = {
    'system/instance': instance, [path]: machine, projects: { projects: [binding] }, hosts: [machine],
    scheduler: { tasks: [{ enabled: false, projectId: project }] },
    [`projects/${project}/environments`]: { environments: [environment] }, [`threads?projectId=${project}`]: { threads: [thread] },
    [`threads/${id}/queued-messages`]: [], [`${history}0`]: { rows: [thread], nextOffset: 1 }, [`${history}1`]: { rows: [] },
    'cli-agents': { sessions: [{ hostId: host, projectId: project, status: 'exited' }] }, [`${path}/performance`]: performance,
    [`DELETE ${path}`]: { ok: true }
  };
  const writes: string[] = [];
  const request = vi.fn(async (url: string, init: RequestInit) => {
    const route = url.slice('http://127.0.0.1:9123/api/v1/'.length);
    if (init.method !== 'GET') writes.push(`${init.method} ${route}`);
    expect(url).toBe(`http://127.0.0.1:9123/api/v1/${route}`);
    expect(init).toMatchObject({ signal: input.signal, redirect: 'error', headers: { 'content-type': 'application/json' } });
    const handler = routes[init.method === 'GET' ? route : `${init.method} ${route}`];
    const value = typeof handler === 'function' ? handler() : handler;
    return value instanceof Response ? value : Response.json(value);
  });
  vi.stubGlobal('fetch', request);
  return { controller, input, routes, request, writes };
}

it('only deletes the host after confirming inactive dedicated work and paginated history', async () => {
  const { input, writes } = fixture();
  await retireMachine(input);
  expect(writes).toEqual([`DELETE ${path}`]);
});

it.each([
  { port: 1 }, { port: 65536 }, { project: '' }, { host: 'other' }, { cwd: '/home/cloud/demo' },
  { cwd: '/home/../cloud/zana-projects/example/demo' }, { cwd: `${cwd}.git` }, { cwd: `${cwd}/` }
])('rejects invalid checkpoint fields before any requests: %j', async invalid => {
  const { input, request } = fixture();
  await expect(retireMachine({ ...input, ...invalid })).rejects.toThrow('retry release');
  expect(request).not.toHaveBeenCalled();
});

it.each<[string, string, unknown]>([
  ['Connect disabled', 'system/instance', { ...instance, connectMachines: false }],
  ['primary', path, { ...machine, isPrimary: true }], ['connected', path, { ...machine, status: 'connected' }],
  ['other host', path, { ...machine, id: randomUUID() }], ['other home', path, { ...machine, homeDir: '/other' }],
  ['SSH host', path, { ...machine, sshHost: 'user-host' }], ['workspace', path, { ...machine, defaultWorkspacePath: cwd }],
  ['no Project', 'projects', { projects: [] }], ['wrong checkout', 'projects', { projects: [{ ...binding, path: '/other' }] }],
  ['second Project', 'projects', { projects: [binding, { ...binding, id: randomUUID() }] }],
  ['other source', 'projects', { projects: [binding, { ...binding, id: randomUUID(), hostId: null, sources: [{ hostId: host }] }] }],
  ['schedule', 'scheduler', { tasks: [{ projectId: project, enabled: true }] }],
  ['worktree', `projects/${project}/environments`, { environments: [{ ...environment, isWorktree: true }] }],
  ['user Thread', `threads?projectId=${project}`, { threads: [{ ...thread, originPluginId: null }] }],
  ['other SDK Thread', `threads?projectId=${project}`, { threads: [{ ...thread, title: 'other' }] }],
  ['pending', `threads?projectId=${project}`, { threads: [{ ...thread, hasPendingInteraction: true }] }],
  ['background work', `threads?projectId=${project}`, { threads: [{ ...thread, activity: { ...activity, activeGoalCount: 1 } }] }],
  ['queued', `threads/${id}/queued-messages`, [{}]],
  ['other Thread', `${history}1`, { rows: [{ ...thread, projectId: randomUUID() }] }],
  ['pagination loop', `${history}1`, { rows: [], nextOffset: 1 }],
  ['CLI Agent', 'cli-agents', { sessions: [{ hostId: host, projectId: project, status: 'running' }] }],
  ['terminal', `${path}/performance`, { ...performance, workload: { ...workload, terminals: 1 } }],
  ['truncated', `${path}/performance`, { ...performance, workload: { ...workload, truncated: true } }],
  ['reconnect', `${path}/performance`, { ...performance, connected: true }],
  ['wrong response', `${path}/performance`, { ...performance, hostId: randomUUID() }],
  ['generic 404', path, () => Response.json({ error: 'not found' }, { status: 404 })],
  ['host still listed', path, missing], ['missing workload data', `${path}/performance`, missing]
])('refuses unsafe retirement: %s', async (_reason, route, value) => {
  const { input, routes, writes } = fixture();
  routes[route] = value;
  await expect(retireMachine(input)).rejects.toThrow('retry release');
  expect(writes).toEqual([]);
});

it.each(['projects', 'system/instance', path])('revalidates %s after scanning workloads', async route => {
  const { input, routes, writes } = fixture();
  const before = routes[route];
  routes[route] = () => {
    routes[route] = route === path ? { ...machine, status: 'connected' } : route === 'projects'
      ? { projects: [] } : { ...instance, instanceId: randomUUID() };
    return before;
  };
  await expect(retireMachine(input)).rejects.toThrow('retry release');
  expect(writes).toEqual([]);
});

it('accepts a concurrent removal only with matching host-specific 404 and roster absence', async () => {
  const { input, routes } = fixture();
  routes[`DELETE ${path}`] = missing;
  await expect(retireMachine(input)).rejects.toThrow('retry release');
  routes.hosts = [];
  await retireMachine(input);
});

it('respects cancellation up to the mutation', async () => {
  const { input, controller, routes, writes } = fixture();
  routes[`${path}/performance`] = () => { controller.abort(); return performance; };
  await expect(retireMachine(input)).rejects.toMatchObject({ name: 'AbortError' });
  expect(writes).toEqual([]);
});
