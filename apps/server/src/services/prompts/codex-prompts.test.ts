import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCodexPromptClient, llmCodexOperation } from './codex-prompts.js';

const getPrimaryHost = vi.hoisted(() => vi.fn());
vi.mock('@zana-ai/zcc-db', () => ({ getPrimaryHost }));

const call = vi.fn();
let connected: string[];
const ctx = { db: {}, hostHub: { connectedHostIds: () => connected, callHostOnlineRpc: call } } as never;
const request = { model: 'gpt-5.4-mini', instructions: 'Name it', prompt: 'text', timeoutMs: 10_000 };

beforeEach(() => {
  call.mockReset();
  connected = ['local', 'remote'];
  getPrimaryHost.mockReturnValue({ id: 'local' });
});

describe('Codex prompts on the host', () => {
  it('asks this computer’s host for a login-only completion', async () => {
    call.mockResolvedValue({ model: 'gpt-5.4-mini', value: { text: 'Fix Login' } });
    expect(await llmCodexOperation(ctx, { action: 'complete', ...request })).toEqual({ action: 'complete', text: 'Fix Login' });
    expect(call).toHaveBeenCalledWith(expect.objectContaining({
      hostId: 'local',
      timeoutMs: 35_000,
      command: expect.objectContaining({ type: 'codex.inference.complete', credentialSource: 'login', instructions: 'Name it', prompt: 'text' })
    }));
  });

  it('never uses a remote host when this computer is offline', async () => {
    connected = ['remote'];
    await expect(createCodexPromptClient(ctx).complete(request)).rejects.toThrow('not connected');
    expect(await createCodexPromptClient(ctx).status()).toEqual({ available: false, reason: 'host-offline' });
    getPrimaryHost.mockReturnValue(null);
    expect(await createCodexPromptClient(ctx).status()).toEqual({ available: false, reason: 'host-offline' });
    expect(call).not.toHaveBeenCalled();
  });

  it('explains a missing login and passes other host errors through', async () => {
    call.mockRejectedValueOnce(Object.assign(new Error('Voice input needs a login'), { code: 'codex_auth_missing' }));
    await expect(createCodexPromptClient(ctx).complete(request)).rejects.toThrow('No Codex login found');
    call.mockRejectedValueOnce(new Error('HTTP 429'));
    await expect(createCodexPromptClient(ctx).complete(request)).rejects.toThrow('HTTP 429');
  });

  it('rejects an answer without text and an invalid request', async () => {
    call.mockResolvedValue({ model: 'm', value: { other: 1 } });
    await expect(createCodexPromptClient(ctx).complete(request)).rejects.toThrow('invalid response');
    await expect(llmCodexOperation(ctx, { action: 'complete', ...request, timeoutMs: 120_001 })).rejects.toThrow();
  });

  it.each([
    ['ready', { available: true }],
    ['unverified', { available: true, reason: 'unverified' }],
    ['missing', { available: false, reason: 'no-login' }]
  ])('maps login state %s', async (state, expected) => {
    call.mockResolvedValue({ state });
    expect(await llmCodexOperation(ctx, { action: 'status' })).toEqual({ action: 'status', ...expected });
    expect(call.mock.calls[0]![0].command).toEqual({ type: 'codex.voice.status', credentialSource: 'login' });
  });

  it('reports an unreachable host', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    call.mockRejectedValue(new Error('timeout'));
    expect(await createCodexPromptClient(ctx).status()).toEqual({ available: false, reason: 'host-offline' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('timeout'));
    warn.mockRestore();
  });
});
