/**
 * Opt-in real supervisor/daemon/plugin test. Build plugin hosts first, then run
 * ZCC_CONTINUITY_RECOVERY=1 node_modules/.bin/vitest run scripts/continuity-recovery.test.mjs
 * Nothing inherits the signed-in desktop's HOME, data directory or provider.
 */
import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { openContinuityCoordinator } from '../website/connect/continuity-service.mjs';
import { requestOwner } from '../plugins/bots/src/owner-transport.ts';
import { callContinuityDevice } from '../plugins/bots/src/continuity-device.ts';

const exec = promisify(execFile);
const owner = resolve('scripts/bot-owner.mjs');
const installer = resolve('scripts/continuity-device.mjs');
const waitFor = (check, timeout = 60000) => vi.waitFor(check, { timeout, interval: 450 });

async function newDevice(root, file, name) {
  const home = join(root, name);
  const env = {
    HOME: home,
    ZCC_E2E_HOME: home,
    ZCC_FAKE_PROVIDER: '1',
    PATH: process.env.PATH,
    LANG: 'en_US.UTF-8'
  };
  const project = join(home, 'checkout');
  const source = join(home, 'grant.json');
  const directory = join(home, '.zcc-bot-owner');
  const run = async (entry) => {
    try {
      return JSON.parse((await exec(process.execPath, entry, { env, timeout: 20000 })).stdout);
    } catch {
      throw new Error('Failed to enroll isolated device ' + name);
    }
  };
  await mkdir(project, { recursive: true, mode: 0o700 });
  await writeFile(source, JSON.stringify(file), { mode: 0o600 });
  if (file.role === 'standby') await run([owner, 'install', '--project', project]);
  const installed = await run([installer, 'install', '--file', source, '--project', project]);
  expect(installed).toMatchObject({ installed: true, role: file.role, deviceId: file.deviceId, project: true });
  let processHandle;
  async function start() {
    const child = spawn(process.execPath, [owner, 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    processHandle = child;
    // Consume both streams. Never report raw process output or credentials.
    child.stdout.resume();
    child.stderr.resume();
    await waitFor(async () => {
      expect(child.exitCode).toBeNull();
      const ready = await requestOwner(directory, { operator: 'status' }, AbortSignal.timeout(1200));
      expect(ready?.status).toBe('ready');
    }, 90000);
    const manifest = JSON.parse(await readFile(join(directory, 'plugins/bots/package.json'), 'utf8'));
    expect(manifest.zcc.host).toBe('./host.ts');
  }
  async function stop() {
    const child = processHandle;
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    const exit = once(child, 'exit');
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 24000);
    try {
      await exit;
    } finally {
      clearTimeout(timer);
    }
  }
  return { home, project, start, stop, id: file.deviceId };
}

it.skipIf(process.env.ZCC_CONTINUITY_RECOVERY !== '1' || !['darwin', 'linux'].includes(process.platform))(
  'an inactive controller hands off to two independent owners, returns once and retires across restart',
  async () => {
    const root = await realpath(await mkdtemp('/tmp/zcc-ha-'));
    const databaseUrl = join(root, 'coord.sqlite');
    let coordinator;
    const standbys = [];
    const open = () =>
      openContinuityCoordinator({ databaseUrl, production: false, leaseMs: 22000, returnMs: 1800 });
    try {
      coordinator = await open();
      const url = await coordinator.listen({ port: 0 });
      const files = await coordinator.provision({
        accountId: randomUUID(),
        url,
        names: ['Desktop', 'First backup', 'Second backup']
      });
      const laptop = await newDevice(root, files[0], 'laptop');
      const first = await newDevice(root, files[1], 'first');
      const second = await newDevice(root, files[2], 'second');
      standbys.push(first, second);
      vi.stubEnv('HOME', laptop.home);
      const hostDir = join(laptop.home, '.zcc/plugins/bots/host-data');
      await mkdir(hostDir, { recursive: true, mode: 0o700 });
      const sessionId = randomUUID();
      const send = (op, body = {}) =>
        callContinuityDevice(
          { runtime: 'controller', op, sessionId, ...body },
          hostDir,
          AbortSignal.timeout(8000)
        );
      const status = () => send('status');
      const beat = (revision) => send('beat', { ready: true, revision });
      const checked = await send('inspect');
      expect(checked).toMatchObject({ installed: true, deviceId: laptop.id, role: 'controller' });
      // The standbys must boot and advertise health without ever authorizing work.
      await Promise.all(standbys.map((s) => s.start()));
      await waitFor(async () => {
        const state = await status();
        expect(state.ownerId).toBeNull();
        expect(state.devices.slice(1).map((d) => d.ready)).toEqual([true, true]);
      });
      const homeId = randomUUID();
      const prompt = 'First reminder ' + randomUUID();
      const due = Date.now() + 1500;
      const profile = {
        version: 1,
        assistantId: checked.assistantId,
        source: randomUUID(),
        homeId,
        since: Date.now(),
        personality: 'Report a read-only check.',
        provider: 'codex',
        notes: [],
        blocked: [],
        conversations: [{ id: homeId, title: 'Home', lines: [] }],
        schedules: [{ id: 'pilot', name: 'Pilot', kind: 'reminder', cron: '', prompt, runAt: due }]
      };
      const active = await send('activate', { snapshot: JSON.stringify(profile) });
      expect(active).toMatchObject({ ownerId: laptop.id, active: true, activated: true, revision: 1, items: [] });
      // Stop desktop heartbeats. Observing status must not renew ownership.
      await waitFor(async () => {
        const state = await status();
        expect(state.ownerId).toBe(first.id);
        expect(state.active).toBe(false);
        expect(state.items.map((i) => i.status)).toEqual(['completed']);
      });
      const one = await status();
      expect(one.epoch).toBeGreaterThan(active.epoch);
      expect(one.items[0].createdAt).toBeGreaterThanOrEqual(active.expiresAt);
      expect(JSON.parse(one.items[0].result)).toMatchObject({ deviceId: first.id, text: prompt });
      expect(one.events.filter((e) => e.kind === 'acquired').map((e) => e.deviceId)).toEqual([
        first.id,
        laptop.id
      ]);
      await expect(send('pause', { epoch: active.epoch })).rejects.toThrow('stale_epoch');
      const original = one.items[0];
      await first.stop();
      const secondPrompt = 'Second reminder ' + randomUUID();
      const next = {
        ...profile,
        schedules: [
          ...profile.schedules,
          { ...profile.schedules[0], id: 'second', prompt: secondPrompt, runAt: Date.now() + 500 }
        ]
      };
      const queued = await send('profile', {
        epoch: one.epoch,
        revision: one.revision,
        snapshot: JSON.stringify(next)
      });
      await waitFor(async () => {
        const state = await status();
        expect(state.ownerId).toBe(second.id);
        expect(state.items.map((i) => i.status)).toEqual(['completed', 'completed']);
      });
      const two = await status();
      expect(two.epoch).toBeGreaterThan(one.epoch);
      expect(two.items[0].createdAt).toBeGreaterThanOrEqual(queued.expiresAt);
      expect(two.items[1]).toEqual(original);
      expect(JSON.parse(two.items[0].result)).toMatchObject({ deviceId: second.id, text: secondPrompt });
      expect(two.events.filter((e) => e.kind === 'acquired').map((e) => e.deviceId)).toEqual([
        second.id,
        first.id,
        laptop.id
      ]);
      // Neither persisted content nor work receipts expose cleartext to the coordinator.
      const sealed = await coordinator.request(files[0].token, {
        op: 'status',
        sessionId,
        assistantId: checked.assistantId,
        deviceId: laptop.id
      });
      expect([prompt, secondPrompt].some((value) => JSON.stringify(sealed).includes(value))).toBe(false);

      await first.start();
      await waitFor(async () => {
        const state = await status();
        expect(state.devices[1].ready).toBe(true);
        expect(state.ownerId).toBe(second.id);
        expect(state.items).toEqual(two.items);
      });
      // Stable laptop return must be acknowledged by the running owner.
      await waitFor(async () => {
        const state = await beat(two.revision);
        expect(state.active).toBe(true);
        expect(state.ownerId).toBe(laptop.id);
      });
      const back = await status();
      expect(back.items).toEqual(two.items);
      expect(back.events.some((e) => e.kind === 'released' && e.deviceId === second.id)).toBe(true);
      expect(back.events.filter((e) => e.kind === 'acquired').map((e) => e.deviceId)).toEqual([
        laptop.id,
        second.id,
        first.id,
        laptop.id
      ]);
      const paused = await send('pause', { epoch: back.epoch });
      expect(paused).toMatchObject({ ownerId: null, paused: true, active: false });
      expect((await beat(paused.revision)).ownerId).toBeNull();
      const closed = await send('retire', { epoch: paused.epoch, revision: paused.revision });
      expect(closed).toMatchObject({ retired: true, activated: false, active: false, ownerId: null });
      expect(closed.devices.slice(1).every((d) => d.revoked)).toBe(true);
      await Promise.all(standbys.map((s) => s.stop()));
      await coordinator.close();
      coordinator = await open();
      await coordinator.listen({ port: Number(new URL(url).port) });
      const restored = await status();
      expect(restored).toMatchObject({ retired: true, ownerId: null });
      expect(restored.items).toEqual(two.items);
      await expect(beat(restored.revision)).rejects.toThrow('retired');
    } finally {
      vi.unstubAllEnvs();
      await Promise.allSettled(standbys.map((s) => s.stop()));
      await coordinator?.close();
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  340000
);
