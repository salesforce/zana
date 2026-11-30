import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Bot, Crown, PanelRight, Plus, Sparkles, Users } from 'lucide-react';
import type { AgentState, ExecutionBoardProjection, IdleTriageResult, TerminalSession } from '@zana-ai/zcc-domain/product';
import { useData, useUi, useAgentStatus, useIdleTriage, useTeams, usePersonas, openWhatsNewAll } from '@/store';
import { useThreads, type ThreadListItem } from '@/thread-store';
import { useEnsureThreads } from '@/hooks/useEnsureThreads';
import { getAgentSessionRoutePath, getThreadRoutePath, sessionIdFromPath, threadIdFromPath } from '@/lib/route-paths';
import { getScopedProjectId } from '@/lib/windowScope';
import { profileIcon } from '@/lib/profileIcon';
import { isRecentlyFinished } from '@/lib/sessionBuckets';
import { idleSurfacesToNeedsYou, partitionSquadMembers, executionNeedsAttention, type AgentCard } from '@/components/AgentBoard';
import { modernMemberCards } from '@/lib/modern-squad-members';
import { AgentLauncher } from '@/components/AgentLauncher';
import { ExecutionJobDetails } from '@/components/ExecutionJobDetails';
import { ThreadListEntry } from '@/components/ThreadListEntry';
import { ProviderIcon } from '@/components/thread/pickers/ProviderIcon';
import { FleetKindChip } from '@/components/FleetKindChip';
import { agentSessionTransport, modernSquadDescription, squadTransportClass, squadTransportKind, withModernSquadLabel } from '@/lib/squad-transport';
import { isVisibleThread, threadFleetItem } from '@/components/fleet-item';
import { threadStatusToAgentState } from '@/components/thread/thread-timeline-model';
import { useAgentCardActions, AgentCardMenu, clampMenuAnchor } from '@/components/agentCardActions';
import { useThreadCardActions, ThreadCardMenu, openThreadMenu } from '@/components/threadCardActions';
import { PromptModal } from '@/components/PromptModal';
import { ListPaneResizer } from '@/components/ListPaneResizer';
import { PluginNavRows } from '@/plugins/PluginNavRows';
import { PluginExclusiveThreadList, useActiveThreadList } from '@/plugins/PluginExclusiveThreadList';
import { usePaneContentSplitDrag } from '@/components/sidebar/useThreadRowSplitDrag';
import { usePaneContentSplitIndicator } from '@/components/sidebar/paneContentSplitIndicator';
import { SplitPaneMiniMap } from '@/components/sidebar/SplitPaneMiniMap';
import type { PaneContent } from '@/lib/split-layout';
import { groupSessionsByTeamRun } from '@/lib/teamRunOrganization';
import { squadWorkerVisibility, squadWorkerVisibilityText } from '@/lib/squad-worker-visibility';

/**
 * The Agents section's column-2 list pane. Column 3 under the Agents nav is the
 * cross-project {@link AgentsBoard} (wired in App.tsx).
 *
 * AgentsListPane lists all agents across every project grouped by liveness,
 * with a live "running for X", a state dot, and badges. Clicking a CLI-agent
 * row navigates to its session page in the split workspace (the same pattern
 * as a thread row). Kanban cards still open the inspector modal.
 */

interface AgentRow {
  session: TerminalSession;
  projectId: string;
  projectName: string;
  state: AgentState;
  /** Idle-triage verdict for this session, if the add-on has classified it.
   *  Only consulted when the "promote triaged agents" setting is on. */
  triage?: IdleTriageResult;
  /** Durable Job projection when this row is (or hosts) an execution-backed cohort. */
  execution?: ExecutionBoardProjection;
  /** Modern squad member: an ACP thread carrying its squad's cohort stamp. */
  modernThreadId?: string;
  /** The member's thread row, when listed, for thread-native actions. */
  modernThread?: ThreadListItem;
}

// Display priority: who needs attention first. Mirrors AGENT_STATE_RANK in the
// store but ordered for a top-to-bottom list (most urgent first).
const STATE_RANK: Record<AgentState, number> = {
  blocked: 0,
  working: 1,
  waiting: 1.5,
  idle: 2,
  done: 3,
  unknown: 4
};

const STATE_LABEL: Record<AgentState, string> = {
  blocked: 'Needs you',
  working: 'Working',
  idle: 'Idle',
  done: 'Done',
  unknown: 'Idle',
  waiting: 'Waiting for model'
};

/** Same predicate as `isBackgroundAgent` on the board. Scheduled/headless
 *  sessions never occupy the Needs you group. */
function isBackgroundSession(session?: Pick<TerminalSession, 'headless' | 'scheduled'>): boolean {
  return !!session?.headless || !!session?.scheduled;
}

/**
 * Does a side-list row belong in "Needs you"? Foreground `blocked` (a real
 * permission prompt / question) always does. Scheduled/headless blocked
 * sessions do not — they remap to Working on the board, so they must not nag
 * here either. Additionally — ONLY when `promoteTriage` is on (the optional
 * `agentListNeedsYouFromTriage` setting) — when it's an at-rest (non-working)
 * foreground agent whose triage verdict surfaces at `sensitivity` (the same
 * mapping the board uses). With the setting off, a triaged idle agent is never
 * promoted and falls through to Idle. Pure + exported for unit tests.
 */
export function sideListNeedsYou(
  r: Pick<AgentRow, 'state' | 'triage'> & { session?: Pick<TerminalSession, 'headless' | 'scheduled'> },
  promoteTriage: boolean,
  sensitivity: 'high' | 'medium' | 'low'
): boolean {
  if (isBackgroundSession(r.session)) return false;
  if (r.state === 'blocked') return true;
  if (!promoteTriage || !r.triage || r.state === 'working') return false;
  return idleSurfacesToNeedsYou(r.triage.resolution, r.triage.confidence ?? 0, sensitivity);
}

/** Working group membership: actively working, or a background agent that is
 *  `blocked` (the board remaps those to Working so they never vanish). */
export function sideListWorking(
  r: Pick<AgentRow, 'state'> & { session?: Pick<TerminalSession, 'headless' | 'scheduled'> }
): boolean {
  return r.state === 'working' || (isBackgroundSession(r.session) && r.state === 'blocked');
}

export function openFullAgentsList(setView: (view: 'list') => void): void {
  setView('list');
}

/**
 * Apply one poll tick's `Promise.allSettled` results over the execution-board
 * `listProject` calls: a fulfilled project's executions REPLACE its entry in
 * `priorByProject` (mutated in place — the caller's ref); a rejected
 * project's prior entry is left untouched (retained) and reported via
 * `onError`, so one failing project never blanks its own last-known state OR
 * discards sibling projects' fresh results for this tick. Pure aside from the
 * map mutation + error callback — exported for direct unit coverage since
 * this app's test setup has no DOM/render harness to exercise the effect.
 */
export function applyExecutionRefreshResults(
  ids: readonly string[],
  results: readonly PromiseSettledResult<{ executions: ExecutionBoardProjection[] }>[],
  priorByProject: Map<string, ExecutionBoardProjection[]>,
  onError: (projectId: string, error: unknown) => void
): ExecutionBoardProjection[] {
  results.forEach((result, i) => {
    const id = ids[i];
    if (result.status === 'fulfilled') {
      priorByProject.set(id, result.value.executions);
    } else {
      onError(id, result.reason);
    }
  });
  return ids.flatMap((id) => priorByProject.get(id) ?? []);
}

/**
 * Flat, sorted list of every agent across all projects. Selectors return raw
 * store slices (stable refs); the derived array lives behind useMemo so we
 * don't trip zustand's re-render loop (see MEMORY zustand-selector-stable-ref).
 * Headless (background/scheduled) sessions are INCLUDED — peeking them is the
 * whole point. Exited sessions are included too; the list groups them out.
 * Plain `shell` sessions are EXCLUDED — this is an agents view, not a terminal
 * list; bare shells have no agent state to surface here.
 */
function useAgentRows(): AgentRow[] {
  const terminals = useData((s) => s.terminals);
  const projects = useData((s) => s.projects);
  const byId = useAgentStatus((s) => s.byId);
  const triageById = useIdleTriage((s) => s.byId);

  return useMemo<AgentRow[]>(() => {
    const nameById = new Map(projects.map((p) => [p.id, p.name]));
    const out: AgentRow[] = [];
    // In a per-project window, list only this project's agents.
    const scopedProjectId = getScopedProjectId();
    const pairs = scopedProjectId
      ? ([[scopedProjectId, terminals[scopedProjectId] ?? []]] as const)
      : (Object.entries(terminals) as Array<readonly [string, typeof terminals[string]]>);
    for (const [projectId, list] of pairs) {
      for (const session of list) {
        if (session.profile === 'shell') continue;
        out.push({
          session,
          projectId,
          projectName: nameById.get(projectId) ?? 'Unknown',
          state: byId[session.id] ?? 'unknown',
          triage: triageById[session.id]
        });
      }
    }
    // Sort: state rank → project name → title. The status groups below are
    // built by stable `.filter()` over THIS array, so the project key clusters
    // each project's agents together within every status group (the title key
    // then orders within a project). One sort drives both the group order and
    // the project clustering.
    out.sort((a, b) => {
      const r = (STATE_RANK[a.state] ?? 9) - (STATE_RANK[b.state] ?? 9);
      if (r !== 0) return r;
      const p = a.projectName.localeCompare(b.projectName);
      if (p !== 0) return p;
      return a.session.title.localeCompare(b.session.title);
    });
    return out;
  }, [terminals, projects, byId, triageById]);
}

/** "12m", "1h 5m", "8s" — coarse, human, recomputed on the list's 1s tick. */
function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/**
 * Collapse execution-backed rows the same way {@link partitionSquadMembers}
 * collapses a live squad: one host row per running Job (its orchestrator, or a
 * synthetic placeholder when the orchestrator hasn't spawned/registered yet),
 * with every other cohort member nested underneath as a worker.
 */
function partitionExecutionRows(
  items: AgentRow[],
  executions: readonly ExecutionBoardProjection[] = []
): { top: AgentRow[]; workersByHost: Map<string, AgentRow[]> } {
  const executionById = new Map(executions.map((execution) => [execution.executionId, execution]));
  const hostByExecution = new Map<string, AgentRow>();
  for (const item of items) {
    const cohort = item.session.cohort;
    if (!cohort?.executionId || cohort.role !== 'orchestrator' || item.session.status === 'exited') continue;
    const execution = executionById.get(cohort.executionId);
    if (!hostByExecution.has(cohort.executionId)) {
      hostByExecution.set(cohort.executionId, execution ? executionRowHost(item, execution, false) : item);
    }
  }
  const syntheticByExecution = new Map<string, AgentRow>();
  const top: AgentRow[] = [];
  const workersByHost = new Map<string, AgentRow[]>();
  for (const item of items) {
    const executionId = item.session.cohort?.executionId;
    let host = executionId ? hostByExecution.get(executionId) : undefined;
    if (!host && executionId) {
      const execution = executionById.get(executionId);
      if (execution) {
        host = syntheticByExecution.get(executionId);
        if (!host) {
          host = executionRowHost(item, execution, true);
          syntheticByExecution.set(executionId, host);
          top.push(host);
        }
      }
    }
    if (host && item.session.id !== host.session.id) {
      const members = workersByHost.get(host.session.id) ?? [];
      members.push(item);
      workersByHost.set(host.session.id, members);
    } else top.push(host ?? item);
  }
  for (const execution of executions) {
    if (hostByExecution.has(execution.executionId) || syntheticByExecution.has(execution.executionId)) continue;
    const template = items.find((item) => item.projectId === execution.projectId);
    const host = executionRowHost(template, execution, true);
    syntheticByExecution.set(execution.executionId, host);
    top.push(host);
  }
  return { top, workersByHost };
}

/** Build (or re-skin) the one row that represents a Job's execution as a whole. */
export function executionRowHost(member: AgentRow | undefined, execution: ExecutionBoardProjection, synthetic = !member): AgentRow {
  const terminal = execution.state === 'COMPLETED' || execution.state === 'FAILED' || execution.state === 'STOPPED';
  // A retained orchestrator outlives its finished run: it stays a live Idle row, not Done.
  const retainedLive = terminal && !synthetic && member !== undefined && member.session.status !== 'exited';
  const displayTitle = execution.jobTitle;
  const session = member?.session ?? {
    id: `execution:${execution.executionId}`,
    title: displayTitle,
    status: terminal ? 'exited' : 'running',
    profile: 'claude'
  } as TerminalSession;
  return {
    ...(member ?? { projectId: execution.projectId, projectName: 'Project', state: 'idle' }),
    session: {
      ...session,
      id: synthetic ? `execution:${execution.executionId}` : session.id,
      title: displayTitle,
      status: terminal && !retainedLive ? 'exited' : 'running',
      // A live Modern squad's host is synthetic (no PTY) but still foreground work.
      headless: (synthetic && !execution.modernMembers?.some((member) => member.live)) || session.headless,
      cohort: {
        ...(session.cohort ?? { cohortId: execution.executionId, teamId: execution.teamId ?? 'execution', teamName: execution.teamName ?? 'Team', role: 'orchestrator' }),
        executionId: execution.executionId,
        executionJobTitle: displayTitle,
        role: 'orchestrator'
      }
    },
    state: retainedLive ? 'idle' : terminal ? 'done' : executionNeedsAttention(execution) ? 'blocked'
      : execution.state === 'RUNNING' || execution.state === 'STARTING' ? 'working' : 'idle',
    execution
  };
}

// ── Column 2: the agent list ────────────────────────────────────────────────

export function AgentsListPane() {
  const rows = useAgentRows();
  // Optional (off by default): also pull a triage-flagged idle agent into the
  // "Needs you" group, using the same sensitivity mapping as the board. When
  // off, only foreground `blocked` agents are "Needs you" (scheduled/headless
  // blocked remaps to Working) and a triaged idle one stays Idle.
  const promoteTriage = useData((s) => s.agentListNeedsYouFromTriage);
  const sensitivity = useData((s) => s.idleAttentionSensitivity);
  const organization = useData((s) => s.agentsListOrganization);
  // Durable Job Team executions surfaced on this list (mirrors AgentsBoard's
  // own polling), so a Job-backed cohort collapses into one host row here too.
  const [executions, setExecutions] = useState<ExecutionBoardProjection[]>([]);
  // Per-project last-known executions, so a rejected `listProject` call for one
  // project (this tick) retains that project's prior data instead of blanking
  // it, while sibling projects' fresh results still apply.
  const executionsByProjectRef = useRef<Map<string, ExecutionBoardProjection[]>>(new Map());
  const [selectedExecution, setSelectedExecution] = useState<{ projectId: string; executionId: string } | null>(null);
  const [launcherOpen, setLauncherOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const threads = useThreads((s) => s.threads);
  const projects = useData((s) => s.projects);
  useEnsureThreads();
  const scopedProjectId = getScopedProjectId();
  const activeThreadId = threadIdFromPath(location.pathname);
  const activeSessionId = sessionIdFromPath(location.pathname);
  const openLauncher = () => setLauncherOpen(true);
  const openBoard = () => {
    // List mode consumes the full content area, avoiding a duplicate fleet list
    // beside the board while preserving the board/list preference in one place.
    openFullAgentsList(useUi.getState().setAgentsBoardView);
  };
  // Right-click lifecycle menu — the SAME hook the kanban board uses, so a row
  // and a board card drive the identical pty actions and expose the identical
  // menu (Stop / Restart / Rename / Archive …). No parallel action path.
  const { menu, setMenu, actions, rename, closeRename, submitRename } = useAgentCardActions();
  const { menu: threadMenu, setMenu: setThreadMenu } = useThreadCardActions();

  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      const ids = scopedProjectId ? [scopedProjectId] : projects.map((project) => project.id);
      void Promise.allSettled(ids.map((id) => window.cc.executionBoard.listProject(id))).then((results) => {
        if (cancelled) return;
        // A per-project rejection must not wipe out sibling projects' results
        // for this tick, nor blank a failed project's prior state — retain
        // whatever we last had for it and log the failure with context.
        const merged = applyExecutionRefreshResults(ids, results, executionsByProjectRef.current, (id, error) => {
          console.error(
            `[AgentsListPane] executionBoard.listProject failed for project ${id}; retaining prior state`,
            error
          );
        });
        setExecutions(merged);
      });
    };

    refresh();
    const timer = window.setInterval(refresh, 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [scopedProjectId, projects]);

  // Fold each row's live execution (if its cohort names one) in, and promote its
  // host row to `blocked` when the Job needs a response — mirrors the board's
  // own `executionRowHost`/`executionNeedsAttention` promotion.
  // Modern squad members are ACP threads with no PTY cohort stamp; main's
  // projection names them, so they become worker rows under their Job and
  // drop out of the plain thread list.
  const personas = usePersonas((s) => s.personas);
  const modern = useMemo(() => {
    const nameById = new Map(projects.map((p) => [p.id, p.name]));
    const items = threads.map((thread) => threadFleetItem(thread, { name: nameById.get(thread.projectId) ?? 'Unknown' }));
    return modernMemberCards(executions, items, personas);
  }, [executions, threads, projects, personas]);

  const executionRows = useMemo(() => {
    const byExecutionId = new Map(executions.map((execution) => [execution.executionId, execution]));
    const modernRows: AgentRow[] = modern.cards.map((card) => ({
      session: card.session, projectId: card.projectId, projectName: card.projectName, state: card.state,
      modernThreadId: card.modernThreadId, ...(card.modernThread ? { modernThread: card.modernThread } : {})
    }));
    return [...rows, ...modernRows].map((row) => {
      const executionId = row.session.cohort?.executionId;
      const execution = executionId ? byExecutionId.get(executionId) : undefined;
      if (!execution) return row;
      const needsAttention = executionNeedsAttention(execution);
      return {
        ...row,
        execution,
        state: (needsAttention && row.session.cohort?.role === 'orchestrator') ? 'blocked' as const : row.state
      };
    });
  }, [rows, executions, modern]);

  // A Job-backed row opens the Job details drawer — the shared inspector Job
  // members (and needsAttention prompts) route through. Plain agent rows
  // navigate straight to the split workspace instead (handled inside the row
  // components), so this only ever fires for execution-backed rows.
  const openJob = (r: AgentRow) => {
    if (!r.session.cohort?.executionId) return;
    setSelectedExecution({ projectId: r.projectId, executionId: r.session.cohort.executionId });
  };

  // The context menu speaks in `AgentCard`s (shared with the board). A list row
  // carries the load-bearing subset — the menu recomputes remote/needs-you from
  // `session`/`state`/`triage` — so this thin adapter is all it needs.
  const rowToCard = (r: AgentRow): AgentCard => ({
    session: r.session,
    state: r.state,
    projectId: r.projectId,
    projectName: r.projectName,
    triage: r.triage
  });

  const onRowContextMenu = (e: MouseEvent, r: AgentRow) => {
    e.preventDefault();
    // A Modern squad member is a thread; PTY actions would target nothing.
    if (r.modernThreadId) {
      setMenu(null);
      if (r.modernThread) openThreadMenu(e, r.modernThread, setThreadMenu);
      return;
    }
    setThreadMenu(null);
    setMenu({ card: rowToCard(r), ...clampMenuAnchor(e) });
  };

  // Stable launcher props so the memoized AgentLauncher doesn't re-render
  // (and drop keystrokes) on this list's 1s tick / agent-status churn.
  const closeLauncher = useCallback(() => setLauncherOpen(false), []);
  const onLauncherLaunched = useCallback(
    (session: TerminalSession) => {
      navigate(getAgentSessionRoutePath(session.id, scopedProjectId));
    },
    [navigate, scopedProjectId]
  );

  // One timer for the whole list drives the live "running for X". A tick state
  // forces a re-render each second; durations are computed at render from
  // createdAt vs. now. Only mounted while the Agents list is shown.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => (n + 1) % 1_000_000), 1000);
    return () => clearInterval(id);
  }, []);

  const now = Date.now();
  // Collapse each launched squad into ONE list entry: a cohort with a live
  // orchestrator keeps only that row in the groups, with its workers nested
  // underneath it — so a team reads as one unit here too, instead of spraying a
  // worker into every liveness bucket. Solo agents + driverless worker fleets
  // pass through untouched. `topRows` is what the groups below filter over.
  const { top: topRows, workersByHost } = useMemo(
    () => partitionExecutionRows(executionRows, executions),
    [executionRows, executions]
  );
  // Exited agents linger here only briefly, then auto-dismiss: once a finished
  // run is older than FINISHED_LINGER_MS it drops out of the list (the 1s tick
  // above re-renders, so the row disappears on its own ~60s after it ends).
  const finished = topRows.filter((r) => isRecentlyFinished(r.session, now));
  // Live, foreground agents are the ones you're actively driving — they get the
  // status grouping up top. Background (headless) runs are detached and don't
  // need your attention moment-to-moment, so they sink to their own section at
  // the bottom rather than diluting the Needs-you / Working / Idle buckets.
  const live = topRows.filter((r) => r.session.status !== 'exited' && !r.session.headless);
  const background = topRows.filter((r) => r.session.status !== 'exited' && r.session.headless);

  const needsYou = (r: AgentRow): boolean => sideListNeedsYou(r, promoteTriage, sensitivity);

  type LiveEntry =
    | { kind: 'agent'; row: AgentRow }
    | { kind: 'thread'; thread: ThreadListItem; projectName: string; state: AgentState };

  const exclusiveThreadList = useActiveThreadList();

  const visibleThreads = useMemo(
    () =>
      threads.filter(
        (thread) => isVisibleThread(thread) && !modern.folded.has(thread.id)
          && (!scopedProjectId || thread.projectId === scopedProjectId)
      ),
    [threads, scopedProjectId, modern]
  );

  const pinnedThreads = visibleThreads.filter((thread) => thread.pinnedAt != null);
  const unpinnedThreads = visibleThreads.filter((thread) => thread.pinnedAt == null);

  const liveEntries = useMemo<LiveEntry[]>(() => {
    const nameById = new Map(projects.map((p) => [p.id, p.name]));
    const agents: LiveEntry[] = live.map((row) => ({ kind: 'agent', row }));
    const threadEntries: LiveEntry[] = (exclusiveThreadList ? [] : unpinnedThreads).map((thread) => ({
      kind: 'thread',
      thread,
      projectName: nameById.get(thread.projectId) ?? 'Unknown',
      state: threadStatusToAgentState(thread.status, thread.hasPendingInteraction, thread.activity)
    }));
    return [...agents, ...threadEntries];
  }, [live, unpinnedThreads, projects, exclusiveThreadList]);

  const entryNeedsYou = (entry: LiveEntry): boolean => {
    if (entry.kind === 'thread') return entry.state === 'blocked';
    return needsYou(entry.row);
  };
  const entryWorking = (entry: LiveEntry): boolean => {
    if (entry.kind === 'thread') return entry.state === 'working';
    return sideListWorking(entry.row);
  };

  // Group live foreground agents + threads by what they need from you. `done` and
  // `unknown` collapse into the Idle bucket — neither is actively running nor
  // waiting, so they read as "at rest" alongside idle. Order: most-urgent first.
  // Each group is mutually exclusive: a promoted card is in "Needs you", not Idle.
  const nameById = new Map(projects.map((p) => [p.id, p.name]));
  const pinnedEntries: LiveEntry[] = (exclusiveThreadList ? [] : pinnedThreads).map((thread) => ({
    kind: 'thread' as const,
    thread,
    projectName: nameById.get(thread.projectId) ?? 'Unknown',
    state: threadStatusToAgentState(thread.status, thread.hasPendingInteraction, thread.activity)
  }));

  const liveGroups: Array<{ key: string; label: string; entries: LiveEntry[] }> = [
    { key: 'pinned', label: 'Pinned', entries: pinnedEntries },
    { key: 'blocked', label: 'Needs you', entries: liveEntries.filter(entryNeedsYou) },
    { key: 'working', label: 'Working', entries: liveEntries.filter(entryWorking) },
    {
      key: 'idle',
      label: 'Idle',
      entries: liveEntries.filter((entry) => !entryWorking(entry) && !entryNeedsYou(entry))
    }
  ].filter((g) => g.entries.length > 0);

  const teamRunGroups = groupSessionsByTeamRun(
    [...live, ...background, ...finished].map((row) => ({ session: row.session, row }))
  );

  // A compact worker row nested under its squad's orchestrator: a status dot +
  // title + duration, no icon/project/badges — smaller than a top-level row so a
  // squad's members read as a tight sub-list, not a wall of full rows. At-rest
  // (idle/done/unknown) workers show no colored dot (matches the board).
  const renderWorker = (r: AgentRow) => (
    <AgentWorkerRow
      key={r.session.id}
      row={r}
      now={now}
      scopedProjectId={scopedProjectId}
      active={activeSessionId === r.session.id}
      onContextMenu={onRowContextMenu}
      onOpenJob={openJob}
    />
  );

  const renderRow = (r: AgentRow) => (
    <AgentSideListRow
      key={r.session.id}
      row={r}
      now={now}
      scopedProjectId={scopedProjectId}
      workers={workersByHost.get(r.session.id) ?? []}
      active={activeSessionId === r.session.id}
      onContextMenu={onRowContextMenu}
      onOpenJob={openJob}
      renderWorker={renderWorker}
    />
  );

  return (
    <section className="list-pane agents-list-pane">
      <header className="list-header">
        <h2>Agents</h2>
        {live.length + background.length + visibleThreads.length > 0 && (
          <span className="agents-count">{live.length + background.length + visibleThreads.length}</span>
        )}
        <button
          type="button"
          className="icon-btn agents-expand"
          onClick={openBoard}
          aria-label="Open full-width Agents list"
          title="Open full-width Agents list"
        >
          <PanelRight size={14} />
        </button>
        <button
          type="button"
          data-testid="agents-new"
          className="icon-btn agents-new"
          onClick={openLauncher}
          aria-label="New agent"
          title="New agent"
        >
          <Plus size={14} />
        </button>
      </header>
      <div className="list-body">
        <PluginNavRows />
        <PluginExclusiveThreadList
          activeThreadId={activeThreadId ?? null}
          activeProjectId={scopedProjectId}
        >{null}</PluginExclusiveThreadList>
        {executionRows.length === 0 && visibleThreads.length === 0 ? (
          <div className="agents-list-empty">
            <Bot size={20} aria-hidden="true" />
            <p>No agents yet</p>
            <span>Start an agent from the launcher.</span>
            <button
              type="button"
              data-testid="agents-new-empty"
              className="btn primary"
              onClick={openLauncher}
            >
              <Plus size={14} />
              New agent
            </button>
            <button
              type="button"
              className="agents-empty-whatsnew"
              onClick={() => {
                void openWhatsNewAll();
              }}
            >
              <Sparkles size={13} aria-hidden="true" />
              See what&rsquo;s new
            </button>
          </div>
        ) : (
          <>
            {(organization === 'team-run' ? teamRunGroups : liveGroups).map((g) => (
              <div key={g.key} className="agents-group">
                <div className={`agents-group-label group-${g.key}`}>
                  <span>{g.label}</span>
                  <span className="agents-group-count">{'entries' in g ? g.entries.length : g.items.length}</span>
                </div>
                {('entries' in g ? g.entries : g.items.map(({ row }) => ({ kind: 'agent' as const, row }))).map((entry) =>
                  entry.kind === 'thread' ? (
                    <ThreadListEntry
                      key={entry.thread.id}
                      thread={entry.thread}
                      projectName={entry.projectName}
                      projectId={scopedProjectId}
                      active={entry.thread.id === activeThreadId}
                      onContextMenu={(e) => {
                        setMenu(null);
                        openThreadMenu(e, entry.thread, setThreadMenu);
                      }}
                    />
                  ) : (
                    renderRow(entry.row)
                  )
                )}
              </div>
            ))}
            {!exclusiveThreadList && organization === 'team-run' && visibleThreads.length > 0 && (
              <div className="agents-group">
                <div className="agents-group-label group-threads">
                  <span>Threads</span>
                  <span className="agents-group-count">{visibleThreads.length}</span>
                </div>
                {[...pinnedThreads, ...unpinnedThreads].map((thread) => (
                  <ThreadListEntry
                    key={thread.id}
                    thread={thread}
                    projectName={nameById.get(thread.projectId) ?? 'Unknown'}
                    projectId={scopedProjectId}
                    active={thread.id === activeThreadId}
                    onContextMenu={(e) => {
                      setMenu(null);
                      openThreadMenu(e, thread, setThreadMenu);
                    }}
                  />
                ))}
              </div>
            )}
            {organization === 'status' && (background.length > 0 || finished.length > 0) && (
              // At-rest sections (detached + exited) pin to the bottom via
              // margin-top:auto so they sit below the live groups even when no
              // foreground agent is running and the list is otherwise empty.
              <div className="agents-rest">
                {background.length > 0 && (
                  <div className="agents-group">
                    <div className="agents-group-label group-background">
                      <span>Background</span>
                      <span className="agents-group-count">{background.length}</span>
                    </div>
                    {background.map(renderRow)}
                  </div>
                )}
                {finished.length > 0 && (
                  <div className="agents-group">
                    <div className="agents-group-label group-finished">
                      <span>Recently finished</span>
                      <span className="agents-group-count">{finished.length}</span>
                    </div>
                    {finished.map(renderRow)}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
      <ListPaneResizer />
      {menu && (
        <AgentCardMenu menu={menu} setMenu={setMenu} actions={actions} />
      )}
      {threadMenu && (
        <ThreadCardMenu menu={threadMenu} setMenu={setThreadMenu} />
      )}
      {rename && (
        <PromptModal
          title="Rename agent"
          label="Name"
          initialValue={rename.card.session.title}
          confirmLabel="Rename"
          onSubmit={(v) => submitRename(rename.card, v)}
          onClose={closeRename}
        />
      )}
      {launcherOpen && (
        <AgentLauncher
          onClose={closeLauncher}
          // From the global Agents list, open the new session page — the same
          // destination as clicking a row, so launch stays in the split workspace.
          onLaunched={onLauncherLaunched}
        />
      )}
      {selectedExecution && (
        <ExecutionJobDetails
          projectId={selectedExecution.projectId}
          executionId={selectedExecution.executionId}
          onClose={() => setSelectedExecution(null)}
        />
      )}
    </section>
  );
}

/** Modern member rows are threads: split panes must open the thread, not a PTY. */
function rowPaneContent(row: AgentRow, projectId: string | null): PaneContent {
  return row.modernThreadId
    ? { kind: 'thread', projectId, threadId: row.modernThreadId }
    : { kind: 'agent-session', projectId, sessionId: row.session.id };
}

function AgentWorkerRow({
  row,
  now,
  scopedProjectId,
  active,
  onContextMenu,
  onOpenJob
}: {
  row: AgentRow;
  now: number;
  scopedProjectId: string | null;
  active: boolean;
  onContextMenu: (e: MouseEvent, r: AgentRow) => void;
  /** Job-backed rows open the Job details drawer instead of navigating. */
  onOpenJob: (r: AgentRow) => void;
}) {
  const navigate = useNavigate();
  const { session: t } = row;
  const exited = t.status === 'exited';
  const dur = formatDuration((exited ? t.finishedAt ?? t.createdAt : now) - t.createdAt);
  const label = t.cohort?.slotLabel || t.title;
  const isJob = !!t.cohort?.executionId && !row.modernThreadId;
  const visibility = exited ? undefined : squadWorkerVisibility(row.execution, t.cohort?.slotId, now);
  const visibilityText = visibility ? squadWorkerVisibilityText(visibility, now, { includeSquad: false, includeOwner: false }) : undefined;
  const { onPointerDown, openInSplit, consumeClick } = usePaneContentSplitDrag({
    content: rowPaneContent(row, scopedProjectId),
    title: t.title
  });
  return (
    <button
      type="button"
      className={`agents-worker-row ${active ? 'active' : ''} ${exited ? 'exited' : ''}${row.modernThreadId ? ' is-modern' : ''}`}
      data-kind={row.modernThreadId ? 'thread' : 'agent'}
      onPointerDown={onPointerDown}
      onClick={(e) => {
        if (consumeClick()) return;
        if (isJob) {
          e.preventDefault();
          onOpenJob(row);
          return;
        }
        if (e.metaKey || e.ctrlKey) {
          e.preventDefault();
          openInSplit();
          return;
        }
        if (row.modernThreadId) {
          navigate(getThreadRoutePath(row.modernThreadId, scopedProjectId));
          return;
        }
        navigate(getAgentSessionRoutePath(t.id, scopedProjectId));
      }}
      onContextMenu={(e) => onContextMenu(e, row)}
      aria-current={active ? 'true' : undefined}
      aria-description={modernSquadDescription(Boolean(row.modernThreadId))}
      title={withModernSquadLabel(`${t.title} — ${row.projectName} · ${STATE_LABEL[row.state]}`, Boolean(row.modernThreadId))}
    >
      <span className={`tab-agent-dot agent-${exited ? 'done' : row.state}`} aria-hidden="true" />
      <span className="agents-worker-title">{label}</span>
      <FleetKindChip kind={row.modernThreadId ? 'thread' : 'agent'} />
      {t.cohort?.role === 'worker' && (
        <span title="Worker">
          <Users size={10} className="agents-worker-role-icon" style={{ marginLeft: 4, opacity: 0.6 }} />
        </span>
      )}
      <span className="agents-worker-dur">{exited ? `ran ${dur}` : dur}</span>
      {visibility && visibilityText && (
        <span
          className={`agents-worker-visibility${visibility.stale ? ' is-stale' : ''}`}
          data-testid="squad-worker-visibility"
          data-stale={visibility.stale ? 'true' : 'false'}
        >
          {visibilityText}
        </span>
      )}
    </button>
  );
}

function AgentSideListRow({
  row,
  now,
  scopedProjectId,
  workers,
  active,
  onContextMenu,
  onOpenJob,
  renderWorker
}: {
  row: AgentRow;
  now: number;
  scopedProjectId: string | null;
  workers: AgentRow[];
  active: boolean;
  onContextMenu: (e: MouseEvent, r: AgentRow) => void;
  /** Job-backed rows open the Job details drawer instead of navigating. */
  onOpenJob: (r: AgentRow) => void;
  renderWorker: (r: AgentRow) => ReactNode;
}) {
  const navigate = useNavigate();
  const { session: t } = row;
  const exited = t.status === 'exited';
  const dur = formatDuration((exited ? t.finishedAt ?? t.createdAt : now) - t.createdAt);
  const isOrch = t.cohort?.role === 'orchestrator';
  const isJob = !!t.cohort?.executionId;
  const teams = useTeams((s) => s.teams);
  // Live sessions are CLI agents; Modern member rows are Modern; a synthetic Job
  // host takes its squad's transport.
  const transport = agentSessionTransport(t, teams, undefined, Boolean(row.modernThreadId));
  const { onPointerDown, openInSplit, consumeClick } = usePaneContentSplitDrag({
    content: rowPaneContent(row, scopedProjectId),
    title: t.title
  });
  const indicator = usePaneContentSplitIndicator(rowPaneContent(row, scopedProjectId));
  const button = (
    <button
      type="button"
      className={`agents-row ${active ? 'active' : ''} ${exited ? 'exited' : ''} ${
        isOrch && workers.length ? 'is-squad-orch' : ''
      } ${t.cohort ? squadTransportClass(transport) : ''}`}
      data-kind={squadTransportKind(transport)}
      data-squad-transport={t.cohort ? transport : undefined}
      onPointerDown={onPointerDown}
      onClick={(e) => {
        if (consumeClick()) return;
        if (isJob) {
          e.preventDefault();
          onOpenJob(row);
          return;
        }
        if (e.metaKey || e.ctrlKey) {
          e.preventDefault();
          openInSplit();
          return;
        }
        navigate(getAgentSessionRoutePath(t.id, scopedProjectId));
      }}
      onContextMenu={(e) => onContextMenu(e, row)}
      aria-current={active ? 'true' : undefined}
      aria-description={modernSquadDescription(Boolean(t.cohort) && transport === 'MODERN')}
      title={withModernSquadLabel(`${t.title} — ${row.projectName} · ${STATE_LABEL[row.state]}`, Boolean(t.cohort) && transport === 'MODERN')}
    >
      <span className="agents-row-icon">
        {row.modernThread ? <ProviderIcon providerId={row.modernThread.providerId} size={13} /> : profileIcon(t.profile, 13)}
      </span>
      <span className="agents-row-text">
        <span className="agents-row-title-line">
          {!exited && <span className={`tab-agent-dot agent-${row.state}`} aria-hidden="true" />}
          <span className="agents-row-title">{t.title}</span>
          {isOrch && (
            <span title="Orchestrator">
              <Crown size={12} className="agents-row-role-icon" style={{ marginLeft: 4, opacity: 0.6 }} />
            </span>
          )}
          {t.cohort?.role === 'worker' && (
            <span title="Worker">
              <Users size={12} className="agents-row-role-icon" style={{ marginLeft: 4, opacity: 0.6 }} />
            </span>
          )}
          <FleetKindChip kind={squadTransportKind(transport)} />
          {indicator.miniMap ? (
            <SplitPaneMiniMap slots={indicator.miniMap} label="Split position" />
          ) : null}
        </span>
        <span className="agents-row-meta">
          <span className="agents-row-project">{row.projectName}</span>
          {row.state === 'blocked' && !exited && !row.session.headless && !row.session.scheduled ? (
            <span className="agents-row-needs-you">Needs you</span>
          ) : null}
          {!exited && <span className="agents-row-duration">{dur}</span>}
          {exited && t.finishedAt && (
            <span className="agents-row-duration" title="Total run time">
              ran {dur}
            </span>
          )}
          {workers.length > 0 && (
            <span className="agents-row-badge" title={`${workers.length} squad worker${workers.length === 1 ? '' : 's'}`}>
              +{workers.length}
            </span>
          )}
          {t.scheduled && <span className="agents-row-badge">Scheduled</span>}
          {row.execution && row.state === 'blocked' && (
            <span className="agents-row-badge bad" title={row.execution.currentBlocker?.question}>
              Needs you
            </span>
          )}
          {exited && (
            <span className={`agents-row-badge ${t.exitCode ? 'bad' : ''}`}>
              {t.exitCode ? `Exited ${t.exitCode}` : 'Exited'}
            </span>
          )}
        </span>
      </span>
    </button>
  );
  if (workers.length === 0) return button;
  return (
    <div className="agents-squad">
      {button}
      <div className="agents-squad-workers">
        {row.execution?.startedFrom?.title?.trim() && (
          <div className="agents-squad-owner" data-testid="squad-owner">Owner {row.execution.startedFrom.title.trim()}</div>
        )}
        {workers.map(renderWorker)}
      </div>
    </div>
  );
}
