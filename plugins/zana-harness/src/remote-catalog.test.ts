import { afterEach, expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { overlay, remoteCatalog } from './remote-catalog.js';
import { createAgentModels } from './models.js';
const source = 'https://catalog.example.org/v1.json';
const model = {
  id: 'fixture-new',
  name: 'New fixture',
  provider: 'openai',
  images: false,
  reasoning: true,
  context: 100000,
  output: 3000,
  retired: false,
  cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 1 },
};
const data = { version: 1, revision: 3, models: [model] };
const valid = () => Response.json(data, { headers: { etag: '"one"' } });
function setup(url = source) {
  const { zcc, harness } = createFakePluginHost({ pluginId: 'zana-harness' });
  let update!: (value: Record<string, string>) => void;
  const settings = {
    get: async () => ({ catalogUrl: url }),
    onChange: (fn: typeof update) => {
      update = fn;
    },
  };
  const changed = vi.fn(async () => {});
  const remote = remoteCatalog(zcc, settings, changed);
  return { remote, changed, update: (v:Record<string,string>)=>update(v), zcc, harness, settings };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it('coalesces requests, persists a usable snapshot and handles revalidation and retirement', async () => {
  const api = vi.fn<typeof fetch>().mockResolvedValueOnce(valid());
  vi.stubGlobal('fetch', api);
  const { remote, changed, harness, zcc, settings, update } = setup();
  try {
    await Promise.all([remote.status(true), remote.status(true)]);
    expect(api).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenCalledOnce();
    const env = await remote.environment();
    const reg = createAgentModels({ ...env, OPENAI_API_KEY: 'sk-fake' });
    expect(reg.listCatalog().models.find((m) => m.id === 'openai/fixture-new')).toMatchObject({
      supportsImageInput: false,
    });
    expect(reg.models.getModel('openai', 'fixture-new')?.contextWindow).toBe(100000);
    expect(createAgentModels(env).listCatalog().models).toHaveLength(0);
    api.mockResolvedValueOnce(new Response(null, { status: 304 }));
    await remote.status(true);
    expect(api.mock.calls[1]![1]!.headers).toEqual({ 'If-None-Match': '"one"' });
    expect(changed).toHaveBeenCalledOnce();
    api.mockRejectedValueOnce(Error('offline'));
    const restarted = remoteCatalog(zcc, settings, changed);
    expect(await restarted.status(true)).toMatchObject({ failed: true, revision: 3 });
    expect(await restarted.environment()).toEqual(env);
    api.mockResolvedValueOnce(
      Response.json({ ...data, revision: 4, models: [{ ...model, retired: true }] }),
    );
    await restarted.status(true);
    const retired = await restarted.environment();
    expect(() =>
      createAgentModels({ ...retired, OPENAI_API_KEY: 'sk-fake' }).settingsFor({
        model: 'openai/fixture-new',
      }),
    ).toThrow();
    expect(JSON.parse((await restarted.environment()).ZANA_CATALOG_MODEL!).revision).toBe(4);
    update({ catalogUrl: '' });
    expect(await restarted.environment()).toEqual({});
  } finally {
    await harness.dispose();
  }
});
it('retains the last good data on invalid updates and interrupted persistence', async () => {
  const api = vi.fn<typeof fetch>().mockResolvedValueOnce(valid());
  vi.stubGlobal('fetch', api);
  const { remote, harness, zcc } = setup();
  try {
    await remote.status(true);
    const original = await remote.environment();
    for (const item of [
      Response.json({ ...data, revision: 2 }),
      Response.json({ ...data, models: [model, model] }),
      new Response('x'.repeat(65537)),
      new Response(null, { status: 302 }),
    ]) {
      api.mockResolvedValueOnce(item);
      expect((await remote.status(true))?.failed).toBe(true);
      expect(await remote.environment()).toEqual(original);
    }
    vi.spyOn(zcc.storage.kv, 'set').mockRejectedValueOnce(Error('full'));
    api.mockResolvedValueOnce(Response.json({ ...data, revision: 4 }));
    expect((await remote.status(true))?.failed).toBe(true);
    expect(await remote.environment()).toEqual(original);
    for (const invalid of [
      { baseUrl: 'http://example.org' },
      { provider: 'unknown' },
      { output: 9999999 },
      { context: 30 },
      { id: 'gpt-5.4-mini' },
    ])
      expect(overlay.safeParse({ ...data, models: [{ ...model, ...invalid }] }).success).toBe(false);
  } finally {
    await harness.dispose();
  }
});
it('loads bundled models immediately and stops periodic requests on disable', async () => {
  vi.useFakeTimers();
  const api = vi.fn(async () => valid());
  vi.stubGlobal('fetch', api);
  const { remote, harness, update } = setup('');
  try {
    expect(await remote.environment()).toEqual({});
    expect(api).not.toHaveBeenCalled();
    update({ catalogUrl: source });
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(34 * 60000);
    expect(api).toHaveBeenCalledTimes(2);
    update({ catalogUrl: '' });
    await vi.advanceTimersByTimeAsync(35 * 60000);
    expect(api).toHaveBeenCalledTimes(2);
  } finally {
    await harness.dispose();
  }
});
