import type { AppConfig, Persona, ProjectSettings, LaunchProfileId, HarnessModelRoutingV1 } from '@zana-ai/zcc-domain/product';
import type { HarnessFamily } from '@zana-ai/zcc-domain/product';
import type { HarnessScope, ModelLevel } from '@zana-ai/zcc-domain/harness-adapter';
import { harnessFamilyOf } from '@zana-ai/zcc-domain/launch-provider';
import { ACP_DEFAULT_MODEL_ID } from '@zana-ai/zcc-domain/thread-runtime';
import { hasNativeOption, type HarnessNativeContribution } from './adapter-contract.js';
import { executionTargetFor } from './evidence-registry.js';
import { resolveTierFromRules } from './tier-rules.js';

/**
 * A harness has no model for a tier. `safeMessage` is fixed text naming only the
 * harness label and tier, so callers may show it to the user without leaking
 * other error detail.
 */
export class UnsupportedModelLevelError extends Error {
  readonly safeMessage: string;
  constructor(label: string, level: string) {
    super(`${label} does not support ${level} model level.`);
    this.name = 'UnsupportedModelLevelError';
    this.safeMessage = `${label} has no model for the ${level} tier, so this Squad cannot run on it. Switch the Project to a harness that maps model tiers (such as Claude), or use a Squad whose personas set no model tier.`;
  }
}

export interface TargetResolutionInput {
  config: AppConfig;
  persona?: Persona;
  projectSettings?: ProjectSettings;
  perTabRouting?: HarnessModelRoutingV1;
  profile: LaunchProfileId;
  extraArgs: string[];
  /** Main-derived launch scope. Per-tab routing cannot select a local-only target remotely. */
  scope?: HarnessScope;
  /**
   * MAIN-only: the concrete model id main's launch preflight resolved (and bound
   * into the authorized launch digest) for a portable model level. When the
   * spawn resolves the same adapter + level it uses this id VERBATIM instead of
   * re-mapping the level through provider metadata — a spawn never re-probes or
   * re-maps against an inventory its preflight did not authorize. Never sourced
   * from renderer input.
   */
  authorizedModel?: AuthorizedModelTarget;
  /**
   * Throw {@link UnsupportedModelLevelError} when a tier resolves to no model, instead of
   * falling back to the harness's own default model. Callers that can retry against a
   * live inventory set this on their first attempt.
   */
  strictTier?: boolean;
  /** Main-owned Thread catalog for level rules. Explicit model pins still go through normal validation. */
  tierModelIds?: readonly string[];
}

/** A launch's main-resolved level → concrete model id (see {@link TargetResolutionInput.authorizedModel}). */
export interface AuthorizedModelTarget {
  readonly adapterId: string;
  readonly level: ModelLevel;
  readonly targetId: string;
}

export interface ModelResolution {
  providerTargetId?: string;
  targetId?: string;
  level?: ModelLevel;
  source: 'per-tab' | 'project' | 'persona' | 'global' | 'native-default';
  structuredSelected: boolean;
  /** A trailing raw model flag may override config-derived launch selection. */
  rawOverride?: boolean;
  /** The tier resolved to no model, so the harness's own default model is used. */
  tierFallback?: ModelLevel;
  contribution: HarnessNativeContribution;
}

export interface RoleResolution {
  targetId?: string;
  source: 'Agent' | 'Persona' | 'Project' | 'Global' | 'native-default';
  contribution: HarnessNativeContribution;
}

export interface ExecutionResolution {
  state?: 'plan' | 'interactive' | 'accept-edits' | 'autonomous';
  origin: 'explicit-native' | 'portable-mapped' | 'inherited-native-default' | 'legacy-compatibility';
  source: 'Agent' | 'Persona' | 'Project' | 'Global' | 'native-default';
  targetId?: string;
  equivalence?: import('@zana-ai/zcc-domain/harness-adapter').HarnessExecutionEquivalence;
  consentRequired: boolean;
  contribution: HarnessNativeContribution;
  /** Existing native policy selected by precedence; later preflight can audit it without re-parsing argv. */
  nativePolicy?: Readonly<Record<string, string>>;
}

import type { LaunchProvider } from './launch-provider.js';

/** Pi (and similar) list models at runtime; the static adapter catalog is empty.
 * Claude versioned ids carry a `[1m]` 1M-context suffix (`claude-opus-5[1m]`). */
const LIVE_LISTED_MODEL_TARGET_ID = /^[A-Za-z0-9][\w./:+@-]{0,255}(?:\[1m\])?$/;

export function isLiveListedModelTargetId(id: string): boolean {
  return !id.startsWith('-') && LIVE_LISTED_MODEL_TARGET_ID.test(id);
}

/** Pi-style adapters list models at runtime; an empty static catalog still accepts those ids. */
export function allowsLiveListedModelTarget(provider: LaunchProvider, targetId: string): boolean {
  const catalog = provider.adapter.descriptor.targets?.models ?? [];
  return catalog.length === 0 && isLiveListedModelTargetId(targetId) && !!provider.modelContribution;
}

/**
 * Adapters that share the Modern thread catalog (Claude, Cursor, Codex, Grok)
 * opt into well-formed ids that are not in the PTY snapshot. CLI Agent and
 * Modern pick from the same execution-options list; launch must not reject
 * those ids. Not a global any-id hole — the provider must set the flag.
 */
export function acceptsUnlistedModelTarget(provider: LaunchProvider, targetId: string): boolean {
  return Boolean(provider.acceptsUnlistedModelTargets)
    && isLiveListedModelTargetId(targetId)
    && !!provider.modelContribution;
}

/**
 * A provider that can probe the LIVE model inventory (`discoverModelTargets`)
 * owns a release-maintained static snapshot that DRIFTS when the gateway renames
 * models between provider namespaces. A well-formed id absent from that snapshot must
 * NOT hard-fail resolution — it may be a valid NEW gateway id — so we accept it
 * here and defer the authoritative yes/no to the launch-time live probe in
 * preflightStructuredRouting. (An unavailable id is caught there, or — if the
 * probe couldn't run — surfaced as a specific exit-64 message at teardown.)
 */
export function acceptsDriftedModelTarget(provider: LaunchProvider, targetId: string): boolean {
  return isLiveListedModelTargetId(targetId) && !!provider.modelContribution && !!provider.discoverModelTargets;
}

const MODEL_LEVELS: readonly ModelLevel[] = ['low', 'medium', 'high', 'extra-high'];
const EXECUTION_STATES = ['plan', 'interactive', 'accept-edits', 'autonomous'] as const;

/**
 * Renderer-provided per-tab routing is intent, never authority. Validate its full
 * shape at the launch boundary before consulting the trusted provider catalog.
 */
function validatePerTabRouting(routing: HarnessModelRoutingV1 | undefined): void {
  if (!routing) return;
  if (routing.schemaVersion !== 1 || !routing.byAdapter || typeof routing.byAdapter !== 'object') {
    throw new Error('Invalid structured model routing request.');
  }
  for (const [family, value] of Object.entries(routing.byAdapter)) {
    if (!['claude', 'cursor', 'codex', 'pi', 'opencode', 'grok', 'mastracode', 'afcode'].includes(family) || !value || typeof value !== 'object') {
      throw new Error('Invalid structured model routing request.');
    }
    const intent = value as {
      providerTargetId?: unknown;
      roleTargetId?: unknown;
      modelTargetId?: unknown;
      modelLevel?: unknown;
      executionState?: unknown;
      executionTargetId?: unknown;
      compatibility?: unknown;
    };
    const compatibility = intent.compatibility;
    if (
      Object.keys(intent).some((key) => !['providerTargetId', 'roleTargetId', 'modelTargetId', 'modelLevel', 'executionState', 'executionTargetId', 'compatibility'].includes(key)) ||
      (intent.roleTargetId !== undefined &&
        (typeof intent.roleTargetId !== 'string' || !intent.roleTargetId.trim() || intent.roleTargetId.length > 256)) ||
      (intent.modelTargetId !== undefined &&
        (typeof intent.modelTargetId !== 'string' || !intent.modelTargetId.trim() || intent.modelTargetId.length > 512)) ||
      (intent.providerTargetId !== undefined &&
        (typeof intent.providerTargetId !== 'string' || !intent.providerTargetId.trim() || intent.providerTargetId.length > 256)) ||
      (intent.modelLevel !== undefined && !MODEL_LEVELS.includes(intent.modelLevel as ModelLevel)) ||
      (intent.executionState !== undefined && !EXECUTION_STATES.includes(intent.executionState as typeof EXECUTION_STATES[number])) ||
      (intent.executionTargetId !== undefined &&
        (typeof intent.executionTargetId !== 'string' || !intent.executionTargetId.trim() || intent.executionTargetId.length > 256)) ||
      (compatibility !== undefined &&
        (!compatibility || typeof compatibility !== 'object' || Array.isArray(compatibility) ||
          Object.keys(compatibility as object).length > 8 ||
          Object.values(compatibility as Record<string, unknown>).some((entry) =>
            typeof entry !== 'string' || !entry.trim() || entry.length > 256)))
    ) {
      throw new Error('Invalid structured model routing request.');
    }
  }
}

export function resolveModelTarget(provider: LaunchProvider, input: TargetResolutionInput): ModelResolution {
  const adapterId = harnessFamilyOf(input.profile);
  if (!adapterId) return { source: 'native-default', structuredSelected: false, contribution: {} };

  validatePerTabRouting(input.perTabRouting);
  if (provider.adapter.descriptor.modelSelection === 'native-only') {
    return { source: 'native-default', structuredSelected: false, contribution: {} };
  }
  let targetId: string | undefined;
  let level: ModelLevel | undefined;
  let source: ModelResolution['source'] = 'native-default';
  let structuredSelected = false;

  const hasRawModel = hasNativeOption(
    input.extraArgs,
    provider.adapter.collision.model,
    provider.adapter.collision.terminatesAtDoubleDash
  );
  // A native role may own its model. Resolve and validate that role before
  // interpreting an inherited tier or explicit model that cannot reach argv.
  // All local, remote and preflight callers share this authoritative rule.
  if (provider.nativeRolePinsModel && resolveRoleTarget(provider, input).targetId) {
    return { source: 'native-default', structuredSelected: false, rawOverride: hasRawModel, contribution: {} };
  }

  const perTab = input.perTabRouting?.byAdapter?.[adapterId as HarnessFamily];
  const personaRouting = input.persona?.harnessRouting?.byAdapter?.[adapterId as HarnessFamily];
  const personaPinsAdapter = !!input.persona?.baseProfile
    && harnessFamilyOf(input.persona.baseProfile) === adapterId;
  const projectRouting = input.projectSettings?.harnessRouting?.byAdapter?.[adapterId as HarnessFamily];
  const globalRouting = input.config.harnessRouting?.byAdapter?.[adapterId as HarnessFamily];
  const providerTargetId = perTab?.providerTargetId
    ?? (personaPinsAdapter ? personaRouting?.providerTargetId : undefined)
    ?? projectRouting?.providerTargetId
    ?? globalRouting?.providerTargetId;
  if (perTab?.modelTargetId) {
    targetId = perTab.modelTargetId;
    source = 'per-tab';
    structuredSelected = true;
  } else if (perTab?.modelLevel) {
    level = perTab.modelLevel;
    source = 'per-tab';
    structuredSelected = true;
  }


  if (!targetId && !level && input.persona) {
    if (personaPinsAdapter && personaRouting?.modelTargetId) {
      targetId = personaRouting.modelTargetId;
      source = 'persona';
      structuredSelected = true;
    } else if (input.persona.modelLevel) {
      level = input.persona.modelLevel;
      source = 'persona';
      structuredSelected = true;
    } else {
      const legacy = provider.adapter.legacyRouting?.resolveModel?.(legacyContext(input), 'persona');
      if (legacy?.targetId) {
        targetId = legacy.targetId;
        source = 'persona';
      }
    }
  }

  if (!targetId && !level && input.projectSettings) {
    if (projectRouting?.modelTargetId) {
      targetId = projectRouting.modelTargetId;
      source = 'project';
      structuredSelected = true;
    }
    if (!targetId && !level && projectRouting?.modelLevel) {
      level = projectRouting.modelLevel;
      source = 'project';
      structuredSelected = true;
    }
    if (!targetId && !level && input.projectSettings.modelLevel) {
      level = input.projectSettings.modelLevel;
      source = 'project';
      structuredSelected = true;
    }
    if (!targetId && !level) {
      const legacy = provider.adapter.legacyRouting?.resolveModel?.(legacyContext(input), 'project');
      if (legacy?.targetId) {
        targetId = legacy.targetId;
        source = 'project';
      }
    }
  }





  if (!targetId && !level) {
    if (globalRouting?.modelTargetId) {
      targetId = globalRouting.modelTargetId;
      source = 'global';
      structuredSelected = true;
    } else if (globalRouting?.modelLevel) {
      level = globalRouting.modelLevel;
      source = 'global';
      structuredSelected = true;
    }
  }

  if (!targetId && !level) {
    const legacy = provider.adapter.legacyRouting?.resolveModel?.(legacyContext(input), 'global');
    if (legacy?.targetId) {
      targetId = legacy.targetId;
      source = 'global';
    }
  }

  if (!targetId && level) {
    const authorized = input.authorizedModel;
    if (authorized && authorized.adapterId === adapterId && authorized.level === level) {
      targetId = authorized.targetId;
    } else {
      // Order: the user's tier rules, then the adapter's seeded rules (both matched
      // against the live inventory), then the built-in static mapping.
      const catalog = provider.adapter.descriptor.targets;
      const liveIds = input.tierModelIds ?? catalog?.models.map(({ id }) => id) ?? [];
      targetId = resolveTierFromRules(
        input.config.harnessRouting?.byAdapter?.[adapterId as HarnessFamily]?.modelTierRules?.[level],
        liveIds
      )
        ?? resolveTierFromRules(catalog?.defaultModelTierRules?.[level], liveIds)
        ?? catalog?.modelLevelMapping?.[level];
    }
    if (!targetId) {
      if (input.strictTier) {
        throw new UnsupportedModelLevelError(provider.adapter.descriptor.label, level);
      }
      // No model for this tier: launch on the harness's own default model.
      return { source, level, structuredSelected: false, rawOverride: hasRawModel, tierFallback: level, contribution: {} };
    }
  }

  // The shared ACP catalog uses a placeholder when model selection belongs to
  // the agent. Preserve its precedence over inherited model pins, but never
  // validate it against a CLI inventory or contribute a forced model argument.
  if (targetId === ACP_DEFAULT_MODEL_ID) {
    if (providerTargetId && provider.adapter.descriptor.targets?.providerModelRelationship === 'combined-provider-model') {
      throw new Error(`${provider.adapter.descriptor.label} provider selection requires a concrete compatible model target.`);
    }
    if (providerTargetId && !provider.adapter.descriptor.targets?.providers?.some(({ id }) => id === providerTargetId)) {
      throw new Error(`Unknown provider target for ${provider.adapter.descriptor.label}.`);
    }
    return { source, structuredSelected: false, rawOverride: hasRawModel, contribution: {} };
  }

  let contribution: HarnessNativeContribution = {};
  if (structuredSelected && targetId) {
    const catalogModels = provider.adapter.descriptor.targets?.models ?? [];
    const target = catalogModels.find((candidate) => candidate.id === targetId);
    if (!target) {
      if (
        !allowsLiveListedModelTarget(provider, targetId)
        && !acceptsDriftedModelTarget(provider, targetId)
        && !acceptsUnlistedModelTarget(provider, targetId)
      ) {
        throw new Error(`Unknown model target for ${provider.adapter.descriptor.label}.`);
      }
    } else if (input.scope && !target.scope.includes(input.scope)) {
      throw new Error(`${provider.adapter.descriptor.label} model target is unavailable for ${input.scope} launches.`);
    }
  }
  if (providerTargetId) {
    const catalog = provider.adapter.descriptor.targets;
    const providerTarget = catalog?.providers?.find((candidate) => candidate.id === providerTargetId);
    if (catalog?.providerModelRelationship === 'combined-provider-model' && !targetId) {
      throw new Error(`${provider.adapter.descriptor.label} provider selection requires a concrete compatible model target.`);
    }
    // Combined ids already name their provider. Permit an installation's exact
    // namespace before its inventory is available, without treating that shape
    // check as proof of membership: preflight still checks the live model list.
    const separator = targetId?.indexOf('/') ?? -1;
    const liveProvider = catalog?.providerModelRelationship === 'combined-provider-model'
      && targetId && separator > 0 && separator < targetId.length - 1
      && (allowsLiveListedModelTarget(provider, targetId)
        || acceptsDriftedModelTarget(provider, targetId)
        || acceptsUnlistedModelTarget(provider, targetId))
      ? targetId.slice(0, separator) : undefined;
    if (!providerTarget && !liveProvider) throw new Error(`Unknown provider target for ${provider.adapter.descriptor.label}.`);
    if (targetId && catalog?.providerModelRelationship !== 'fixed-provider') {
      const modelTarget = catalog?.models.find((candidate) => candidate.id === targetId);
      const modelProvider = modelTarget?.provider ?? liveProvider;
      if (catalog?.providerModelRelationship === 'combined-provider-model' && !modelProvider) {
        throw new Error(`${provider.adapter.descriptor.label} provider selection requires a concrete compatible model target.`);
      }
      if (modelProvider && modelProvider !== providerTargetId) {
        throw new Error(`${provider.adapter.descriptor.label} model target does not belong to selected provider.`);
      }
    }
  }
  if (targetId && provider.modelContribution) {
    contribution = provider.modelContribution(targetId, level);
  }

  if (hasRawModel && structuredSelected) {
    throw new Error('Structured model selection conflicts with raw --model arguments. Remove raw model arguments or clear structured selection.');
  }

  return { providerTargetId, targetId, level, source, structuredSelected, rawOverride: hasRawModel, contribution };
}

export function resolveRoleTarget(provider: LaunchProvider, input: TargetResolutionInput): RoleResolution {
  const adapterId = harnessFamilyOf(input.profile);
  if (!adapterId) return { source: 'native-default', contribution: {} };
  validatePerTabRouting(input.perTabRouting);

  let targetId: string | undefined;
  let source: RoleResolution['source'] = 'native-default';
  const perTabTarget = input.perTabRouting?.byAdapter?.[adapterId]?.roleTargetId;
  const projectTarget = input.projectSettings?.harnessRouting?.byAdapter?.[adapterId]?.roleTargetId;
  const globalTarget = input.config.harnessRouting?.byAdapter?.[adapterId]?.roleTargetId;

  if (perTabTarget) {
    targetId = perTabTarget;
    source = 'Agent';
  }

  if (!targetId && input.persona) {
    const routingTarget = input.persona.harnessRouting?.byAdapter?.[adapterId as keyof typeof input.persona.harnessRouting.byAdapter];
    const personaAllowsAdapter = !input.persona.baseProfile
      || harnessFamilyOf(input.persona.baseProfile) === adapterId;
    if (personaAllowsAdapter && routingTarget?.roleTargetId) {
      targetId = routingTarget.roleTargetId;
      source = 'Persona';
    }
  }
  if (!targetId && projectTarget) {
    targetId = projectTarget;
    source = 'Project';
  }
  if (!targetId && globalTarget) {
    targetId = globalTarget;
    source = 'Global';
  }

  let contribution: HarnessNativeContribution = {};
  if (targetId) {
    const target = provider.adapter.descriptor.targets?.roles.find((candidate) => candidate.id === targetId);
    if (!target && !provider.acceptsDynamicRoleTargets) {
      throw new Error(`Unknown role target for ${provider.adapter.descriptor.label}.`);
    }
    // Static catalog roles own their declared scopes. Dynamic roles (OpenCode
    // `--agent` names from discovery) are not assumed local-only here — preflight
    // `discoverRoleTargets` + evidence is the authoritative remote gate.
    if (target && input.scope && !target.scope.includes(input.scope)) {
      throw new Error(`${provider.adapter.descriptor.label} role target is unavailable for ${input.scope} launches.`);
    }
    if (provider.roleContribution) contribution = provider.roleContribution(targetId);
    if (hasNativeOption(input.extraArgs, provider.adapter.collision.role, provider.adapter.collision.terminatesAtDoubleDash)) {
      throw new Error('Structured role selection conflicts with raw role arguments.');
    }
  }

  return { targetId, source, contribution };
}

/** Resolve portable execution intent. Unsupported adapters preserve native behavior. */
export function resolveExecutionState(provider: LaunchProvider, input: TargetResolutionInput): ExecutionResolution {
  const adapterId = harnessFamilyOf(input.profile);
  if (!adapterId) return { origin: 'inherited-native-default', source: 'native-default', consentRequired: false, contribution: {} };
  validatePerTabRouting(input.perTabRouting);
  const globalState = input.config.harnessRouting?.byAdapter?.[adapterId as HarnessFamily]?.executionState;
  const perTabState = input.perTabRouting?.byAdapter?.[adapterId as HarnessFamily]?.executionState;
  const perTabTargetId = input.perTabRouting?.byAdapter?.[adapterId as HarnessFamily]?.executionTargetId;
  const perTabCompatibility = input.perTabRouting?.byAdapter?.[adapterId as HarnessFamily]?.compatibility;
  const effectiveProfile = input.persona?.baseProfile ?? input.profile;
  const unrestrictedProfile = provider.adapter.descriptor.profiles.find((candidate) => candidate.id === effectiveProfile)?.posture === 'unrestricted';
  const projectState = input.projectSettings?.harnessRouting?.byAdapter?.[adapterId as HarnessFamily]?.executionState
    ?? input.projectSettings?.executionState;
  const personaPinsAdapter = !!input.persona?.baseProfile
    && harnessFamilyOf(input.persona.baseProfile) === adapterId;
  const personaState = (personaPinsAdapter
    ? input.persona?.harnessRouting?.byAdapter?.[adapterId as HarnessFamily]?.executionState
    : undefined) ?? input.persona?.executionState;
  if (unrestrictedProfile && (perTabState || perTabTargetId || perTabCompatibility)) {
    throw new Error('Structured execution state conflicts with unrestricted profile.');
  }
  if (unrestrictedProfile) return {
    state: undefined, origin: 'explicit-native', source: 'native-default', consentRequired: false, contribution: {}
  };
  if (perTabTargetId) {
    const target = executionTargetFor(provider, perTabTargetId);
    if (!target) throw new Error(`Unknown execution target for ${provider.adapter.descriptor.label}.`);
    return {
      state: target.state, origin: 'explicit-native', source: 'Agent', targetId: target.id,
      equivalence: target.equivalence, consentRequired: false,
      contribution: provider.executionContribution?.(target.id) ?? {}
    };
  }
  if (perTabCompatibility && !perTabState) {
    const legacy = provider.adapter.legacyRouting?.resolveCompatibilityExecution?.(perTabCompatibility);
    if (!legacy) throw new Error('Invalid structured model routing request.');
    assertNoRawExecutionCollision(provider, input.extraArgs);
    return {
      origin: 'explicit-native', source: 'Agent', consentRequired: false,
      targetId: legacy.targetId, equivalence: 'exact', contribution: legacy.contribution, nativePolicy: legacy.nativePolicy
    };
  }
  const personaLegacy = provider.adapter.legacyRouting?.resolveExecution?.(legacyContext(input), 'persona');
  if (!perTabState && personaLegacy) {
    assertNoRawExecutionCollision(provider, input.extraArgs);
    return {
      origin: 'legacy-compatibility', source: 'Persona', consentRequired: false,
      targetId: personaLegacy.targetId, equivalence: 'exact', contribution: personaLegacy.contribution,
      nativePolicy: personaLegacy.nativePolicy
    };
  }
  const projectLegacy = provider.adapter.legacyRouting?.resolveExecution?.(legacyContext(input), 'project');
  if (!perTabState && !personaState && !personaLegacy && projectLegacy) {
    assertNoRawExecutionCollision(provider, input.extraArgs);
    return {
      origin: 'legacy-compatibility', source: 'Project', consentRequired: false,
      targetId: projectLegacy.targetId, equivalence: 'exact', contribution: projectLegacy.contribution,
      nativePolicy: projectLegacy.nativePolicy
    };
  }
  const state = perTabState ?? personaState ?? projectState ?? globalState ?? input.config.defaultExecutionState;
  const source: ExecutionResolution['source'] = perTabState
    ? 'Agent'
    : personaState
      ? 'Persona'
      : projectState
        ? 'Project'
      : globalState || input.config.defaultExecutionState
        ? 'Global'
        : 'native-default';
  if (!state) return { state, origin: 'inherited-native-default', source, consentRequired: false, contribution: {} };
  if (!provider.adapter.descriptor.targets?.executionStateMapping?.[state] || !provider.executionContribution) {
    throw new Error(`${provider.adapter.descriptor.label} does not support ${state} execution state.`);
  }
  if (hasNativeOption(input.extraArgs, provider.adapter.collision.execution, provider.adapter.collision.terminatesAtDoubleDash)) {
    throw new Error('Structured execution state conflicts with raw execution arguments.');
  }
  const target = executionTargetFor(provider, state);
  if (!target) throw new Error(`Unknown execution target for ${provider.adapter.descriptor.label}.`);
  return {
    state, origin: 'portable-mapped', source, targetId: target.id,
    equivalence: target.equivalence, consentRequired: target.consent === 'required',
    contribution: provider.executionContribution(target.id)
  };
}

function legacyContext(input: TargetResolutionInput) {
  return {
    config: input.config,
    persona: input.persona,
    projectSettings: input.projectSettings,
    perTabRouting: input.perTabRouting,
    scope: input.scope ?? 'local'
  } as const;
}

function assertNoRawExecutionCollision(provider: LaunchProvider, extraArgs: readonly string[]): void {
  if (hasNativeOption(extraArgs, provider.adapter.collision.execution, provider.adapter.collision.terminatesAtDoubleDash)) {
    throw new Error('Compatibility execution policy conflicts with raw execution arguments.');
  }
}
