import { UnofferedEngineModelError, unofferedEngineModel, withInstalledEngine, withLiveModelTargets, type EngineModelSources, type LaunchProvider } from '@zana-ai/zcc-host-daemon/harness/launch-provider';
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
