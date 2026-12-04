import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HostRpcCommandSchema } from '@zana-ai/zcc-contracts/host-rpc';
import { upsertHost } from '@zana-ai/zcc-db';
import { createCommandRuntime, dispatchHostCommand } from '../../../host-daemon/src/command-dispatch.js';
import { startProductServer, type ProductServer } from './product-server.js';

let root: string, dir: string, server: ProductServer;
const call = (args: object) => fetch(new URL('/api/v1/collaboration/workspace', server.url), {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(args),
});

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'shared-workspace-')));
  root = join(dir, 'checkout');
  mkdirSync(join(root, 'release', 'nested'), { recursive: true });
  mkdirSync(join(root, 'private'));
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, 'private', 'notes'), 'private');
  writeFileSync(join(root, 'release', 'nested', 'build.zip'), Buffer.from([0, 176, 255]));
  const dataDir = join(dir, 'server');
  mkdirSync(dataDir);
  writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [{ id: 'registered', path: root, name: 'Launch site', createdAt: 1, lastActiveAt: 1 }, { id: 'legacy', hostId: 'workstation', path: root, name: 'Legacy SSH', remote: { host: 'other' }, createdAt: 1, lastActiveAt: 1 }] }));
  server = await startProductServer({ dataDir, origins: { serverPort: 0 } });
  upsertHost(server.ctx.db, { id: 'workstation', name: 'Workstation', hostKeyHash: 'fixture', isPrimary: true });
  const runtime = createCommandRuntime({ dataDir: join(dir, 'daemon') });
  vi.spyOn(server.ctx.hostHub, 'callHostOnlineRpc').mockImplementation(async ({ hostId, command }) => {
    expect(hostId).toBe('workstation');
    return dispatchHostCommand(runtime, HostRpcCommandSchema.parse(command)) as never;
  });
});
afterEach(async () => { await server?.close(); rmSync(dir, { recursive: true, force: true }); });

async function source() {
  const res = await call({ action: 'projects' });
  expect(res.status).toBe(200);
  const { projects } = await res.json();
  expect(projects).toEqual([{ id: expect.stringMatching(/^[a-f0-9]{64}$/), name: 'Launch site' }]);
  return projects[0].id as string;
}

it('lists relative names and preserves binary contents through the product API and host filesystem', async () => {
  const sourceId = await source();
  const folders = await (await call({ action: 'folders', sourceId })).json();
  expect(folders.entries).toEqual([{ name: 'private', kind: 'dir' }, { name: 'release', kind: 'dir' }]);
  const args = { sourceId, folder: 'release' };
  expect(await (await call({ ...args, action: 'list', path: 'nested' })).json()).toEqual({ entries: [{ name: 'build.zip', kind: 'file' }] });
  expect(await (await call({ ...args, action: 'read', path: 'nested/build.zip' })).json()).toEqual({ contentBase64: 'ALD/' });
  writeFileSync(join(root, 'release', 'large'), Buffer.alloc(4 * 1024 * 1024 + 1));
  expect((await call({ ...args, action: 'read', path: 'large' })).status).toBe(413);
});

it('confines both directory and file reads to the selected folder and rejects source mutations', async () => {
  const sourceId = await source();
  symlinkSync(join(root, 'private'), join(root, 'release', 'other'), 'dir');
  symlinkSync(join(root, 'private'), join(root, 'alias'), 'dir');
  const args = { sourceId, folder: 'release' };
  for (const [action, path] of [['list', 'other'], ['read', 'other/notes'], ['list', 'unknown']]) {
    expect((await call({ ...args, action, path })).status).toBe(404);
  }
  expect((await call({ ...args, action: 'list', path: '', folder: 'alias' })).status).toBe(404);
  for (const path of ['../private/notes', '/etc/passwd', 'C:\\Windows', 'a/../b', '.git/config', 'nested//a']) {
    expect((await call({ ...args, action: 'read', path })).status).toBe(400);
  }
  const longPath = Array(5).fill('a'.repeat(204)).join('/');
  expect((await call({ ...args, action: 'list', path: longPath })).status).toBe(400);
  expect((await call({ ...args, action: 'write', path: 'hello' })).status).toBe(400);
  expect((await call({ ...args, action: 'read', path: '' })).status).toBe(400);
  expect((await call({ ...args, action: 'list', path: '', sourceId: 'a'.repeat(64) })).status).toBe(404);
  vi.mocked(server.ctx.hostHub.callHostOnlineRpc).mockRejectedValueOnce(new Error('daemon unavailable'));
  expect((await call({ ...args, action: 'list', path: '' })).status).toBe(503);
});
