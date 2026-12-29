import { afterEach, expect, it, vi } from 'vitest';
import { createPluginServicesRegistry } from '@zana-ai/zcc-plugin-sdk/server';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import plugin from '../server.js';
import { BotHosts } from './bot-hosts.js';

const machine = { id: 'worker', name: 'Build box', connected: false, isDefault: true };
const projects = [
  { id: 'remote', name: 'Core', local: false, path: '/secret', executionMachines: [machine] },
  { id: 'other', name: 'UI', local: true, executionMachines: [
    { id: 'mac', name: 'Laptop', connected: true, isDefault: true }, { ...machine, isDefault: false }
  ] }
];
const metadata = { version: 1, label: 'Cloud lab', hostIds: ['worker', 'mac', 'invented'] };
function fixture() {
  const services = createPluginServicesRegistry();
  const host = createFakePluginHost({ pluginId: 'bots', services, listProjects: async () => projects });
  return { ...host, services, hosts: new BotHosts(host.zcc) };
}
afterEach(() => vi.useRealTimers());

it('uses the same checkout catalog for the picker, plugin consumers and the CLI without sharing paths or granting access', async () => {
  const { zcc, services, harness } = fixture();
  await plugin(zcc);
  const bots = services.use<{ registerBotHostProvider(id: string): void; listBotHosts(): Promise<unknown> }>('bots');
  const dispose = services.provide('cloud-lab', {
    botHostProvider: () => ({ ...metadata, connected: true, name: 'Imposter', path: '/private' })
  });
  bots.registerBotHostProvider('cloud-lab');
  const hosting = { pluginId: 'cloud-lab', label: 'Cloud lab' };
  const catalog = await harness.callRpc('catalog', {});
  expect(catalog).toMatchObject({ projects: [{ executionMachines: [{ ...machine, hosting }] }, {
    executionMachines: [projects[1]!.executionMachines[0], { ...machine, isDefault: false, hosting }]
  }] });
  expect(JSON.stringify(catalog)).not.toMatch(/secret|private|Imposter|invented/);
  const cli = (...args: string[]) => harness.runCli(['hosts', ...args]);
  const rows = JSON.parse((await cli('--json')).stdout!);
  expect(rows).toHaveLength(3);
  expect(rows[1].hosting).toBeUndefined();
  expect(await bots.listBotHosts()).toEqual(rows);
  expect((await cli('--project', 'remote')).stdout).toContain('Cloud lab · Build box · Offline · Core · --project remote --machine worker');
  expect((await cli('--project', 'missing')).stdout).toContain('No registered bot hosts');
  expect((await cli('--provider', 'unknown')).exitCode).toBe(1);
  await expect(harness.callRpc('create', { name: 'Scout', projectId: 'other', hostId: 'invented' })).rejects.toThrow(/registered checkout/);
  dispose();
  expect((await cli()).stdout).not.toContain('Cloud lab');
  expect((await cli()).stdout).toContain('Build box');
});

it('ignores conflicting claims, expired registrations and invalid responses while retaining native machines', async () => {
  vi.useFakeTimers();
  const { hosts, services } = fixture();
  for (const id of ['bots', '', '~', 'a'.repeat(101), 4]) expect(() => hosts.register(id)).toThrow();
  const read = vi.fn<() => unknown>(() => metadata);
  services.provide('first', { botHostProvider: read });
  hosts.register('first');
  for (const invalid of [null, 'bad', {}, { ...metadata, version: 2 }, { ...metadata, label: 'x\ny' },
    { ...metadata, hostIds: new Array(1025).fill('worker') }, { ...metadata, hostIds: [null] }]) {
    read.mockReturnValueOnce(invalid);
    expect((await hosts.list())[0]!.hosting).toBeUndefined();
  }
  const dispose = services.provide('second', { botHostProvider: () => metadata });
  hosts.register('second');
  expect((await hosts.list())[0]!.hosting).toBeUndefined();
  dispose();
  expect((await hosts.list())[0]!.hosting?.label).toBe('Cloud lab');
  for (let i = 0; i < 30; i++) hosts.register('provider-' + i);
  expect(() => hosts.register('extra')).toThrow(/Too many/);
  vi.advanceTimersByTime(90_000);
  hosts.register('extra');
  expect((await hosts.list())[0]!.hosting).toBeUndefined();
});

it('bounds optional lookups and coalesces overlapping reads of a stalled provider', async () => {
  vi.useFakeTimers();
  const { hosts, services } = fixture();
  const stalled = vi.fn(() => new Promise(() => {}));
  services.provide('slow', { botHostProvider: stalled });
  services.provide('good', { botHostProvider: () => metadata });
  hosts.register('slow');
  hosts.register('good');
  const lists = Promise.all([hosts.list(), hosts.list()]);
  await vi.advanceTimersByTimeAsync(751);
  for (const rows of await lists) expect(rows[0]!.hosting?.pluginId).toBe('good');
  expect(stalled).toHaveBeenCalledOnce();
});
