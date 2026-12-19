import { UnofferedEngineModelError, unofferedEngineModel, withInstalledEngine, withLiveModelTargets, type EngineModelSources, type LaunchProvider } from '@zana-ai/zcc-host-daemon/harness/launch-provider';
import { harnessFamilyOf, threadProviderIdForHarnessFamily } from '@zana-ai/zcc-domain/launch-provider';
import type { ResolvedModelSnapshotV1 } from '@zana-ai/zcc-server/services/execution/store';
import { productServerUrl } from './window/renderer-url.js';
import { resolveModelTarget, UnsupportedModelLevelError } from '@zana-ai/zcc-host-daemon/harness/target-resolution';

/**
 * Per-slot launch-scoped view of a shared provider for Team route snapshots.
 * Slots resolve concurrently, so each slot probes its own live inventory and
 * resolves through its own view; nothing is written onto the shared singleton.
 * Providers without a probe (or with an empty/unavailable one) return unchanged.
 */
export async function liveScopedProviderFor<P extends LaunchProvider>(
  sharedProvider: P,
  discoveryInput: { cwd: string; config: Parameters<NonNullable<LaunchProvider['discoverModelTargets']>>[0]['config'] }
): Promise<P> {
  const liveModels = sharedProvider.discoverModelTargets
    ? await sharedProvider.discoverModelTargets(discoveryInput)
    : undefined;
  return withLiveModelTargets(sharedProvider, liveModels);
}

type DiscoveryScope = Parameters<typeof liveScopedProviderFor>[1];
type LiveView = <P extends LaunchProvider>(provider: P, scope: DiscoveryScope) => Promise<P>;

/**
 * A live-view lookup that lists each harness's inventory at most once per cwd. Use one
 * per resolution pass (for example, one Team admission) so slots on the same harness
 * share a listing instead of each spawning their own.
 */
export function memoizedLiveScopedProviderFor(live: LiveView = liveScopedProviderFor): LiveView {
  const views = new Map<string, Promise<LaunchProvider>>();
  return <P extends LaunchProvider>(provider: P, scope: DiscoveryScope): Promise<P> => {
    const key = `${provider.adapter.descriptor.id}\0${scope.cwd}`;
    let view = views.get(key);
    if (!view) {
      view = live(provider, scope);
      views.set(key, view);
      // A failed listing is not cached, so a later slot can retry.
      view.catch(() => views.delete(key));
    }
    return view as Promise<P>;
  };
}

/** The engine reads a slot's resolution uses: the (memoized) installed version, and the engine's own model listing from this host. */
export function engineModelSources(
  provider: LaunchProvider,
  installedVersion: EngineModelSources['installedVersion'],
  scope: DiscoveryScope,
  project?: { remote?: unknown }
): EngineModelSources | undefined {
  // The engine reads (this host's installed binary and its model listing) describe a LOCAL launch only. A remote
  // project launches on another machine's binary, so it keeps the shared catalog and is never refused here.
  if (project?.remote) return undefined;
  return { installedVersion, liveModelIds: async () => provider.discoverEngineModelTargets?.({ cwd: scope.cwd, config: scope.config }) };
}

/**
 * Resolve a slot's model. A tier with no built-in mapping on the given provider can still
 * resolve through the user's tier rules over the live model inventory, so retry once on a
 * launch-scoped view before falling back to the harness default. `engine` (the engine-tagged installed version and
 * the engine's own model listing, as the launch preflight reads them) scopes the catalog to the installed engine
 * first, and refuses an explicit model id that engine does not offer.
 */
export async function resolveSlotModel<P extends LaunchProvider>(
  provider: P,
  input: Parameters<typeof resolveModelTarget>[1],
  scope: DiscoveryScope,
  live: LiveView = liveScopedProviderFor,
  engine?: EngineModelSources
): Promise<{ model: ReturnType<typeof resolveModelTarget>; provider: P }> {
  // cursor-agent can be Grok Build: a level must resolve through the installed engine's catalog, not Cursor's static ids.
  provider = await withInstalledEngine(provider, engine?.installedVersion);
  const accepted = async (model: ReturnType<typeof resolveModelTarget>, routed: P) => {
    const refusal = model.level ? undefined : await unofferedEngineModel(routed, model.targetId, engine);
    if (refusal) throw new UnofferedEngineModelError(refusal);
    return { model, provider: routed };
  };
  try {
    return await accepted(resolveModelTarget(provider, { ...input, strictTier: true }), provider);
  } catch (error) {
    if (!(error instanceof UnsupportedModelLevelError)) throw error;
    const view = await live(provider, scope);
    return accepted(resolveModelTarget(view, input), view);
  }
}

async function threadModelIds(projectId: string, providerId: string): Promise<string[]> {
  const url = new URL('api/v1/system/execution-options', productServerUrl());
  url.searchParams.set('projectId', projectId);
  url.searchParams.set('providerId', providerId);
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8_000) });
  if (!response.ok) return [];
  const body = await response.json() as { models?: Array<{ id?: unknown }>; modelLoadError?: unknown };
  if (body.modelLoadError || !Array.isArray(body.models)) return [];
  return body.models.slice(0, 4096).flatMap(row =>
    typeof row?.id === 'string' && row.id.length > 0 && row.id.length <= 256 ? [row.id] : []);
}

/** One catalog read per provider per pass. Reuse the host's tier choice for
 * admission and spawn, with runtime preflight still checking availability. */
export function threadSlotModels(projectId: string, snapshots: readonly ResolvedModelSnapshotV1[] = []) {
  const catalogs = new Map<string, Promise<string[]>>();
  return async (provider: LaunchProvider, input: Parameters<typeof resolveModelTarget>[1], slotId?: string, engine?: EngineModelSources) => {
    const shared = provider;
    provider = await withInstalledEngine(provider, engine?.installedVersion);
    const model = resolveModelTarget(provider, input);
    const refusal = !model.level && engine ? await unofferedEngineModel(provider, model.targetId, engine) : undefined;
    if (refusal) throw new UnofferedEngineModelError(refusal);
    const family = harnessFamilyOf(input.profile);
    const providerId = family && threadProviderIdForHarnessFamily(family);
    if (!model.level || !family || !providerId) return { model, provider };
    const pinned = snapshots.find(row => row.provider === providerId && row.personaId === input.persona?.id
      && row.level === model.level && (!slotId || row.slotId === slotId));
    if (pinned) {
      // A saved tier is a concrete id. The installed engine may have changed since admission.
      const unavailable = await unofferedEngineModel(provider, pinned.model, engine);
      if (unavailable) throw new UnofferedEngineModelError(unavailable);
      return { model: { level: model.level, targetId: pinned.model }, provider };
    }
    // A tagged engine has its own catalog. A generic Thread inventory can
    // include ids from a different binary. Portable levels use the scoped view.
    if (provider !== shared) return { model, provider };
    const rules = input.config.harnessRouting?.byAdapter?.[family]?.modelTierRules?.[model.level];
    if (!rules?.length && !provider.adapter.descriptor.targets?.defaultModelTierRules?.[model.level]?.length) {
      return { model, provider };
    }
    let catalog = catalogs.get(providerId);
    if (!catalog) {
      // The runtime still checks the selected model if discovery is offline.
      catalog = threadModelIds(projectId, providerId).catch(() => []).then(ids => {
        if (!ids.length) console.warn(`[Squad] Thread catalog unavailable for ${providerId}. Using the configured adapter tier before preflight.`);
        return ids;
      });
      catalogs.set(providerId, catalog);
    }
    const ids = await catalog;
    return { model: ids.length ? resolveModelTarget(provider, { ...input, tierModelIds: ids }) : model, provider };
  };
}
