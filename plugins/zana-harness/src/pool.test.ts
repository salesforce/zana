import { expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { poolRoutes } from './pool.js';
import { createAgentModels } from './models.js';
const origin = 'https://pool.example.org';
const info = { version: 1, origin, generation: 'one', models: ['gpt-5.4-mini'] };
const ctx = { kind: 'thread' as const, model: 'pool/gpt-5.4-mini', projectId: 'p', threadId: 't' };
const secret = 'opaque-temporary-lease';
async function setup() {
  const { zcc, harness } = createFakePluginHost({ pluginId: 'zana-harness' });
  const catalog = vi.fn(async () => info);
  const acquire = vi.fn(async ({ session }: { session: string }) => ({
    ...info,
    session,
    token: secret,
    expires: Date.now() + 120000,
  }));
  const available = vi.spyOn(zcc.services, 'has').mockResolvedValue(true);
  vi.spyOn(zcc.services, 'use').mockReturnValue({ catalog, acquire } as never);
  return { zcc, harness, catalog, acquire, available, request: poolRoutes(zcc) };
}
it('checks the approved origin, separates sessions and coalesces lease renewals', async () => {
  const { zcc, harness, catalog, acquire, request, available } = await setup();
  try {
    expect(await request({ kind: 'catalog' }, '')).toEqual({});
    expect(
      await request(
        { kind: 'quota', projectId: 'p', threadId: 't', model: 'pool/test', requestId: 'a', retryAt: null },
        origin,
      ),
    ).toEqual({});
    expect(await request({ ...ctx, model: 'openai/test' }, origin)).toEqual({});
    expect(catalog).not.toHaveBeenCalled();
    const listed = await request({ kind: 'catalog' }, origin);
    expect(Object.keys(listed)).toEqual(['ZANA_POOL_MODEL']);
    expect(
      createAgentModels(listed)
        .listCatalog()
        .models.map((m) => m.id),
    ).toEqual([ctx.model]);
    const [a, b] = await Promise.all([request(ctx, origin), request(ctx, origin)]);
    expect(a).toEqual(b);
    expect(acquire).toHaveBeenCalledOnce();
    const parse = (v: Record<string, string>) => JSON.parse(v.ZANA_POOL_MODEL!).session;
    expect(parse(await request(ctx, origin))).toEqual(parse(a));
    expect(parse(await poolRoutes(zcc)(ctx, origin))).toEqual(parse(a));
    expect(parse(await request({ ...ctx, threadId: 'other' }, origin))).not.toEqual(parse(a));
    await expect(request({ ...ctx, projectId: 'foreign' }, origin)).rejects.toThrow();
    await expect(request({ ...ctx, model: 'pool/disabled' }, origin)).rejects.toThrow();
    await expect(request(ctx, 'https://unapproved.example.org')).rejects.toThrow();
    available.mockResolvedValue(false);
    expect(await request({ kind: 'catalog' }, origin)).toEqual({});
    await expect(request(ctx, origin)).rejects.toThrow();
  } finally {
    await harness.dispose();
  }
});
it('forwards only the leased token to the approved origin, with no redirects or fallback', async () => {
  const { request, harness, acquire, catalog } = await setup();
  const transport = vi.fn(async (req: Request) => new Response('quota', { status: 429 }));
  vi.stubGlobal('fetch', transport);
  try {
    const env = await request(ctx, origin);
    const { models, redact } = createAgentModels({ ...env, OPENAI_API_KEY: 'sk-never-send' });
    const m = models.getModels().find((m) => m.provider === 'pool')!;
    const result = await models.completeSimple(
      m,
      { messages: [{ role: 'user', content: 'fixture', timestamp: 1 }] },
      { maxRetries: 0 },
    );
    expect(result.stopReason).toBe('error');
    expect(transport).toHaveBeenCalledOnce();
    const req = transport.mock.calls[0]![0];
    expect(req.url).toBe(origin + '/v1/responses');
    expect(req.redirect).toBe('error');
    expect(req.headers.get('authorization')).toBe('Bearer ' + secret);
    expect(req.headers.get('session-id')).toBe(acquire.mock.calls[0]![0].session);
    expect(JSON.stringify([...req.headers.entries()])).not.toContain('sk-never-send');
    expect(redact(secret)).toBe('[redacted]');
    catalog.mockRejectedValueOnce(new Error('offline'));
    expect(await request({ kind: 'catalog' }, origin)).toEqual({});
    acquire.mockImplementationOnce(async ({ session }) => ({
      ...info,
      session,
      expires: 1,
      token: secret,
    }));
    await expect(request({ ...ctx, threadId: 'expired' }, origin)).rejects.toThrow();
  } finally {
    vi.unstubAllGlobals();
    await harness.dispose();
  }
});
