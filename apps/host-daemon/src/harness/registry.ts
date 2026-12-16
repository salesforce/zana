/**
 * The trusted static registration seam for first-party harnesses.
 *
 * A harness is implemented in its own folder and added once below. The main
 * process retains ownership of loading, validation, and every sensitive host
 * service; registrations are not dynamically discovered or renderer-supplied.
 */

import { validateHarnessRegistrations } from '@zcc/harness-sdk';
import type { AppConfig, LaunchProfileId, HarnessVerifyResult } from '@zana-ai/zcc-domain/product';
import type { HarnessFamily } from '@zana-ai/zcc-domain/product';
import type { HarnessAdapterDescriptor, HarnessAdapterId, HarnessAvailability } from '@zana-ai/zcc-domain/harness-adapter';
import { availabilityFromVerify, harnessPresentation, presentDescriptor } from '@zana-ai/zcc-domain/harness-adapter';
import { executionTargetsFor } from './evidence-registry.js';
import { validateConfigFiles } from './adapter-contract.js';
import { LeastCapableProvider } from './least-capable-provider.js';
import type { RemoteCommandInput, RemoteCommandResult } from './launch-provider.js';
import type { LaunchProvider } from './launch-provider.js';
import { withLiveModelTargets } from './launch-provider.js';
import { isLiveListedModelTargetId } from './target-resolution.js';
import type { HarnessRegistration } from './registration.js';
import { claudeHarness } from './claude/registration.js';
import { cursorHarness } from './cursor/registration.js';
import { codexHarness } from './codex/registration.js';
import { piHarness } from './pi/registration.js';
import { openCodeHarness } from './opencode/registration.js';
import { grokHarness } from './grok/registration.js';
import { mastracodeHarness } from './mastracode/registration.js';
import { afcodeHarness } from './afcode/registration.js';
import { shellHarness } from './shell/registration.js';
import type { HistoryProvider } from '../conversation-history.js';

/** Native readers are owned by trusted registrations, including honest unsupported entries. */
export function createHistoryProviders(input: { home: string; dataDir: string }): HistoryProvider[] {
  return HARNESS_REGISTRATIONS.filter((registration) => registration.id !== 'shell').map((registration) => ({
    id: registration.id,
    label: registration.label,
    iconId: registration.historyIconId ?? registration.id,
    adapter: registration.createHistoryAdapter?.(input),
    resume: registration.nativeConversationResume,
    unavailableReason: registration.historyUnavailableReason
  }));
}

export const HARNESS_REGISTRATIONS: readonly HarnessRegistration[] = Object.freeze([
  claudeHarness,
  cursorHarness,
  codexHarness,
  piHarness,
  openCodeHarness,
  grokHarness,
  mastracodeHarness,
  afcodeHarness,
  shellHarness
]);

const registrationIssues = validateHarnessRegistrations(HARNESS_REGISTRATIONS);
if (registrationIssues.length > 0) {
  throw new Error(`Invalid harness registrations: ${registrationIssues.map((issue) => issue.message).join(' ')}`);
}

export function invalidateHarnessModelCatalog(providerId: string): void {
  for (const registration of HARNESS_REGISTRATIONS) {
    if (registration.modelCatalog?.providerId === providerId) registration.modelCatalog.invalidate();
  }
}

const providersByProfile = new Map<LaunchProfileId, LaunchProvider>(
  HARNESS_REGISTRATIONS.flatMap((registration) =>
    registration.profiles.map((profile) => [profile.id, registration.implementation] as const)
  )
);
const leastCapable = new LeastCapableProvider();
const unsupportedRemote = (input: RemoteCommandInput): RemoteCommandResult =>
  leastCapable.buildRemoteCommand(input);

/** Resolve the owning registration for a profile, if one is registered. */
export function registrationFor(profile: LaunchProfileId): HarnessRegistration | undefined {
  return HARNESS_REGISTRATIONS.find((registration) => registration.profiles.some((candidate) => candidate.id === profile));
}

/**
 * Render remote argv through the owning registration. Unknown persisted profiles
 * keep the same least-capable shell floor used by `providerFor`.
 */
export function renderRemoteCommand(profile: LaunchProfileId, input: RemoteCommandInput): RemoteCommandResult {
  return registrationFor(profile)?.renderRemoteCommand(input) ?? unsupportedRemote(input);
}

/** Resolve a provider by harness family for validation of multi-adapter intent. */
export function providerForFamily(family: HarnessFamily): LaunchProvider | undefined {
  return HARNESS_REGISTRATIONS.find((registration) => registration.id === family)?.implementation;
}

export function registeredHarnessFamilies(): readonly HarnessFamily[] {
  return HARNESS_REGISTRATIONS
    .filter((registration): registration is HarnessRegistration & { id: HarnessFamily } => registration.id !== 'shell')
    .map((registration) => registration.id);
}

/** Unknown persisted ids deliberately degrade to the non-featureful shell floor. */
export function providerFor(profile: LaunchProfileId): LaunchProvider {
  return providersByProfile.get(profile) ?? leastCapable;
}

/** Whether an adapter reports API-error stops: 'none' or no status means unsupported. */
export function apiErrorResumeSupport(adapter: { readonly status?: { readonly apiErrorSignal?: string } }): 'supported' | 'unsupported' {
  const signal = adapter.status?.apiErrorSignal;
  return signal && signal !== 'none' ? 'supported' : 'unsupported';
}

/** One trusted implementation per registered harness, in display order. */
export function registeredAdapters(): readonly LaunchProvider[] {
  const providers = HARNESS_REGISTRATIONS.map((registration) => registration.implementation);
  providers.forEach((provider) => validateConfigFiles(provider.adapter.descriptor));
  return providers;
}

/** Build renderer-safe descriptors from trusted provider metadata plus verified availability. */
export function harnessAdapterDescriptors(
  availability: ReadonlyMap<HarnessAdapterId, HarnessAvailability>,
  inventories: readonly HarnessModelInventory[] = []
): HarnessAdapterDescriptor[] {
  return registeredAdapters().map((shared) => {
    const inventory = inventories.find(row => row.family === shared.adapter.descriptor.id);
    const provider = inventory ? withLiveModelTargets(shared, inventory.models) : shared;
    return ({
    ...provider.adapter.descriptor,
    apiErrorResume: apiErrorResumeSupport(provider.adapter),
    targets: provider.adapter.descriptor.targets ? {
      ...provider.adapter.descriptor.targets,
      executionTargets: executionTargetsFor(provider)
    } : undefined,
    availability: availability.get(provider.adapter.descriptor.id) ?? {
      enabled: false,
      installed: false,
      reason: 'Verification required'
    }
    });
  });
}

export interface HarnessModelInventory {
  family: string;
  models: string[];
}

/** Probe only verified installations on their owner host; never mutate shared providers. */
export async function discoverHarnessModelInventories(
  results: readonly { family: string; enabled: boolean; installed: boolean }[],
  context: { cwd: string; config: AppConfig },
  providers: readonly LaunchProvider[] = registeredAdapters()
): Promise<HarnessModelInventory[]> {
  const inventories = await Promise.all(providers.map(async provider => {
    const family = provider.adapter.descriptor.id;
    const verified = results.find(row => row.family === family);
    if (!verified?.enabled || !verified.installed || !provider.discoverModelTargets) return undefined;
    try {
      const ids = await provider.discoverModelTargets(context);
      if (!ids) return undefined;
      const seen = new Set<string>();
      const models: string[] = [];
      for (const id of ids) {
        if (typeof id !== 'string' || !isLiveListedModelTargetId(id) || !id.includes('/') || seen.has(id)) continue;
        seen.add(id);
        models.push(id);
        if (models.length >= 10_000) break;
      }
      return { family, models };
    } catch {
      return undefined;
    }
  }));
  return inventories.filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
}

/** Resolve verified availability into renderer-safe trusted adapter descriptors. */
export function harnessAdapterDescriptorsFromVerify(
  results: readonly HarnessVerifyResult[],
  inventories: readonly HarnessModelInventory[] = []
): HarnessAdapterDescriptor[] {
  const presentation = harnessPresentation(results);
  return harnessAdapterDescriptors(
    new Map(registeredAdapters().map(({ adapter }) => [
      adapter.descriptor.id,
      availabilityFromVerify(
        adapter.descriptor.id,
        results.find((result) => result.family === adapter.descriptor.id)
      )
    ])),
    inventories
  ).map((descriptor) => presentDescriptor(descriptor, presentation));
}

/** Refresh only the registrations that declare dynamic catalogs after a successful probe. */
export async function refreshDynamicHarnessCatalogs(
  results: readonly HarnessVerifyResult[]
): Promise<void> {
  await Promise.all(HARNESS_REGISTRATIONS.flatMap((registration) => {
    if (!registration.refreshCatalog || registration.id === 'shell') return [];
    const result = results.find((candidate) => candidate.family === registration.id);
    if (!result?.enabled || !result.installed) return [];
    return [registration.refreshCatalog({ binary: result.binary, normalizedVersion: result.normalizedVersion })];
  }));
}
