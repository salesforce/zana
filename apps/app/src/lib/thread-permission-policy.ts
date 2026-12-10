import {
  threadPermissionPolicyViewSchema,
  threadSettingsConflictSchema,
  threadSettingsResponseSchema,
  type ThreadPermissionPolicyView,
  type ThreadSettingsResponse
} from '@zana-ai/zcc-server-contract';
import type { PermissionMode } from '@zana-ai/zcc-domain/thread-runtime';

/**
 * Pure state derivation for the permission picker on an existing thread (zana#772).
 * The server's requested/applied view is the only source of truth; this file never guesses a mode.
 */

export const PERMISSION_LABEL: Record<PermissionMode, string> = {
  'accept-edits': 'Accept Edits',
  auto: 'Approve for me',
  full: 'Full Access'
};

export const PERMISSION_RANK: Record<PermissionMode, number> = { 'accept-edits': 0, auto: 1, full: 2 };

export function permissionLabel(mode: PermissionMode | null | undefined): string {
  return mode ? PERMISSION_LABEL[mode] : 'Unconfirmed';
}

/** Accept a view only when its revision is not older than the one held (R4). */
export function mergePermissionPolicy(
  held: ThreadPermissionPolicyView | null | undefined,
  incoming: ThreadPermissionPolicyView | null | undefined
): ThreadPermissionPolicyView | null {
  // An explicit null (not undefined) means the server dropped an abandoned change (offline,
  // unsupported): an in-flight `applying` view must not outlive it.
  if (incoming === null && held?.status === 'applying') return null;
  if (!incoming) return held ?? null;
  if (!held) return incoming;
  // A settled view answers the in-flight change even at a lower revision: when the host never applied
  // it, the server abandons the row and reverts to the prior one. A stale `applying` view stays ignored.
  if (held.status === 'applying' && incoming.status !== 'applying') return incoming.revision === held.revision && sameView(held, incoming) ? held : incoming;
  if (incoming.revision < held.revision) return held;
  // Keep identity for an unchanged view so roster subscribers do not re-render on every event.
  return sameView(held, incoming) ? held : incoming;
}

function sameView(held: ThreadPermissionPolicyView, incoming: ThreadPermissionPolicyView): boolean {
  return incoming.revision === held.revision && incoming.status === held.status && incoming.requested === held.requested
    && incoming.applied === held.applied && incoming.reason === held.reason && incoming.unconfirmed === held.unconfirmed
    && incoming.updatedAt === held.updatedAt;
}

/** Parse a `permissionPolicy` field off an untrusted payload; anything malformed counts as absent. */
export function parsePermissionPolicy(value: unknown): ThreadPermissionPolicyView | null {
  const parsed = threadPermissionPolicyViewSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type ThreadSettingsOutcome =
  | { kind: 'response'; response: ThreadSettingsResponse }
  | { kind: 'conflict'; code: 'settings_applying' | 'revision_conflict' | 'permission_mode_mismatch'; message: string; view: ThreadPermissionPolicyView | null }
  | { kind: 'error'; status: number; message: string };

/** Interpret the `{status, body}` pair returned by `product.threads.updateSettings`. */
export function interpretSettingsResult(raw: { status: number; body: unknown }): ThreadSettingsOutcome {
  if (raw.status === 200) {
    const parsed = threadSettingsResponseSchema.safeParse(raw.body);
    if (parsed.success) return { kind: 'response', response: parsed.data };
    return { kind: 'error', status: 200, message: 'The permission change returned an unreadable answer.' };
  }
  if (raw.status === 409) {
    const parsed = threadSettingsConflictSchema.safeParse(raw.body);
    if (parsed.success) {
      return { kind: 'conflict', code: parsed.data.error, message: parsed.data.message, view: parsed.data.permissionPolicy };
    }
  }
  const body = raw.body && typeof raw.body === 'object' ? raw.body as { message?: unknown } : {};
  const message = typeof body.message === 'string' && body.message
    ? body.message
    : raw.status === 403
      ? 'Changing permissions needs a confirmation from the Zana desktop app.'
      : 'The permission change could not be sent.';
  return { kind: 'error', status: raw.status, message };
}

export type PolicyTone = 'neutral' | 'ok' | 'warn' | 'bad' | 'applying';
export type PolicyActionId = 'retry' | 'restart' | 'dismiss';

export interface PolicyAction {
  id: PolicyActionId;
  label: string;
  primary?: boolean;
}

/** What happened to the last change this window made (not persisted; the view is). */
export interface PolicyNotice {
  /** Mode the person asked for. */
  mode: PermissionMode;
  /** View revision the notice describes; a newer view from anywhere supersedes it. */
  revision: number;
  response?: ThreadSettingsResponse;
  /** A conflict or transport failure with no settled result. */
  error?: string;
}

export interface PolicyDescription {
  /** Mode shown on the picker; null renders the neutral "Permissions" placeholder. */
  displayMode: PermissionMode | null;
  chip: { label: string; tone: PolicyTone } | null;
  /** Polite live-region text for non-failure outcomes. */
  detail: string | null;
  /** Announce `detail` to screen readers only; nothing is shown on screen. */
  quiet: boolean;
  /** Failure text for the error slot. */
  error: string | null;
  actions: PolicyAction[];
  /** True while a change is applying: the picker is disabled (G9). */
  applying: boolean;
}

function pendingApprovalsText(count: number): string {
  return count === 1 ? '1 pending approval was cancelled.' : `${count} pending approvals were cancelled.`;
}

export interface DescribeInput {
  view: ThreadPermissionPolicyView | null;
  /** True between choosing a mode and the server answering (optimistic "Applying"). */
  pending: PermissionMode | null;
  notice: PolicyNotice | null;
  /** Mode known from the thread record or the saved draft when no policy row exists. */
  fallbackMode: PermissionMode | null;
}

export function describePermissionPolicy({ view, pending, notice: rawNotice, fallbackMode }: DescribeInput): PolicyDescription {
  const notice = rawNotice && (!view || view.revision <= rawNotice.revision) ? rawNotice : null;
  const base: PolicyDescription = { displayMode: view ? view.applied : fallbackMode, chip: null, detail: null, quiet: false, error: null, actions: [], applying: false };

  if (pending || view?.status === 'applying') {
    const target = pending ?? view!.requested;
    const current = view?.applied ?? null;
    return {
      ...base,
      displayMode: target,
      applying: true,
      chip: { label: 'Applying…', tone: 'applying' },
      detail: current
        ? `Waiting for the provider to confirm. Until then it still follows ${permissionLabel(current)}.`
        : 'Waiting for the provider to confirm.'
    };
  }

  const result = notice?.response?.result;
  const target = notice?.mode ?? view?.requested ?? null;
  const targetLabel = permissionLabel(target);
  const current = view?.applied ?? null;
  const stillOn = current ? `Still on ${permissionLabel(current)}.` : 'Current permissions are unconfirmed.';

  // G2: nothing was sent and no row exists; the pick becomes the next message's launch value.
  if (result?.status === 'unsupported') {
    const fallback = notice?.response?.fallback;
    if (fallback === 'resolve-approval-first') {
      return { ...base, displayMode: target, chip: { label: 'Resolve the approval first', tone: 'warn' },
        detail: `Answer the pending approval first. Then ${targetLabel} applies on your next message.`, actions: [{ id: 'dismiss', label: 'OK' }] };
    }
    if (fallback === 'next-message') {
      return { ...base, displayMode: target, chip: { label: 'Applies on your next message', tone: 'neutral' },
        detail: current
          ? `Saved. ${targetLabel} applies on your next message. Still on ${permissionLabel(current)} until then.`
          : `Saved. ${targetLabel} applies on your next message.`,
        actions: [{ id: 'dismiss', label: 'OK' }] };
    }
    return { ...base, chip: { label: "Can't change now", tone: 'warn' },
      detail: "This agent can't change permissions while it is running.", actions: [{ id: 'dismiss', label: 'OK' }] };
  }

  if (notice?.error) {
    return { ...base, chip: current ? null : { label: 'Unconfirmed', tone: 'neutral' }, error: notice.error,
      actions: [{ id: 'retry', label: 'Try again', primary: true }, { id: 'dismiss', label: current ? `Keep ${permissionLabel(current)}` : 'Dismiss' }] };
  }

  const status = result?.status ?? view?.status ?? null;

  if (status === 'blocked-by-ceiling') {
    const ceiling = result?.status === 'blocked-by-ceiling' ? result.ceiling : null;
    return { ...base, chip: { label: 'Limited by host', tone: 'warn' },
      detail: ceiling ? `This host allows up to ${permissionLabel(ceiling)}.` : 'This host limits the permissions this agent can use.',
      actions: [{ id: 'dismiss', label: 'OK' }] };
  }
  if (status === 'offline') {
    return { ...base, chip: { label: 'Offline', tone: 'bad' }, error: "Host is offline or updating. Choose again when it's back.",
      actions: [{ id: 'dismiss', label: 'OK' }] };
  }
  if (status === 'restart-required') {
    return { ...base, chip: { label: 'Needs restart', tone: 'warn' },
      error: `${targetLabel} needs the agent to restart. ${stillOn}`,
      actions: [{ id: 'restart', label: 'Restart and apply', primary: true }, { id: 'dismiss', label: 'Not now' }] };
  }
  if (status === 'failed') {
    const resume = view?.reason !== undefined && view?.reason !== null && /resum/i.test(view.reason);
    const reason = view?.reason && !resume ? ` ${view.reason.replace(/[.\s]*$/u, '')}.` : '';
    const text = resume
      ? `Couldn't resume with new permissions. ${stillOn}`
      : `Couldn't confirm ${targetLabel}. ${stillOn}${reason}`;
    return { ...base, chip: { label: view?.unconfirmed || !current ? 'Unconfirmed' : stillOn.replace(/\.$/u, ''), tone: 'bad' }, error: text,
      actions: [{ id: 'retry', label: 'Try again', primary: true }, { id: 'dismiss', label: current ? `Keep ${permissionLabel(current)}` : 'Dismiss' }] };
  }
  if (status === 'applied-next-turn') {
    return { ...base, displayMode: view?.applied ?? null, chip: { label: `${targetLabel} (next turn)`, tone: 'neutral' },
      detail: 'Takes effect at the next turn.', quiet: true };
  }
  if (status === 'applied' && notice) {
    let detail = `Permissions changed to ${targetLabel}.`;
    if (result?.status === 'applied') {
      if (result.cancelledRequestIds.length > 0) detail += ` ${pendingApprovalsText(result.cancelledRequestIds.length)}`;
      if (result.interrupted) detail += ' Current step stopped. Send a message to continue.';
    }
    return { ...base, chip: { label: permissionLabel(view?.applied ?? target), tone: 'ok' }, detail };
  }
  if (!view || view.unconfirmed) {
    return { ...base, chip: { label: 'Unconfirmed', tone: 'neutral' } };
  }
  return base;
}
