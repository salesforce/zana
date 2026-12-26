import { describe, expect, it, vi } from 'vitest';
import { createDesktopCodexClient } from '../llm-codex-client.js';

const request = { model: 'gpt-5.4-mini', instructions: 'i', prompt: 'p', timeoutMs: 1_000 };

describe('desktop Codex client', () => {
  it('sends completions and status through the product runtime', async () => {
    const llmCodex = vi.fn()
      .mockResolvedValueOnce({ action: 'complete', text: 'ok' })
      .mockResolvedValueOnce({ action: 'status', available: false, reason: 'no-login' })
      .mockResolvedValueOnce({ action: 'status', available: true });
    const client = createDesktopCodexClient(() => ({ llmCodex }));
    expect(await client.complete(request)).toBe('ok');
    expect(llmCodex).toHaveBeenCalledWith({ action: 'complete', ...request });
    expect(await client.status()).toEqual({ available: false, reason: 'no-login' });
    expect(await client.status()).toEqual({ available: true });
  });

  it('is unavailable before the runtime starts, after a failure and on a mismatched reply', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const offline = { available: false, reason: 'host-offline' };
    const missing = createDesktopCodexClient(() => null);
    await expect(missing.complete(request)).rejects.toThrow('starting');
    expect(await missing.status()).toEqual(offline);
    expect(await createDesktopCodexClient(() => ({ llmCodex: async () => { throw new Error('x'); } })).status()).toEqual(offline);
    expect(warn).toHaveBeenLastCalledWith('[llm] codex status check failed: x');
    warn.mockRestore();
    await expect(createDesktopCodexClient(() => ({ llmCodex: async () => ({ action: 'status', available: true }) })).complete(request)).rejects.toThrow('invalid');
    expect(await createDesktopCodexClient(() => ({ llmCodex: async () => ({ action: 'complete', text: '' }) })).status()).toEqual(offline);
  });
});
