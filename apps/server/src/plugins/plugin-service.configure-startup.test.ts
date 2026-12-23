import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { waitForPluginStartup } from '../services/threads/thread-provider-catalog.js';
import { createPluginService } from './plugin-service.js';
import { PLUGIN_STARTUP_CONCURRENCY } from './plugin-load-scheduler.js';
import { pluginStorePath, type InstalledPluginRow } from './plugin-store.js';

const probe = vi.hoisted(() => vi.fn<(id: string, position: number) => Promise<{ instructions: string }>>());
vi.mock('./isolated-plugin-runtime.js', () => ({
  createIsolatedPluginRuntime({ api, entry }: Parameters<typeof import('./isolated-plugin-runtime.js').createIsolatedPluginRuntime>[0]) {
    const id = /fixture-\d+/.exec(entry)![0];
    api.agents.contributeInstructions('static-' + id);
    api.agents.configure(() => probe(id, 0));
    if (id === 'fixture-0') api.agents.configure(() => probe(id, 1));
    return { started: Promise.resolve(), dispose: vi.fn() };
  }
}));

const roots: string[] = [];
const services: ReturnType<typeof createPluginService>[] = [];
afterEach(() => {
  for (const service of services.splice(0)) service.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  probe.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function fixture(count: number, requires: Record<number, string[]> = {}) {
  vi.stubEnv('ZCC_OFFICIAL_MARKETPLACE_URL', 'off');
  vi.stubEnv('ZCC_COMMUNITY_MARKETPLACE_SOURCE', 'off');
  vi.stubEnv('ZCC_INTERNAL_MARKETPLACE_SOURCE', 'off');
  const dataDir = mkdtempSync(join(tmpdir(), 'startup-instructions-'));
  roots.push(dataDir);
  const bundledRoot = join(dataDir, 'bundled');
  mkdirSync(bundledRoot);
  mkdirSync(join(dataDir, 'plugins'));
  const plugins = Array.from({ length: count }, (_, n): InstalledPluginRow => {
    const id = 'fixture-' + n;
    const rootDir = join(dataDir, id);
    mkdirSync(rootDir);
    writeFileSync(join(rootDir, 'package.json'), JSON.stringify({
      name: 'zcc-plugin-' + id, version: '1.0.0', type: 'module',
      zcc: { name: id, description: 'Startup fixture', branding: { icon: 'Puzzle' }, server: './server.mjs', requires: requires[n] }
    }));
    writeFileSync(join(rootDir, 'server.mjs'), 'export default function () {}');
    return {
      id, rootDir, version: '1.0.0', name: id, description: 'Startup fixture', icon: 'Puzzle', enabled: true,
      sourceKind: 'path', source: 'path:' + rootDir, provenance: 'direct', serverEntry: './server.mjs', appEntry: null,
      status: 'running', statusDetail: null, installedAt: 1, updatedAt: 1, npmResolvedVersion: null,
      npmIntegrity: null, gitResolvedCommit: null, catalogMarketplace: null, catalogEntryId: null
    };
  });
  writeFileSync(pluginStorePath(dataDir), JSON.stringify({ version: 1, plugins }));
  const service = createPluginService({ dataDir, bundledRoot });
  vi.spyOn(service, 'reconcileBuiltins').mockResolvedValue([]);
  services.push(service);
  const skill = join(dataDir, 'skills-generated', 'plugin-instructions', 'SKILL.md');
  return { service, dataDir, skill, rootsFile: join(dataDir, 'injected-skill-roots.json') };
}

it('overlaps only independent startup instructions, preserving the complete first-session snapshot and order', async () => {
  const { service, skill, rootsFile } = fixture(6, { 1: ['fixture-0'] });
  const gate = Promise.withResolvers<void>();
  const order: string[] = [];
  let active = 0, peak = 0;
  probe.mockImplementation(async (id, position) => {
    order.push(id + ':' + position);
    peak = Math.max(peak, ++active);
    await gate.promise;
    active--;
    if (id === 'fixture-3') throw Error('configuration unavailable');
    return { instructions: 'instruction-' + id + '-' + position };
  });
  const startup = service.start();
  let ready = false;
  const waiting = waitForPluginStartup().then(value => { ready = value; });
  try {
    await vi.waitFor(() => expect(peak).toBe(PLUGIN_STARTUP_CONCURRENCY), { timeout: 5_000 });
    expect(order).not.toContain('fixture-1:0');
    expect(order).not.toContain('fixture-0:1');
    expect(ready).toBe(false);
    expect(existsSync(skill)).toBe(false);
  } finally {
    gate.resolve();
    await Promise.all([startup, waiting]);
  }
  expect(peak).toBe(PLUGIN_STARTUP_CONCURRENCY);
  expect(ready).toBe(true);
  expect(existsSync(rootsFile)).toBe(true);
  expect(order.indexOf('fixture-0:1')).toBeLessThan(order.indexOf('fixture-1:0'));
  expect(readFileSync(skill, 'utf8').match(/instruction-fixture-\d-\d/g)).toEqual([
    // Dependency ordering places fixture-1 after all independent roots.
    'instruction-fixture-0-0', 'instruction-fixture-0-1', 'instruction-fixture-2-0',
    'instruction-fixture-4-0', 'instruction-fixture-5-0', 'instruction-fixture-1-0'
  ]);
  expect((await service.readLogs('fixture-3', 10)).join('\n')).toContain('configuration unavailable');
});

it('does not schedule more providers or publish a partial catalogue when stopped during startup', async () => {
  const { service, skill, rootsFile } = fixture(7);
  const gate = Promise.withResolvers<void>();
  probe.mockImplementation(async () => { await gate.promise; return { instructions: 'obsolete' }; });
  const startup = service.start();
  try {
    await vi.waitFor(() => expect(probe).toHaveBeenCalled(), { timeout: 5_000 });
    const queued = service.syncInjectedSkillRoots();
    service.stop();
    gate.resolve();
    await queued;
    await service.syncInjectedSkillRoots();
  } finally {
    gate.resolve();
    await startup;
  }
  expect(probe.mock.calls.length).toBeLessThanOrEqual(PLUGIN_STARTUP_CONCURRENCY);
  expect(existsSync(skill)).toBe(false);
  expect(existsSync(rootsFile)).toBe(false);
});

it('finishes a pre-existing provider before its newly activated dependent', async () => {
  const { service, skill } = fixture(2, { 1: ['fixture-0'] });
  probe.mockResolvedValue({ instructions: 'initial' });
  await service.enable('fixture-0');
  const gate = Promise.withResolvers<void>();
  probe.mockReset().mockImplementation(async (id) => {
    if (id === 'fixture-0') await gate.promise;
    return { instructions: id + ' content' };
  });
  const startup = service.start();
  try {
    await vi.waitFor(() => expect(probe).toHaveBeenCalled(), { timeout: 5_000 });
    expect(probe.mock.calls).toEqual([['fixture-0', 0]]);
  } finally {
    gate.resolve();
    await startup;
  }
  expect(probe.mock.calls).toEqual([['fixture-0', 0], ['fixture-0', 1], ['fixture-1', 0]]);
  expect(readFileSync(skill, 'utf8')).toContain('fixture-1 content');
});

it('keeps startup pending through an overlapping install and publishes only the newest contributors', async () => {
  const { service, dataDir, skill } = fixture(1);
  const old = Promise.withResolvers<void>(), fresh = Promise.withResolvers<void>();
  const added = join(dataDir, 'fixture-1');
  mkdirSync(added);
  writeFileSync(join(added, 'package.json'), JSON.stringify({
    name: 'zcc-plugin-fixture-1', version: '1.0.0', type: 'module',
    zcc: { name: 'Added', description: 'Concurrent install', branding: { icon: 'Puzzle' }, server: './server.mjs' }
  }));
  writeFileSync(join(added, 'server.mjs'), 'export default function () {}');
  probe.mockImplementationOnce(async () => {
    await old.promise;
    return { instructions: 'obsolete' };
  }).mockImplementation(async id => {
    if (id === 'fixture-1') await fresh.promise;
    return { instructions: 'current-' + id };
  });
  const startup = service.start();
  let ready = false;
  const waiting = waitForPluginStartup().then(value => { ready = value; });
  let install: Promise<unknown> | undefined;
  try {
    await vi.waitFor(() => expect(probe).toHaveBeenCalled(), { timeout: 5_000 });
    install = service.install(added);
    await vi.waitFor(() => expect(service.status('fixture-1')).toBe('running'), { timeout: 5_000 });
    const refresh = service.syncInjectedSkillRoots();
    expect(service.syncInjectedSkillRoots()).toBe(refresh);
    old.resolve();
    await vi.waitFor(() => expect(probe).toHaveBeenCalledWith('fixture-1', 0), { timeout: 5_000 });
    expect(ready).toBe(false);
    expect(existsSync(skill)).toBe(false);
  } finally {
    old.resolve();
    fresh.resolve();
    await Promise.all([startup, waiting, install]);
  }
  const body = readFileSync(skill, 'utf8');
  expect(ready).toBe(true);
  expect(body).toContain('static-fixture-1');
  expect(body).toContain('current-fixture-1');
  expect(body).not.toContain('obsolete');
});

it('removes static and dynamic instructions on a disable that overlaps a blocked refresh', async () => {
  const { service, skill } = fixture(2);
  probe.mockImplementation(async id => ({ instructions: 'configured-' + id }));
  await service.start();
  expect(readFileSync(skill, 'utf8')).toContain('static-fixture-1');
  const gate = Promise.withResolvers<void>();
  probe.mockClear().mockImplementationOnce(async () => {
    await gate.promise;
    return { instructions: 'stale' };
  });
  const prior = service.syncInjectedSkillRoots();
  let disable: Promise<unknown> | undefined;
  try {
    await vi.waitFor(() => expect(probe).toHaveBeenCalled(), { timeout: 5_000 });
    disable = service.disable('fixture-1');
    await vi.waitFor(() => expect(service.status('fixture-1')).toBe('disabled'), { timeout: 5_000 });
    expect(service.syncInjectedSkillRoots()).toBe(prior);
  } finally {
    gate.resolve();
    await Promise.all([prior, disable]);
  }
  const body = readFileSync(skill, 'utf8');
  expect(body).not.toContain('fixture-1');
  expect(body).not.toContain('stale');
  expect(body).toContain('configured-fixture-0');
});
