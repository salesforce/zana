import { presentedProfile, unpresentDescriptor, type HarnessAdapterDescriptor, type HarnessPresentation } from '@zana-ai/zcc-domain/harness-adapter';
import { harnessFamilyForThreadProviderId, harnessFamilyOf, profileLabel } from '@zana-ai/zcc-domain/launch-provider';
import type { LaunchProfileId } from '@zana-ai/zcc-domain/product';

/** Descriptors a harness picker offers: default-eligible and not shown in place of another entry for the same product. */
export function pickableHarnessDescriptors(
  descriptors: readonly HarnessAdapterDescriptor[]
): HarnessAdapterDescriptor[] {
  return descriptors.filter((entry) => entry.agentDefaultEligible && !entry.supersededBy);
}

/**
 * The id a picker should display for a saved harness id. A saved value naming a hidden duplicate still launches as
 * saved; it is only displayed as the entry shown in its place. Unknown ids and empty values pass through unchanged.
 */
export function shownHarnessId(
  id: string,
  descriptors: readonly HarnessAdapterDescriptor[] | null | undefined
): string {
  return descriptors?.find((entry) => entry.id === id)?.supersededBy ?? id;
}

function supersededMap(descriptors: readonly HarnessAdapterDescriptor[]): Pick<HarnessPresentation, 'supersededBy'> {
  return {
    supersededBy: Object.fromEntries(
      descriptors.flatMap((entry) => (entry.supersededBy ? [[entry.id, entry.supersededBy]] : []))
    )
  };
}

/** The profile a picker should display for a saved profile value (a hidden duplicate's profile maps to the shown one's). */
export function shownProfileId(
  profile: LaunchProfileId,
  descriptors: readonly HarnessAdapterDescriptor[]
): LaunchProfileId {
  return presentedProfile(profile, supersededMap(descriptors));
}

/** True when a profile belongs to a family that pickers hide in favour of another entry. */
export function isHiddenProfile(
  profile: LaunchProfileId,
  descriptors: readonly HarnessAdapterDescriptor[]
): boolean {
  return shownProfileId(profile, descriptors) !== profile;
}

/**
 * Label for a profile as pickers show it: the shown family's name, with the profile's own suffix
 * ("Resume", "YOLO") kept. A family relabelled by presentation uses its descriptor label.
 */
export function shownProfileLabel(
  profile: LaunchProfileId,
  descriptors: readonly HarnessAdapterDescriptor[]
): string {
  const shown = shownProfileId(profile, descriptors);
  const base = profileLabel(shown);
  const family = harnessFamilyOf(shown);
  const descriptor = family ? descriptors.find((entry) => entry.id === family) : undefined;
  const registered = family ? profileLabel(family as LaunchProfileId) : undefined;
  if (!descriptor || !registered || descriptor.label === registered || !base.startsWith(registered)) return base;
  return `${descriptor.label}${base.slice(registered.length)}`;
}

/**
 * Family ids a launch can use: the available ones plus any family a picker hides in favour of an available one,
 * provided the hidden family's own binary is installed. A saved value naming it (remembered pick, project default)
 * keeps resolving and launching; the replacement being available is not evidence the hidden binary exists.
 */
export function withSupersededFamilies(
  available: readonly string[],
  descriptors: readonly HarnessAdapterDescriptor[]
): string[] {
  const extra = descriptors
    .filter((entry) => entry.supersededBy && entry.availability?.installed === true
      && available.includes(entry.supersededBy) && !available.includes(entry.id))
    .map((entry) => entry.id);
  return [...available, ...extra];
}

/** True when a picker hides this family in favour of another entry for the same product. */
export function isHiddenFamily(id: string, descriptors: readonly HarnessAdapterDescriptor[]): boolean {
  return shownHarnessId(id, descriptors) !== id;
}

/**
 * Descriptors as a project's pickers show them. The one-product-one-entry presentation (Grok Build behind
 * `cursor-agent`, a hidden duplicate family) is derived from the engine installed on THIS host, so it describes a
 * local project only. A remote project launches on another machine's binary: it keeps every registered family under
 * its own name, exactly as before the presentation existed.
 */
export function descriptorsForProject(
  descriptors: HarnessAdapterDescriptor[],
  project: { remote?: unknown } | null | undefined
): HarnessAdapterDescriptor[] {
  if (!project?.remote) return descriptors;
  const raw = descriptors.map(unpresentDescriptor);
  return raw.every((entry, index) => entry === descriptors[index]) ? descriptors : raw;
}

/**
 * Title a tab, window or row shows for a session. A session still carrying the title its profile gave it
 * ("Cursor") is shown under the product's name ("Grok Build"); a title the user renamed is never rewritten.
 */
export function presentedSessionTitle(
  title: string,
  profile: LaunchProfileId | string | undefined,
  descriptors: readonly HarnessAdapterDescriptor[] | null | undefined
): string {
  if (!profile || !descriptors?.length || title !== profileLabel(profile as LaunchProfileId)) return title;
  return shownProfileLabel(profile as LaunchProfileId, descriptors);
}

/**
 * Name a family's own label gives way to when presentation shows another entry for the same product ("Grok Build" in
 * Cursor's place), else undefined. Only a family in a superseded pair is ever relabelled, so a descriptor label that
 * merely differs from the registered one (a family's long display name) is left to the caller.
 */
export function presentedFamilyLabel(
  family: string | null | undefined,
  descriptors: readonly HarnessAdapterDescriptor[] | null | undefined
): string | undefined {
  if (!family || !descriptors?.length) return undefined;
  if (!descriptors.some((entry) => entry.supersededBy && (entry.id === family || entry.supersededBy === family))) return undefined;
  const label = shownProfileLabel(family as LaunchProfileId, descriptors);
  return label === profileLabel(family as LaunchProfileId) ? undefined : label;
}

/**
 * Presented provider name for a thread whose provider (or profile) belongs to a family that presentation shows under
 * another name (Cursor -> "Grok Build"), else undefined so the caller keeps the registered name.
 */
export function presentedProviderLabel(
  providerId: string | null | undefined,
  descriptors: readonly HarnessAdapterDescriptor[] | null | undefined
): string | undefined {
  if (!providerId) return undefined;
  return presentedFamilyLabel(harnessFamilyForThreadProviderId(providerId) ?? harnessFamilyOf(providerId as LaunchProfileId), descriptors);
}
