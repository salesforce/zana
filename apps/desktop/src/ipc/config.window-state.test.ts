import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '@zana-ai/zcc-desktop-contract';
import { registerConfigIpc } from './config.js';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  setConfig: vi.fn((patch: Record<string, unknown>) => ({ ...patch })),
  safeSend: vi.fn(),
  refreshAgentSounds: vi.fn(),
  refreshTitleBarOverlays: vi.fn(),
  refreshWorkspaceVibrancy: vi.fn(),
  invalidateLlmReuse: vi.fn(),
  trimAll: vi.fn(),
  preview: vi.fn(() => 3),
  verifyState: { cache: undefined as unknown }
}));
vi.mock('./shared-product-registration.js', () => ({
  productHandle: (channel: string, handler: (...args: unknown[]) => unknown) => h.handlers.set(channel, handler),
  safeProductHandle: (channel: string, handler: (...args: unknown[]) => unknown) => h.handlers.set(channel, handler)
}));
vi.mock('./ctx.js', () => ({ ctx: { safeHandle: vi.fn(), agentSounds: { refresh: h.refreshAgentSounds }, safeSend: h.safeSend, refreshTitleBarOverlays: h.refreshTitleBarOverlays, refreshWorkspaceVibrancy: h.refreshWorkspaceVibrancy, invalidateLlmReuse: h.invalidateLlmReuse, finishedRetention: { trimAll: h.trimAll, preview: h.preview } } }));
vi.mock('./shared.js', () => ({ harnessVerifyState: h.verifyState }));
vi.mock('@zana-ai/zcc-server/http/public-app-url', () => ({ presentAppConfig: (config: unknown) => config }));
vi.mock('@zana-ai/zcc-server/services/projects/store', () => ({
  store: { setConfig: h.setConfig, getConfig: () => ({}) }
}));

beforeEach(() => {
  h.handlers.clear();
  h.setConfig.mockClear();
  h.safeSend.mockClear();
  h.refreshAgentSounds.mockClear();
  h.refreshTitleBarOverlays.mockClear();
  h.refreshWorkspaceVibrancy.mockClear();
  h.invalidateLlmReuse.mockClear();
  h.trimAll.mockClear();
  h.verifyState.cache = undefined;
  registerConfigIpc();
});

describe('config.set window state', () => {
  it('invalidates the runtime cache (providers read the binary live) after committing a binary change', () => {
    h.verifyState.cache = { cached: true };
    const next = h.handlers.get(IPC.config.set)!({ claudeBinary: '/configured/claude' });
    expect(h.setConfig).toHaveBeenCalledWith({ claudeBinary: '/configured/claude' });
    expect(h.verifyState.cache).toBeUndefined();
    expect(h.safeSend).toHaveBeenCalledWith(IPC.config.onChanged, next);
    expect(h.invalidateLlmReuse).toHaveBeenCalledTimes(1);
  });
  it('rejects persistence failures so neither IPC nor HTTP acknowledges an unapplied config', () => {
    h.setConfig.mockImplementationOnce(() => { throw new Error('disk unavailable'); });
    expect(() => h.handlers.get(IPC.config.set)!({ theme: 'light' })).toThrow('disk unavailable');
    expect(h.safeSend).not.toHaveBeenCalled();
  });
  it('drops main-owned window geometry from renderer writes', () => {
    const next = h.handlers.get(IPC.config.set)!({
      theme: 'light',
      windowBounds: { x: 0, y: 0, width: 1000, height: 700 },
      windowMaximized: true,
      windowDisplay: { id: 1, bounds: { x: -436, y: -1440, width: 2560, height: 1440 } },
      pluginViewWindowBounds: { 'salesforce/salesforce@p-1': { bounds: { width: 1, height: 1 }, at: 1 } },
      threadViewWindowBounds: { bounds: { width: 1, height: 1 }, maximized: true }
    });
    expect(h.setConfig).toHaveBeenCalledWith({ theme: 'light' });
    expect(next).toEqual({ theme: 'light' });
    expect(h.safeSend).toHaveBeenCalledWith(IPC.config.onChanged, { theme: 'light' });
  });
});

describe('config.set theme', () => {
  it('refreshes workspace material after a persisted Glass Mode change', () => {
    const set = h.handlers.get(IPC.config.set)!;
    set({ glassModeEnabled: false });
    expect(h.refreshWorkspaceVibrancy).not.toHaveBeenCalled();
    const next = set({ glassModeEnabled: true });
    expect(h.refreshWorkspaceVibrancy).toHaveBeenCalledOnce();
    expect(h.safeSend).toHaveBeenLastCalledWith(IPC.config.onChanged, next);
  });
  it('re-colours the Windows caption buttons of every window when the theme changes', () => {
    h.handlers.get(IPC.config.set)!({ theme: 'system' });
    expect(h.refreshTitleBarOverlays).toHaveBeenCalledTimes(1);
  });
  it('leaves the caption buttons alone for other settings', () => {
    h.handlers.get(IPC.config.set)!({ claudeBinary: '/configured/claude' });
    expect(h.refreshTitleBarOverlays).not.toHaveBeenCalled();
  });
  it('does not invalidate LLM reuse for unrelated settings', () => {
    h.handlers.get(IPC.config.set)!({ theme: 'dark' });
    expect(h.invalidateLlmReuse).not.toHaveBeenCalled();
  });
});


it('applies an idle sound toggle immediately after persistence, without replaying on unrelated settings', () => {
  h.handlers.get(IPC.config.set)!({ agentSoundIdle: false });
  expect(h.refreshAgentSounds).toHaveBeenCalledOnce();
  h.handlers.get(IPC.config.set)!({ agentSoundNeedsYou: true });
  expect(h.refreshAgentSounds).toHaveBeenCalledOnce();
  h.setConfig.mockImplementationOnce(() => { throw new Error('disk unavailable'); });
  expect(() => h.handlers.get(IPC.config.set)!({ agentSoundIdle: true })).toThrow('disk unavailable');
  expect(h.refreshAgentSounds).toHaveBeenCalledOnce();
});

describe('cli finished retention', () => {
  it('trims immediately when the policy or the master toggle changes, not for unrelated patches', () => {
    h.handlers.get(IPC.config.set)!({ cliFinishedRetention: { maxCount: 5 } });
    h.handlers.get(IPC.config.set)!({ cliFriendlyModeEnabled: false });
    expect(h.trimAll).toHaveBeenCalledTimes(2);
    h.handlers.get(IPC.config.set)!({ theme: 'dark' });
    expect(h.trimAll).toHaveBeenCalledTimes(2);
  });
  it('previews through main with the untrusted policy', () => {
    expect(h.handlers.get(IPC.config.previewCliFinishedRetention)!({ maxCount: 1 })).toBe(3);
    expect(h.preview).toHaveBeenCalledWith({ maxCount: 1 });
  });
});
