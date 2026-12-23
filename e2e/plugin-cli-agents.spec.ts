/**
 * Electron production-boundary for `sdk.cliAgents` (#860): a plugin worker lists, gets and subscribes to a
 * real CLI Agent. Asserts snapshot-then-deltas, monotonic `seq`, `exited` as the last event, and that
 * dispose stops delivery. `done` is never asserted: the status tracker does not produce it.
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect } from './fixtures/app.js';
import { rpcOn, waitForRunning, writeHomeConfig } from './fixtures/aida-p2.js';
import { makeFakeAgentBinary } from './sdk/harness.js';

const PLUGIN = 'cli-agents-probe';
const PROBE_DIR = fileURLToPath(new URL('./fixtures/plugins/cli-agents-probe', import.meta.url));
const PRODUCT_PORT = 20_000 + ((process.pid + 7) % 10_000);
const PRODUCT_URL = `http://127.0.0.1:${PRODUCT_PORT}`;
const agent = makeFakeAgentBinary({ profile: 'claude', sequence: 'work-then-idle' });

interface ProbeEvent { type: string; seq: number; agent: { id: string; status: string; state?: string; stateSource?: string } }
interface Probe { events: ProbeEvent[]; errors: string[] }

const test = base.extend<{ projectDir: string }>({
  projectDir: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-cli-agents-'));
    try { await use(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  },
  launchEnv: async ({ home }, use) => {
    const rootDir = join(home, 'cli-agents-plugins', PLUGIN);
    cpSync(PROBE_DIR, rootDir, { recursive: true });
    mkdirSync(join(home, '.zcc/plugins'), { recursive: true });
    writeFileSync(join(home, '.zcc/plugins/installed.json'), JSON.stringify({
      version: 1,
      plugins: [{
        id: PLUGIN, version: '0.1.0', name: 'CLI Agents Probe', enabled: true, status: 'running', provenance: 'direct',
        sourceKind: 'path', source: `path:${rootDir}`, rootDir, serverEntry: './server.ts', appEntry: null,
        installedAt: Date.now(), updatedAt: Date.now()
      }]
    }));
    writeHomeConfig(home, { claudeBinary: agent.path, defaultHarness: 'claude', pluginSandbox: 'off' });
    await use({ ZCC_SERVER_PORT: String(PRODUCT_PORT) });
  }
});
test.use({ e2e: true });
test.setTimeout(120_000);
test.afterAll(() => agent.cleanup());

async function http(path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await fetch(`${PRODUCT_URL}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, json: await response.json() as Record<string, unknown> };
}

test('plugin sees a CLI Agent as snapshot then ordered deltas, and dispose stops delivery', async ({ app, projectDir }) => {
  await waitForRunning(app.window, [PLUGIN]);
  const rpc = rpcOn(app.window, PLUGIN);
  await expect.poll(async () => (await fetch(`${PRODUCT_URL}/api/v1/health`).catch(() => null))?.ok ?? false, { timeout: 30_000 }).toBe(true);

  const project = await http('/api/v1/projects', { path: projectDir });
  const projectId = (project.json.project as { id: string }).id;

  // An agent that exists before the subscription arrives as a snapshot.
  const first = await http('/api/v1/cli-agents', { projectId, profile: 'claude', prompt: 'hold', title: '[zcc-live:e2e] before' });
  expect(first.status, JSON.stringify(first.json)).toBe(201);
  const firstId = (first.json.session as { id: string }).id;

  await rpc('subscribe', { projectId });
  await expect.poll(async () => (await rpc<Probe>('events')).events.some((e) => e.type === 'snapshot' && e.agent.id === firstId), { timeout: 20_000 }).toBe(true);
  expect(await rpc('get', { id: firstId })).toMatchObject({ id: firstId, projectId });
  expect((await rpc<Array<{ id: string }>>('list', { projectId })).map((a) => a.id)).toContain(firstId);

  // A later launch arrives as a delta, and its seq is strictly increasing.
  const second = await http('/api/v1/cli-agents', { projectId, profile: 'claude', prompt: 'later', title: '[zcc-live:e2e] after' });
  const secondId = (second.json.session as { id: string }).id;
  await expect.poll(async () => (await rpc<Probe>('events')).events.some((e) => e.agent.id === secondId), { timeout: 20_000 }).toBe(true);
  const seen = (await rpc<Probe>('events')).events;
  const seqs = seen.map((e) => e.seq);
  expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  expect(new Set(seqs).size).toBe(seqs.length);
  expect(seen.find((e) => e.agent.id === secondId && e.type === 'snapshot')).toBeUndefined();

  // Stop it: `exited` is the last event for that id.
  await http(`/api/v1/cli-agents/${encodeURIComponent(secondId)}/stop`, {});
  await expect.poll(async () => (await rpc<Probe>('events')).events.some((e) => e.agent.id === secondId && e.type === 'exited'), { timeout: 30_000 }).toBe(true);
  const forSecond = (await rpc<Probe>('events')).events.filter((e) => e.agent.id === secondId);
  expect(forSecond.at(-1)?.type).toBe('exited');
  expect(forSecond.at(-1)?.agent.status).toBe('exited');

  // Dispose stops delivery.
  await rpc('dispose');
  const before = (await rpc<Probe>('events')).events.length;
  await http(`/api/v1/cli-agents/${encodeURIComponent(firstId)}/stop`, {});
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  expect((await rpc<Probe>('events')).events.length).toBe(before);
});
