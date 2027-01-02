import { describe, expect, it, vi } from 'vitest';
import { createAgentModels } from './models.js';

const keys = {
  OPENAI_API_KEY: 'sk-test-only-openai',
  ANTHROPIC_API_KEY: 'test-only-anthropic',
  GEMINI_API_KEY: 'test-only-gemini',
};
const query = { messages: [{ role: 'user' as const, content: 'Test', timestamp: 1 }] };

describe('host model discovery', () => {
  it('does not probe files, ambient credentials, inherited keys, OAuth aliases or unconfigured providers', async () => {
    const host = createAgentModels(Object.assign(Object.create(keys), {
      OPENAI_API_KEY: ' ', ANTHROPIC_API_KEY: 'bad\nkey', ANTHROPIC_AUTH_TOKEN: 'not-an-api-key',
    }));
    expect(host.listCatalog()).toEqual({models: [], selectedOnlyModels: []});
    expect(host.health()).toMatchObject({available: false, message: expect.stringContaining('OPENAI_API_KEY')});
    expect(() => host.settingsFor({})).toThrow(/this machine/);
    expect(await host.models.getAuth('openai')).toBeUndefined();
    expect(await host.models.getAuth('anthropic')).toBeUndefined();
    expect(host.contextWindowOf({provider:'google', modelId:'gone'})).toBeNull();
  });

  it('presents qualified IDs, per-model effort levels and exactly one host default without exposing credentials', async () => {
    const registry = createAgentModels({...keys, ZANA_HARNESS_MODEL:'anthropic/claude-sonnet-4-6', GOOGLE_API_KEY:'fallback'});
    const list = registry.listCatalog();
    expect(registry.health()).toEqual({available:true});
    expect(list.models.filter(m => m.isDefault)).toEqual([list.models[0]]);
    expect(list.models[0]).toMatchObject({ id:'anthropic/claude-sonnet-4-6', model:'anthropic/claude-sonnet-4-6', routeProviderId:'anthropic' });
    expect(new Set(list.models.map(m => m.routeProviderId))).toEqual(new Set(['openai','anthropic','google']));
    expect(new Set(list.models.map(m => m.id)).size).toBe(list.models.length);
    for (const row of list.models) {
      expect(row.model).toBe(row.id);
      expect(row.supportedReasoningEfforts.map(e=>e.reasoningEffort)).toContain(row.defaultReasoningEffort);
    }
    expect(registry.settingsFor({model:'default'}).model).toEqual({provider:'anthropic',modelId:'claude-sonnet-4-6'});
    expect((await registry.models.getAuth('google'))?.auth.apiKey).toBe(keys.GEMINI_API_KEY);
    for (const secret of Object.values(keys)) {
      expect(JSON.stringify([list, registry.health(), registry.settingsFor({})])).not.toContain(secret);
      expect(registry.redact('request failed ' + secret + ' / ' + secret)).toBe('request failed [redacted] / [redacted]');
    }
    list.models.length = 0;
    expect(registry.listCatalog().models.length).toBeGreaterThan(0);
  });

  it('keeps an existing selection on resume, rejects unconfigured routes and validates effort for that model', () => {
    const registry = createAgentModels(keys);
    const current = { provider: 'openai', modelId: 'gpt-4o-mini' };
    expect(registry.settingsFor({}, current)).toEqual({ model: current, thinkingLevel: 'off' });
    expect(registry.contextWindowOf(current)).toBeGreaterThan(0);
    expect(() => registry.settingsFor({reasoningLevel:'high'}, current)).toThrow(/reasoning level/);
    expect(() => registry.settingsFor({reasoningLevel:'unsupported'})).toThrow(/reasoning level/);
    expect(registry.settingsFor({model:'openai/gpt-5.4-mini',reasoningLevel:'xhigh'}).thinkingLevel).toBe('xhigh');
    expect(registry.settingsFor({model:'openai/gpt-5.4-mini',reasoningLevel:'none'}).thinkingLevel).toBe('off');
    for (const model of ['gpt-5.4-mini', 'openai/no-such-model', 'fake/model', '', 'https://invalid']) {
      expect(() => registry.settingsFor({model})).toThrow(/catalog/);
    }
    expect(() => createAgentModels({GOOGLE_API_KEY:'fallback'}).settingsFor({}, current)).toThrow(/catalog/);
  });

  it('rejects an invalid host default without echoing its contents or changing providers silently', () => {
    const registry = createAgentModels({...keys, ZANA_HARNESS_MODEL:'invalid-route/private-value'});
    expect(registry.health()).toMatchObject({available:false, message:expect.stringContaining('ZANA_HARNESS_MODEL')});
    expect(registry.health().message).not.toContain('private-value');
    expect(() => registry.settingsFor({})).toThrow(/ZANA_HARNESS_MODEL/);
    expect(registry.listCatalog().models.some(m=>m.isDefault)).toBe(false);
    expect(registry.settingsFor({model:'google/gemini-3.5-flash'}).model.provider).toBe('google');
  });
});

describe('Pi requests with injected mock transports', () => {
  it('sends only the host OpenAI key to the built-in route, with cache affinity and long retention', async () => {
    const host = createAgentModels({...keys, OPENAI_BASE_URL:'https://invalid.local'});
    const model = host.models.getModel('openai','gpt-5.4-mini')!;
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response([
      'data: {"type":"response.created","response":{"id":"resp_test"}}',
      'data: {"type":"response.completed","response":{"id":"resp_test","status":"completed","output":[],"usage":{"input_tokens":12,"output_tokens":8,"total_tokens":20}}}',
      'data: [DONE]', '',
    ].join('\n\n'), {headers:{'content-type':'text/event-stream'}}));
    const result = await host.models.completeSimple(model, query, {
      cacheRetention:'long', sessionId:'probe-session', maxRetries:0, fetch,
    });
    expect(result.stopReason).toBe('stop');
    expect(result.usage.totalTokens).toBe(20);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, options] = fetch.mock.calls[0];
    expect(String(url)).toBe('https://api.openai.com/v1/responses');
    expect(new Headers(options!.headers).get('authorization')).toBe('Bearer ' + keys.OPENAI_API_KEY);
    expect(JSON.parse(String(options!.body))).toMatchObject({prompt_cache_key:'probe-session',prompt_cache_retention:'24h',store:false});
  });

  it.each([
    ['google','gemini-3.5-flash','generativelanguage.googleapis.com','x-goog-api-key','fallback'],
    ['anthropic','claude-sonnet-4-6','api.anthropic.com','x-api-key',keys.ANTHROPIC_API_KEY],
  ])('isolates %s credentials and handles an HTTP denial without switching endpoints', async (provider, id, hostname, header, expected) => {
    const host = createAgentModels({ANTHROPIC_API_KEY:keys.ANTHROPIC_API_KEY, GOOGLE_API_KEY:' fallback ', ANTHROPIC_AUTH_TOKEN:'wrong'});
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('declined', {status:403}));
    const result = await host.models.completeSimple(host.models.getModel(provider, id)!, query, {cacheRetention:'long',maxRetries:0,fetch});
    expect(result.stopReason).toBe('error');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, options] = fetch.mock.calls[0];
    expect(new URL(String(url)).hostname).toBe(hostname);
    expect(new Headers(options!.headers).get(header)).toBe(expected);
    expect(new Headers(options!.headers).has('authorization')).toBe(false);
    expect(String(options!.body)).not.toContain(expected);
    if (provider === 'anthropic') expect(String(options!.body)).toContain('"ttl":"1h"');
  });
});
