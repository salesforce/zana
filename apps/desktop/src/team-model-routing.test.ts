import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenCodeProvider } from '@zana-ai/zcc-host-daemon/harness/opencode/provider';
import { providerFor } from '@zana-ai/zcc-host-daemon/harness/registry';
import { withLiveModelTargets } from '@zana-ai/zcc-host-daemon/harness/launch-provider';
import { liveScopedProviderFor, memoizedLiveScopedProviderFor, resolveSlotModel, threadSlotModels } from './team-model-routing.js';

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
