import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { appendConversationThreadEvent, createConversationThread, createEnvironment, pinConversationThread, upsertHost } from '@zana-ai/zcc-db';
import { attachProductPluginService } from './product-plugins.js';
import { startProductServer, type ProductServer } from './product-server.js';

let server: ProductServer | null = null;
const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'zcc-product-plugins-pinned-'));
  dirs.push(dir);
  return dir;
};

afterEach(async () => {
  const plugins = server?.ctx.plugins;
  if (plugins) for (const row of plugins.list()) await plugins.remove(row.id).catch(() => undefined);
  await server?.close();
  server = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function installThreadReader() {
  const dataDir = tempDir(), pluginRoot = tempDir(), bundledRoot = tempDir();
  writeFileSync(join(pluginRoot, 'package.json'), JSON.stringify({ name: 'pin-reader', version: '0.1.0',
    engines: { zcc: '>=1.0.0', zccPluginSdk: '>=0.1.0' },
    zcc: { name: 'Pin reader', description: 'Pinned flag regression', branding: { icon: 'Puzzle' }, server: './server.mjs' } }));
  writeFileSync(join(pluginRoot, 'server.mjs'), `export default api => {
    api.rpc.method('get', args => api.sdk.threads.get({ threadId: args.threadId }));
    api.rpc.method('list', args => api.sdk.threads.list({ limit: 10, ...args }));
    api.rpc.method('events', args => api.sdk.threads.events.list(args));
  };`);
  server = await startProductServer({ dataDir, origins: { serverPort: 0, devAppPort: 5173 } });
  const host = upsertHost(server.ctx.db, { name: 'Pin host', hostKeyHash: 'pin-host' });
  const environment = createEnvironment(server.ctx.db, { projectId: 'pin-project', hostId: host.id,
    path: tempDir(), workspaceProvisionType: 'unmanaged', status: 'ready' });
  const create = () => createConversationThread(server!.ctx.db, { projectId: 'pin-project', hostId: host.id,
    environmentId: environment.id, providerId: 'codex' });
  const plugins = await attachProductPluginService(server.ctx, { bundledRoot });
  await plugins.install(pluginRoot);
  return { create, plugins, db: server.ctx.db };
}

it('reports whether a thread is pinned through sdk.threads.get and sdk.threads.list', async () => {
  const { create, plugins, db } = await installThreadReader();
  const pinned = create();
  const loose = create();
  pinConversationThread(db, pinned.id);

  expect(await plugins.callRpc('pin-reader', 'get', { threadId: pinned.id })).toMatchObject({ id: pinned.id, pinnedAt: expect.any(Number) });
  expect(await plugins.callRpc('pin-reader', 'get', { threadId: loose.id })).toMatchObject({ id: loose.id, pinnedAt: null });
  const listed = await plugins.callRpc('pin-reader', 'list', {}) as Array<{ id: string; pinnedAt: number | null }>;
  expect(listed.find((thread) => thread.id === pinned.id)?.pinnedAt).toEqual(expect.any(Number));
  expect(listed.find((thread) => thread.id === loose.id)?.pinnedAt).toBeNull();
});

it('returns timestamped events from the newest matching window in the requested order', async () => {
  const { create, plugins, db } = await installThreadReader();
  const threadId = create().id;
  const add = (type: string, text: string) => {
    const row = appendConversationThreadEvent(db, { threadId, type, payload: { text } });
    return { seq: row.sequence, createdAt: row.createdAt, type, payload: { text } };
  };
  const first = add('system/plugin/message', 'First');
  const second = add('turn/completed', 'Second');
  const third = add('system/plugin/message', 'Third');
  const fourth = add('system/plugin/message', 'Fourth');
  expect(await plugins.callRpc('pin-reader', 'events', { threadId })).toEqual([first, second, third, fourth]);
  expect(await plugins.callRpc('pin-reader', 'events', {
    threadId, types: ['system/plugin/message'], order: 'desc', limit: 2
  })).toEqual([fourth, third]);
});


it('pages newest first through a plugin worker and the attached product server without duplicating tied rows', async () => {
  const { create, plugins, db } = await installThreadReader();
  const ids = [create().id, create().id, create().id].sort().reverse();
  db.sqlite.prepare('UPDATE threads SET created_at = 101, origin_plugin_id = ?').run('pin-reader');
  const list = (before?: { createdAt: number; id: string }) => plugins.callRpc('pin-reader', 'list', {
    order: 'desc', limit: 2, originPluginId: 'pin-reader', ...(before && { before })
  }) as Promise<Array<{ id: string; createdAt: number }>>;
  const page = await list();
  expect(page.map(row => row.id)).toEqual(ids.slice(0, 2));
  expect(page[1]?.createdAt).toBe(101);
  expect((await list({ id: page[1]!.id, createdAt: page[1]!.createdAt })).map(row => row.id)).toEqual(ids.slice(2));
  await expect(plugins.callRpc('pin-reader', 'list', { order: 'asc', before: { id: 'x', createdAt: 101 } }))
    .rejects.toThrow(/cursor|descending/);
});
