import { afterEach, describe, expect, it, vi } from 'vitest';
import { CursorProvider } from '@zana-ai/zcc-host-daemon/harness/cursor/provider';
import { OpenCodeProvider } from '@zana-ai/zcc-host-daemon/harness/opencode/provider';
import { providerFor } from '@zana-ai/zcc-host-daemon/harness/registry';
import { UnofferedEngineModelError, withLiveModelTargets } from '@zana-ai/zcc-host-daemon/harness/launch-provider';
import { engineModelSources, liveScopedProviderFor, memoizedLiveScopedProviderFor, resolveSlotModel, threadSlotModels } from './team-model-routing.js';

const config = {} as never;
const modelsOf = (provider: OpenCodeProvider) => provider.adapter.descriptor.targets?.models.map(model => model.id);

describe('liveScopedProviderFor', () => {
  it('resolves through a per-call live view and never mutates the shared provider', async () => {
    const shared = new OpenCodeProvider();
    const baseline = shared.adapter;
    vi.spyOn(shared, 'discoverModelTargets').mockImplementation(async ({ cwd }) => (cwd === '/a' ? ['fixture-provider/gpt-7-luna'] : ['fixture-provider/gpt-8-luna']));
    const [a, b] = await Promise.all([
      liveScopedProviderFor(shared, { cwd: '/a', config }),
      liveScopedProviderFor(shared, { cwd: '/b', config })
    ]);
    expect(modelsOf(a)).toEqual(['fixture-provider/gpt-7-luna']);
    expect(modelsOf(b)).toEqual(['fixture-provider/gpt-8-luna']);
    expect(a.adapter.descriptor.targets?.modelLevelMapping.low).toBeUndefined();
    expect(b.adapter.descriptor.targets?.modelLevelMapping.low).toBeUndefined();
    expect(shared.adapter).toBe(baseline);
  });

  it('returns the shared provider when the probe is unavailable or empty', async () => {
    const shared = new OpenCodeProvider();
    const probe = vi.spyOn(shared, 'discoverModelTargets');
    probe.mockResolvedValueOnce(undefined);
    expect(await liveScopedProviderFor(shared, { cwd: '/a', config })).toBe(shared);
    probe.mockResolvedValueOnce([]);
    expect(await liveScopedProviderFor(shared, { cwd: '/a', config })).toBe(shared);
  });

  it('skips discovery for providers without a live probe', async () => {
    const plain = providerFor('claude');
    expect(plain.discoverModelTargets).toBeUndefined();
    expect(await liveScopedProviderFor(plain, { cwd: '/a', config })).toBe(plain);
  });

  it('propagates a probe failure to the caller', async () => {
    const shared = new OpenCodeProvider();
    vi.spyOn(shared, 'discoverModelTargets').mockRejectedValue(new Error('probe down'));
    await expect(liveScopedProviderFor(shared, { cwd: '/a', config })).rejects.toThrow('probe down');
  });
});

describe('memoizedLiveScopedProviderFor', () => {
  it('lists each harness once per cwd, and does not cache a failed listing', async () => {
    const shared = new OpenCodeProvider();
    const live = vi.fn(async <P,>(provider: P) => provider);
    const view = memoizedLiveScopedProviderFor(live as never);
    await Promise.all([view(shared, { cwd: '/a', config }), view(shared, { cwd: '/a', config }), view(shared, { cwd: '/b', config })]);
    expect(live).toHaveBeenCalledTimes(2);

    const flaky = vi.fn().mockRejectedValueOnce(new Error('listing failed')).mockResolvedValueOnce(shared);
    const retrying = memoizedLiveScopedProviderFor(flaky as never);
    await expect(retrying(shared, { cwd: '/a', config })).rejects.toThrow('listing failed');
    await expect(retrying(shared, { cwd: '/a', config })).resolves.toBe(shared);
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  it('defaults to the unshared live view', async () => {
    const plain = providerFor('claude');
    expect(await memoizedLiveScopedProviderFor()(plain, { cwd: '/a', config })).toBe(plain);
  });
});

describe('resolveSlotModel', () => {
  const tierConfig = { harnessRouting: { schemaVersion: 1 as const, byAdapter: { opencode: { modelTierRules: { medium: ['terra'] } } } } } as never;
  const input = { config: tierConfig, profile: 'opencode' as const, extraArgs: [], scope: 'local' as const, persona: { id: 'p', name: 'P', modelLevel: 'medium' as const } };

  it('resolves on the given provider without a live listing when the tier maps there', async () => {
    const provider = withLiveModelTargets(providerFor('opencode'), ['gw/alpha-10-terra']);
    const live = vi.fn();
    const routed = await resolveSlotModel(provider, input, { cwd: '/a', config: tierConfig }, live as never);
    expect(routed.model.targetId).toBe('gw/alpha-10-terra');
    expect(routed.provider).toBe(provider);
    expect(live).not.toHaveBeenCalled();
  });

  it('retries an unmapped tier once on the live view', async () => {
    const shared = providerFor('opencode');
    const view = withLiveModelTargets(shared, ['gw/alpha-9-terra', 'gw/alpha-10-terra']);
    const live = vi.fn(async () => view);
    const routed = await resolveSlotModel(shared, input, { cwd: '/a', config: tierConfig }, live as never);
    expect(routed.model.targetId).toBe('gw/alpha-10-terra');
    expect(routed.provider).toBe(view);
    expect(live).toHaveBeenCalledTimes(1);
  });

  it('rethrows a resolution error that is not about an unmapped tier', async () => {
    const shared = providerFor('opencode');
    const live = vi.fn();
    const bad = { ...input, perTabRouting: { schemaVersion: 1 as const, byAdapter: { opencode: { modelTargetId: '-bad' } } } };
    await expect(resolveSlotModel(shared, bad as never, { cwd: '/a', config: tierConfig }, live as never)).rejects.toThrow();
    expect(live).not.toHaveBeenCalled();
  });
});

describe('resolveSlotModel on a Cursor binary that is Grok Build', () => {
  const level = (modelLevel: 'low' | 'medium' | 'high') => ({
    config: {} as never, profile: 'cursor' as const, extraArgs: [], scope: 'local' as const, persona: { id: 'p', name: 'P', modelLevel }
  });
  const grokVersion = { installedVersion: vi.fn(async () => 'grok-engine:2.0.21'), liveModelIds: vi.fn(async () => ['grok-build-high', 'grok-build-medium']) };
  const withVersion = (installedVersion: (id: string) => Promise<string | undefined>) => ({ installedVersion, liveModelIds: async () => ['grok-build-high'] });

  it.each(['low', 'medium', 'high'] as const)('runs level %s on the engine default, never a static Cursor id', async (tier) => {
    const routed = await resolveSlotModel(new CursorProvider(), level(tier), { cwd: '/a', config }, undefined, grokVersion);
    expect(routed.model.targetId).toBeUndefined();
    expect(routed.model.contribution).toEqual({});
    expect(routed.model.tierFallback).toBe(tier);
  });

  it('does not replace an engine-scoped Thread tier with a generic Cursor inventory', async () => {
    const fetchCatalog = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ models: [{ id: 'composer-9' }] }));
    try {
      const provider = new CursorProvider();
      provider.setDiscoveredModels([{ id: 'grok-build-high', label: 'Grok Build High', scope: ['local'] }]);
      const config = { harnessRouting: { byAdapter: { cursor: { modelTierRules: { high: ['composer-9'] } } } } } as never;
      const choice = await threadSlotModels('project')(provider, { ...level('high'), config }, 's', grokVersion);
      expect(choice.model.targetId).toBe('grok-build-high');
      expect(fetchCatalog).not.toHaveBeenCalled();
    } finally { fetchCatalog.mockRestore(); }
  });

  it('checks a pinned Modern tier against the current engine before reusing it', async () => {
    const resolve = threadSlotModels('pr', [{ slotId: 's', personaId: 'p', provider: 'acp-cursor', level: 'medium', model: 'cursor-only' }]);
    await expect(resolve(new CursorProvider(), level('medium'), 's', grokVersion)).rejects.toThrow(/does not offer model cursor-only/);
  });

  it('pins a level to a live-listed Grok model whose id carries the tier', async () => {
    const shared = new CursorProvider();
    shared.setDiscoveredModels([{ id: 'grok-build-high', label: 'Grok Build High', scope: ['local'] }]);
    const routed = await resolveSlotModel(shared, level('high'), { cwd: '/a', config }, undefined, grokVersion);
    expect(routed.model.targetId).toBe('grok-build-high');
  });

  it('keeps legacy Cursor byte-identical and the shared provider unmutated', async () => {
    const shared = new CursorProvider();
    const legacy = await resolveSlotModel(shared, level('medium'), { cwd: '/a', config }, undefined, withVersion(async () => '2026.11.22'));
    expect(legacy.model.targetId).toBe('gpt-5.6-terra-medium');
    expect(legacy.model.contribution).toEqual({ args: ['--model', 'gpt-5.6-terra-medium'] });
    expect(legacy.provider).toBe(shared);
    await resolveSlotModel(shared, level('medium'), { cwd: '/a', config }, undefined, grokVersion);
    expect(shared.adapter.descriptor.targets!.models.map(({ id }) => id)).toContain('gpt-5.6-terra-medium');
  });

  it('keeps the shared catalog when the version read fails or is not supplied', async () => {
    const failing = vi.fn(async () => { throw new Error('host offline'); });
    const failed = await resolveSlotModel(new CursorProvider(), level('medium'), { cwd: '/a', config }, undefined, withVersion(failing));
    expect(failed.model.targetId).toBe('gpt-5.6-terra-medium');
    const none = await resolveSlotModel(new CursorProvider(), level('medium'), { cwd: '/a', config });
    expect(none.model.targetId).toBe('gpt-5.6-terra-medium');
    const unknown = await resolveSlotModel(new CursorProvider(), level('medium'), { cwd: '/a', config }, undefined, withVersion(async () => undefined));
    expect(unknown.model.targetId).toBe('gpt-5.6-terra-medium');
  });

  const explicit = (modelTargetId: string, profile: 'cursor' = 'cursor') => ({ config: {} as never, profile, extraArgs: [], scope: 'local' as const,
    perTabRouting: { schemaVersion: 1 as const, byAdapter: { cursor: { modelTargetId } } } }) as never;

  it.each(['claude-opus-5-high', 'gpt-5.6-terra-medium', 'cursor-grok-4.6-high'])('refuses explicit static id %s on Grok, naming the engine and what is offered', async (id) => {
    await expect(resolveSlotModel(new CursorProvider(), explicit(id), { cwd: '/a', config }, undefined, grokVersion))
      .rejects.toThrow(`Grok Build 2.0.21 does not offer model ${id}; available: auto, default, grok-build-high, grok-build-medium. Pick one of those`);
  });

  it('throws an error that declares the refusal as its user-safe admission text', async () => {
    const error = await resolveSlotModel(new CursorProvider(), explicit('claude-opus-5-high'), { cwd: '/a', config }, undefined, grokVersion).catch((e) => e);
    expect(error).toBeInstanceOf(UnofferedEngineModelError);
    expect(error.safeMessage).toBe(error.message);
    expect(error.safeMessage).toContain('Grok Build 2.0.21 does not offer model claude-opus-5-high');
  });

  it('accepts the sentinels and a live-listed explicit id on Grok', async () => {
    for (const id of ['auto', 'default', 'grok-build-medium']) {
      await expect(resolveSlotModel(new CursorProvider(), explicit(id), { cwd: '/a', config }, undefined, grokVersion)).resolves.toBeDefined();
    }
  });

  it('keeps today\'s behaviour when the engine is unknown or its listing is unavailable', async () => {
    const id = 'claude-opus-5-high';
    for (const sources of [
      withVersion(async () => '2026.11.22'),
      withVersion(async () => { throw new Error('host offline'); }),
      { installedVersion: async () => 'grok-engine:2.0.21', liveModelIds: async () => undefined },
      { installedVersion: async () => 'grok-engine:2.0.21', liveModelIds: async () => [] },
      { installedVersion: async () => 'grok-engine:2.0.21', liveModelIds: async () => { throw new Error('list failed'); } },
      { installedVersion: async () => 'grok-engine:2.0.21' }
    ]) {
      await expect(resolveSlotModel(new CursorProvider(), explicit(id), { cwd: '/a', config }, undefined, sources))
        .resolves.toMatchObject({ model: { targetId: id } });
    }
    await expect(resolveSlotModel(new CursorProvider(), explicit(id), { cwd: '/a', config })).resolves.toMatchObject({ model: { targetId: id } });
  });

  it('engineModelSources reads the provider listing for the scope, or nothing for a provider without one', async () => {
    const provider = new CursorProvider();
    const listed = vi.spyOn(provider, 'discoverEngineModelTargets').mockResolvedValue(['grok-build-high']);
    const sources = engineModelSources(provider, grokVersion.installedVersion, { cwd: '/a', config });
    await expect(sources!.liveModelIds!('cursor')).resolves.toEqual(['grok-build-high']);
    expect(listed).toHaveBeenCalledWith({ cwd: '/a', config });
    await expect(engineModelSources(providerFor('claude'), undefined, { cwd: '/a', config })!.liveModelIds!('claude')).resolves.toBeUndefined();
  });

  it('applies engine checks to local projects only: a remote project gets no sources and keeps the shared catalog', async () => {
    const provider = new CursorProvider();
    const listed = vi.spyOn(provider, 'discoverEngineModelTargets').mockResolvedValue(['grok-build-high']);
    const local = engineModelSources(provider, grokVersion.installedVersion, { cwd: '/a', config }, { remote: undefined });
    expect(local).toBeDefined();
    const remote = engineModelSources(provider, grokVersion.installedVersion, { cwd: '/a', config }, { remote: { host: 'devbox' } });
    expect(remote).toBeUndefined();
    expect(listed).not.toHaveBeenCalled();
    // With no sources the explicit static Cursor id and a level resolve exactly as before (no refusal, shared catalog).
    await expect(resolveSlotModel(new CursorProvider(), explicit('claude-opus-5-high'), { cwd: '/a', config }, undefined, remote))
      .resolves.toMatchObject({ model: { targetId: 'claude-opus-5-high' } });
    await expect(resolveSlotModel(new CursorProvider(), explicit('claude-opus-5-high'), { cwd: '/a', config }, undefined, local))
      .rejects.toBeInstanceOf(UnofferedEngineModelError);
  });

  it('does not read the version for a harness without engine support', async () => {
    const read = vi.fn(async () => 'grok-engine:2.0.21');
    const plain = providerFor('claude');
    await resolveSlotModel(plain, { config: {} as never, profile: 'claude' as const, extraArgs: [], scope: 'local' as const }, { cwd: '/a', config }, undefined, withVersion(read));
    expect(read).not.toHaveBeenCalled();
  });
});

describe('Thread Squad model selection', () => {
  afterEach(() => vi.unstubAllGlobals());
  const input = (modelLevel: 'low' | 'medium' | 'high') => ({
    config: {} as never, profile: 'codex' as const, extraArgs: [],
    persona: { id: 'worker', name: 'Worker', modelLevel }
  });
  const provider = providerFor('codex');

  it('uses the available Thread tiers, sharing one Project catalog across workers', async () => {
    const read = vi.fn(async () => Response.json({ models: [
      { id: 'model-10-terra' }, { id: 'model-2-terra' }, { id: 'model-luna' }, { id: 'model-sol' }, { id: 3 }
    ] }));
    vi.stubGlobal('fetch', read);
    const resolve = threadSlotModels('local-project');
    const choices = await Promise.all((['low', 'medium', 'high'] as const).map(level => resolve(provider, input(level))));
    expect(choices.map(choice => choice.model.targetId)).toEqual(['model-luna', 'model-10-terra', 'model-sol']);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(expect.objectContaining({
      pathname: '/api/v1/system/execution-options', search: '?projectId=local-project&providerId=codex'
    }), expect.objectContaining({ redirect: 'error' }));
  });

  it('keeps an exact host snapshot, ignores a different slot and respects user tier rules', async () => {
    const read = vi.fn(async () => Response.json({ models: [{ id: 'other' }, { id: 'model-terra' }] }));
    vi.stubGlobal('fetch', read);
    const resolve = threadSlotModels('pr', [{ slotId: 's', personaId: 'worker', provider: 'codex', level: 'medium', model: 'first' }]);
    expect((await resolve(provider, input('medium'), 's')).model.targetId).toBe('first');
    expect(read).not.toHaveBeenCalled();
    const config = { harnessRouting: { byAdapter: { codex: { modelTierRules: { medium: ['other'] } } } } } as never;
    expect((await resolve(provider, { ...input('medium'), config }, 'different')).model.targetId).toBe('other');
    expect((await resolve(provider, input('low'), 's')).model.targetId).toBeUndefined();
  });

  it('does not query Thread tiers for explicit models or fixed tier mappings', async () => {
    const read = vi.fn();
    vi.stubGlobal('fetch', read);
    const resolve = threadSlotModels('pr');
    const explicit = { ...input('medium'), persona: { id: 'worker', name: 'Worker', baseProfile: 'codex' as const, harnessRouting: {
      schemaVersion: 1 as const, byAdapter: { codex: { modelTargetId: 'gpt-5.5' } }
    } } };
    expect((await resolve(provider, explicit)).model.targetId).toBe('gpt-5.5');
    expect((await resolve(providerFor('claude'), { ...input('medium'), profile: 'claude' })).model.targetId).toBe('sonnet');
    expect(read).not.toHaveBeenCalled();
  });

  it.each(['offline', 'refused', 'unavailable'] as const)('leaves final validation to preflight when discovery is %s', async mode => {
    vi.stubGlobal('fetch', async () => {
      if (mode === 'offline') throw new Error('offline');
      if (mode === 'refused') return new Response(null, { status: 503 });
      return Response.json({ modelLoadError: {}, models: [{ id: 'model-terra' }] });
    });
    const { model } = await threadSlotModels('pr')(provider, input('medium'));
    expect(model.targetId).toBe('gpt-4o');
  });
});
