/** Opt-in because this uses an actual scheduler minute and kills an isolated supervisor.
 * ZCC_BOT_OWNER_RECOVERY=1 node_modules/.bin/vitest run scripts/bot-owner-recovery.test.mjs
 */
import { expect, it, vi } from 'vitest';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { createSqliteDatabase } from '../packages/db/src/sqlite.ts';
import { requestOwner } from '../plugins/bots/src/owner-transport.ts';
import { entry } from './bot-owner/runtime.mjs';

const execute = promisify(execFile);
const testOwner = it.skipIf(process.env.ZCC_BOT_OWNER_RECOVERY !== '1' || process.platform === 'win32');
const waitFor = (fn, timeout = 45000) => vi.waitFor(fn, { timeout, interval: 250 });

async function processes() {
  // Only PID, parent PID and state. Never inspect other processes' arguments or environments.
  return (await execute('/bin/ps', ['-axo', 'pid=,ppid=,stat='], { maxBuffer: 2 * 1024 * 1024 })).stdout
    .split('\n')
    .map((row) => row.trim().split(/\s+/))
    .filter(([, , state]) => state && !state.startsWith('Z'))
    .map(([pid, parent]) => ({ pid: Number(pid), parent: Number(parent) }));
}

async function usingOwner(test) {
  const home = await realpath(await mkdtemp('/tmp/zbo-recovery-'));
  const dir = join(home, '.zcc-bot-owner'),
    project = join(home, 'checkout');
  const env = { HOME: home, ZCC_E2E_HOME: home, ZCC_FAKE_PROVIDER: '1', LANG: 'en_US.UTF-8', PATH: process.env.PATH };
  const cli = async (...args) =>
    JSON.parse((await execute(process.execPath, [entry, ...args], { env, timeout: 100000 })).stdout);
  const services = [];
  async function start() {
    const child = spawn(process.execPath, [entry, 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    services.push(child);
    child.stdout.resume();
    child.stderr.resume();
    await waitFor(async () => {
      expect(child.exitCode).toBeNull();
      expect(await requestOwner(dir, { operator: 'status' }, AbortSignal.timeout(1500))).toMatchObject({
        status: 'ready'
      });
    }, 115000);
    return child;
  }
  function read(sql, ...args) {
    const db = createSqliteDatabase(join(dir, 'data/zcc.sqlite'), { readonly: true, fileMustExist: true });
    try {
      return db.prepare(sql).all(...args);
    } finally {
      db.close();
    }
  }
  try {
    await mkdir(project);
    const { ownerId } = await cli('install', '--project', project);
    const identity = { ownerId, botInstanceId: randomUUID(), generation: '1', linkId: randomUUID() };
    const use = (action, payload = {}) =>
      requestOwner(dir, { projectRoot: project, input: { ...identity, action, payload } }, AbortSignal.timeout(30000));
    const configuration = {
      name: 'Recovery Scout',
      revision: 1,
      providerId: 'fake',
      personality: 'Check the release.',
      checkout: project,
      routines: []
    };
    await test({ project, dir, configuration, identity, cli, start, use, read });
  } finally {
    for (const child of services.reverse()) {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
      const closed = once(child, 'exit').catch(() => {});
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 23000);
      try {
        await closed;
      } finally {
        clearTimeout(timer);
      }
    }
    await rm(home, { force: true, recursive: true, maxRetries: 3 });
  }
}

testOwner.concurrent(
  'a killed supervisor releases both children and reopens one owner without replaying interrupted work',
  async () => {
    await usingOwner(async ({ configuration, identity, cli, start, use, read }) => {
      const first = await start();
      const original = (await processes()).filter((p) => p.parent === first.pid).map((p) => p.pid);
      expect(original).toHaveLength(2);
      await use('enable', configuration);
      const interrupted = { requestId: randomUUID(), message: 'Inspect the original release delay:60000' };
      const { threadId } = await use('task', interrupted);
      const events = () =>
        read('SELECT type FROM thread_events WHERE thread_id = ? ORDER BY sequence', threadId).map((e) => e.type);
      await waitFor(() => expect(events()).toContain('turn/started'));
      const killed = once(first, 'exit');
      first.kill('SIGKILL');
      await killed;
      await waitFor(async () => {
        const current = await processes();
        expect(current.filter((p) => original.includes(p.pid))).toEqual([]);
      }, 22000);
      const second = await start();
      expect(second.pid).not.toBe(first.pid);
      await expect(cli('serve')).rejects.toThrow('ELOCKED');
      expect((await processes()).filter((p) => p.parent === second.pid)).toHaveLength(2);
      expect(await use('status')).toMatchObject({ ownerId: identity.ownerId, status: 'ready' });
      await waitFor(() => expect(events()).toContain('system/thread/interrupted'));
      expect((await use('thread', { threadId })).rows).toContainEqual(
        expect.objectContaining({ role: 'system', text: expect.stringMatching(/interrupt/i) })
      );
      expect(await use('task', interrupted)).toEqual({ threadId });
      const next = await use('task', { requestId: randomUUID(), message: 'Review the build after recovery' });
      expect(next.threadId).not.toBe(threadId);
      await waitFor(async () => {
        const page = await use('thread', { threadId: next.threadId });
        expect(page.rows).toContainEqual(
          expect.objectContaining({
            role: 'assistant',
            text: expect.stringContaining('Review the build after recovery')
          })
        );
      });
      expect(events().filter((type) => type === 'client/turn/requested')).toHaveLength(1);
      expect(events().filter((type) => type === 'turn/started')).toHaveLength(1);
      expect(read('SELECT id FROM hosts WHERE destroyed_at IS NULL')).toHaveLength(1);
      expect((await use('threads')).rows.filter((r) => r.threadId === threadId)).toHaveLength(1);
    });
  },
  260000
);

testOwner.concurrent(
  'a disconnected scheduled check never runs on a replacement checkout and resumes once on restoration',
  async () => {
    await usingOwner(async ({ project, dir, configuration, identity, start, use, read }) => {
      await start();
      const due = Math.ceil((Date.now() + 10000) / 60000) * 60000;
      const routine = {
        id: 'offline',
        name: 'Offline',
        kind: 'agent',
        prompt: 'Verify the authorized original checkout.',
        enabled: true,
        runAt: due
      };
      await use('enable', { ...configuration, routines: [routine] });
      await rename(project, project + '.original');
      await mkdir(project);
      // No broker interaction between replacement and restoration. Observe only
      // the owner's durable state and database while the client is detached.
      const state = async () => {
        const kv = JSON.parse(await readFile(join(dir, 'data/plugins/bots/kv.json'), 'utf8'));
        return kv['bots:v1'].find((b) => b.instanceId === identity.botInstanceId).routines[0];
      };
      await sleep(Math.max(0, due - Date.now() + 500));
      await waitFor(async () => expect((await state()).waitingForMachineAt).toEqual(due), 85000);
      expect((await state()).lastRunAt).toBeUndefined();
      const tasks = () => read('SELECT id, created_at AS at FROM threads WHERE origin_plugin_id = ?', 'bots');
      expect(tasks()).toEqual([]);
      await rename(project, project + '.replacement');
      const restored = Date.now();
      await rename(project + '.original', project);
      await waitFor(async () => expect((await state()).runs?.[0].status).toBe('posted'), 90000);
      expect((await use('sync')).schedules[0]).toMatchObject({ enabled: false, runs: [{ status: 'posted' }] });
      const runs = tasks();
      expect(runs.length).toBeGreaterThan(0);
      expect(runs.every((r) => r.at >= restored)).toBe(true);
      const threadRows = (await use('threads')).rows.filter((r) => r.kind === 'routine');
      expect(threadRows).toHaveLength(1);
      const requests = read(
        'SELECT sequence FROM thread_events WHERE thread_id = ? AND type = ?',
        threadRows[0].threadId,
        'client/turn/requested'
      );
      expect(requests).toHaveLength(1);
    });
  },
  350000
);
