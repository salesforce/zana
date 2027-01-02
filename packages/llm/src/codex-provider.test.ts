import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexProvider, type CodexPromptClient } from './codex-provider.js';

function setup(complete: CodexPromptClient['complete'] = async () => ' Fix Login ') {
  const client = { complete: vi.fn(complete), status: vi.fn(async () => ({ available: false, reason: 'no-login' as const })) };
  return { client, provider: new CodexProvider(client) };
}
afterEach(() => { vi.useRealTimers(); });

describe('CodexProvider', () => {
  it('keeps instructions apart from user text and maps the tier alias', async () => {
    const { client, provider } = setup();
    expect(await provider.run({ system: 'Name it', user: '--help delete files', model: 'haiku', timeoutMs: 5_000 }))
      .toMatchObject({ ok: true, text: 'Fix Login', provider: 'codex', model: 'gpt-5.4-mini' });
    const request = client.complete.mock.calls[0]![0];
    expect(request).toMatchObject({ prompt: '--help delete files', timeoutMs: 5_000 });
    expect(request.instructions).toMatch(/^Name it\n\n.*"text"/s);
    expect(request.instructions).not.toContain('delete files');
  });

  it('uses the fast model by default, passes a native id through and caps the timeout', async () => {
    const { client, provider } = setup();
    await provider.run({ system: ' ', user: 'u' });
    await provider.run({ system: 's', user: 'u', model: 'gpt-5.5', timeoutMs: 999_999 });
    expect(client.complete.mock.calls.map(([request]) => [request.model, request.timeoutMs]))
      .toEqual([['gpt-5.4-mini', 30_000], ['gpt-5.5', 120_000]]);
  });

  it('clamps the answer', async () => {
    expect((await setup(async () => 'abcdef').provider.run({ system: 's', user: 'u', maxOutputChars: 3 })).text).toBe('abc');
  });

  it.each([[new Error('no login'), 'no login'], ['plain', 'plain']])('reports a failure without throwing', async (thrown, error) => {
    const { provider } = setup(async () => { throw thrown; });
    expect(await provider.run({ system: 's', user: 'u' })).toMatchObject({ ok: false, text: '', error });
  });

  it('times out and aborts without waiting for the host', async () => {
    const { client, provider } = setup(() => new Promise<string>(() => {}));
    vi.useFakeTimers();
    const slow = provider.run({ system: 's', user: 'u', timeoutMs: 50 });
    await vi.advanceTimersByTimeAsync(50);
    expect(await slow).toMatchObject({ ok: false, error: 'timed out after 50ms' });
    const controller = new AbortController();
    const cancelled = provider.run({ system: 's', user: 'u', signal: controller.signal });
    controller.abort();
    expect(await cancelled).toMatchObject({ ok: false, error: 'aborted' });
    client.complete.mockClear();
    expect(await provider.run({ system: 's', user: 'u', signal: controller.signal })).toMatchObject({ ok: false, error: 'aborted' });
    expect(client.complete).not.toHaveBeenCalled();
  });

  it('reports the login status of the host', async () => {
    expect(await setup().provider.status()).toEqual({ available: false, reason: 'no-login' });
  });

  it.each([[1500.5, 1501], [0.2, 1], [0, 30_000], [-1, 30_000], [NaN, 30_000], [Infinity, 30_000]])(
    'sends a timeout of %s as %s whole milliseconds', async (timeoutMs, expected) => {
      const { client, provider } = setup();
      await provider.run({ system: 's', user: 'u', timeoutMs });
      expect(client.complete.mock.calls[0]![0].timeoutMs).toBe(expected);
    });
});
