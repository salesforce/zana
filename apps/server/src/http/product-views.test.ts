import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defaultViewLayout } from '@zana-ai/zcc-domain';
import { createConfigStore } from '../services/config/config-store.js';
import { invokeHostSessionTool, mergeHostSessionTooling } from '../services/threads/host-session-tools.js';
import { handleProductViewsApi, runViewOperation } from './product-views.js';
import type { ProductHttpContext } from './product-context.js';

vi.mock('./cli-agent-ops.js', () => ({ productServerHasDesktopCredential: () => false }));

const fixtures: string[] = [];
afterEach(() => fixtures.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

function fixture() {
  const homeDir = mkdtempSync(join(tmpdir(), 'zcc-views-'));
  fixtures.push(homeDir);
  const config = createConfigStore({ homeDir, configFile: join(homeDir, 'config.json') }, {
    normalizeConfig: input => input, projectConfigCompatibility: input => input,
    canonicalConfigForWrite: input => input, harnessEnabled: () => true,
  });
  return { config, hub: { emit: vi.fn() } } as unknown as ProductHttpContext;
}

it('edits shared View layouts, preserves omitted fields, and rejects stale writes', async () => {
  const ctx = fixture();
  const run = (input: unknown) => runViewOperation(ctx, input);
  expect(await run({ action: 'list' })).toMatchObject({ views: [{ id: 'default', startup: true }] });
  const copy = await run({ action: 'duplicate', id: 'default', name: 'My desk' });
  expect(copy.view?.name).toBe('My desk');
  const id = copy.view!.id;
  const before = await run({ action: 'get', id });
  await run({ action: 'update', id, revision: before.revision, patch: { showContext: false } });
  expect(await run({ action: 'get', id })).toMatchObject({
    layout: { name: 'My desk', showContext: false, home: 'app:agents', destinations: before.layout?.destinations },
  });
  await expect(run({ action: 'update', id, revision: before.revision, patch: { name: 'Stale' } })).rejects.toThrow('This View changed');
  await expect(run({ action: 'update', id, patch: { home: 'unknown' } })).rejects.toThrow('Invalid layout');
  await expect(run({ action: 'update', id: 'default', patch: { name: 'Renamed default' } })).rejects.toThrow('cannot be renamed');
  await expect(run({ action: 'update', id: 'missing', patch: { name: 'Missing' } })).rejects.toThrow('View not found');
  await expect(run({ action: 'update', id })).rejects.toThrow('layout patch');
  await expect(run({ action: 'update' })).rejects.toThrow('exact View ID');
});

it('guards config writes against layout changes between the read and the commit', async () => {
  const ctx = fixture();
  const { view } = await runViewOperation(ctx, { action: 'duplicate', id: 'default' });
  const id = view!.id;
  const { revision } = await runViewOperation(ctx, { action: 'get', id });
  await runViewOperation(ctx, { action: 'update', id, patch: { name: 'New name' } });
  expect(() => ctx.config.setConfig({ viewProfilePreferences: { entries: { [id]: null }, ifMatch: { id, revision: revision! } } }))
    .toThrow('This View changed');
  expect(ctx.config.getConfig().viewProfilePreferences).not.toHaveProperty('ifMatch');
});

it('manages visibility, startup and personal deletion from a conversation tool', async () => {
  const ctx = fixture();
  const received = mergeHostSessionTooling({}).dynamicTools?.find(tool => tool.name === 'views');
  expect(received?.inputSchema.type).toBe('object');
  const call = (input: unknown) => invokeHostSessionTool(ctx, { name: 'views', threadId: 'thread-a', projectId: 'project-a', input });
  expect((await call({ action: 'hide', id: 'default' })).success).toBe(false);
  expect((await call({ action: 'duplicate', id: 'default' })).success).toBe(true);
  const listing = await runViewOperation(ctx, { action: 'list' });
  const id = listing.views!.find(view => view.source === 'personal')!.id;
  expect((await call({ action: 'hide', id })).success).toBe(true);
  expect((await call({ action: 'startup', id })).success).toBe(true);
  expect(await runViewOperation(ctx, { action: 'get', id })).toMatchObject({ view: { hidden: true, startup: true } });
  expect((await call({ action: 'show', id })).success).toBe(true);
  expect((await call({ action: 'delete', id })).success).toBe(false);
  expect((await call({ action: 'delete', id: 'default', confirmDelete: true })).success).toBe(false);
  expect((await call({ action: 'delete', id, confirmDelete: true })).success).toBe(true);
  expect(await runViewOperation(ctx, { action: 'list' })).toMatchObject({ views: [{ id: 'default', startup: true }] });
  expect(ctx.hub.emit).toHaveBeenCalledWith('config:changed', expect.anything());
});

it('returns a readable tool error when the config store throws a non-Error value', async () => {
  const ctx = fixture();
  vi.spyOn(ctx.config, 'getConfig').mockImplementationOnce(() => { throw 'unavailable'; });
  const response = await invokeHostSessionTool(ctx, {
    name: 'views', threadId: 'thread-a', projectId: 'project-a', input: { action: 'list' },
  });
  expect(response).toMatchObject({
    success: false,
    contentItems: [{ type: 'inputText', text: expect.stringContaining('View operation failed.') }],
  });
});

it('lists installed plugin Views from the live catalogue and keeps saved settings authoritative', async () => {
  const ctx = fixture();
  async function call(path: string, body: unknown, method = 'POST') {
    const request = Readable.from([JSON.stringify(body)]) as unknown as IncomingMessage;
    const response = { writeHead: vi.fn(), getHeader: vi.fn(), end: vi.fn() };
    const handled = await handleProductViewsApi(request, response as unknown as ServerResponse, ctx, path, method);
    return { handled, status: response.writeHead.mock.calls[0]?.[0], body: JSON.parse(response.end.mock.calls[0]?.[0] ?? 'null') };
  }
  const plugin = { id: 'demo/accounts', layout: { ...defaultViewLayout, name: 'Accounts', provider: 'demo/accounts' } };
  expect(await call('/api/v1/views/customize', {})).toEqual({ handled: false, status: undefined, body: null });
  expect(await call('/api/v1/views', {}, 'GET')).toMatchObject({ status: 405 });
  expect(await call('/api/v1/views/catalogue', { views: [{}] })).toMatchObject({ status: 400 });
  expect(await call('/api/v1/views/catalogue', { views: [plugin] })).toMatchObject({ status: 200 });
  expect(await call('/api/v1/views', { action: 'get', id: plugin.id })).toMatchObject({
    status: 200, body: { view: { source: 'plugin', name: 'Accounts' } },
  });
  expect(await call('/api/v1/views', { action: 'update', id: plugin.id, patch: { name: 'Renamed' } })).toMatchObject({ status: 200 });
  expect(await call('/api/v1/views/catalogue', { views: [plugin] })).toMatchObject({ status: 200 });
  expect(await call('/api/v1/views', { action: 'list' })).toMatchObject({
    body: { views: expect.arrayContaining([expect.objectContaining({ name: 'Renamed' })]) },
  });
  expect(await call('/api/v1/views', { action: 'get', id: 'missing' })).toMatchObject({ status: 404 });
});
