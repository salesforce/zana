import { expect, it } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import register from '../server.js';

it('registers a distinct optional provider without leaking secrets to execution options', async () => {
  const host = createFakePluginHost({ pluginId: 'zana-harness' });
  try {
    register(host.zcc);
    const [entry] = host.harness.providers;
    expect(entry).toMatchObject({
      id: 'zana-harness',
      displayName: 'Zana Harness',
      capabilities: { fork: 'none', supportsManualCompaction: true },
    });
    const choose = (toolMode: string) =>
      entry!.deriveProviderOptions?.({
        settings: { toolMode, OPENAI_API_KEY: 'never-export' },
        threadId: 't',
        projectId: 'p',
        permissionMode: 'accept-edits',
      });
    expect(host.harness.settings.allowProjectText).toMatchObject({ type: 'boolean', default: false });
    expect(host.harness.settings.allowImageInput).toMatchObject({ type: 'boolean', default: false });
    expect(
      entry!.deriveProviderOptions?.({
        settings: { allowImageInput: true },
        threadId: 't',
        projectId: 'p',
        permissionMode: 'full',
      }),
    ).toEqual({ toolMode: 'code-only', allowImageInput: true });
    expect(host.harness.settings.webSearch).toMatchObject({ type: 'boolean', default: false });
    expect(host.harness.settings.anthropicSearchFallback).toMatchObject({ type: 'boolean', default: false });
    for (const [webSearch, anthropicSearch, anthropicSearchFallback, expected] of [
      [true, true, true, true], [false, true, true, false], [true, false, true, false],
      [true, true, false, false], [true, true, 'true', false],
    ] as const) {
      const options = entry!.deriveProviderOptions?.({
        settings: { webSearch, anthropicSearch, anthropicSearchFallback }, threadId: 't', projectId: 'p',
        permissionMode: 'accept-edits',
      });
      expect(options?.anthropicSearchFallback === true).toBe(expected);
    }
    for (const webSearch of [true, 'true', false]) {
      const options = entry!.deriveProviderOptions?.({
        settings: { webSearch, allowProjectText: true },
        threadId: 't',
        projectId: 'p',
        permissionMode: 'full',
      });
      expect(options).toEqual({ toolMode: 'code-only', ...(webSearch === true && { webSearch: true }) });
    }
    expect(choose('unknown')).toEqual({ toolMode: 'code-only' });
    expect(choose('Programs and direct tools')).toEqual({ toolMode: 'both' });
    expect(choose('Direct tools')).toEqual({ toolMode: 'direct' });
  } finally {
    await host.harness.dispose();
  }
});

it('projects enabled preferences and issues only a leased credential for an explicitly chosen pool model', async () => {
  const { harness, zcc } = createFakePluginHost({ pluginId: 'zana-harness' });
  const origin = 'https://pool.example.org';
  const catalog = { version: 1, models: ['gpt-5.4-mini'], generation: 'test', origin };
  const key = 'temporary-test-lease';
  const { vi } = await import('vitest');
  vi.spyOn(zcc.services, 'has').mockResolvedValue(true);
  vi.spyOn(zcc.services, 'use').mockReturnValue({
    catalog: async () => catalog,
    acquire: async ({ session }: { session: string }) => ({
      ...catalog,
      session,
      expires: Date.now() + 90000,
      token: key,
    }),
  } as never);
  try {
    register(zcc);
    harness.setSettings({ poolOrigin: origin });
    const entry = harness.providers[0]!;
    const selected = entry.deriveProviderOptions!({
      settings: { discoverActions: true, anthropicSearch: true, maxProgramSeconds: 120 },
      threadId: 'thread',
      projectId: 'project',
      permissionMode: 'accept-edits',
    });
    expect(selected).toMatchObject({
      discoverActions: true,
      anthropicSearch: true,
      maxProgramSeconds: 120,
    });
    const metadata = await entry.serverEnvironment!({ kind: 'catalog' });
    expect(metadata.ZANA_POOL_MODEL).toContain('gpt-5.4-mini');
    expect(JSON.stringify(metadata)).not.toContain(key);
    const context = {
      kind: 'thread' as const,
      projectId: 'project',
      threadId: 'thread',
      model: 'pool/gpt-5.4-mini',
    };
    const env = await entry.serverEnvironment!(context);
    expect(env).toMatchObject({
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      ZANA_POOL_API_KEY: key,
      ZANA_HARNESS_MODEL: context.model,
    });
    harness.setSettings({ poolOrigin: '' });
    await expect(entry.serverEnvironment!(context)).rejects.toThrow();
    expect(await entry.serverEnvironment!({ ...context, model: 'openai/gpt-5.4-mini' })).toEqual({});
  } finally {
    await harness.dispose();
    vi.restoreAllMocks();
  }
});

it('exports the versioned provider bridge without a general host RPC surface', async () => {
  const { default: entry, experimental_providerBridge: bridge } = await import('./host.js');
  expect(entry).toEqual({ experimental_apiVersion: 1, contract: {}, handlers: {} });
  expect(bridge).toMatchObject({
    experimental_apiVersion: 1, handleLine: expect.any(Function), onClose: expect.any(Function),
    onSigterm: expect.any(Function), onSigint: expect.any(Function),
  });
});
