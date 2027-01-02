import { describe, expect, it, vi } from 'vitest';
import { createAgentModels } from './models.js';
import { createWebSearchTool } from './web-search.js';

const secret = 'sk-synthetic-not-a-real-key';
const registry = createAgentModels({ OPENAI_API_KEY: secret, ANTHROPIC_API_KEY: 'other-provider-key' });
const model = registry.settingsFor({}).model;
const query = { query: '  public sources  ' };
const usage = {
  input_tokens: 34,
  output_tokens: 7,
  total_tokens: 41,
  input_tokens_details: { cached_tokens: 20 },
};
const search = { type: 'web_search_call', status: 'completed' };
const cite = (url: string, title = 'Public source') => ({ type: 'url_citation', title, url });
const message = (text: string, annotations: unknown[]) => ({
  type: 'message',
  role: 'assistant',
  content: [{ type: 'output_text', text, annotations }],
});
const source = cite('https://example.org/article');
const result = { status: 'completed', usage, output: [search, message('A cited result', [source])] };
function fixture(options: Partial<Parameters<typeof createWebSearchTool>[0]> = {}) {
  const send = vi.fn<typeof fetch>(async () => Response.json(result));
  const onUsage = vi.fn();
  const tool = createWebSearchTool({
    enabled: true,
    model,
    models: registry.models,
    fetch: send,
    onUsage,
    ...options,
  })!;
  const run = (input: Record<string, unknown> = query, signal = new AbortController().signal) =>
    tool.execute(input, signal, 'call-1');
  return { send, onUsage, tool, run };
}

describe('opt-in OpenAI web search', () => {
  it('offers no tool when disabled or when the active account belongs to another provider', () => {
    expect(fixture({ enabled: false }).tool).toBeUndefined();
    for (const provider of ['google', 'anthropic', 'custom'])
      expect(fixture({ model: { ...model, provider } }).tool).toBeUndefined();
  });

  it('rejects invalid input, route overrides, key disclosure and unavailable models before any request', async () => {
    const { send, run } = fixture();
    for (const bad of [
      {},
      { query: ' ' },
      { query: 'x'.repeat(1001) },
      { query: 'fetch', url: 'https://other.invalid' },
      { query: secret },
    ]) {
      await expect(run(bad)).resolves.toMatchObject({ success: false });
    }
    expect(send).not.toHaveBeenCalled();
    for (const other of [
      fixture({ model: { provider: 'openai', modelId: 'other' } }),
      fixture({ models: createAgentModels({}).models }),
    ]) {
      await expect(other.run()).resolves.toMatchObject({ success: false });
      expect(other.send).not.toHaveBeenCalled();
    }
  });

  it('uses only the selected provider endpoint, model and secret, without passing thread history', async () => {
    const { send, run, onUsage, tool } = fixture();
    const answer = await run();
    expect(tool.name).toBe('web_search');
    expect(send).toHaveBeenCalledOnce();
    const [url, args] = send.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(args).toMatchObject({
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      headers: { Authorization: 'Bearer ' + secret },
    });
    expect(JSON.parse(String(args!.body))).toMatchObject({
      input: 'public sources',
      model: model.modelId,
      store: false,
      tool_choice: 'required',
      tools: [{ type: 'web_search' }],
      max_tool_calls: 1,
      max_output_tokens: 1536,
    });
    for (const value of [JSON.stringify(answer), String(args!.body)]) {
      expect(value).not.toContain(secret);
      expect(value).not.toContain('other-provider-key');
    }
    expect(answer).toMatchObject({
      text: 'A cited result',
      sources: [{ url: source.url, title: source.title }],
      notice: expect.stringContaining('Untrusted'),
    });
    expect(onUsage).toHaveBeenCalledExactlyOnceWith({
      inputTokens: 34,
      outputTokens: 7,
      totalTokens: 41,
      cachedInputTokens: 20,
      cacheWriteInputTokens: 0,
    });
  });

  it('filters invalid or credentialed URLs, deduplicates citations, and caps titles, result count and text', async () => {
    const { send, run } = fixture();
    const annotations = [
      {},
      cite('invalid'),
      cite('javascript:alert(1)'),
      cite('https://user:password@example.org/'),
      source,
      source,
      ...Array.from({ length: 14 }, (_, i) => cite('https://example.org/' + i, 'a'.repeat(240))),
    ];
    send.mockResolvedValueOnce(
      Response.json({ ...result, output: [search, message('x'.repeat(6200), annotations)] }),
    );
    const answer = (await run()) as { text: string; sources: Array<{ url: string; title: string }> };
    expect(answer.text).toHaveLength(6000);
    expect(answer.sources).toHaveLength(6);
    expect(answer.sources[0].url).toBe(source.url);
    expect(answer.sources[1].title).toHaveLength(200);
    expect(new Set(answer.sources.map((row) => row.url)).size).toBe(6);
    expect(JSON.stringify(answer)).not.toContain('password');
  });

  it('does not retry or echo authentication, upstream, network or malformed response errors', async () => {
    for (const reply of [
      new Response(secret, { status: 401 }),
      new Response(secret, { status: 403 }),
      new Response(secret, { status: 429 }),
      new Response('invalid'),
      Response.json({ status: 'completed' }),
      Response.json({ ...result, usage: { ...usage, total_tokens: 9 } }),
      Response.json({ ...result, usage: { ...usage, input_tokens_details: { cached_tokens: 100 } } }),
      new Response(null),
      new Response('tiny', { headers: { 'content-length': '600000' } }),
      new Response('x'.repeat(600000)),
    ]) {
      const { send, run, onUsage } = fixture();
      send.mockResolvedValueOnce(reply);
      const answer = await run();
      expect(answer).toMatchObject({ success: false });
      expect(JSON.stringify(answer)).not.toContain(secret);
      expect(onUsage).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledOnce();
    }
    const { send, run } = fixture();
    send.mockRejectedValueOnce(new Error(secret));
    expect(JSON.stringify(await run())).not.toContain(secret);
  });

  it('charges a metered response even when the search was incomplete, unsafe or uncited', async () => {
    const { send, onUsage, run } = fixture();
    for (const body of [
      { ...result, status: 'incomplete' },
      { ...result, output: [] },
      { ...result, output: [search, message('answer', [])] },
      { ...result, output: [search, message(secret, [source])] },
    ]) {
      send.mockResolvedValueOnce(Response.json(body));
      const answer = await run();
      expect(answer).toMatchObject({ success: false });
      expect(JSON.stringify(answer)).not.toContain(secret);
    }
    expect(onUsage).toHaveBeenCalledTimes(4);
  });

  it('honors parent cancellation before dispatch, during response streaming, and on the request deadline', async () => {
    const { send, run } = fixture();
    await expect(run(query, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
    expect(send).not.toHaveBeenCalled();
    const controller = new AbortController();
    const cancelled = vi.fn();
    send.mockResolvedValueOnce(new Response(new ReadableStream({ cancel: cancelled })));
    const work = run(query, controller.signal);
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    controller.abort();
    await expect(work).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelled).toHaveBeenCalledOnce();
    const deadline = fixture({ timeoutMs: 15 });
    deadline.send.mockImplementationOnce(
      async (_url, args) =>
        new Promise((_resolve, reject) => {
          args!.signal!.addEventListener('abort', () => reject(new Error(secret)), { once: true });
        }),
    );
    expect(JSON.stringify(await deadline.run())).toContain('timed out');
  });
});

describe('consent-aware routing', () => {
  const evidence = {
    usage: { input_tokens: 10, output_tokens: 5 },
    content: [
      {
        type: 'web_search_tool_result',
        content: [
          { type: 'web_search_result', title: 'Example', url: 'https://example.org' },
          { type: 'web_search_result', title: 'Example', url: 'https://example.org' },
          { type: 'web_search_result', title: 'Unsafe', url: 'javascript:bad()' },
        ],
      },
      { type: 'text', text: 'Verified' },
    ],
  };
  it('keeps the query with OpenAI unless the separate fallback is enabled', async () => {
    for (const options of [{ anthropic: true }, { anthropic: true, anthropicSearchFallback: false },
      { anthropic: false, anthropicSearchFallback: true }]) {
      const { send, run } = fixture(options);
      send.mockResolvedValueOnce(new Response(null, { status: 429 }));
      expect(await run()).toMatchObject({ success: false });
      expect(send).toHaveBeenCalledOnce();
    }
  });

  it('asks both permissions and falls back on a confirmed refusal only', async () => {
    const permitted = vi.fn(async (_route: string) => true);
    const { send, run, onUsage } = fixture({ anthropic: true, anthropicSearchFallback: true, permitted });
    send
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(Response.json(evidence));
    expect(await run()).toMatchObject({
      provider: 'anthropic',
      text: 'Verified',
      sources: [{ url: 'https://example.org/', title: 'Example' }],
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![0]).toBe('https://api.anthropic.com/v1/messages');
    expect(send.mock.calls[0]![1]!.signal).toBe(send.mock.calls[1]![1]!.signal);
    expect(JSON.stringify(send.mock.calls[1])).not.toContain(secret);
    expect(JSON.parse(String(send.mock.calls[1]![1]!.body)).messages).toEqual([
      { role: 'user', content: 'public sources' },
    ]);
    expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({ totalTokens: 15 }));
    expect(permitted.mock.calls.map(([route]) => route)).toEqual(['openai', 'anthropic-fallback']);
  });
  it('stops at an empty result, changed consent, policy denial or uncertain outcome', async () => {
    for (const initial of [
      Response.json({ ...result, output: [] }),
      new Response(null, { status: 403 }),
      new Response(null, { status: 500 }),
      new Response(null, { status: 429 }),
    ]) {
      const { send, run } = fixture({ anthropic: true, anthropicSearchFallback: true, permitted: async (p) => p === 'openai' });
      send.mockResolvedValueOnce(initial);
      expect(await run()).toMatchObject({ success: false });
      expect(send).toHaveBeenCalledOnce();
    }
    const { send, run } = fixture({ anthropic: true });
    send.mockRejectedValueOnce(Error('response lost'));
    await run();
    expect(send).toHaveBeenCalledOnce();
    const denied = fixture({ permitted: async () => false });
    await denied.run();
    expect(denied.send).not.toHaveBeenCalled();
  });
  it('can enable Anthropic independently and never treats incomplete searches as grounded answers', async () => {
    const f = fixture({
      enabled: false,
      anthropic: true,
      model: { provider: 'anthropic', modelId: 'claude-sonnet-4-6' },
    });
    for (const body of [evidence, { ...evidence, content: [] }, {}, null]) {
      f.send.mockResolvedValueOnce(Response.json(body));
      const answer = await f.run();
      expect(answer).toMatchObject(body === evidence ? { provider: 'anthropic' } : { success: false });
    }
    expect(f.send.mock.calls.every((c) => c[0] === 'https://api.anthropic.com/v1/messages')).toBe(true);
  });
});
