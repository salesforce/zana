import type { HarnessFamily, HarnessVerifyResult, LaunchProfileId } from './harness.js';

/** Trusted harness family, including Shell's terminal-only adapter. */
export type HarnessAdapterId = HarnessFamily | 'shell';

export type HarnessProfilePosture = 'default' | 'resume' | 'unrestricted' | 'other';
export type HarnessScope = 'local' | 'remote';
export type HarnessSupport = 'exact' | 'closest' | 'unsupported';
export type HarnessPersonaFacet =
  | 'system-instructions'
  | 'opening-prompt'
  | 'tool-allowlist'
  | 'tool-denylist'
  | 'context-directories'
  | 'mcp-references'
  | 'model-selection'
  | 'execution-policy';
export type InitialTaskTransport = 'spawn-arg' | 'stdin-after-ready' | 'unsupported';
export type InitialTaskReadiness = 'process-spawned' | 'provider-ready' | 'none';
export type InitialTaskAcceptance = 'argv-bound' | 'provider-acknowledged' | 'delivery-attempted';

export type ModelLevel = 'low' | 'medium' | 'high' | 'extra-high';
export type ExecutionState = 'plan' | 'interactive' | 'accept-edits' | 'autonomous';
export type HarnessExecutionEquivalence = 'exact' | 'closest' | 'conditional' | 'unsupported';
export type HarnessExecutionRisk = 'low' | 'medium' | 'high' | 'critical';
export type HarnessConsentRequirement = 'none' | 'required';
export type ProviderModelRelationship = 'fixed-provider' | 'provider-then-model' | 'combined-provider-model' | 'model-only';

/** Renderer-safe dynamic harness-agent metadata. */
export interface HarnessAgentDescriptor {
  id: string;
  label: string;
  directLaunchAllowed: boolean;
  /** Harness-specific renderer-safe details are preserved for compatible pickers. */
  readonly [detail: string]: unknown;
}

/** Renderer-safe effective OpenCode agent metadata. */
export interface OpenCodeAgentDescriptor extends HarnessAgentDescriptor {
  mode: 'primary' | 'subagent' | 'all';
  hidden: boolean;
}

/** A registration-owned catalog that can safely cross the main/renderer boundary. */
export type HarnessAgentDiscoveryResult =
  | { status: 'success'; descriptors: HarnessAgentDescriptor[] }
  | {
      status: 'failure';
      /** A symbolic registration-owned code only; never process output or paths. */
      reason?: string;
      /** A validated agent identifier when a single descriptor caused the failure. */
      agentId?: string;
    };

export type OpenCodeAgentDiscoveryFailureReason =
  | 'list-failed'
  | 'debug-failed'
  | 'invalid-debug-metadata';

export type OpenCodeAgentDiscoveryResult =
  | { status: 'success'; descriptors: OpenCodeAgentDescriptor[] }
  | {
      status: 'failure';
      reason?: OpenCodeAgentDiscoveryFailureReason;
      /** Safe parsed agent id only; never command output or configuration. */
      agentId?: string;
    };

export interface HarnessProviderTarget {
  id: string;
  label: string;
}

export interface HarnessRoleTarget {
  id: string;
  label: string;
  /** Portable states represented by this native agent role, when known. */
  executionStates?: readonly ExecutionState[];
  scope: HarnessScope[];
  evidenceVersion?: string;
}

/** One native policy can implement several portable execution states. */
export function executionMappingOptions(mapping: Readonly<Partial<Record<ExecutionState, string>>>): Array<{
  id: ExecutionState;
  native: string;
  states: ExecutionState[];
}> {
  const statesByNative = new Map<string, ExecutionState[]>();
  for (const [state, native] of Object.entries(mapping) as Array<[ExecutionState, string]>) {
    const states = statesByNative.get(native);
    if (states) states.push(state);
    else statesByNative.set(native, [state]);
  }
  // Keep every portable state selectable even where the native harness applies
  // one policy to several states. The shared label explains equivalence without
  // silently rewriting a saved or user-selected state.
  return [...statesByNative.entries()].flatMap(([native, states]) =>
    states.map((id) => ({ id, native, states }))
  );
}

export interface HarnessModelTarget {
  id: string;
  label: string;
  provider?: string;
  level?: ModelLevel;
  scope: HarnessScope[];
  evidenceVersion?: string;
}

export interface HarnessEvidence {
  id: string;
  versionRange?: string;
  scope: HarnessScope;
  probe?: string;
  observed?: string;
  reviewedAt?: string;
}

/** Renderer-safe execution mapping metadata. Native argv/env/config stay main-only. */
export interface HarnessExecutionTarget {
  id: string;
  state: ExecutionState;
  equivalence: HarnessExecutionEquivalence;
  effect: string;
  materialDifference: string;
  risk: HarnessExecutionRisk;
  evidence: { id: string; version: number };
  evidenceStatus: 'candidate' | 'approved' | 'revoked';
  scopes: readonly HarnessScope[];
  profilePostures: readonly HarnessProfilePosture[];
  unattendedAllowed: boolean;
  consent: HarnessConsentRequirement;
}

export interface HarnessFacetSupport {
  support: HarnessSupport;
  evidence?: HarnessEvidence;
  reason?: string;
}

export interface HarnessProfileDescriptor {
  id: LaunchProfileId;
  posture: HarnessProfilePosture;
}

export interface HarnessAvailability {
  enabled: boolean;
  installed: boolean;
  version?: string;
  reason?: string;
}

export interface HarnessTargetCatalog {
  roles: readonly HarnessRoleTarget[];
  providers?: readonly HarnessProviderTarget[];
  providerModelRelationship?: ProviderModelRelationship;
  models: readonly HarnessModelTarget[];
  modelLevelMapping: Readonly<Record<ModelLevel, string | undefined>>;
  /**
   * Seeded tier rules for harnesses whose model ids carry no portable tier. Ordered terms
   * or exact ids matched against the live inventory (see `resolveTierFromRules`); the
   * user's own rules in `harnessRouting` take precedence.
   */
  defaultModelTierRules?: Readonly<Partial<Record<ModelLevel, readonly string[]>>>;
  /** Portable execution states supported by this adapter and their native policy labels. */
  executionStateMapping?: Readonly<Partial<Record<ExecutionState, string>>>;
  executionTargets?: readonly HarnessExecutionTarget[];
}

/** Renderer-safe native configuration status. Paths and writes remain main-owned. */
export interface HarnessConfigFileDescriptor {
  id: string;
  label: string;
  scopes: readonly ('shared' | 'local')[];
  effect: 'native-file' | 'argv-app-store' | 'unsupported';
  rawEdit: boolean;
  reason?: string;
}

/** Renderer-safe adapter metadata. This contains no native argv/env/config. */
export interface HarnessAdapterDescriptor {
  id: HarnessAdapterId;
  label: string;
  agentDefaultEligible: boolean;
  /**
   * Another family stands in for this one in pickers on this host (the same product behind two names). Pickers hide
   * this entry and show the named family; saved values naming this family still launch and display as that family.
   */
  supersededBy?: HarnessAdapterId;
  terminalEligible: boolean;
  defaultProfileId?: LaunchProfileId;
  /** Adapter-owned legacy fallback used only when no launch selection is configured. */
  compatibilityFallbackProfileId?: LaunchProfileId;
  profiles: readonly HarnessProfileDescriptor[];
  availability: HarnessAvailability;
  capabilities: Readonly<Record<HarnessPersonaFacet, Readonly<Record<HarnessScope, HarnessFacetSupport>>>>;
  targets?: HarnessTargetCatalog;
  /** Some native CLIs cannot accept a model override even when their ACP sibling can. */
  modelSelection?: 'native-only';
  settingsContributionIds: readonly string[];
  /** Whether the harness reports API-error stops. Absent (older or remote host) means unknown. */
  apiErrorResume?: 'supported' | 'unsupported';
  /** Deliberate config matrix. Launch capabilities do not imply file support. */
  configFiles: readonly HarnessConfigFileDescriptor[];
  initialTaskDelivery: {
    local: InitialTaskTransport;
    remote: InitialTaskTransport;
    readinessSignal: InitialTaskReadiness;
    acceptanceSignal: InitialTaskAcceptance;
    evidenceVersion?: string;
  };
}

/** Resolve a verification row to a descriptor availability value. */
export function availabilityFromVerify(
  id: HarnessAdapterId,
  result: HarnessVerifyResult | undefined
): HarnessAvailability {
  if (id === 'shell') return { enabled: true, installed: true };
  if (!result) return { enabled: false, installed: false, reason: 'Verification required' };
  if (!result.enabled) return { enabled: false, installed: result.installed, version: result.version, reason: 'Disabled' };
  if (!result.installed) return { enabled: true, installed: false, reason: 'Binary not found' };
  return { enabled: true, installed: true, version: result.version };
}

/**
 * One product reachable through two families: `standalone` is its own CLI, `alias` is a family whose binary can be that
 * same product (`engine`). Data, not logic, so adding a pair never touches the rule below.
 */
const ENGINE_PRODUCTS: ReadonlyArray<{
  engine: NonNullable<HarnessVerifyResult['engine']>;
  label: string;
  standalone: HarnessFamily;
  alias: HarnessFamily;
  /** The alias family's own registered name, restored when the presentation does not apply. */
  aliasLabel: string;
}> = [{ engine: 'grok', label: 'Grok Build', standalone: 'grok', alias: 'cursor', aliasLabel: 'Cursor' }];

export interface HarnessPresentation {
  /** Family hidden from pickers -> family shown in its place. */
  supersededBy: Partial<Record<HarnessFamily, HarnessFamily>>;
  /** Display label that replaces the registered one. */
  labels: Partial<Record<HarnessFamily, string>>;
}

/**
 * Decide which of two entries for one product the pickers show, from the verified roster.
 * - The standalone CLI installed: it is the entry; the alias is hidden (it resolves to the same product).
 * - Otherwise the alias binary is the product: it is the entry, labelled with the product name, and the unusable
 *   standalone is hidden.
 * - Otherwise nothing changes (a legacy alias with no standalone keeps its own name).
 * Hiding is presentation only: saved values, launch and resolution still use the real family.
 */
export function harnessPresentation(
  rows: readonly Pick<HarnessVerifyResult, 'family' | 'installed' | 'engine'>[]
): HarnessPresentation {
  const out: HarnessPresentation = { supersededBy: {}, labels: {} };
  for (const product of ENGINE_PRODUCTS) {
    const standalone = rows.find((row) => row.family === product.standalone);
    const alias = rows.find((row) => row.family === product.alias);
    if (standalone?.installed) {
      if (alias) out.supersededBy[product.alias] = product.standalone;
    } else if (alias?.installed && alias.engine === product.engine) {
      out.labels[product.alias] = product.label;
      if (standalone) out.supersededBy[product.standalone] = product.alias;
    }
  }
  return out;
}

/** The family a picker should display for a saved family value (itself unless superseded). */
export function presentedFamily<T extends string>(family: T, presentation: Pick<HarnessPresentation, 'supersededBy'>): T {
  return ((presentation.supersededBy as Partial<Record<string, string>>)[family] ?? family) as T;
}

/** The profile a picker should display for a saved profile value: `<family>[-suffix]` re-homed on the shown family. */
export function presentedProfile(profile: LaunchProfileId, presentation: Pick<HarnessPresentation, 'supersededBy'>): LaunchProfileId {
  for (const [hidden, shown] of Object.entries(presentation.supersededBy)) {
    if (profile === hidden || profile.startsWith(`${hidden}-`)) return `${shown}${profile.slice(hidden.length)}` as LaunchProfileId;
  }
  return profile;
}

/** Apply a presentation to a descriptor: relabel it and mark it superseded. Other descriptors are returned as is. */
export function presentDescriptor(descriptor: HarnessAdapterDescriptor, presentation: HarnessPresentation): HarnessAdapterDescriptor {
  const label = presentation.labels[descriptor.id as HarnessFamily];
  const supersededBy = presentation.supersededBy[descriptor.id as HarnessFamily];
  if (!label && !supersededBy) return descriptor;
  return { ...descriptor, ...(label ? { label } : {}), ...(supersededBy ? { supersededBy } : {}) };
}

/**
 * Undo {@link presentDescriptor}: the descriptor as registered (own label, nothing hidden). For a surface where the
 * presentation does not apply, e.g. a remote project whose binary is not this host's.
 */
export function unpresentDescriptor(descriptor: HarnessAdapterDescriptor): HarnessAdapterDescriptor {
  const product = ENGINE_PRODUCTS.find((entry) => entry.alias === descriptor.id && entry.label === descriptor.label);
  if (!descriptor.supersededBy && !product) return descriptor;
  const { supersededBy: _hidden, ...rest } = descriptor;
  return product ? { ...rest, label: product.aliasLabel } : rest;
}
