import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { configure } from './main.js';
import { transfer } from './migrate.js';

it.skipIf(process.platform === 'win32')('starts the loopback service, persists a freeze on SIGTERM and refuses a thread launch', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'remote-service-')));
  const probe = createServer();
  try {
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const key = randomBytes(32).toString('hex');
    const settings = { repository: 'example/app', ref: 'main' };
    const config = { port, capacity: 1, targets: [{ id: 'review', project: 'app', account: 'demo', provider: 'github', settings }] };
    writeFileSync(join(root, 'config.json'), JSON.stringify(config), { mode: 0o600 });
    writeFileSync(join(root, 'operator.key'), key, { mode: 0o600 });
    writeFileSync(join(root, 'account-demo.key'), 'fixture', { mode: 0o600 });
    const launch = (extra: Record<string, string>) => spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./main.ts', import.meta.url)), root], {
      env: { PATH: process.env.PATH, HOME: root, ...extra }, timeout: 15000, killSignal: 'SIGKILL'
    });
    const refused = launch({ ZCC_THREAD_ID: 'fixture' });
    expect(await once(refused, 'exit')).toEqual([1, null]);
    const child = launch({});
    const exited = once(child, 'exit');
    try {
      const startup = await Promise.race([once(child.stdout, 'data'), exited]);
      expect(String(startup[0])).toContain(`listening on loopback:${port}`);
      const response = await fetch(`http://127.0.0.1:${port}/control`, {
        method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ frozen: true }), signal: AbortSignal.timeout(3000)
      });
      expect(response.status).toBe(200);
      await response.body?.cancel();
      child.kill('SIGTERM');
      expect(await exited).toEqual([0, null]);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
    const restored = configure(root);
    try { expect(restored.worker.frozen).toBe(true); } finally { restored.worker.close(); }
  } finally {
    if (probe.listening) probe.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 35000);

it('moves frozen work to an empty private destination without duplicating credentials or admission', async () => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'transfer-')));
  const source = join(parent, 'source');
  const destination = join(parent, 'destination');
  const archive = join(parent, 'archive');
  for (const root of [source, destination, archive]) mkdirSync(root, { mode: 0o700 });
  const configureFiles = (root: string) => {
    const settings = { repository: 'example/app', ref: 'main' };
    const config = { port: 19274, capacity: 2, accountLimits: [{ account: 'demo', dailyLimit: 4, capacity: 1 }], targets: [
      { id: 'review', project: 'app', account: 'demo', provider: 'github', settings },
      { id: 'check', project: 'app2', account: 'internal', provider: 'enrolled', settings: { port: '17880', agent: 'demo', host: randomUUID() } }
    ], planner: { account: 'demo', model: 'demo' } };
    writeFileSync(join(root, 'config.json'), JSON.stringify(config), { mode: 0o600 });
    for (const file of ['operator.key', 'account-demo.key']) writeFileSync(join(root, file), randomBytes(32).toString('hex'), { mode: 0o600 });
  };
  try {
    configureFiles(source);
    const runtime = configure(source);
    const requestId = randomUUID();
    const { revision } = runtime.worker.targets.list()[0];
    const grant = runtime.worker.pair({ target: 'review', revision, label: 'Laptop', access: 'monitor', hours: 1 });
    runtime.worker.accept({ requestId, revision, target: 'review', prompt: 'review', timing: { cron: '0 1 * * *', timezone: 'UTC' } });
    runtime.worker.close();
    await expect(transfer('export', source, archive)).rejects.toThrow('Freeze');
    const restart = configure(source);
    expect(restart.worker.device(grant.secret).id).toBe(grant.id);
    restart.worker.freeze(true);
    restart.worker.close();
    const checksum = await transfer('export', source, archive);
    await expect(transfer('restore', destination, archive, 'wrong')).rejects.toThrow('Digest');
    await transfer('restore', destination, archive, checksum);
    await expect(transfer('restore', destination, archive, checksum)).rejects.toThrow('Unsafe');
    expect(() => configure(destination)).toThrow();
    configureFiles(destination);
    const restored = configure(destination);
    expect(restored.worker.usage().accounts[0]).toMatchObject({ account: 'demo', dailyLimit: 4, capacity: 1 });
    expect(restored.worker.frozen).toBe(true);
    expect(restored.worker.devices()).toEqual([]);
    expect(restored.worker.status().schedules[0].requestId).toBe(requestId);
    restored.worker.close();
    chmodSync(join(destination, 'operator.key'), 0o644);
    expect(() => configure(destination)).toThrow('private');
  } finally { rmSync(parent, { recursive: true, force: true }); }
});
