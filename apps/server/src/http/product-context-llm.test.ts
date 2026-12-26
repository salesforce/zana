import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createConversationThread, createEnvironment, getConversationThread, upsertHost } from '@zana-ai/zcc-db';
import { LlmService } from '@zana-ai/zcc-llm';
import { startProductServer, type ProductServer } from './product-server.js';

const { binaries, runs } = vi.hoisted(() => ({ binaries: [] as string[], runs: [] as unknown[] }));
vi.mock('@zana-ai/zcc-llm', async (importOriginal) => ({
  ...await importOriginal<typeof import('@zana-ai/zcc-llm')>(),
  ClaudeCliProvider: class {
    readonly id = 'claude-cli';
    constructor(private readonly binary: () => string) {}
    async run(request: unknown) {
      binaries.push(this.binary());
      runs.push(request);
      return { ok: true, text: 'Configured test title', provider: this.id, ms: 0 };
    }
  },
}));

let server: ProductServer | undefined;
let dataDir: string | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  binaries.length = 0;
  runs.length = 0;
});

describe('server background Claude configuration', () => {
  it.each([
    { name: 'canonical entry overrides stale legacy default', config: { harnesses: { byId: { claude: { binary: '/test/canonical-claude' } } }, claudeBinary: 'claude' }, expected: '/test/canonical-claude' },
    { name: 'canonical entry survives removal of the legacy field', config: { harnesses: { byId: { claude: { binary: '/test/canonical-claude' } } } }, expected: '/test/canonical-claude' },
    { name: 'legacy config remains supported', config: { claudeBinary: '/test/legacy-claude' }, expected: '/test/legacy-claude' },
    { name: 'unconfigured installations retain the default', config: {}, expected: 'claude' },
  ])('$name', async ({ config, expected }) => {
    dataDir = mkdtempSync(join(tmpdir(), 'zcc-llm-config-'));
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify(config));
    server = await startProductServer({ dataDir, origins: { serverPort: 0 } });
    const host = upsertHost(server.ctx.db, { name: 'test', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, { projectId: 'project', hostId: host.id, path: dataDir });
    const thread = createConversationThread(server.ctx.db, {
      projectId: 'project', hostId: host.id, environmentId: environment.id, providerId: 'fake', titleSource: 'prompt',
    });
    server.ctx.threadTitleNamer.request(thread.id, 'Name the test thread');
    await vi.waitFor(() => expect(getConversationThread(server!.ctx.db, thread.id)?.title).toBe('Configured test title'));
    expect(binaries).toEqual([expected]);

    // Summaries share the same resolver and must observe settings changed after boot.
    server.ctx.config.setConfig({ harnesses: { byId: { claude: { binary: '/test/updated-claude' } } } });
    await server.ctx.closeSummary.summarizeAndFollowUpFromLastTurn('project', {
      sessionId: thread.id, title: 'Test', lastTurn: 'Finished the test task',
    });
    expect(binaries).toEqual([expected, '/test/updated-claude']);
  });

  it('runs bounded view requests tool-free through the configured product HTTP route', async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'zcc-llm-view-'));
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ claudeBinary: '/test/view-claude' }));
    server = await startProductServer({ dataDir, origins: { serverPort: 0 } });
    const post = (body: string, origin?: string) => fetch(`${server!.url}api/v1/views/customize`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(origin && { origin }) }, body,
    });
    const input = JSON.stringify({ request: 'Rename my view', view: JSON.stringify({ name: 'Sales', home: null, destinations: [], bots: [], canEditBots: false, showContext: null }) });
    expect((await post(input, 'https://foreign.invalid')).status).toBe(403);
    expect((await post('{')).status).toBe(400);
    expect((await post('x'.repeat(256 * 1024 + 1))).status).toBe(413);
    server.ctx.config.setConfig({ customViewsEnabled: false });
    expect(await (await post('{}')).json()).toMatchObject({ ok: false });
    expect(runs).toEqual([]);
    expect(await (await post(input)).json()).toMatchObject({ ok: true });
    expect(binaries).toEqual(['/test/view-claude']);
    expect(runs[0].allowTools).toBeUndefined();
    expect(runs[0]).toMatchObject({ user: expect.stringContaining('Rename my view') });
  });

  it.each(['openai', 'gemini'] as const)('honors a %s prompt override without exposing tools or reading desktop secrets', async provider => {
    dataDir = mkdtempSync(join(tmpdir(), 'zcc-llm-view-provider-'));
    const promptDir = join(dataDir, 'llm-prompts');
    mkdirSync(promptDir);
    writeFileSync(join(promptDir, 'view.json'), JSON.stringify({
      id: 'builtin:customize-view', label: 'View', systemPrompt: 'Respond with JSON',
      userTemplate: '{{request}} {{view}}', provider, model: 'haiku',
    }));
    server = await startProductServer({ dataDir, origins: { serverPort: 0 } });
    server.ctx.config.setConfig({ customViewsEnabled: false });
    vi.stubEnv('OPENAI_API_KEY', 'fixture-key');
    vi.stubEnv('GEMINI_API_KEY', 'fixture-key');
    const fetchProvider = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(provider === 'openai'
      ? { choices: [{ message: { content: '{}' } }] }
      : { candidates: [{ content: { parts: [{ text: '{}' }] } }] }));
    try {
      const result = await server.ctx.customizeView({ request: 'Rename', view: JSON.stringify({
        name: 'My view', home: null, destinations: [], bots: [], canEditBots: true, showContext: null,
      }) });
      expect(result).toMatchObject({ provider, ok: true, text: '{}' });
      const [url, init] = fetchProvider.mock.calls[0]!;
      expect(String(url)).toContain(provider === 'openai' ? 'api.openai.com/' : 'generativelanguage.googleapis.com/');
      expect(JSON.parse(String(init?.body))).not.toHaveProperty('tools');
      fetchProvider.mockClear();
      vi.stubEnv('OPENAI_API_KEY', '');
      vi.stubEnv('GEMINI_API_KEY', '');
      vi.stubEnv('GOOGLE_API_KEY', '');
      const retry = () =>
        server!.ctx.customizeView({
          request: 'Rename',
          view: JSON.stringify({
            name: 'Desk',
            home: null,
            destinations: [],
            bots: [],
            canEditBots: false,
            showContext: null
          })
        });
      expect(await retry()).toMatchObject({ ok: false });
      expect(fetchProvider).not.toHaveBeenCalled();
      if (provider === 'gemini') {
        vi.stubEnv('GOOGLE_API_KEY', 'fallback-test-key');
        fetchProvider.mockResolvedValue(Response.json({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }));
        expect(await retry()).toMatchObject({ ok: true, provider: 'gemini' });
        expect(fetchProvider).toHaveBeenCalledTimes(1);
      }
      expect(binaries).toEqual([]);
    } finally { fetchProvider.mockRestore(); vi.unstubAllEnvs(); }
  });

  it.each([
    ['openai', 'OPENAI_API_KEY', 'api.openai.com'],
    ['gemini', 'GEMINI_API_KEY', 'generativelanguage.googleapis.com'],
  ] as const)('names threads and writes summaries with a %s prompt override', async (provider, keyName, host) => {
    dataDir = mkdtempSync(join(tmpdir(), 'zcc-llm-title-provider-'));
    const promptDir = join(dataDir, 'llm-prompts');
    mkdirSync(promptDir);
    for (const id of ['tab-namer', 'close-summary', 'session-summary']) {
      writeFileSync(join(promptDir, `${id}.json`), JSON.stringify({
        id: `builtin:${id}`, label: id, systemPrompt: 'Summarize', userTemplate: '{{prompt}}{{lastTurn}}{{digest}}', provider, model: 'haiku',
      }));
    }
    server = await startProductServer({ dataDir, origins: { serverPort: 0 } });
    const db = server.ctx.db;
    const owner = upsertHost(db, { name: 'test', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(db, { projectId: 'project', hostId: owner.id, path: dataDir });
    const create = () => createConversationThread(db, {
      projectId: 'project', hostId: owner.id, environmentId: environment.id, providerId: 'fake', titleSource: 'prompt',
    });
    for (const name of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) vi.stubEnv(name, '');
    const fetchProvider = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(provider === 'openai'
      ? { choices: [{ message: { content: 'Provider title' } }] }
      : { candidates: [{ content: { parts: [{ text: 'Provider title' }] } }] }));
    try {
      // Without a key nothing is sent, and the thread is not silently named by Claude instead.
      const run = vi.spyOn(LlmService.prototype, 'run');
      const unnamed = create();
      server.ctx.threadTitleNamer.request(unnamed.id, 'Name the test thread');
      expect(run).toHaveBeenCalledTimes(1);
      expect(await run.mock.results[0]!.value).toMatchObject({ ok: false, provider, error: expect.stringMatching(/no .*API key/i) });
      run.mockRestore();
      expect(fetchProvider).not.toHaveBeenCalled();
      expect(getConversationThread(db, unnamed.id)?.title).not.toBe('Provider title');

      vi.stubEnv(keyName, 'fixture-key');
      const thread = create();
      server.ctx.threadTitleNamer.request(thread.id, 'Name the test thread password=fixture-value');
      await vi.waitFor(() => expect(getConversationThread(db, thread.id)?.title).toBe('Provider title'));
      const deps = (server.ctx.closeSummary as any).deps;
      expect(await deps.runSummary('Finished the test task password=fixture-value', 'last-turn')).toMatchObject({ ok: true, provider });
      expect(await deps.runSessionSummary('User: do it password=fixture-value', 'digest')).toMatchObject({ ok: true, provider });
      expect(fetchProvider).toHaveBeenCalledTimes(3);
      for (const [url, init] of fetchProvider.mock.calls) {
        expect(new URL(String(url)).host).toBe(host);
        expect(String(init?.body)).toContain('[redacted]');
        expect(String(init?.body)).not.toContain('fixture-value');
      }
      expect(binaries).toEqual([]);
    } finally { fetchProvider.mockRestore(); vi.unstubAllEnvs(); }
  });

  it('runs the wrap-up summary through the session-summary prompt on the configured Claude', async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'zcc-llm-session-summary-'));
    writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ claudeBinary: '/test/summary-claude' }));
    server = await startProductServer({ dataDir, origins: { serverPort: 0 } });
    const res = await server.ctx.closeSummary.summarizeForClose('project', 'thread-1', {
      digest: 'User: do it\n\nAssistant: done',
      title: 'Test'
    });
    expect(res.ok).toBe(true);
    expect(binaries).toEqual(['/test/summary-claude']);
    expect(JSON.stringify(runs[0])).toContain('You summarize one coding agent');
    expect(JSON.stringify(runs[0])).toContain('User: do it');
  });

  it('reports a missing session-summary prompt instead of running', async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'zcc-llm-session-summary-missing-'));
    server = await startProductServer({ dataDir, origins: { serverPort: 0 } });
    const { PromptRegistry } = await import('@zana-ai/zcc-llm');
    const get = vi.spyOn(PromptRegistry.prototype, 'get').mockReturnValue(undefined);
    try {
      const deps = (server.ctx.closeSummary as any).deps;
      expect(await deps.runSessionSummary('digest', 'key')).toMatchObject({ ok: false, error: 'no session-summary prompt' });
      expect(runs).toHaveLength(0);
    } finally {
      get.mockRestore();
    }
  });

  it('keeps a renamed or auto-named thread title across a server restart', async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'zcc-llm-title-restart-'));
    server = await startProductServer({ dataDir, origins: { serverPort: 0 } });
    const host = upsertHost(server.ctx.db, { name: 'test', hostKeyHash: 'h'.repeat(64) });
    const environment = createEnvironment(server.ctx.db, { projectId: 'project', hostId: host.id, path: dataDir });
    const create = () => createConversationThread(server!.ctx.db, {
      projectId: 'project', hostId: host.id, environmentId: environment.id, providerId: 'fake', title: 'fix the login', titleSource: 'prompt',
    });
    const renamed = create();
    const autoNamed = create();
    server.ctx.threadTitleNamer.request(autoNamed.id, 'fix the login');
    await vi.waitFor(() => expect(getConversationThread(server!.ctx.db, autoNamed.id)?.title).toBe('Configured test title'));
    const patched = await fetch(`${server.url}api/v1/threads/${renamed.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'My name' })
    });
    expect(patched.status).toBe(200);
    await server.close();

    // A fresh server has an empty in-memory namer; only the persisted title source guards these.
    server = await startProductServer({ dataDir, origins: { serverPort: 0 } });
    runs.length = 0;
    server.ctx.threadTitleNamer.request(renamed.id, 'now add tests');
    server.ctx.threadTitleNamer.request(autoNamed.id, 'now add tests');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(runs).toEqual([]);
    expect(getConversationThread(server.ctx.db, renamed.id)?.title).toBe('My name');
    expect(getConversationThread(server.ctx.db, autoNamed.id)?.title).toBe('Configured test title');
  });
});
