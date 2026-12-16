import type { AppConfig, HarnessModelRoutingV1, LaunchProfileId, Persona, ProjectSettings } from '@zana-ai/zcc-domain/product';
import type { HarnessPersonaFacet, HarnessRoleTarget } from '@zana-ai/zcc-domain/harness-adapter';
import { harnessFamilyOf } from '@zana-ai/zcc-domain/launch-provider';
import { executionEvidenceFor, executionTargetFor } from '@zana-ai/zcc-host-daemon/harness/evidence-registry';
import type { ExecutionConsentService } from '@zana-ai/zcc-host-daemon/harness/execution-consent';
import type { ExecutionConsentScope, createExecutionConsentStore } from '@zana-ai/zcc-host-daemon/harness/execution-consent-store';
import type { LaunchProvider } from '@zana-ai/zcc-host-daemon/harness/launch-provider';
import { unofferedEngineModel, withHarnessEngine, withLiveModelTargets } from '@zana-ai/zcc-host-daemon/harness/launch-provider';
import { splitEngineVersion } from '@zana-ai/zcc-host-daemon/harness/version-floor';
import { providerFor, registrationFor } from '@zana-ai/zcc-host-daemon/harness/registry';
import { harnessEnabledFromProbe } from '@zana-ai/zcc-host-daemon/harness/harness-verify';
import {
  acceptsUnlistedModelTarget,
  allowsLiveListedModelTarget,
  resolveExecutionState,
  resolveModelTarget,
  resolveRoleTarget,
  type AuthorizedModelTarget
} from '@zana-ai/zcc-host-daemon/harness/target-resolution';
import { evaluateFacetEvidence, evaluateTargetEvidence } from '@zana-ai/zcc-host-daemon/harness/routing-evidence';
import type { ExecutionAuthorizationInput, ExecutionPreflightDecision } from './preflight.js';
import { preflightExecutionAuthorization } from './preflight.js';

type ExecutionConsentStore = ReturnType<typeof createExecutionConsentStore>;

export interface TerminalExecutionDiscovery {
  /** With `roleId`, resolve only that role (launch path); without, the full catalog. */
  roles(roleId?: string): Promise<readonly HarnessRoleTarget[]>;
  models(): Promise<readonly string[] | undefined>;
}

export interface TerminalExecutionPreflightInput {
  config: AppConfig;
  profile: LaunchProfileId;
  persona?: Persona;
  projectSettings?: ProjectSettings;
  harnessRouting?: HarnessModelRoutingV1;
  extraArgs?: string[];
  projectId: string;
  projectPath?: string;
  scope: 'local' | 'remote';
  mode: ExecutionAuthorizationInput['mode'];
  idempotencyKey: string;
  /**
   * Existing Team definitions predate structured persona-facet routing. Keep
   * their established CLI persona args while still enforcing any explicit
   * role/model/execution selection through the normal evidence gate.
   */
  legacyPersonaFacetCompatibility?: boolean;
}

export async function preflightTerminalExecution(
  input: TerminalExecutionPreflightInput,
  deps: {
    consentStore: Pick<ExecutionConsentStore, 'reserve'>;
    consentService?: Pick<ExecutionConsentService, 'request'>;
    installedVersion: (adapterId: string) => Promise<string | undefined>;
    provider?: LaunchProvider;
    /** If supplied, no provider discovery may run in the coordinator process. */
    discovery?: TerminalExecutionDiscovery;
  }
): Promise<ExecutionPreflightDecision> {
  const effectiveProfile = input.persona?.baseProfile ?? input.profile;
  const sharedProvider = deps.provider ?? providerFor(effectiveProfile);
  const adapterId = harnessFamilyOf(effectiveProfile) || sharedProvider.adapter.descriptor.id;
  // Providers are process-wide singletons. A live inventory belongs to THIS
  // launch only: it is probed at most once and resolved through a launch-scoped
  // view — never written onto the shared provider or into any keyed store, where
  // an interleaved launch (another project, a sibling slot sharing this cwd, or
  // one whose probe failed) would pick it up. The concrete model id a portable
  // level resolves to travels in the decision (`modelPin`), is bound into the
  // authorized launch digest, and is used verbatim by the spawn.
  const liveModels = liveModelProbe(sharedProvider, input, deps.discovery);
  const roleProbe = roleTargetProbe(sharedProvider, input, deps.discovery);
  const versionProbe = memoProbe(() => deps.installedVersion(adapterId));
  let provider: LaunchProvider = sharedProvider;
  let resolved: ReturnType<typeof resolveExecutionState>;
  let preflight: ReturnType<typeof resolveStructuredRouting>;
  try {
    resolved = resolveExecutionState(provider, executionResolutionInput(input, effectiveProfile));
    preflight = resolveStructuredRouting(provider, input);
    // Launch budget: the version, role and model probes are independent and each can
    // cost seconds on a slow CLI shim, yet the whole launch rides one 10s control
    // request. Start every probe the first resolution says is needed NOW so the worst
    // case is max(probe), not sum(probe): model probe <= 6s, role discovery <= 7s
    // (OPENCODE_DISCOVERY_BUDGET_MS), version one CLI call; all concurrent, ~7s worst
    // case. The host serves them in parallel because the server queue is keyed per
    // host AND query.
    // A portable level becomes a structured model selection once resolved, so it
    // needs the version too even though the first resolution is not yet `requested`.
    const levelProbe = !!preflight.model.level && liveModels.available;
    // A portable level must resolve to a model the installed ENGINE can run (cursor-agent can be Grok Build, which
    // lacks Cursor's static ids), so the level is re-resolved through the engine's own catalog.
    // Remote launches run on another machine's binary: they keep the shared catalog and are never engine-refused
    // (desktop parity, `engineModelSources`).
    const engineLevel = input.scope !== 'remote' && !!preflight.model.level && !!sharedProvider.engineAdapter;
    // An explicit model id must be one the installed engine offers, so it needs the version (and listing) too.
    const engineExplicit = input.scope !== 'remote' && !preflight.model.level && !!preflight.model.targetId
      && preflight.model.structuredSelected && !!sharedProvider.engineAdapter;
    if (engineLevel || engineExplicit) versionProbe.start();
    if (preflight.requested || levelProbe) {
      versionProbe.start();
      if (preflight.role.targetId && roleProbe.available) void roleProbe.read(preflight.role.targetId).catch(() => {});
    }
    // A portable level must follow the currently installed gateway catalog. Probe
    // after the initial resolution tells us a level was selected, then resolve
    // again against this launch's live view before authorization or spawn.
    if (levelProbe) {
      provider = withLiveModelTargets(sharedProvider, await liveModels.read());
      resolved = resolveExecutionState(provider, executionResolutionInput(input, effectiveProfile));
      preflight = resolveStructuredRouting(provider, input);
    }
    // Any engine-tagged version scopes the launch's catalog and evidence to that engine, for an explicit id as well as
    // a level: the shared (Cursor) catalog and evidence know nothing of what Grok Build lists, so an explicit
    // `grok-4.6` would otherwise read "no reviewed evidence for Grok Build" once the shared inventory is filled.
    if (engineLevel || engineExplicit) {
      const { engine } = splitEngineVersion(await versionProbe.read().catch(() => undefined));
      if (engine) {
        provider = withHarnessEngine(provider, engine);
        resolved = resolveExecutionState(provider, executionResolutionInput(input, effectiveProfile));
        preflight = resolveStructuredRouting(provider, input);
      }
    }
    if (engineExplicit) {
      const unoffered = await unofferedEngineModel(sharedProvider, preflight.model.targetId, {
        installedVersion: () => versionProbe.read(),
        liveModelIds: async () => deps.discovery
          ? deps.discovery.models()
          : input.projectPath
            ? sharedProvider.discoverEngineModelTargets?.({ cwd: input.projectPath, config: input.config })
            : undefined
      });
      if (unoffered) return { decision: 'blocked', reason: unoffered };
    }
  } catch (error) {
    return {
      decision: 'blocked',
      reason: error instanceof Error ? error.message : String(error)
    };
  }
    const combinationError = provider.validateRoutingCombination?.({
      roleTargetId: preflight.role.targetId,
      executionOrigin: preflight.execution.origin,
      executionTargetId: preflight.execution.targetId
    });
  if (combinationError) return { decision: 'blocked', reason: combinationError };
  const modelPin = authorizedModelPin(effectiveProfile, preflight.model);
  const pinned = (decision: ExecutionPreflightDecision): ExecutionPreflightDecision =>
    decision.decision === 'allowed' && modelPin ? { ...decision, modelPin } : decision;
  let installedVersion: string | undefined;
  if (preflight.requested) {
    installedVersion = await versionProbe.read();
    const unavailable = await preflightStructuredRouting(provider, input, installedVersion, preflight, roleProbe, liveModels, !!deps.discovery);
    if (unavailable) return { decision: 'blocked', reason: unavailable };
  }
  if (resolved.origin === 'inherited-native-default' || (resolved.origin === 'explicit-native' && !resolved.targetId)) {
    // An unrestricted profile (e.g. claude-yolo) with no per-tab override resolves
    // to 'explicit-native' but carries no target to validate — treat it the same
    // as the native-default fallback rather than falling through to the
    // target-required authorization path below.
    return pinned({ decision: 'allowed', scope: input.scope });
  }
  if (resolved.origin === 'legacy-compatibility') {
    const selection = resolved.targetId && resolved.nativePolicy
      ? {
          targetId: resolved.targetId,
          contribution: resolved.contribution,
          nativePolicy: resolved.nativePolicy
        }
      : undefined;
    const reason = selection
      ? provider.adapter.legacyRouting?.auditExecution?.(selection) ?? 'unaudited legacy compatibility target'
      : 'unaudited legacy compatibility target';
    return reason ? { decision: 'blocked', reason } : pinned({ decision: 'allowed', scope: input.scope });
  }
  const target = resolved.targetId ? executionTargetFor(provider, resolved.targetId) : undefined;
  const consentScopes: readonly ExecutionConsentScope[] = input.mode === 'interactive'
    ? ['one-launch', 'project']
    : ['project'];
  return pinned(await preflightExecutionAuthorization({
    adapterId,
    provenance: resolved.origin,
    target,
    evidence: target ? executionEvidenceFor(target.id) : undefined,
    installedVersion: installedVersion ?? await versionProbe.read(),
    scope: input.scope,
    profilePosture: provider.adapter.descriptor.profiles.find(({ id }) => id === effectiveProfile)?.posture ?? 'other',
    projectId: input.projectId,
    mode: input.mode,
    consentScopes,
    idempotencyKey: input.idempotencyKey
  }, {
    reserve: deps.consentStore.reserve,
    request: deps.consentService?.request.bind(deps.consentService)
  }));
}

/**
 * The launch's level → concrete model id, when a portable level selected the
 * model. Explicit ids need no pin: the spawn already uses them verbatim.
 */
function authorizedModelPin(
  profile: LaunchProfileId,
  model: { level?: AuthorizedModelTarget['level']; targetId?: string }
): AuthorizedModelTarget | undefined {
  const adapterId = harnessFamilyOf(profile);
  return adapterId && model.level && model.targetId
    ? { adapterId, level: model.level, targetId: model.targetId }
    : undefined;
}

async function preflightStructuredRouting(
  provider: LaunchProvider,
  input: TerminalExecutionPreflightInput,
  installedVersion: string | undefined,
  resolved: ReturnType<typeof resolveStructuredRouting>,
  roleProbe: RoleTargetProbe,
  liveModels: LiveModelProbe,
  hostDiscovery: boolean
): Promise<string | undefined> {
  if (!installedVersion) return 'selected harness is unavailable or has no verifiable version';
  const registration = registrationFor(provider.adapter.descriptor.defaultProfileId ?? input.profile);
  const verification = registration?.verification;
  const configEnabled = verification?.enabledConfigKey !== undefined
    ? input.config[verification.enabledConfigKey as keyof AppConfig] as boolean | undefined
    : undefined;
  const enabled = harnessEnabledFromProbe({
    alwaysEnabled: verification?.alwaysEnabled,
    configEnabled,
    installed: true
  });
  // A remote daemon supplies a version only for its own enabled harnesses.
  // The coordinator's local toggle does not describe that remote installation.
  if (!enabled && !(input.scope === 'remote' && hostDiscovery)) return 'selected harness is disabled';
  for (const facet of resolved.facets) {
    const evaluated = evaluateFacetEvidence(provider, facet, input.scope, installedVersion);
    if (evaluated.classification === 'unavailable') return `${facet}: ${evaluated.reason}`;
  }
  const { role, model } = resolved;
  if (role.targetId) {
    const authoritativeDynamicRoles = !!(provider.acceptsDynamicRoleTargets && provider.discoverRoleTargets && input.projectPath);
    const dynamicRoles = roleProbe.available ? await roleProbe.read(role.targetId) : [];
    const roleTargets = authoritativeDynamicRoles
      ? dynamicRoles
      : [...(provider.adapter.descriptor.targets?.roles ?? []), ...dynamicRoles];
    const target = roleTargets
      .find(({ id }) => id === role.targetId);
    if (!target) return 'role target unavailable';
    const dynamic = authoritativeDynamicRoles || (provider.acceptsDynamicRoleTargets
      && !provider.adapter.descriptor.targets?.roles.some(({ id }) => id === target.id));
    const evidenceTarget = dynamic
      ? provider.dynamicRoleEvidenceTarget?.(target, installedVersion)
      : target;
    if (!evidenceTarget) return 'role target: adapter has no evidence for discovered roles';
    const evaluated = evaluateTargetEvidence(provider, evidenceTarget, input.scope, installedVersion);
    if (evaluated.classification === 'unavailable') return `role target: ${evaluated.reason}`;
  }
  if (model.targetId && model.structuredSelected) {
    const snapshotTarget = provider.adapter.descriptor.targets?.models.find(({ id }) => id === model.targetId);
    // The static model catalog is a release-maintained snapshot that DRIFTS when
    // the installed provider renames models: a snapshot id can be GONE
    // (its spawn dies with ProviderModelNotFoundError / exit 64) and a valid NEW id
    // can be ABSENT from the snapshot. So the LIVE gateway inventory is
    // authoritative when the provider can probe it — it decides yes/no for BOTH
    // cases, catching a drifted-away id before the spawn. Only when no probe is
    // possible (no projectPath, or the provider can't list) do we fall back to the
    // snapshot rule (evidence for a snapshot id; live-listed allowance otherwise).
    const live = liveModels.available ? await liveModels.read() : undefined;
    if (live) {
      if (!live.includes(model.targetId)) return 'model target unavailable';
    } else if (snapshotTarget) {
      const evaluated = evaluateTargetEvidence(provider, snapshotTarget, input.scope, installedVersion);
      if (evaluated.classification === 'unavailable') return `model target: ${evaluated.reason}`;
    } else if (
      !allowsLiveListedModelTarget(provider, model.targetId)
      && !acceptsUnlistedModelTarget(provider, model.targetId)
    ) {
      return 'model target unavailable';
    }
  }
  return undefined;
}

function memoProbe<T>(load: () => Promise<T>): { start(): void; read(): Promise<T> } {
  let pending: Promise<T> | undefined;
  const read = () => pending ??= Promise.resolve().then(load);
  return { start() { void read().catch(() => {}); }, read };
}

interface RoleTargetProbe {
  readonly available: boolean;
  /** Only the requested role is resolved (a launch needs nothing else). One probe per role id. */
  read(roleId: string): Promise<readonly HarnessRoleTarget[]>;
}

function roleTargetProbe(
  provider: LaunchProvider,
  input: TerminalExecutionPreflightInput,
  discovery: TerminalExecutionDiscovery | undefined
): RoleTargetProbe {
  const projectPath = input.projectPath;
  const available = !!(provider.discoverRoleTargets && projectPath);
  const pending = new Map<string, Promise<readonly HarnessRoleTarget[]>>();
  return {
    available,
    read(roleId) {
      let next = pending.get(roleId);
      if (!next) {
        next = Promise.resolve().then(() => discovery
          ? discovery.roles(roleId)
          : provider.discoverRoleTargets!({ cwd: projectPath!, config: input.config, roleId }));
        pending.set(roleId, next);
      }
      return next;
    }
  };
}

interface LiveModelProbe {
  /** The provider can probe a live inventory for this launch's cwd. */
  readonly available: boolean;
  /** Call only when `available`. At most one probe per launch; the outcome never outlives it. */
  read(): Promise<readonly string[] | undefined>;
}

function liveModelProbe(
  provider: LaunchProvider,
  input: TerminalExecutionPreflightInput,
  discovery: TerminalExecutionDiscovery | undefined
): LiveModelProbe {
  const projectPath = input.projectPath;
  const available = !!(provider.discoverModelTargets && projectPath);
  let pending: Promise<readonly string[] | undefined> | undefined;
  return {
    available,
    read() {
      pending ??= discovery
        ? discovery.models()
        : provider.discoverModelTargets!({ cwd: projectPath!, config: input.config });
      return pending;
    }
  };
}

function executionResolutionInput(input: TerminalExecutionPreflightInput, profile: LaunchProfileId) {
  return {
    config: input.config,
    persona: input.persona,
    projectSettings: input.projectSettings,
    perTabRouting: input.harnessRouting,
    profile,
    extraArgs: input.extraArgs ?? [],
    scope: input.scope
  };
}

function resolveStructuredRouting(provider: LaunchProvider, input: TerminalExecutionPreflightInput) {
  const effectiveProfile = input.persona?.baseProfile ?? input.profile;
  const resolutionInput = {
    config: input.config,
    persona: input.persona,
    projectSettings: input.projectSettings,
    perTabRouting: input.harnessRouting,
    profile: effectiveProfile,
    extraArgs: input.extraArgs ?? [],
    scope: input.scope
  };
  const facets = input.legacyPersonaFacetCompatibility ? [] : personaFacets(input.persona);
  const role = resolveRoleTarget(provider, resolutionInput);
  const model = resolveModelTarget(provider, resolutionInput);
  const execution = resolveExecutionState(provider, resolutionInput);
  return {
    facets,
    role,
    model,
    execution,
    requested: facets.length > 0 || !!role.targetId || model.structuredSelected
      || (execution.origin === 'explicit-native' && !!execution.targetId) || execution.origin === 'portable-mapped'
  };
}

function personaFacets(persona: Persona | undefined): HarnessPersonaFacet[] {
  if (!persona) return [];
  return [
    persona.appendSystemPrompt ? 'system-instructions' : undefined,
    persona.initialPrompt ? 'opening-prompt' : undefined,
    persona.allowedTools?.length ? 'tool-allowlist' : undefined,
    persona.deniedTools?.length ? 'tool-denylist' : undefined,
    persona.addDirs?.length ? 'context-directories' : undefined
    // `mcpServers` (the persona MCP allowlist) is deliberately NOT a blocking facet (plan D7): on a
    // harness or scope that cannot apply it (Cursor, Grok, Pi, remote Codex/OpenCode) the list is
    // ignored with a launch notice from the host daemon and must never block launch. The shared
    // `mcp-references` facet stays blocking for any other caller. An unset, `[]` or listed value
    // therefore yields the same preflight decision as a persona without the field.
  ].filter((facet): facet is HarnessPersonaFacet => !!facet);
}
