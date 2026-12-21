import { realpathSync } from 'node:fs';
import { isWithin } from '@zana-ai/zcc-path-confine';
import type {
  CreateTerminalRequest,
  LaunchProfileId,
  OpenAtQuitCandidates,
  OpenAtQuitSkipReason,
  Project
} from '@zana-ai/zcc-domain/product';
import type { LaunchPermissionIntent, RestoreCapability } from '@zana-ai/zcc-server/services/launch/restore-capability-store';
import { capabilityConversationKey } from '@zana-ai/zcc-host-daemon/remembered-sessions';

/** Newest agents marked at quit, and the most one launch relaunches (#855 decision 3). */
export const OPEN_AT_QUIT_MAX = 20;

/**
 * True when a ledger entry may stay on the board as a Done card: not a Squad worker seat, a scheduled or
 * background run, or a shell. The one predicate shared by keep-at-quit, the quit marker and the lister.
 */
export function isKeepableCapability(entry: RestoreCapability | undefined): boolean {
  if (!entry) return false;
  const request = entry.request;
  const cohort = request?.cohort;
  if (cohort?.role === 'worker' && cohort.executionId) return false;
  if (request?.scheduled || (request?.headless && cohort?.role !== 'worker')) return false;
  return (entry.sessionProfile ?? request?.profile) !== 'shell';
}

/**
 * Session ids to mark open-at-quit: the newest `max` (by ledger createdAt) keepable agents of a local,
 * registered Project. Only sessions already in the ledger qualify, so nothing is invented at quit.
 */
export function selectQuitMarks(
  sessions: ReadonlyArray<{ id: string }>,
  deps: {
    findSession(sessionId: string): RestoreCapability | undefined;
    isLocalRegisteredProject(projectId: string): boolean;
    max?: number;
  }
): string[] {
  const eligible: Array<{ id: string; createdAt: number }> = [];
  for (const session of sessions) {
    const entry = deps.findSession(session.id);
    if (!entry || !isKeepableCapability(entry)) continue;
    const projectId = entry.request?.projectId;
    if (!projectId || !deps.isLocalRegisteredProject(projectId)) continue;
    eligible.push({ id: session.id, createdAt: entry.createdAt });
  }
  return eligible.sort((a, b) => b.createdAt - a.createdAt).slice(0, deps.max ?? OPEN_AT_QUIT_MAX).map((item) => item.id);
}

// ----- permission posture (decision 14) -----------------------------------------------------------

const PERMISSION_RANK: Record<string, number> = { plan: 0, default: 1, acceptEdits: 2, bypassPermissions: 3 };
const SANDBOX_RANK: Record<string, number> = { 'read-only': 0, default: 1, 'workspace-write': 1, 'danger-full-access': 2 };
const APPROVAL_RANK: Record<string, number> = { untrusted: 0, default: 1, 'on-request': 1, never: 2 };

/** Flags that are bypass-style on their own, or that change permissions in ways this module cannot compare. */
const DANGEROUS_FLAGS = new Set([
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions',
  '--dangerously-bypass-approvals-and-sandbox',
  '--yolo',
  '--full-auto',
  // Opaque: Claude `--settings <json|file>` can carry defaultMode / allow rules; codex `--profile` loads a
  // config profile with its own sandbox/approval. Tool and directory grants widen reach the same way.
  '--settings',
  '--profile',
  '--allowedTools',
  '--allowed-tools',
  '--add-dir',
  '--permission-prompt-tool'
]);

export interface PermissionSources {
  request: Pick<CreateTerminalRequest, 'profile' | 'extraArgs' | 'harnessRouting'>;
  config?: { defaultPermissionMode?: string; defaultCodexSandbox?: string; defaultCodexApproval?: string } | null;
  projectSettings?: { permissionMode?: string; codexSandbox?: string; codexApproval?: string } | null;
  persona?: { permissionMode?: string; codexSandbox?: string; codexApproval?: string } | null;
}

function flagValue(args: readonly string[], names: readonly string[]): string | undefined {
  let found: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    for (const name of names) {
      if (arg === name && i + 1 < args.length) found = args[i + 1];
      else if (arg.startsWith(`${name}=`)) found = arg.slice(name.length + 1);
    }
  }
  return found;
}

const unquote = (value: string): string => value.trim().replace(/^(['"])(.*)\1$/, '$2');

/**
 * Codex `-c k=v` / `-c=k=v` / `--config k=v` / `--config=k=v` overrides. Last one wins per key. `unknownKey`
 * is true when an override touches a sandbox/approval/permission key we do not model (for example
 * `sandbox_workspace_write.network_access`): such a launch is treated as dangerous.
 */
function configOverrides(args: readonly string[]): { values: Record<string, string>; unknownKey: boolean } {
  const values: Record<string, string> = {};
  let unknownKey = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    let raw: string | undefined;
    if (arg === '-c' || arg === '--config') raw = args[i + 1];
    else if (arg.startsWith('--config=')) raw = arg.slice('--config='.length);
    else if (arg.startsWith('-c=')) raw = arg.slice(3);
    if (raw === undefined) continue;
    const eq = raw.indexOf('=');
    const key = (eq < 0 ? raw : raw.slice(0, eq)).trim();
    if (key === 'sandbox_mode' || key === 'approval_policy') {
      if (eq >= 0) values[key] = unquote(raw.slice(eq + 1));
      else unknownKey = true;
    } else if (/sandbox|approval|permission|bypass|danger/i.test(key)) {
      unknownKey = true;
    }
  }
  return { values, unknownKey };
}

const hasDangerousFlag = (args: readonly string[]): boolean =>
  args.some((arg) => DANGEROUS_FLAGS.has(arg) || [...DANGEROUS_FLAGS].some((flag) => arg.startsWith(`${flag}=`)));

/** Harness families whose permission flags this module models. Any other family is never relaunched unattended. */
const MODELLED_FAMILIES = new Set(['claude', 'codex']);
const profileFamily = (profile: unknown): string => String(profile).split('-')[0];

/**
 * The permission posture a launch will run under, layered like the spawn path: config default, then
 * project settings, persona, the launch harness's own routing compatibility and finally explicit CLI
 * flags. Only the launch's own harness is read (a Claude launch ignores Codex defaults and `-c`, which
 * is Claude's `--continue`); a harness that is not modelled yields `dangerous`, so it stays in Done.
 */
export function resolveLaunchPermissionIntent(input: PermissionSources): LaunchPermissionIntent {
  const args = input.request.extraArgs ?? [];
  const family = profileFamily(input.request.profile);
  const modelled = MODELLED_FAMILIES.has(family);
  const compat = [(input.request.harnessRouting?.byAdapter as Record<string, { compatibility?: unknown } | undefined> | undefined)?.[family]?.compatibility]
    .filter((entry): entry is NonNullable<typeof entry> => !!entry) as Array<{ permissionMode?: string; codexSandbox?: string; codexApproval?: string }>;
  const layered = (pick: (source: { permissionMode?: string; codexSandbox?: string; codexApproval?: string }) => string | undefined,
    base: string | undefined): string => {
    let value = base;
    for (const source of [input.projectSettings, input.persona, ...compat]) {
      const next = source ? pick(source) : undefined;
      if (next) value = next;
    }
    return value ?? 'default';
  };
  const isCodex = family === 'codex';
  const overrides = isCodex ? configOverrides(args) : { values: {} as Record<string, string>, unknownKey: false };
  const permissionMode = family === 'claude'
    ? flagValue(args, ['--permission-mode']) ?? layered((s) => s.permissionMode, input.config?.defaultPermissionMode)
    : 'default';
  const codexSandbox = isCodex
    ? flagValue(args, ['--sandbox', '-s']) ?? overrides.values.sandbox_mode
      ?? layered((s) => s.codexSandbox, input.config?.defaultCodexSandbox)
    : 'default';
  const codexApproval = isCodex
    ? flagValue(args, ['--ask-for-approval', '-a']) ?? overrides.values.approval_policy
      ?? layered((s) => s.codexApproval, input.config?.defaultCodexApproval)
    : 'default';
  const dangerous = !modelled
    || hasDangerousFlag(args)
    || overrides.unknownKey
    || /yolo|bypass|danger/i.test(String(input.request.profile))
    || permissionMode === 'bypassPermissions'
    || codexSandbox === 'danger-full-access'
    || codexApproval === 'never';
  return { permissionMode, codexSandbox, codexApproval, dangerous };
}

/**
 * True when `current` lets the agent do more than `stored` did, or either side is bypass-style. A missing
 * snapshot, or a value outside the known rank tables on either side, counts as widened: an unrecognised
 * posture is never compared.
 */
export function isPermissionWidened(stored: LaunchPermissionIntent | undefined, current: LaunchPermissionIntent): boolean {
  if (!stored || stored.dangerous || current.dangerous) return true;
  const known = (table: Record<string, number>, value: string): boolean => Object.prototype.hasOwnProperty.call(table, value);
  const pairs: Array<[Record<string, number>, string, string]> = [
    [PERMISSION_RANK, stored.permissionMode, current.permissionMode],
    [SANDBOX_RANK, stored.codexSandbox, current.codexSandbox],
    [APPROVAL_RANK, stored.codexApproval, current.codexApproval]
  ];
  return pairs.some(([table, was, now]) => !known(table, was) || !known(table, now) || table[now] > table[was]);
}

/**
 * Persona whose settings a launch applies: the explicit persona, else the framework persona built from
 * `frameworkIds` (what `host.launchAuthorizedTerminal` does). The one resolver shared by the launch-time
 * snapshot and the current-intent check, so both read the same inputs.
 */
export function resolveRequestFrameworkPersona<P>(
  req: Pick<CreateTerminalRequest, 'personaId' | 'frameworkIds' | 'prompt' | 'extraArgs'>,
  resolveFramework: (frameworkIds: string[], includeInitialPrompt: boolean) => P | undefined
): P | undefined {
  if (req.personaId || !req.frameworkIds?.length) return undefined;
  const userGaveTask = !!(req.prompt?.trim() || req.extraArgs?.length);
  return resolveFramework(req.frameworkIds, !userGaveTask);
}

export function resolveRequestPersona<P extends { id: string }>(
  req: Pick<CreateTerminalRequest, 'personaId' | 'frameworkIds' | 'prompt' | 'extraArgs'>,
  personas: readonly P[],
  resolveFramework: (frameworkIds: string[], includeInitialPrompt: boolean) => P | undefined
): P | undefined {
  return req.personaId ? personas.find((p) => p.id === req.personaId) : resolveRequestFrameworkPersona(req, resolveFramework);
}

/**
 * The unattended-relaunch gate shared by the lister and the `terminals.restore` handler: a Squad member or
 * a project that asks for approval is never launched unattended, nor is a widened permission posture.
 */
export async function unattendedSkipReason(
  entry: RestoreCapability,
  project: Project,
  deps: Pick<OpenAtQuitListerDeps, 'launchApproval' | 'resolveCurrentIntent'>
): Promise<OpenAtQuitSkipReason | undefined> {
  if (entry.request.cohort || (await deps.launchApproval(project.id)) !== 'direct') return 'needs-approval';
  const current = await deps.resolveCurrentIntent(entry.request, project);
  return isPermissionWidened(entry.permissionIntent, current) ? 'permissions-broader' : undefined;
}

// ----- lister -------------------------------------------------------------------------------------

export interface RestoreLedger {
  listOpenAtQuit(now?: number): RestoreCapability[];
  clearOpenAtQuit(id: string): boolean;
  clearAllOpenAtQuit(): number;
  findSession(sessionId: string): RestoreCapability | undefined;
  pendingOpenAtQuit: { add(id: string): void; remove(id: string): void; has(id: string): boolean };
}

export interface OpenAtQuitListerDeps {
  ledger: RestoreLedger;
  isCliFriendlyMode(): boolean;
  listProjects(): Project[];
  liveSessionIds(): string[];
  /** Current permission posture of this request, re-resolved from the settings in force now. */
  resolveCurrentIntent(request: CreateTerminalRequest, project: Project): Promise<LaunchPermissionIntent>;
  /** Project launch-approval policy; `review` means a person must approve a launch first. */
  launchApproval(projectId: string): Promise<'review' | 'direct' | undefined>;
  /** True when the real path sits under an app-managed worktree or workspace root. */
  isWithinTrustedWorkspace(realPath: string): boolean;
  realpath?(path: string): string;
  now?: () => number;
}

const EMPTY: OpenAtQuitCandidates = Object.freeze({
  candidates: [], skippedNoSession: 0, skippedOther: 0, removedProject: 0, skipped: []
}) as OpenAtQuitCandidates;

const emptyResult = (): OpenAtQuitCandidates => ({ ...EMPTY, candidates: [], skipped: [] });

/**
 * Builds the batch of agents to relaunch. Every decision is main's (rules 1, 2): the renderer only
 * receives ids to hand back to `terminals.restore`. Clears the marker of everything not in the batch and
 * holds the batch in the pending set so retention cannot trim it before it is consumed.
 */
export async function listOpenAtQuitCandidates(deps: OpenAtQuitListerDeps): Promise<OpenAtQuitCandidates> {
  const { ledger } = deps;
  if (!deps.isCliFriendlyMode()) {
    ledger.clearAllOpenAtQuit();
    return emptyResult();
  }
  const realpath = deps.realpath ?? ((path: string) => realpathSync(path));
  const projects = new Map(deps.listProjects().map((project) => [project.id, project]));
  const result = emptyResult();
  const skip = (entry: RestoreCapability, reason: OpenAtQuitSkipReason): void => {
    ledger.clearOpenAtQuit(entry.id);
    result.skipped.push({ capabilityId: entry.id, reason });
    if (reason === 'no-session') result.skippedNoSession += 1;
    else result.skippedOther += 1;
  };

  const liveKeys = new Set<string>();
  for (const id of deps.liveSessionIds()) {
    const live = ledger.findSession(id);
    const key = live ? capabilityConversationKey(live) : undefined;
    if (key) liveKeys.add(key);
  }

  const passed: Array<{ entry: RestoreCapability; key: string }> = [];
  for (const entry of ledger.listOpenAtQuit((deps.now ?? Date.now)())) {
    const projectId = entry.request?.projectId;
    const project = projectId ? projects.get(projectId) : undefined;
    if (!project) {
      ledger.clearOpenAtQuit(entry.id);
      result.removedProject += 1;
      continue;
    }
    if (!isKeepableCapability(entry)) { ledger.clearOpenAtQuit(entry.id); continue; }
    if (project.remote) { skip(entry, 'unavailable'); continue; }
    const key = capabilityConversationKey(entry);
    if (!key) { skip(entry, 'no-session'); continue; }
    // Already open in this launch (a tmux survivor, or the user resumed it first): nothing to restore.
    if (liveKeys.has(key)) { ledger.clearOpenAtQuit(entry.id); continue; }
    const folder = checkFolder(entry.request, project, realpath, deps.isWithinTrustedWorkspace);
    if (!folder) { skip(entry, 'folder-unavailable'); continue; }
    const blocked = await unattendedSkipReason(entry, project, deps);
    if (blocked) { skip(entry, blocked); continue; }
    passed.push({ entry, key });
  }

  // One entry per conversation (newest wins), newest 20, then oldest first for stable tab order.
  const newestFirst = passed.sort((a, b) => b.entry.createdAt - a.entry.createdAt);
  const seen = new Set<string>();
  const batch: RestoreCapability[] = [];
  for (const { entry, key } of newestFirst) {
    if (seen.has(key) || batch.length >= OPEN_AT_QUIT_MAX) { ledger.clearOpenAtQuit(entry.id); continue; }
    seen.add(key);
    batch.push(entry);
  }
  batch.reverse();
  for (const entry of batch) {
    ledger.pendingOpenAtQuit.add(entry.id);
    result.candidates.push({
      capabilityId: entry.id,
      projectId: entry.request.projectId,
      title: entry.sessionTitle ?? entry.request.title ?? String(entry.sessionProfile ?? entry.request.profile),
      profile: (entry.sessionProfile ?? entry.request.profile) as LaunchProfileId
    });
  }
  return result;
}

/**
 * Rule 2: the working folder is a trust anchor only after its real path sits inside the registered
 * Project, its `.worktrees`, or an app-managed workspace root. A request with no folder must not ask for a
 * new isolated checkout, because a relaunch would mint a different one and lose the conversation.
 */
function checkFolder(
  request: CreateTerminalRequest,
  project: Project,
  realpath: (path: string) => string,
  isWithinTrustedWorkspace: (realPath: string) => boolean
): boolean {
  try {
    const root = realpath(project.path);
    if (!request.cwd) {
      return !(request.worktree || request.isolateScratch || (request.workspace && request.workspace.kind !== 'unmanaged'));
    }
    const real = realpath(request.cwd);
    return isWithin(real, root) || isWithin(real, `${root}/.worktrees`) || isWithinTrustedWorkspace(real);
  } catch {
    return false;
  }
}
