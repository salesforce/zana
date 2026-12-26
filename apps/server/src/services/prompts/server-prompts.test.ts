import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LlmPromptEntry } from '@zana-ai/zcc-domain/llm';
import { createServerPrompts, type ServerPrompts } from './server-prompts.js';

const entry = (provider: 'openai' | 'gemini' | 'codex'): LlmPromptEntry => ({
  id: 'test', label: 'Test', provider, model: 'haiku', systemPrompt: 'Summarize', userTemplate: '{{text}}'
});
const reply = () => Response.json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] });

describe('createServerPrompts', () => {
  let userDir: string;
  let env: NodeJS.ProcessEnv;
  let binary: string;
  let prompts: ServerPrompts;
  const codex = { complete: vi.fn(async () => 'Fix Login'), status: vi.fn(async () => ({ available: true })) };
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    userDir = mkdtempSync(join(tmpdir(), 'zcc-server-prompts-'));
    env = { GEMINI_API_KEY: 'first-key' };
    binary = 'claude';
    fetchMock.mockReset().mockImplementation(async () => reply());
    vi.stubGlobal('fetch', fetchMock);
    prompts = createServerPrompts({ userDir, claudeBinary: () => binary, codex, env });
  });
  afterEach(() => {
    prompts.stop();
    vi.unstubAllGlobals();
    rmSync(userDir, { recursive: true, force: true });
  });

  const bodies = () => fetchMock.mock.calls.map(([, init]) => String(init?.body));

  it('shares one request between concurrent identical calls', async () => {
    const results = await Promise.all([1, 2].map(() => prompts.run(entry('gemini'), { text: 'same' }, 'key')));
    expect(results.every((result) => result.ok)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['API key', () => { env.GEMINI_API_KEY = 'second-key'; }],
    ['Claude binary', () => { binary = '/other/claude'; }]
  ])('does not join an in-flight call after the %s changes', async (_name, change) => {
    const first = prompts.run(entry('gemini'), { text: 'same' }, 'key');
    change();
    await Promise.all([first, prompts.run(entry('gemini'), { text: 'same' }, 'key')]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new Headers(fetchMock.mock.calls[1]![1]?.headers).get('x-goog-api-key')).toBe(env.GEMINI_API_KEY);
  });

  it('redacts credentials from conversation text only', async () => {
    const text = 'Deploy with password=fixture-value please';
    await prompts.runConversation(entry('gemini'), { text });
    await prompts.run(entry('gemini'), { text });
    expect(bodies()[0]).toContain('Deploy with [redacted] please');
    expect(bodies()[0]).not.toContain('fixture-value');
    expect(bodies()[1]).toContain('fixture-value');
  });

  it('reports a missing key or prompt without sending anything', async () => {
    expect(await prompts.run(entry('openai'), { text: 'x' })).toMatchObject({ ok: false, provider: 'openai' });
    expect(await prompts.runBuiltin('missing', { text: 'x' })).toMatchObject({ ok: false, error: 'no missing prompt' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts GOOGLE_API_KEY for Gemini', async () => {
    env.GEMINI_API_KEY = ' ';
    env.GOOGLE_API_KEY = 'google-key';
    expect(await prompts.run(entry('gemini'), { text: 'x' })).toMatchObject({ ok: true, provider: 'gemini' });
  });

  it('runs a Codex prompt on the Codex login only, without falling back when it fails', async () => {
    env.OPENAI_API_KEY = 'sk-env';
    expect(await prompts.runConversation(entry('codex'), { text: 'password=fixture-value' }))
      .toMatchObject({ ok: true, provider: 'codex', text: 'Fix Login' });
    expect(codex.complete).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'gpt-5.4-mini', prompt: '[redacted]' }));
    codex.complete.mockRejectedValueOnce(new Error('no login'));
    expect(await prompts.run(entry('codex'), { text: 'x' })).toMatchObject({ ok: false, provider: 'codex', error: 'no login' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
