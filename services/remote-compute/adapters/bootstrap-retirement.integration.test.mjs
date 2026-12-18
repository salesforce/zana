import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOST_RPC_PROTOCOL_VERSION } from '@zana-ai/zcc-contracts/host-rpc';
import { createConversationThread, createEnvironment, getHost } from '@zana-ai/zcc-db';
import { expect, it, onTestFinished, vi } from 'vitest';
import { startProductServer } from '../../../apps/server/src/http/product-server.js';
import { MobileConnectionStore } from '../../../apps/server/src/mobile/connection.js';
import { retireMachine } from './bootstrap.js';
import { retireFailedEnrollment } from './bootstrap-retirement.js';

async function fixture(register = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'zana-retire-')));
  let server;
  onTestFinished(async () => {
    try { await server?.close(); }
    finally {
      vi.unstubAllGlobals();
      rmSync(root, { recursive: true, force: true });
    }
  });
  const dataDir = join(root, 'data');
  const local = fetch;
  const revoke = vi.fn(() => Response.json({ revoked: true }));
  vi.stubGlobal('fetch', async (url, init) => {
    if (server && String(url).startsWith(server.url)) return local(url, init);
    if (url === 'https://account.invalid/api/connect/hosts/revoke') return revoke(JSON.parse(init.body));
    throw new Error('Unexpected request');
  });
  server = await startProductServer({ dataDir, origins: { serverPort: 0 } });
  await server.ctx.machineProjectSync?.dispose();
  await new MobileConnectionStore(join(dataDir, 'mobile', 'connection.json')).write({
    mode: 'connect', accountUrl: 'https://account.invalid', publicUrl: 'https://relay.invalid',
    serverId: randomUUID(), relayToken: randomBytes(32).toString('base64url')
  });
  const { db, projects } = server.ctx;
  const { hostId: host, joinCode } = server.ctx.joinCodes.mint();
  const instanceId = server.ctx.productInstanceId;
  const enrollmentId = createHash('sha256').update(joinCode).digest('hex');
  const response = await fetch(`${server.url}internal/hosts/enroll`, {
    method: 'POST', headers: {
      authorization: `Bearer ${joinCode}`, 'content-type': 'application/json',
      'x-zcc-connect-machine-host': host, 'x-zcc-connect-machine-instance': instanceId
    },
    body: JSON.stringify({ protocolVersion: HOST_RPC_PROTOCOL_VERSION, hostId: host, hostName: 'fixture', homeDir: root, instanceId: randomUUID() })
  });
  expect(response.status).toBe(201);
  expect((await response.json()).hostId).toBe(host);
  const cwd = join(root, 'zana-projects/example/demo');
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'marker'), 'keep');
  const failed = { host, cwd, port: Number(new URL(server.url).port), signal: AbortSignal.timeout(10_000), instanceId, enrollmentId };
  if (!register) return { db, revoke, failed };
  const project = (await projects.add(cwd, { hostId: host })).id;
  const environment = createEnvironment(db, { projectId: project, hostId: host, path: cwd, status: 'ready' });
  const id = randomUUID();
  const thread = { id, projectId: project, hostId: host, environmentId: environment.id, providerId: 'fake', title: `Remote work ${id.slice(0, 8)}` };
  const input = { host, project, cwd, port: failed.port, signal: failed.signal };
  return { db, projects, revoke, thread, input, failed };
}

const posixTest = it.skipIf(process.platform === 'win32');

posixTest('revokes through main even without a prior session, retries failures, and preserves the Project and checkout', async () => {
  const { db, projects, revoke, thread, input } = await fixture();
  createConversationThread(db, { ...thread, originPluginId: 'sdk', status: 'idle' });
  revoke.mockReturnValueOnce(Response.json({ error: 'unavailable' }, { status: 503 }));
  await expect(retireMachine(input)).rejects.toThrow('retry release');
  expect(revoke).toHaveBeenCalledWith({ hostId: input.host });
  expect(getHost(db, input.host).destroyedAt).toBeFalsy();
  await retireMachine(input);
  expect(getHost(db, input.host).destroyedAt).toBeTruthy();
  await retireMachine(input);
  expect(revoke).toHaveBeenCalledTimes(2);
  expect(projects.list()).toContainEqual(expect.objectContaining({ id: input.project, hostId: input.host }));
  expect(readFileSync(join(input.cwd, 'marker'), 'utf8')).toBe('keep');
});

posixTest('blocks failed-bootstrap cleanup after registration and retirement with a hidden active Thread', async () => {
  const { db, revoke, thread, input, failed } = await fixture();
  await expect(retireFailedEnrollment(failed)).rejects.toThrow();
  createConversationThread(db, { ...thread, status: 'active', visibility: 'hidden' });
  await expect(retireMachine(input)).rejects.toThrow('retry release');
  expect(revoke).not.toHaveBeenCalled();
  expect(getHost(db, input.host).destroyedAt).toBeFalsy();
});

posixTest('revokes an enrolled but unregistered host only on the issuing instance', async () => {
  const { db, revoke, failed } = await fixture(false);
  await expect(retireFailedEnrollment({ ...failed, instanceId: randomUUID() })).rejects.toThrow();
  await expect(retireFailedEnrollment({ ...failed, enrollmentId: 'f'.repeat(64) })).rejects.toThrow();
  expect(revoke).not.toHaveBeenCalled();
  await retireFailedEnrollment(failed);
  expect(revoke).toHaveBeenCalledExactlyOnceWith({ hostId: failed.host });
  expect(getHost(db, failed.host).destroyedAt).toBeTruthy();
});
