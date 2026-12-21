// @ts-nocheck
import { productHandle, safeProductHandle } from './shared-product-registration.js';
import { IPC } from '@zana-ai/zcc-desktop-contract';
import { ctx } from './ctx.js';
import { store } from '@zana-ai/zcc-server/services/projects/store';
import { listLocalTmuxSessionIds, verifyTmux } from '@zana-ai/zcc-host-daemon/tmux';
import { listKeptTombstones, listRememberedTombstones } from '@zana-ai/zcc-host-daemon/remembered-sessions';
import { CliPlanWatcher } from '@zana-ai/zcc-host-daemon/harness/cli-plan-watch';
import { isRepliable } from '../menu.js';
import {
  lifecycleClaimOps,
  reconnectCapabilityLaunch,
  restoreCapabilityLaunch,
  type RestoreLaunchInput
} from '../terminal-restore-launch.js';
import { app } from 'electron';
import { isTerminalExecutionState } from '@zana-ai/zcc-server/services/execution/store';
import { restartSquadWorkerCard } from '../squad-worker-card-restart.js';
import type { SessionStats } from '@zana-ai/zcc-host-daemon/harness/claude/transcript-reader';
import { isCliFriendlyMode } from '@zana-ai/zcc-domain/product';
import { capabilityConversationKey } from '@zana-ai/zcc-host-daemon/remembered-sessions';
import { listOpenAtQuitCandidates, resolveLaunchPermissionIntent, resolveRequestPersona, unattendedSkipReason } from '../open-at-quit.js';
import type { CatchUpSummaryResult, CreateTerminalRequest, LaunchProfileId, MenubarReplyResult, Result, TerminalSession } from '@zana-ai/zcc-domain/product';

interface MenubarFocusDeps {
  ptys: { getSession(id: string): { projectId: string } | null | undefined };
  showMainWindow(): void;
  ensureMainWindowReady(): Promise<boolean>;
  openMenubarThread(agentId: string, projectId: string): Promise<{ ok: boolean; reason?: string } | null | undefined>;
  logMainError(context: string, error: unknown): void;
  sendToMainWindow(channel: string, ...args: unknown[]): Promise<boolean>;
  menubar?: { hide(): void } | null;
}

export async function focusMenubarAgent(
  deps: MenubarFocusDeps,
  kind: 'cli' | 'thread',
  agentId: string,
  projectId: string
): Promise<void> {
  if (kind === 'thread') {
    deps.showMainWindow();
    if (!await deps.ensureMainWindowReady()) {
      deps.logMainError('menubar focus thread', 'main renderer did not become ready');
      return;
    }
    const result = await deps.openMenubarThread(agentId, projectId);
    if (!result?.ok) {
      deps.logMainError('menubar focus thread', result?.reason ?? 'thread unavailable');
      return;
    }
    deps.menubar?.hide();
    return;
  }
  const session = deps.ptys.getSession(agentId);
  if (!session || session.projectId !== projectId) return;
  deps.menubar?.hide();
  deps.showMainWindow();
  await deps.sendToMainWindow('app:focusSession', agentId, projectId);
}

/** Maps the named launch input onto `launchAuthorizedTerminal`'s positional signature. */
function launchRestoredTerminal(input: RestoreLaunchInput): Promise<Result<TerminalSession>> {
  return ctx.launchAuthorizedTerminal(
    input.request,
    input.principal,
    input.spawnOpts,
    input.teamId,
    undefined,
    undefined,
    undefined,
    undefined,
    input.legacyPersonaFacetCompatibility,
    undefined,
    input.followUpExecutionId
  );
}

function cliPlanSessionId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length < 128 ? value : null;
}

function allowedRootsForCliPlan(session: { projectId: string; cwd: string }): string[] {
  const project = store.listProjects().find((p) => p.id === session.projectId);
  if (!project || project.remote) return [];
  return session.cwd && session.cwd !== project.path
    ? [project.path, session.cwd]
    : [project.path];
}

/** Main-owned approval and permission-posture inputs for an unattended relaunch, read from the settings in force now. */
function unattendedGateDeps() {
  return {
    resolveCurrentIntent: async (request: CreateTerminalRequest, project: { id: string }) => resolveLaunchPermissionIntent({
      request,
      config: store.getConfig(),
      projectSettings: await ctx.getAuthoritativeProjectSettings(project.id),
      persona: resolveRequestPersona(request, ctx.personas.list(), ctx.resolveFrameworkPersona)
    }),
    launchApproval: async (projectId: string) => (await ctx.getAuthoritativeProjectSettings(projectId))?.launchApproval ?? 'direct'
  };
}

export function registerTerminalsIpc(): void {
  const cliPlanWatcher = new CliPlanWatcher({
    getSession: (id) => ctx.ptys.getSession(id),
    allowedRootsFor: allowedRootsForCliPlan,
    homedir: () => app.getPath('home'),
    emit: (sessionId, snapshot) => ctx.safeSend(IPC.terminals.onCliPlan, sessionId, snapshot)
  });
  ctx.ptys.on('exit', (sessionId) => cliPlanWatcher.onSessionExit(sessionId));

  safeProductHandle(IPC.terminals.list, (projectId: string) => ctx.ptys.list(projectId), () => []);
  safeProductHandle(
    IPC.terminals.verifyTmux,
    () => verifyTmux(),
    () => ({ installed: false, installHint: 'brew install tmux' })
  );
  safeProductHandle(
    IPC.terminals.listTmuxRestoreCandidates,
    async () => {
      const liveTmuxIds = new Set(await listLocalTmuxSessionIds());
      return ctx.restoreCapabilities.list()
        .filter((capability) => capability.sessionId && liveTmuxIds.has(capability.sessionId))
        .map((capability) => ({
          capabilityId: capability.id,
          projectId: capability.request.projectId
        }));
    },
    () => []
  );
  safeProductHandle(
    IPC.terminals.listRememberedSessions,
    async () => {
      const liveTmuxIds = new Set(await listLocalTmuxSessionIds());
      const livePtyIds = new Set(ctx.ptys.listAll().map((session: { id: string }) => session.id));
      const knownProjectIds = new Set(store.listProjects().map((project) => project.id));
      return listRememberedTombstones(ctx.restoreCapabilities.list(), {
        liveTmuxIds,
        livePtyIds,
        knownProjectIds
      });
    },
    () => []
  );
  // Not gated on CLI-friendly mode (D11): cards kept while the mode was on stay visible after it is
  // turned off. Read-only; main filters, the renderer only receives tombstones.
  safeProductHandle(
    IPC.terminals.listKeptFinishedSessions,
    async () => {
      const liveTmuxIds = new Set(await listLocalTmuxSessionIds());
      const livePtyIds = new Set(ctx.ptys.listAll().map((session: { id: string }) => session.id));
      const knownProjectIds = new Set(store.listProjects().map((project) => project.id));
      return listKeptTombstones(ctx.restoreCapabilities.list(), { liveTmuxIds, livePtyIds, knownProjectIds });
    },
    () => []
  );
  // #855: agents open at the last quit. Deliberately NOT in SHARED_PRODUCT_METHODS, so plugins, remote
  // clients and agent terminals cannot call it. One-shot per app launch: renderer reloads and window
  // reopens get an empty result, so nothing is ever relaunched twice.
  let openAtQuitListed = false;
  safeProductHandle(
    IPC.terminals.listOpenAtQuitCandidates,
    async () => {
      const empty = { candidates: [], skippedNoSession: 0, skippedOther: 0, removedProject: 0, skipped: [] };
      if (openAtQuitListed) return empty;
      openAtQuitListed = true;
      return listOpenAtQuitCandidates({
        ledger: ctx.restoreCapabilities,
        isCliFriendlyMode: () => isCliFriendlyMode(store.getConfig()),
        listProjects: () => store.listProjects(),
        liveSessionIds: () => ctx.ptys.listAll().map((session: { id: string }) => session.id),
        ...unattendedGateDeps(),
        isWithinTrustedWorkspace: (realPath) => ctx.isWithinTrustedWorkspace(realPath)
      });
    },
    () => ({ candidates: [], skippedNoSession: 0, skippedOther: 0, removedProject: 0, skipped: [] })
  );
  productHandle(
    IPC.terminals.create,
    // Async: an isolated-worktree launch mints its checkout first (git is async),
    // then the resolved request flows through the SAME synchronous confined-create
    // gate. A non-worktree launch skips the git step entirely (resolver returns the
    // request unchanged), so the common path is unchanged.
    async (req: CreateTerminalRequest): Promise<Result<unknown>> => {
      const resolved = await ctx.resolveWorktreeForRequest(ctx.sanitizeRendererTerminalRequest(req));
      return resolved.ok ? ctx.createInteractiveTerminal(resolved.value) : resolved;
    }
  );
  productHandle(
    IPC.terminals.restore,
    async (input: { capabilityId?: string; legacyRequest?: CreateTerminalRequest }): Promise<Result<TerminalSession>> => {
      // A Squad worker seat is only ever relaunched by main's restarter (it rebinds slot and run);
      // a renderer-driven restore would make a cohort-carrying lookalike the run ignores.
      // Fails closed: a store without `get` cannot prove the capability is not a worker seat.
      if (input.capabilityId && typeof ctx.restoreCapabilities.get !== 'function') {
        return { ok: false, code: 'DENIED', message: 'restore capability unavailable or already reserved' };
      }
      const wanted = input.capabilityId
        ? ctx.restoreCapabilities.get(input.capabilityId)?.request?.cohort
        : input.legacyRequest?.cohort;
      if (wanted?.role === 'worker' && wanted.executionId) {
        return { ok: false, code: 'DENIED', message: 'a Squad worker cannot be restored outside its run' };
      }
      const reserved = input.capabilityId ? ctx.restoreCapabilities.reserve(input.capabilityId) : undefined;
      if (reserved) {
        const capabilityId = reserved.capability.id;
        // Marker-agnostic otherwise: whatever the outcome, the open-at-quit marker and pending hold end here.
        const settle = () => {
          ctx.restoreCapabilities.pendingOpenAtQuit?.remove(capabilityId);
          ctx.restoreCapabilities.clearOpenAtQuit?.(capabilityId);
        };
        // Same conversation already open (user resumed between listing and now, or a tmux survivor):
        // a second launch would fork it. The capability stays a Done card.
        const key = capabilityConversationKey(reserved.capability);
        if (key && ctx.ptys.listAll().some((live: { id: string }) =>
          live.id !== reserved.capability.sessionId && capabilityConversationKey(ctx.restoreCapabilities.findSession(live.id) ?? {}) === key)) {
          ctx.restoreCapabilities.release(capabilityId, reserved.reservationId);
          settle();
          return { ok: false, code: 'DENIED', message: 'this conversation is already open' };
        }
        // An open-at-quit relaunch is unattended: re-run the lister's gate right before launch, because
        // settings or the project's launch approval may have changed since it was listed.
        if (ctx.restoreCapabilities.pendingOpenAtQuit?.has?.(capabilityId)) {
          const project = store.listProjects().find((p) => p.id === reserved.capability.request?.projectId);
          let blocked: string | undefined = project ? undefined : 'unavailable';
          if (project) {
            try { blocked = await unattendedSkipReason(reserved.capability, project, unattendedGateDeps()); } catch { blocked = 'unavailable'; }
          }
          if (blocked) {
            ctx.restoreCapabilities.release(capabilityId, reserved.reservationId);
            settle();
            return {
              ok: false,
              code: 'DENIED',
              message: blocked === 'permissions-broader'
                ? 'not relaunched: its permissions are now broader than when it ran'
                : blocked === 'needs-approval'
                  ? 'not relaunched: this project needs approval before launching'
                  : blocked === 'folder-unavailable'
                    ? 'not relaunched: its working folder is no longer available'
                    : 'not relaunched: it could not be reopened'
            };
          }
        }
        try {
          return await restoreCapabilityLaunch({
            capability: reserved.capability,
            reservationId: reserved.reservationId,
            reservations: ctx.restoreCapabilities,
            followUp: lifecycleClaimOps((capability) => ctx.restoreSquadWorktreeFollowUpClaim(capability)),
            resolveWorktree: (request) => ctx.resolveWorktreeForRequest(request),
            restorePrincipal: (capability) => ctx.restorePrincipal(capability),
            isTeamWorkerRestore: (request) => ctx.isTeamWorkerRestore(request),
            launch: launchRestoredTerminal
          });
        } finally {
          settle();
        }
      }
      if (input.capabilityId) {
        return { ok: false, code: 'DENIED', message: 'restore capability unavailable or already reserved' };
      }
      if (!input.legacyRequest) {
        return { ok: false, code: 'DENIED', message: 'restore capability not found' };
      }
      const resolved = await ctx.resolveWorktreeForRequest(
        ctx.sanitizeRendererTerminalRequest(input.legacyRequest)
      );
      return resolved.ok
        ? ctx.launchAuthorizedTerminal(resolved.value, { kind: 'interactive-user', id: 'restore:legacy-confirmed' })
        : resolved;
    }
  );
  // Wake-from-sleep reconnect for a remote tab whose local `ssh` proxy died when
  // the machine slept. Re-authorizes the project (Rule 1 — the renderer supplies
  // only ids; main confirms the project exists AND is remote) and spawns a fresh
  // local pty that RE-ATTACHES the still-live `cc-<oldSessionId>` tmux session on
  // the box (attach-or-create), resuming the transcript if that session is gone.
  productHandle(
    IPC.terminals.reconnectRemote,
    async (input: {
      capabilityId?: string;
      legacy?: { projectId: string; profile: LaunchProfileId; sessionId: string };
    }): Promise<Result<TerminalSession>> => {
      const legacyReconnect = !input.capabilityId && !!input.legacy;
      let reserved = input.capabilityId ? ctx.restoreCapabilities.reserve(input.capabilityId) : undefined;
      let capability = reserved?.capability;
      if (input.capabilityId && !capability) {
        return { ok: false, code: 'DENIED', message: 'reconnect capability unavailable or already reserved' };
      }
      if (!capability && input.legacy) {
        const stored = ctx.restoreCapabilities.findExitedSession(input.legacy);
        reserved = stored ? ctx.restoreCapabilities.reserve(stored.id) : undefined;
        capability = reserved?.capability;
        if (!capability) {
          return { ok: false, code: 'DENIED', message: 'legacy reconnect target not found or identity mismatch' };
        }
      }
      if (!capability) return { ok: false, code: 'DENIED', message: 'reconnect capability not found' };
      if (!reserved) return { ok: false, code: 'DENIED', message: 'reconnect capability reservation unavailable' };
      const release = () => {
        ctx.restoreCapabilities.release(capability.id, reserved.reservationId);
      };
      const project = store.listProjects().find((p) => p.id === capability.request.projectId);
      if (!project) {
        release();
        return { ok: false, code: 'NOT_FOUND', message: 'project not found' };
      }
      // Reconnect is a remote-only affordance: a local session has no detached
      // tmux agent to re-attach, so refuse rather than spawn a bogus duplicate.
      if (!project.remote) {
        release();
        return { ok: false, code: 'NOT_FOUND', message: 'project is not remote' };
      }
      if (!capability.remoteTmuxId) {
        release();
        return { ok: false, code: 'DENIED', message: 'reconnect capability has no remote tmux target' };
      }
      return reconnectCapabilityLaunch({
        capability,
        reservationId: reserved.reservationId,
        reservations: ctx.restoreCapabilities,
        followUp: lifecycleClaimOps((claimed) => ctx.restoreSquadWorktreeFollowUpClaim(claimed)),
        legacy: legacyReconnect,
        launch: launchRestoredTerminal
      });
    }
  );
  safeProductHandle(
    IPC.terminals.write,
    (id: string, data: string) => ctx.ptys.write(id, data),
    () => undefined
  );
  safeProductHandle(
    IPC.terminals.reply,
    // Surface the delivery verdict to the renderer: `ctx.ptys.reply` returns false
    // when no live pty matches (the agent already exited), so the inbox reply
    // box can report a dead session instead of silently claiming success.
    async (id: string, text: string) => {
      const session = ctx.ptys.getSession(id);
      if (!session) return ctx.ptys.reply(id, text);
      // Main admits against its own session record; the renderer only names the session.
      const refusal = await ctx.admitPtyDispatch({ sessionId: id, projectId: session.projectId, entry: 'reply', origin: 'user', promptText: text });
      return refusal ? false : ctx.ptys.reply(id, text);
    },
    () => false
  );
  safeProductHandle(
    IPC.terminals.resize,
    (id: string, cols: number, rows: number) => ctx.ptys.resize(id, cols, rows),
    () => undefined
  );
  safeProductHandle(
    IPC.terminals.close,
    (id: string, options?: { keepResumable?: unknown }) =>
      // Rule 1: main honours the keep flag only while CLI-friendly mode is on in its own config.
      ctx.terminateSession(id, true, {
        keepResumable: options?.keepResumable === true && isCliFriendlyMode(store.getConfig())
      }),
    () => false
  );
  safeProductHandle(IPC.terminals.backlog, (id: string) => ctx.ptys.getBacklog(id), () => '');
  safeProductHandle(
    IPC.terminals.summarizeIdle,
    // Read-only "Summarize" board action: the agents stay RUNNING, so the digest
    // reads "Caught up on N agents", not "Closed N idle agents".
    (projectId: string, sessionIds: string[]) =>
      ctx.closeSummary.summarize(projectId, sessionIds, { closing: false }),
    () => ({ summarized: 0 })
  );
  safeProductHandle(
    IPC.terminals.closeFollowup,
    (projectId: string, sessionIds: string[]) =>
      // "Wrap up before closing" (Experimental): ask the agents to wrap up first; off = today's summary.
      store.getConfig().closeWrapUpEnabled === true
        ? ctx.wrapUpClose.run(projectId, sessionIds)
        : ctx.closeSummary.summarizeAndFollowUp(projectId, sessionIds),
    // A failed summary/follow-up must not block the close the renderer does next.
    () => ({ summarized: 0, followedUp: 0 })
  );
  safeProductHandle(
    IPC.terminals.summarizeSession,
    (projectId: string, sessionId: string) => ctx.closeSummary.summarizeOne(projectId, sessionId),
    // Mirror the renderer's other failure reasons so a thrown handler still
    // toasts something sensible rather than a generic IPC error.
    () => ({ ok: false as const, reason: 'summary-failed' as const })
  );
  safeProductHandle(
    IPC.terminals.restartSquadWorker,
    // Rule 1: the renderer sends only a session id; slot, run and authorization come from main.
    (sessionId: string) => restartSquadWorkerCard({
      getSession: (id) => ctx.ptys.getSession(id),
      listLifecycleRecords: () => ctx.teamLifecycle.list(),
      launchIsClosing: (recordId) => ctx.teamLifecycle.launchIsClosing(recordId),
      getExecution: async (projectId, executionId) => {
        const record = await ctx.executionStore.getInProject(projectId, executionId);
        return record && {
          state: record.state, callerPrincipalId: record.callerPrincipalId, teamLaunchRequestId: record.teamLaunchRequestId
        };
      },
      isTerminalExecutionState: (state) => isTerminalExecutionState(state),
      respawnExited: async (recordId, slotId) => {
        const result = await ctx.squadWorkerRespawner.respawn(recordId, slotId);
        return result.ok ? { ok: true as const } : { ok: false as const, message: result.message };
      },
      restart: (id, opts) => ctx.squadWorkerRestarter.restart(id, opts)
    }, sessionId),
    () => ({ ok: false as const, reason: 'restart-failed' })
  );
  safeProductHandle(
    IPC.terminals.sessionStats,
    async (projectId: string, sessionId: string): Promise<SessionStats | null> => {
      // Rule 1: authorize from main's OWN session record, never renderer input.
      // A stale/foreign id (session died, or projectId doesn't own it) → null.
      const session = ctx.ptys.getSession(sessionId);
      if (!session) {
        const exited = ctx.exitedSessionStats.get(sessionId);
        if (!exited || exited.projectId !== projectId) return null;
        return exited.pending ? exited.pending : exited.stats;
      }
      if (session.projectId !== projectId) return null;
      return ctx.readLiveSessionStats(session);
    },
    () => null
  );
  safeProductHandle(
    IPC.terminals.generateCatchUpSummary,
    async (projectId: string, sessionId: string): Promise<CatchUpSummaryResult> => {
      // Re-validate that sessionId belongs to projectId (CLAUDE.md #1) before
      // reading its transcript / running the LLM. A stale/foreign id is rejected.
      const session = ctx.ptys.getSession(sessionId);
      if (!session || session.projectId !== projectId) {
        return {
          sessionId,
          projectId,
          ok: false,
          text: '',
          error: 'ineligible',
          ms: 0,
          generatedAt: Date.now(),
          trigger: 'idle'
        };
      }
      // Delegate to the service's on-demand generateOne method, which bypasses
      // the dwell timer and one-shot gate (the caller wants the latest state NOW).
      return ctx.catchUpSummary.generateOne(sessionId);
    },
    // Fallback on handler throw (should never happen — generateOne never throws).
    (): CatchUpSummaryResult => ({
      sessionId: '',
      projectId: '',
      ok: false,
      text: '',
      error: 'handler-failed',
      ms: 0,
      generatedAt: Date.now(),
      trigger: 'idle'
    })
  );
  safeProductHandle(
    IPC.terminals.clearAgentBlocked,
    (projectId: string, sessionId: string): boolean => {
      // Rule 1: authorize from main's OWN session record, never renderer input.
      // A stale/foreign id (session died, or projectId doesn't own it) is a no-op.
      const session = ctx.ptys.getSession(sessionId);
      if (!session || session.projectId !== projectId) return false;
      // Drop the sticky "blocked / Needs you" overlay — the same transition the
      // Stop hook performs when a turn ends. The resolved state falls back to the
      // latest OSC reading (typically idle), so the agent re-tags as Idle.
      ctx.agentStatus.clearBlocked(sessionId);
      return true;
    },
    () => false
  );
  safeProductHandle(
    IPC.terminals.setHeadless,
    (id: string, headless: boolean) => ctx.ptys.setHeadless(id, headless),
    () => null
  );
  safeProductHandle(
    IPC.terminals.setHeartbeat,
    (id: string, on: boolean) => {
      // Cancel any armed nudge immediately when turning OFF, so "off" takes
      // effect at once rather than after the live timer elapses (it would
      // self-cancel at the eligibility re-check, but a lingering timer is
      // surprising). Set the per-agent flag FIRST, then — when turning ON — arm
      // right away if the agent is already idle: the operator typically enables
      // Heartbeat on an agent they can see is already sitting idle, and
      // observe() only arms on the working→idle edge, which won't recur for an
      // already-idle session. Without this, "on" would silently never nudge.
      if (!on) ctx.heartbeat.cancel(id);
      const result = ctx.ptys.setHeartbeat(id, on);
      if (on) ctx.heartbeat.armIfIdle(id);
      return result;
    },
    () => null
  );
  safeProductHandle(
    IPC.terminals.setActiveSession,
    (id: string | null) => {
      // Advisory only — record which tab is foreground so auto-close-idle can
      // spare it. Never authorizes a close, so an unchecked id is harmless: a
      // forged value can only ever SPARE a session, never reach into another
      // project (Rule 1). Normalize anything non-string to null.
      ctx.activeForegroundSessionId = typeof id === 'string' ? id : null;
    },
    () => undefined
  );
  safeProductHandle(
    IPC.terminals.setFavorites,
    (keys: string[]) => {
      // Advisory only — record which agents the user has starred so
      // auto-close-idle can spare them. Never authorizes a close, so an unchecked
      // list is harmless: a forged key can only ever SPARE a session, never reach
      // into another project (Rule 1). Normalize anything non-array to empty.
      ctx.favoriteAgentKeys = new Set(Array.isArray(keys) ? keys.filter((k) => typeof k === 'string') : []);
      // Re-arm any now-eligible idle agent — un-starring an already-idle agent
      // should let the timer reclaim it without waiting for a working→idle cycle.
      // (armAllIdle re-checks eligibility, so a still-starred agent stays spared;
      // a newly-starred armed timer simply bails at fire via the eligible() gate.)
      ctx.autoCloseIdle.armAllIdle();
      // The popover renders a pin per starred agent — keep it in step.
      ctx.menubar?.refresh();
    },
    () => undefined
  );
  // ----- menu-bar popover (macOS frameless card; behind ctx.menubarPopoverEnabled) --
  // The popover renderer is a thin, read-only view: it asks for a snapshot on
  // mount and calls these action verbs, each authorized from main's own state
  // (Rule 1). A no-op-shaped result keeps every call safe if the controller
  // failed to construct.
  safeProductHandle(
    IPC.menubar.request,
    async () =>
      await ctx.menubar?.refreshData() ?? {
        agents: [],
        needsYou: 0,
        working: 0,
        scheduleCount: 0,
        nextRunAt: null,
        theme: ctx.resolveTheme()
      },
    () => ({
      agents: [],
      needsYou: 0,
      working: 0,
      scheduleCount: 0,
      nextRunAt: null,
      theme: 'dark' as const
    })
  );
  const focusAgent = (kind: 'cli' | 'thread', agentId: string, projectId: string) =>
    focusMenubarAgent(ctx, kind, agentId, projectId);
  safeProductHandle(
    IPC.menubar.focusAgent,
    focusAgent,
    () => undefined
  );
  safeProductHandle(
    IPC.menubar.focusSession,
    (sessionId: string, projectId: string) => focusAgent('cli', sessionId, projectId),
    () => undefined
  );
  safeProductHandle(
    IPC.menubar.setFavorite,
    (sessionId: string, favorite: boolean) => {
      // Toggle the pin using the SAME favorite-key scheme the sidebar star uses
      // (claudeSessionId ?? id), resolved from main's session record (Rule 1).
      const s = ctx.ptys.getSession(sessionId);
      if (!s) return;
      const key = s.claudeSessionId ?? sessionId;
      if (favorite) ctx.favoriteAgentKeys.add(key);
      else ctx.favoriteAgentKeys.delete(key);
      ctx.autoCloseIdle.armAllIdle();
      // Mirror the change into the renderer's persisted star set so the sidebar
      // and popover agree and it survives relaunch.
      ctx.safeSend('app:favoritesChanged', Array.from(ctx.favoriteAgentKeys));
      ctx.menubar?.refresh();
    },
    () => undefined
  );
  safeProductHandle<[string, string], MenubarReplyResult>(
    IPC.menubar.reply,
    async (sessionId: string, text: string) => {
      // Light-interaction WRITE path. Every gate is re-checked here from main's
      // OWN state — the popover's sessionId/text are untrusted lookup inputs,
      // never a capability (Rule 1).
      if (!ctx.menubarPopoverEnabled()) return { ok: false, reason: 'disabled' };
      const s = ctx.ptys.getSession(sessionId);
      if (!s || (s.status !== 'running' && s.status !== 'starting')) {
        return { ok: false, reason: 'ended' };
      }
      // Refuse background work — a glance-surface reply into a detached
      // scheduled/headless job (no visible terminal) would be surprising. Same
      // gate the snapshot's `repliable` hint advertises.
      if (!isRepliable(s)) return { ok: false, reason: 'background' };
      // Bound + sanitize: collapse CR/LF (the reply is ONE submission — reply()
      // appends its own Enter; embedded newlines would smuggle extra keypresses)
      // and cap the length so the write path can't be flooded from the menu bar.
      const clean = text.replace(/[\r\n]+/g, ' ').trim().slice(0, ctx.MENUBAR_REPLY_MAX_CHARS);
      if (!clean) return { ok: false, reason: 'empty' };
      const refusal = await ctx.admitPtyDispatch({ sessionId, projectId: s.projectId, entry: 'reply', origin: 'user', promptText: clean });
      if (refusal) return { ok: false, reason: 'ended' };
      const ok = ctx.ptys.reply(sessionId, clean);
      if (ok) ctx.menubar?.refresh();
      return { ok, reason: ok ? undefined : 'ended' };
    },
    () => ({ ok: false, reason: 'ended' })
  );
  safeProductHandle(
    IPC.menubar.open,
    async (view: 'dashboard' | 'agents' | 'settings' | 'scheduler') => {
      ctx.menubar?.hide();
      ctx.showMainWindow();
      if (view === 'agents') await ctx.sendToMainWindow('app:openAgents');
      else if (view === 'settings') await ctx.sendToMainWindow('app:openSettings');
      else if (view === 'scheduler') await ctx.sendToMainWindow('app:openScheduler');
      // 'dashboard' just shows the window (its default view).
    },
    () => undefined
  );
  safeProductHandle(
    IPC.menubar.hide,
    () => ctx.menubar?.hide(),
    () => undefined
  );
  safeProductHandle(
    IPC.menubar.quit,
    () => app.quit(),
    () => undefined
  );
  safeProductHandle(
    IPC.terminals.agentStatusSnapshot,
    // Seed the renderer with the DISPLAY state (an unreliable remote worker's
    // resting guess decays to `unknown`), matching the live `onAgentStatus`
    // emit so a reconnect can't show a state the live stream never would.
    () => ctx.agentStatus.snapshot().map(([id, state]: [string, string]) => [id, ctx.displayAgentState(id, state)]),
    () => []
  );
  safeProductHandle(
    IPC.terminals.agentStatusSince,
    (sinceSeq: number) => {
      // Validate sinceSeq in main (Rule 1) — coerce junk to 0 for a full replay/snapshot.
      if (!Number.isFinite(sinceSeq) || sinceSeq < 0) sinceSeq = 0;
      const replay = ctx.agentStatus.since(sinceSeq);
      // Apply the same display decay to both replay events and snapshot pairs so
      // the reconnect path is byte-consistent with the live `onAgentStatus` emit.
      if (replay.mode === 'replay') {
        return {
          ...replay,
          events: replay.events.map(([seq, id, state]: [number, string, string]) => [seq, id, ctx.displayAgentState(id, state)])
        };
      }
      return {
        ...replay,
        snapshot: replay.snapshot.map(([id, state]: [string, string]) => [id, ctx.displayAgentState(id, state)])
      };
    },
    () => ({ mode: 'snapshot' as const, snapshot: [], headSeq: 0 })
  );
  safeProductHandle(
    IPC.terminals.subagentSnapshot,
    () => ctx.agentStatus.subagentSnapshot(),
    () => []
  );
  safeProductHandle(
    IPC.terminals.subagentChildrenSnapshot,
    () => ctx.agentStatus.subagentChildSnapshot(),
    () => []
  );
  safeProductHandle(
    IPC.terminals.cliPlan,
    (sessionId: unknown) => {
      const id = cliPlanSessionId(sessionId);
      return id ? cliPlanWatcher.snapshot(id) : null;
    },
    () => null
  );
  safeProductHandle(
    IPC.terminals.cliPlanWatch,
    (sessionId: unknown) => {
      const id = cliPlanSessionId(sessionId);
      if (id) cliPlanWatcher.watch(id);
    },
    () => undefined
  );
  safeProductHandle(
    IPC.terminals.cliPlanUnwatch,
    (sessionId: unknown) => {
      const id = cliPlanSessionId(sessionId);
      if (id) cliPlanWatcher.unwatch(id);
    },
    () => undefined
  );
}
