import type { CreateTerminalRequest, LaunchProfileId, Persona, Project, TerminalSession } from '@zana-ai/zcc-domain/product';
import { providerFor } from '@zana-ai/zcc-host-daemon/harness/registry';
import { profilePostureOf, unrestrictedSiblingOf } from '@zana-ai/zcc-host-daemon/harness/unattended-launch';
import { deliversRemotely, parseDeniedEntries, planSeatContract } from '@zana-ai/zcc-host-daemon/squad-seat-contract';
import { decideSeatDeny, parseSeatDenyEntries, seatDenyRefusal } from '@zana-ai/zcc-host-daemon/squad-seat-deny';
import { checkSquadSeats, type SquadSeatCheckSeat } from '@zana-ai/zcc-server/services/launch/squad-seat-preflight';

/**
 * Main-side glue for the Squad seat contract (#675). Kept out of host.ts so the
 * branching is unit-tested here and host.ts stays one statement per call site.
 */

/** Spawn option that tells PtyManager a launch is a Squad seat. MAIN-only, never from a renderer request. */
export const SQUAD_SEAT_MARKER = { squadSeat: true as const };

export interface SquadSeatRefusal {
  readonly ok: false;
  readonly code: 'UNSUPPORTED';
  readonly message: string;
}

export interface SquadSeatPreflightInput {
  /** The Modern transport has its own refusals and is never checked here (REQ-14). */
  readonly transport: string | undefined;
  readonly expectedSlots: readonly { slotId: string; personaId: string }[];
  readonly personas: readonly Persona[];
  readonly profileFor: (personaId: string) => LaunchProfileId;
  readonly personaName: (personaId: string) => string;
  readonly coordinationMode: string | undefined;
  readonly project: Pick<Project, 'remote'>;
  readonly platform: NodeJS.Platform;
  /** Releases the request's preissued authorizations when the launch is refused. */
  readonly revoke: () => void;
}

/**
 * Run the whole-team seat check once, before the first spawn. Returns the finished
 * refusal `Result` (after revoking the request authorizations) or undefined when every seat can run.
 */
export function squadSeatRefusal(input: SquadSeatPreflightInput): SquadSeatRefusal | undefined {
  if (input.transport === 'MODERN') return undefined;
  const seats: SquadSeatCheckSeat[] = input.expectedSlots.map((slot) => {
    const profile = input.profileFor(slot.personaId);
    const provider = providerFor(profile);
    const persona = input.personas.find((candidate) => candidate.id === slot.personaId);
    const capability = provider.squadSeat;
    const gate = capability?.commandDeny === 'gate';
    return {
      slotId: slot.slotId,
      label: input.personaName(slot.personaId),
      harnessLabel: provider.title(profile),
      profile,
      capability,
      refusedForSquads: provider.refusedForSquads === true,
      // A harness that prompts for every tool call on a restricted profile cannot run unattended as a seat (OD4).
      ...(capability?.requiresUnrestrictedProfile && profilePostureOf(profile) !== 'unrestricted'
        ? { profileRefusal: `${provider.title(profile)} prompts for every tool call on this profile, so it cannot run unattended; use ${unrestrictedSiblingOf(profile) ?? 'its unrestricted profile'} instead` }
        : {}),
      // Advisory lines count as instructions, so a harness that cannot carry text refuses rather than drops them.
      hasInstructions: persona !== undefined
        // A gate harness enforces denies instead of listing them, so only the persona text counts.
        && planSeatContract({ persona: gate ? { appendSystemPrompt: persona.appendSystemPrompt } : persona, enforceShims: capability?.commandDeny === 'shim' }).instructionsText.length > 0,
      hasShimmableDenies: parseDeniedEntries(persona?.deniedTools).shimmable.length > 0,
      // Only a harness that carries the persona natively in its argv delivers it to a remote box;
      // a folded guidance value or a host-local instructions file does not travel.
      remoteGuidanceUnavailable: !deliversRemotely(capability),
      ...(gate && persona !== undefined && parseSeatDenyEntries(persona.deniedTools).length > 0
        ? {
            hasGateDenies: true,
            ...(() => {
              const denyRefusal = seatDenyRefusal(persona.deniedTools, provider, provider.title(profile));
              return denyRefusal ? { denyRefusal } : {};
            })()
          }
        : {})
    };
  });
  const checked = checkSquadSeats({
    seats,
    coordinationMode: input.coordinationMode,
    remoteProject: Boolean(input.project.remote),
    platform: input.platform
  });
  if (checked.ok) return undefined;
  input.revoke();
  return { ok: false, code: 'UNSUPPORTED', message: checked.message };
}

/** The marker for a restored or restarted terminal: a Squad seat has a team cohort and is not an orchestrator-child. */
export function squadSeatMarkerFor(request: Pick<CreateTerminalRequest, 'cohort'>): { squadSeat: true } | Record<string, never> {
  const cohort = request.cohort;
  if (!cohort || cohort.slotId?.startsWith('orchestrator-child:')) return {};
  return SQUAD_SEAT_MARKER;
}

/** Restore spawn options plus the seat marker; stays undefined when there is neither (today's behaviour). */
export function restoreSpawnOptions<T extends object>(
  base: T | undefined,
  request: Pick<CreateTerminalRequest, 'cohort'>
): (T & { squadSeat?: true }) | undefined {
  const marker = squadSeatMarkerFor(request);
  if (!('squadSeat' in marker)) return base as (T & { squadSeat?: true }) | undefined;
  return { ...(base ?? ({} as T)), ...marker };
}

export interface SeatDenyLookup {
  /** Main's live PTY record for the session, or null. */
  readonly getSession: (sessionId: string) => Pick<TerminalSession, 'profile' | 'personaId' | 'cohort'> | null;
  readonly personas: () => readonly Persona[];
  readonly providerFor?: typeof providerFor;
}

/**
 * Persona denies for a Squad seat, judged in main's native-tool hook (#804). The persona comes from main's
 * own live session record, never the call body. Returns null for any session that is not a seat on a gate
 * harness with persona denies, so every other session behaves exactly as before. A seat whose persona has
 * denies that cannot be resolved is denied (fail closed).
 */
export function seatDenyForCall(
  lookup: SeatDenyLookup,
  sessionId: string,
  call: { readonly toolName: string; readonly input: Record<string, unknown> }
): { reason: string } | null {
  const session = lookup.getSession(sessionId);
  if (!session || !('squadSeat' in squadSeatMarkerFor(session))) return null;
  const resolve = lookup.providerFor ?? providerFor;
  const persona = session.personaId ? lookup.personas().find((candidate) => candidate.id === session.personaId) : undefined;
  // The harness actually running the seat, as the Squad preflight judged it; a persona's base profile may name another harness.
  const provider = resolve(session.profile as LaunchProfileId);
  if (provider.squadSeat?.commandDeny !== 'gate') return null;
  if (!persona) {
    // A seat with no resolvable persona has no denies to read; only a recorded persona id can have had some.
    return session.personaId ? { reason: 'the Squad seat persona could not be found, so its denies cannot be checked' } : null;
  }
  return decideSeatDeny({
    provider,
    deniedTools: persona.deniedTools,
    toolName: call.toolName,
    input: call.input,
    ...(persona.mcpServers ? { context: { mcpServers: persona.mcpServers } } : {})
  });
}
