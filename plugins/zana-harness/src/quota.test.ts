import { expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { acceptRoute, quotaFetch, classify, quotaState } from './quota.js';
import { createAccounts } from './accounts.js';
import { createAgentModels } from './models.js';
import { randomUUID } from 'node:crypto';
const url = 'https://api.openai.com/v1/responses';
const init = {
  method: 'POST',
  headers: { Authorization: 'Bearer old', 'openai-project': 'internal' },
  body: '{}',
};
const next = { key: 'sk-fixture-new', label: 'Second' };
it('makes one extra request only after a definitive refusal, with the same body and no stale tenant headers', async () => {
  const first = new Response('rejected', { status: 429, headers: { 'retry-after': '3' } });
  const call = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(new Response('done'));
  const route = vi.fn(async () => next);
  const result = await quotaFetch('test', route, call)(url, init);
  expect(await result.text()).toBe('done');
  expect(route).toHaveBeenCalledOnce();
  expect(call).toHaveBeenCalledTimes(2);
  const retry = call.mock.calls[1]![1]!;
  expect(retry.body).toBe(init.body);
  expect(new Headers(retry.headers).get('authorization')).toBe('Bearer ' + next.key);
  expect(new Headers(retry.headers).has('openai-project')).toBe(false);
});
it('never resends an uncertain request, a received stream or a foreign request', async () => {
  const route = vi.fn(async () => next);
  for (const status of [200, 401, 403, 500, 503]) {
    const once = vi.fn(async () => new Response('partial', { status }));
    await quotaFetch('model', route, once)(url, init);
    expect(once).toHaveBeenCalledOnce();
  }
  const refused = vi.fn(async () => new Response('no', { status: 429 }));
  await quotaFetch('model', route, refused)('https://example.invalid/', init);
  await quotaFetch('model', route, refused)(url);
  await expect(
    quotaFetch('model', route, async () => {
      throw Error('lost');
    })(url, init),
  ).rejects.toThrow('lost');
  expect(route).not.toHaveBeenCalled();
  expect((await quotaFetch('model', async () => undefined, refused)(url, init)).status).toBe(429);
  const controller = new AbortController();
  await expect(
    quotaFetch(
      'model',
      async () => {
        controller.abort();
        return next;
      },
      refused,
    )(url, { ...init, signal: controller.signal }),
  ).rejects.toThrow();
  const lost = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockRejectedValueOnce(new Error('network'));
  await expect(quotaFetch('model', route, lost)(url, init)).rejects.toThrow('unknown');
  expect(lost).toHaveBeenCalledTimes(2);
});
it('uses bounded cooldowns and rejects a duplicate after reconstruction', () => {
  const a = randomUUID(),
    b = randomUUID();
  const state = quotaState.parse({ attempts: [], cooldown: {} });
  expect(acceptRoute(state, 'one', a, b, null, 0)).toBe(true);
  expect(acceptRoute(state, 'two', a, b, null, 1)).toBe(false);
  expect(acceptRoute(quotaState.parse(state), 'one', a, b, null, 10000)).toBe(false);
  expect(classify(429, '60', 100)).toEqual({ reason: 'quota', retryAt: 60100 });
  expect(classify(403, null)).toEqual({ reason: 'authorization', retryAt: null });
  expect(classify(503, 'unknown').reason).toBe('unknown');
});
it('requires account-pair opt-in, rejects a second attempt and honors manual selection', async () => {
  const { zcc, harness } = createFakePluginHost({ pluginId: 'zana-harness' });
  try {
    const a = createAccounts(zcc);
    const ctx = {
      kind: 'thread' as const,
      projectId: 'project',
      threadId: 'thread',
      model: 'openai/gpt-5.4-mini',
    };
    for (const label of ['Work', 'Team'])
      await a.update({
        action: 'add',
        revision: (await a.list()).revision,
        provider: 'openai',
        label,
        key: 'sk-fixture-' + label,
      });
    await a.serverEnvironment(ctx);
    const request = { ...ctx, kind: 'quota' as const, requestId: 'one', retryAt: null };
    expect(await a.serverEnvironment(request)).toEqual({});
    const {
      accounts: [one, two],
      revision,
    } = await a.list();
    await a.update({ action: 'fallback', revision, id: one!.id, to: two!.id });
    const both = await Promise.all([a.serverEnvironment(request), a.serverEnvironment(request)]);
    expect(both[0]).toEqual({ OPENAI_API_KEY: 'sk-fixture-Team', routeLabel: 'Team' });
    expect(both[1]).toEqual({});
    expect(await createAccounts(zcc).serverEnvironment(request)).toEqual({});
    expect(await a.serverEnvironment({ ...request, projectId: 'wrong' })).toEqual({});
    await a.serverEnvironment({ ...ctx, model: ctx.model + '@' + one!.id });
    expect(await a.serverEnvironment({ ...request, requestId: 'next' })).toEqual({});
    await a.update({ action: 'remove', revision: (await a.list()).revision, id: two!.id });
    expect((await a.list()).accounts[0]!.fallback).toBeUndefined();
    expect(
      createAgentModels({ OPENAI_API_KEY: 'sk-fake-one' }, async () => next).listCatalog().models.length,
    ).toBeGreaterThan(0);
  } finally {
    await harness.dispose();
  }
});

it('applies the quota handler inside the installed Pi Responses transport without implicit retries', async () => {
  const transport = vi.fn<typeof fetch>().mockImplementation(
    async () =>
      new Response(JSON.stringify({ error: { message: 'quota exceeded', type: 'rate_limit_error' } }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      }),
  );
  vi.stubGlobal('fetch', transport);
  try {
    const route = vi.fn(async () => next);
    const { models } = createAgentModels({ OPENAI_API_KEY: 'sk-fixture-first' }, route);
    const model = models.getModels().find((m) => m.id === 'gpt-5.4-mini')!;
    const result = await models.completeSimple(model, {
      messages: [{ role: 'user', content: 'synthetic', timestamp: 1 }],
    });
    expect(result.stopReason).toBe('error');
    expect(route).toHaveBeenCalledOnce();
    expect(transport).toHaveBeenCalledTimes(2);
    expect(new Headers(transport.mock.calls[1]![1]!.headers).get('authorization')).toBe(
      'Bearer ' + next.key,
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  ['openai', 'gpt-5.4-mini', 'authorization', 'Bearer '],
  ['anthropic', 'claude-sonnet-4-6', 'x-api-key', ''],
  ['google', 'gemini-3.5-flash', 'x-goog-api-key', ''],
] as const)(
  'checks a real %s request and replaces only the correct header after a refusal',
  async (provider, modelId, header, prefix) => {
    const transport = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json({ error: { message: 'quota' } }, { status: 429, headers: { 'retry-after': '31' } }),
      );
    vi.stubGlobal('fetch', transport);
    try {
      const onResult = vi.fn();
      const route = vi.fn(async () => ({ ...next, onResult }));
      const { models } = createAgentModels(
        {
          OPENAI_API_KEY: 'sk-first-fixture',
          ANTHROPIC_API_KEY: 'sk-ant-first-fixture',
          GEMINI_API_KEY: 'google-first-fixture',
        },
        route,
      );
      const chosen = models.getModel(provider, modelId)!;
      const result = await models.completeSimple(chosen, {
        messages: [{ role: 'user', content: 'synthetic', timestamp: 1 }],
      });
      expect(result.stopReason).toBe('error');
      expect(route).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ provider, model: modelId }),
        expect.anything(),
      );
      expect(transport).toHaveBeenCalledTimes(2);
      const [url, init] = transport.mock.calls[1]!;
      expect(new Headers(init!.headers).get(header)).toBe(prefix + next.key);
      expect(JSON.stringify([url, init!.headers])).not.toContain('first-fixture');
      expect(onResult).toHaveBeenCalledExactlyOnceWith({ state: 'refused', retryAt: expect.any(Number) });
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
it.each([
  ['anthropic', 'ANTHROPIC_API_KEY'],
  ['google', 'GEMINI_API_KEY'],
] as const)('binds fallback eligibility to the current %s account', async (provider, field) => {
  const { zcc, harness } = createFakePluginHost({ pluginId: 'zana-harness' });
  try {
    const a = createAccounts(zcc);
    for (const label of ['one', 'two'])
      await a.update({
        action: 'add',
        revision: (await a.list()).revision,
        provider,
        label,
        key: 'synthetic-' + label,
      });
    const ctx = { kind: 'thread' as const, projectId: 'p', threadId: 't', model: provider + '/demo' };
    await a.serverEnvironment(ctx);
    const view = await a.list();
    await a.update({
      action: 'fallback',
      id: view.accounts[0]!.id,
      to: view.accounts[1]!.id,
      revision: view.revision,
    });
    const q = { ...ctx, kind: 'quota' as const, requestId: 'test', retryAt: null };
    expect(await a.serverEnvironment({ ...q, model: 'openai/demo' })).toEqual({});
    expect(await a.serverEnvironment(q)).toEqual({ [field]: 'synthetic-two', routeLabel: 'two' });
    expect(await a.serverEnvironment(q)).toEqual({});
  } finally {
    await harness.dispose();
  }
});

it('uses the accepted account across tool follow-ups only for the lifetime of that turn', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockImplementation(
      async () => new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }),
    )
    .mockResolvedValueOnce(Response.json({ error: { message: 'quota' } }, { status: 429 }));
  const abort = new AbortController();
  let current = true;
  const route = vi.fn(async () => ({ ...next, turn: { signal: abort.signal, current: () => current } }));
  vi.stubGlobal('fetch', transport);
  try {
    const { models } = createAgentModels({ OPENAI_API_KEY: 'sk-fixture-first' }, route);
    const model = models.getModels().find((m) => m.id === 'gpt-5.4-mini')!;
    const generation = () =>
      models.completeSimple(model, { messages: [{ role: 'user', content: 'fixture', timestamp: 1 }] });
    await generation();
    await generation();
    current = false;
    await generation();
    current = true;
    abort.abort();
    await generation();
    expect(route).toHaveBeenCalledOnce();
    expect(
      transport.mock.calls.map(([, options]) => new Headers(options?.headers).get('authorization')),
    ).toEqual([
      'Bearer sk-fixture-first',
      'Bearer ' + next.key,
      'Bearer ' + next.key,
      'Bearer sk-fixture-first',
      'Bearer sk-fixture-first',
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
