import { PluginAgentsView } from '@/plugins/PluginAgentsView';
import { agentsViewKey, projectAgentsView, fleetKey, executionKey } from '@/plugins/agents-view-model';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Bot, Moon, Plus, Puzzle, Search, X } from 'lucide-react';
import type { ExecutionBoardProjection, Project, TerminalSession } from '@zana-ai/zcc-domain/product';
import {
  useData,
  useUi,
  useAgentStatus,
  useIdleTriage,
  useOverseerActivity,
  useSubagents,
  useFavoriteAgents,
  useScheduler,
  favoriteKey,
  agentViewTerminals,
  usePersonas
} from '@/store';
import { isModernSquadThread } from '@/lib/squad-transport';
import { useThreads } from '@/thread-store';
import { useEnsureThreads } from '@/hooks/useEnsureThreads';
import { useHarnessDescriptors } from '@/hooks/useHarnessDescriptors';
import { threadIdFromPath } from '@/lib/route-paths';
import { inspectAgentSession, inspectRouteProjectId, inspectThread } from '@/lib/inspect-session';
import { useOptionalPaneContext } from '@/views/thread-detail/PaneContext';
import { AgentBoardLanes, isReclaimableIdle, type AgentCard } from '@/components/AgentBoard';
import { modernMemberThreadId, withModernSquadMembers } from '@/lib/modern-squad-members';
import { AgentViewToggle, PluginThreadToggles, ScheduledColumnToggle, useAgentsBoardView } from '@/components/AgentViewToggle';
import { isThreadHiddenByPluginToggle, useAgentsBoardThreadToggles } from '@/plugins/agents-board-thread-toggles';
import { SquadFlowView } from '@/views/agents/SquadFlowView';
import { opensByResuming, resumeFinishedAgent } from '@/components/agentCardActions';
import { AgentMonitor } from '@/components/AgentMonitor';
import { CloseIdleAgentsDialog } from '@/components/CloseIdleAgentsDialog';
import { CohortBar, type LiveCohort } from '@/components/CohortBar';
import { ExecutionJobDetails } from '@/components/ExecutionJobDetails';
import {
  agentFleetItem,
  fleetAgentCards,
  isVisibleThread,
  schedulesForAgentView,
  threadFleetItem,
  type FleetItem
} from '@/components/fleet-item';
import { resolveIcon } from '@/lib/resolveIcon';
import { invokeAgentsBoardAction } from '@/plugins/plugin-agent-actions';
import { listAgentsBoardActions, listAgentsBoardThreadToggles, subscribePluginSlots } from '@/plugins/plugin-slots';
import { openScheduleFromAgents } from '@/components/scheduler/openScheduledLive';
import { PaneEmptyState } from '@/components/PaneEmptyState';
import { MobilePageHeader } from '@/components/MobilePageHeader';
import { hasDesktopBridge } from '@/lib/app-surface';
import { takePendingSquadDetailsTarget } from '@/lib/squad-details-target';
import { ZanaSpinner } from '../../components/fairy/ZanaSpinner.js';

/**
 * One Agents Kanban, two scopes. Global (`kind: 'global'`) flattens every
 * project's listed non-shell sessions; project scope keeps the same lanes /
 * list / flow / empty board but filters to one workspace. Presentational
 * lane/card rendering lives in the shared {@link AgentBoardLanes}.
 *
 * New agent never mounts a launcher here — it flips `useUi.launcherOpen`
 * so App (fleet) or Workspace (project) hosts the shared modal.
 */

export type AgentsBoardScope =
  | { kind: 'global' }
  | { kind: 'project'; project: Project };

/**
 * Merge a freshly-polled first page of executions with the previously known
 * list: fresh entries go first (so a brand-new execution that landed on the
 * first page shows up), then any prior entries — including ones brought in
 * via `loadMoreExecutions` beyond the first page — whose id is NOT present in
 * the fresh page, so paginated-in history survives a poll refresh instead of
 * being silently dropped. Exported (pure, no React) so it has direct unit
 * coverage without a render harness.
 */
export function mergeExecutionsPage(
  prev: readonly ExecutionBoardProjection[],
  freshFirstPage: readonly ExecutionBoardProjection[]
): ExecutionBoardProjection[] {
  const freshIds = new Set(freshFirstPage.map((e) => e.executionId));
  const survivingOld = prev.filter((e) => !freshIds.has(e.executionId));
  return [...freshFirstPage, ...survivingOld];
}

type ExecutionPage = { executions: ExecutionBoardProjection[]; hasMore: boolean };
// Keep only the first page per registered project for this desktop connection.
// Pagination and unsuccessful reads are local to the mounted board.
const recentPages = new WeakMap<object, Map<string, ExecutionPage>>();

function withoutRun(pages: Map<string, ExecutionPage>, executionId: string) {
  for (const [id, page] of pages) {
    const executions = page.executions.filter(row => row.executionId !== executionId);
    if (executions.length !== page.executions.length) pages.set(id, { ...page, executions });
  }
  return pages;
}

function groupSessionIdsByProject(cards: AgentCard[]): Map<string, string[]> {
  const byProject = new Map<string, string[]>();
  for (const c of cards) {
    const list = byProject.get(c.projectId) ?? [];
    list.push(c.session.id);
    byProject.set(c.projectId, list);
  }
  return byProject;
}

function toCard(
  session: TerminalSession,
  project: Project,
  byId: Record<string, AgentCard['state'] | undefined>,
  sinceById: Record<string, number | undefined>,
  triageById: Record<string, AgentCard['triage']>,
  overseerById: Record<string, AgentCard['overseer']>,
  subagentsById: Record<string, number | undefined>
): AgentCard {
  return {
    session,
    state: byId[session.id] ?? 'unknown',
    stateSince: sinceById[session.id],
    projectId: project.id,
    projectName: project.name,
    projectColor: project.color,
    projectRemote: Boolean(project.remote),
    triage: triageById[session.id],
    overseer: overseerById[session.id],
    liveSubagents: subagentsById[session.id] ?? 0
  };
}

export function AgentsBoard({ scope }: { scope: AgentsBoardScope }) {
  const navigate = useNavigate();
  const pane = useOptionalPaneContext();
  const isGlobal = scope.kind === 'global';
  const scopedProject = scope.kind === 'project' ? scope.project : undefined;

  const terminals = useData((s) => s.terminals);
  const projects = useData((s) => s.projects);
  const rawHarnessDescriptors = useHarnessDescriptors();
  const harnessNames = useMemo(() => ({
    descriptors: rawHarnessDescriptors,
    isRemoteProject: (id: string) => Boolean(projects.find((p) => p.id === id)?.remote)
  }), [rawHarnessDescriptors, projects]);
  const byId = useAgentStatus((s) => s.byId);
  const sinceById = useAgentStatus((s) => s.since);
  const triageById = useIdleTriage((s) => s.byId);
  const overseerById = useOverseerActivity((s) => s.byId);
  const subagentsById = useSubagents((s) => s.byId);
  const selectedTabId = useUi((s) => s.selectedTabId);
  const closeIdleAgents = useData((s) => s.closeIdleAgents);
  const includeScheduled = useData((s) => s.includeScheduledAgentsInAgentView);
  const scheduledTasks = useScheduler((s) => s.tasks);
  const favoriteIds = useFavoriteAgents((s) => s.favoriteIds);
  const { view: boardView, compact, pluginViews } = useAgentsBoardView();
  const pluginView = pluginViews.find((slot) => agentsViewKey(slot) === boardView);
  const sensitivity = useData((s) => s.idleAttentionSensitivity);
  const threads = useThreads((s) => s.threads);
  useEnsureThreads();
  const location = useLocation();
  const [filter, setFilter] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const clearSearch = () => {
    setFilter('');
    searchInputRef.current?.focus();
  };
  const [closeIdleTarget, setCloseIdleTarget] = useState<AgentCard[] | null>(null);
  const [closeIdleForce, setCloseIdleForce] = useState(false);
  const [busyAction, setBusyAction] = useState<null | 'close'>(null);
  // Durable Job Team executions surfaced on the board. In project scope they're
  // scoped to one project (with `before`-paginated Load more); in global scope
  // they're the flattened union across every project.
  const board = hasDesktopBridge() ? window.cc.executionBoard : undefined;
  const [initialPages] = useState(() => new Map(board && recentPages.get(board)));
  const [pages, setPages] = useState(new Map<string, ExecutionPage>());
  const targets = useMemo(() => scopedProject ? [scopedProject.id] : projects.map(p => p.id), [scopedProject, projects]);
  const executions = useMemo(() => targets.flatMap(id => (pages.get(id) ?? initialPages.get(id))?.executions ?? []),
    [targets, pages, initialPages]);
  const executionRevision = useRef(0);
  const personas = usePersonas((s) => s.personas);
  const hasMoreExecutions = !!scopedProject && !!pages.get(scopedProject.id)?.hasMore;
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedExecution, setSelectedExecution] = useState<{ projectId: string; executionId: string } | null>(null);

  const boardContentRef = useRef<HTMLDivElement>(null);
  const detailsTriggerRef = useRef<HTMLElement | null>(null);
  const openExecution = useCallback((projectId: string, executionId: string) => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && !active.closest('.execution-details, .agents-board-content[data-execution-open]')) {
      detailsTriggerRef.current = active;
    }
    setSelectedExecution({ projectId, executionId });
  }, []);

  useLayoutEffect(() => {
    if (selectedExecution) {
      boardContentRef.current?.focus({ preventScroll: true });
    } else {
      detailsTriggerRef.current?.focus({ preventScroll: true });
      detailsTriggerRef.current = null;
    }
  }, [selectedExecution]);

  useEffect(() => {
    const pending = takePendingSquadDetailsTarget();
    if (pending) openExecution(pending.projectId, pending.executionId);
    const onOpenExecution = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId?: string; executionId?: string }>).detail;
      if (detail?.projectId && detail.executionId) openExecution(detail.projectId, detail.executionId);
    };
    window.addEventListener('zana:open-squad-details', onOpenExecution);
    return () => window.removeEventListener('zana:open-squad-details', onOpenExecution);
  }, [openExecution]);

  const handleRunClosed = (executionId: string) => {
    executionRevision.current++;
    const cached = board && recentPages.get(board);
    if (cached) withoutRun(cached, executionId);
    setPages(current => withoutRun(new Map([...initialPages, ...current]), executionId));
    setSelectedExecution((current) => (current?.executionId === executionId ? null : current));
  };

  const loadMoreExecutions = async () => {
    // Can be invoked while the board is in GLOBAL scope (no scoped project) —
    // pagination is project-scoped only, so no-op rather than risk a crash on
    // a non-null assertion against an absent project.
    if (!scopedProject || loadingMore || !hasMoreExecutions || executions.length === 0) return;
    setLoadingMore(true);
    const revision = executionRevision.current;
    try {
      const oldest = executions[executions.length - 1].createdAt;
      const next = await window.cc.executionBoard.listProject(scopedProject.id, oldest);
      if (revision !== executionRevision.current) return;
      setPages(prev => new Map(prev).set(scopedProject.id, {
        executions: mergeExecutionsPage(next.executions, prev.get(scopedProject.id)?.executions ?? []),
        hasMore: next.hasMore
      }));
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    // Durable execution-board queries are currently an Electron capability.
    // Browser/mobile fleet cards already come from the product HTTP stores.
    if (!board) return;
    const cache = recentPages.get(board) ?? new Map<string, ExecutionPage>();
    recentPages.set(board, cache);
    const registered = new Set(projects.map(project => project.id));
    for (const id of cache.keys()) if (!registered.has(id)) cache.delete(id);
    let cancelled = false;
    // Poll independently so a slow or unavailable Project never holds up the others.
    const refreshers = targets.map(id => {
      let inFlight = false;
      return async () => {
        if (inFlight) return;
        inFlight = true;
        const revision = executionRevision.current;
        try {
          const next = await board.listProject(id);
          if (cancelled || revision !== executionRevision.current) return;
          cache.set(id, next);
          setPages(prev => {
            const prior = prev.get(id);
            const page = scopedProject && prior && next.hasMore
              ? { ...next, executions: mergeExecutionsPage(prior.executions, next.executions) }
              : next;
            return new Map(prev).set(id, page);
          });
        } catch (error) {
          if (cancelled || revision !== executionRevision.current) return;
          console.error('[AgentsBoard] executionBoard.listProject refresh failed', error);
          // Keep the last good page. Without one, let the user reach the raw thread.
          setPages(prev => prev.has(id) ? prev : new Map(prev).set(id,
            initialPages.get(id) ?? { executions: [], hasMore: false }));
        } finally {
          inFlight = false;
        }
      };
    });
    const refresh = () => { for (const poll of refreshers) void poll(); };
    refresh();
    const timer = setInterval(refresh, 5_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [board, initialPages, targets, scopedProject, projects, terminals]);

  const boardPluginActions = useSyncExternalStore(
    subscribePluginSlots,
    listAgentsBoardActions,
    listAgentsBoardActions
  );
  const boardPluginCtx = { projectId: scopedProject?.id ?? null };
  const threadToggles = useSyncExternalStore(
    subscribePluginSlots,
    listAgentsBoardThreadToggles,
    listAgentsBoardThreadToggles
  );
  const shownPluginThreads = useAgentsBoardThreadToggles((s) => s.shown);

  const cards = useMemo<AgentCard[]>(() => {
    const byProjectId = new Map(projects.map((p) => [p.id, p]));
    if (scopedProject) {
      return agentViewTerminals(terminals[scopedProject.id], includeScheduled)
        .filter((s) => s.profile !== 'shell')
        .map((s) =>
          toCard(s, scopedProject, byId, sinceById, triageById, overseerById, subagentsById)
        );
    }
    const out: AgentCard[] = [];
    for (const [projectId, list] of Object.entries(terminals)) {
      const project = byProjectId.get(projectId);
      if (!project) continue;
      for (const s of agentViewTerminals(list, includeScheduled)) {
        if (s.profile === 'shell') continue;
        out.push(toCard(s, project, byId, sinceById, triageById, overseerById, subagentsById));
      }
    }
    return out;
  }, [
    terminals,
    projects,
    scopedProject,
    includeScheduled,
    byId,
    sinceById,
    triageById,
    overseerById,
    subagentsById
  ]);

  const { fleet, pendingSquads, runningByPlugin, hasHiddenThreads } = useMemo(() => {
    const byProjectId = new Map(projects.map((p) => [p.id, p]));
    const items: FleetItem[] = cards.map(agentFleetItem);
    const togglePluginIds = new Set(threadToggles.map((slot) => slot.pluginId));
    const runningByPlugin = new Map<string, number>();
    let hasHiddenThreads = false;
    for (const thread of threads) {
      if (!isVisibleThread(thread)) continue;
      if (scopedProject && thread.projectId !== scopedProject.id) continue;
      const item = threadFleetItem(thread, byProjectId.get(thread.projectId));
      // Count before visibility and text filters, within this board's scope.
      const owner = thread.originPluginId;
      if (item.state === 'working' && owner && togglePluginIds.has(owner)) {
        runningByPlugin.set(owner, (runningByPlugin.get(owner) ?? 0) + 1);
      }
      // The Agents badge counts blocked threads even when their plugin toggle is off.
      if (item.state !== 'blocked' && isThreadHiddenByPluginToggle(thread, togglePluginIds, shownPluginThreads)) {
        hasHiddenThreads = true;
        continue;
      }
      items.push(item);
    }
    items.push(
      ...schedulesForAgentView(
        scheduledTasks,
        projects,
        includeScheduled,
        scopedProject?.id
      )
    );
    const memberExecutions = executions.filter((e) => byProjectId.has(e.projectId) && (!scopedProject || e.projectId === scopedProject.id));
    // A saved Squad lead looks like an idle chat until its run arrives. Fold
    // cached members first and defer only unmatched leads on the first read.
    const grouped = withModernSquadMembers(items, memberExecutions, personas);
    const fleet = grouped.filter(item => !(board && item.kind === 'thread' && item.state !== 'blocked'
      && isModernSquadThread(item.thread)
      && byProjectId.has(item.projectId) && !pages.has(item.projectId)));
    return { fleet, runningByPlugin, hasHiddenThreads, pendingSquads: fleet.length < grouped.length };
  }, [board, pages, cards, threads, projects, scopedProject, scheduledTasks, includeScheduled, executions, personas, threadToggles, shownPluginThreads]);

  const q = filter.trim().toLowerCase();
  const visibleFleet = q
    ? fleet.filter(
        (item) =>
          item.projectName.toLowerCase().includes(q) || item.title.toLowerCase().includes(q)
      )
    : fleet;
  const visibleCards = fleetAgentCards(visibleFleet);
  const scopedExecutions = executions.filter((e) => projects.some((p) => p.id === e.projectId) && (!scopedProject || e.projectId === scopedProject.id));
  const pluginPopulation = useMemo(() => pluginView ? projectAgentsView(fleet, scopedExecutions, sensitivity, harnessNames) : undefined, [pluginView, fleet, executions, projects, scopedProject, sensitivity, harnessNames]);
  const visibleExecutions = scopedExecutions.filter((e) => !q || e.jobTitle.toLowerCase().includes(q)
    || projects.find((p) => p.id === e.projectId)?.name.toLowerCase().includes(q));
  let boardExecutions = visibleExecutions;
  if (q && boardView === 'board') {
    // Retain the execution for matching members so the Board can still group them under their run.
    const visibleRunIds = new Set(visibleExecutions.map((execution) => execution.executionId));
    for (const item of visibleFleet) {
      if (item.kind !== 'agent') continue;
      const executionId = item.card.session.cohort?.executionId;
      if (executionId) visibleRunIds.add(executionId);
    }
    boardExecutions = scopedExecutions.filter((execution) => visibleRunIds.has(execution.executionId));
  }

  const reclaimableAgents = useMemo(
    () => visibleCards.filter((c) => isReclaimableIdle(c) && !favoriteIds[favoriteKey(c.session)]),
    [visibleCards, favoriteIds]
  );
  const activeTabId = scopedProject ? selectedTabId[scopedProject.id] : undefined;
  const activeThreadId = threadIdFromPath(location.pathname);
  const activeId = activeThreadId ?? activeTabId;
  // Keep the toggles reachable even when they hide the entire fleet.
  const showToolbar = fleet.length > 0 || executions.length > 0 || !includeScheduled
    || hasHiddenThreads || pluginViews.length > 0 || boardView !== 'board' || Boolean(filter);
  const showMobileBoard = compact && boardView === 'board' && !pluginView && (fleet.length > 0 || executions.length > 0);

  const openThread = (threadId: string, projectId: string | null) => {
    if (boardView === 'board' && pane?.isSplitPane && !pane.isMaximized) {
      useUi.getState().openThreadModal(threadId, { paneId: pane.paneId, projectId: inspectRouteProjectId(projectId) });
      return;
    }
    inspectThread(threadId, projectId, navigate);
  };

  const inspect = (item: FleetItem) => {
    if (item.kind === 'thread') {
      openThread(item.id, item.projectId);
      return;
    }
    if (item.kind === 'schedule') {
      openScheduleFromAgents(item.task, terminals, navigate);
      return;
    }
    // A nested Modern squad member opens its thread; its Job host opens details.
    const memberThreadId = modernMemberThreadId(item.card);
    if (memberThreadId) {
      openThread(memberThreadId, item.projectId);
      return;
    }
    const executionId = item.card.session.cohort?.executionId;
    if (executionId) {
      openExecution(item.projectId, executionId);
      return;
    }
    if (opensByResuming(item.card.session, useData.getState().cliFriendlyModeEnabled)) {
      void resumeFinishedAgent(item.card.session.id, item.projectId, {
        restartTerminal: (sid, pid) => useData.getState().restartTerminal(sid, pid),
        open: (newId) => inspectAgentSession(newId, item.projectId, navigate),
        toast: (message, kind) => useUi.getState().pushToast(message, kind)
      });
      return;
    }
    inspectAgentSession(item.card.session.id, item.projectId, navigate);
  };

  const confirmCloseIdle = (summarize: boolean) => {
    if (!closeIdleTarget) return;
    const byProject = groupSessionIdsByProject(closeIdleTarget);
    const force = closeIdleForce;
    setCloseIdleTarget(null);
    setCloseIdleForce(false);
    setBusyAction('close');
    void (async () => {
      for (const [projectId, ids] of byProject) {
        await closeIdleAgents(projectId, ids, summarize, force ? { force: true } : undefined);
      }
    })().finally(() => setBusyAction(null));
  };

  const boardCohorts = boardView === 'board' && (
    <CohortBar
      cards={visibleCards}
      onCloseIdle={(cohort: LiveCohort) => {
        setCloseIdleForce(false);
        setCloseIdleTarget(
          cohort.cards.filter((card) => isReclaimableIdle(card) && !favoriteIds[favoriteKey(card.session)])
        );
      }}
    />
  );
  const secondaryActions = <>
    <AgentViewToggle />
    <ScheduledColumnToggle />
    <PluginThreadToggles runningByPlugin={runningByPlugin} />
    {reclaimableAgents.length > 0 && (
      <button
        type="button"
        className="btn agents-board-close-idle"
        onClick={() => {
          setCloseIdleForce(false);
          setCloseIdleTarget(reclaimableAgents);
        }}
        disabled={busyAction !== null}
        aria-label={
          busyAction === 'close'
            ? `Closing ${reclaimableAgents.length} idle agents`
            : `Close ${reclaimableAgents.length} idle agents`
        }
        title={
          isGlobal
            ? "Close every idle agent that isn't waiting on a question or starred, across all projects (working and blocked agents are left running)"
            : "Close every idle agent that isn't waiting on a question or starred (working and blocked agents are left running)"
        }
      >
        {busyAction === 'close' ? <ZanaSpinner size={14} className="gus-spin" /> : <Moon size={14} />}
        <span className="agents-board-btn-label">
          {busyAction === 'close' ? 'Closing' : 'Close'}
        </span>
        <span className="agents-board-btn-count">
          ({reclaimableAgents.length}){busyAction === 'close' ? '…' : ''}
        </span>
      </button>
    )}
    {boardPluginActions.map((slot) => {
      const Icon = slot.icon ? resolveIcon(slot.icon) : Puzzle;
      return (
        <button
          key={`${slot.pluginId}/${slot.id}`}
          type="button"
          className="btn agents-board-plugin-action"
          data-testid={`agents-board-plugin-${slot.pluginId}-${slot.id}`}
          onClick={() => invokeAgentsBoardAction(slot, boardPluginCtx)}
          title={slot.title}
        >
          <Icon size={14} aria-hidden="true" />
          <span className="agents-board-btn-label">{slot.title}</span>
        </button>
      );
    })}
  </>;
  const newAgent = (
    <button
      type="button"
      className="btn primary agents-board-new"
      data-testid="agents-board-new-thread"
      onClick={() => useUi.getState().setLauncherOpen(true)}
      aria-label="New Chat"
      title="Start a new chat"
    >
      <Plus size={14} />
      <span className="agents-board-btn-label">New Chat</span>
    </button>
  );
  const searchAgents = (
    <div className="agents-board-filter">
      <Search size={12} className="agents-board-filter-icon" aria-hidden="true" />
      <input
        ref={searchInputRef}
        type="text"
        placeholder={isGlobal ? 'Filter by project or task…' : 'Filter by task…'}
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        aria-label="Filter agents"
      />
      {filter && (
        <button type="button" className="agents-board-filter-clear" aria-label="Clear filter" onClick={clearSearch}>
          <X size={12} />
        </button>
      )}
    </div>
  );

  return (
    <div className={isGlobal ? 'agents-board agents-board--global panel-body--full' : 'agents-board'}>
      <MobilePageHeader title="Agents" primary={<button type="button" className="icon-btn" aria-label="New Chat" data-testid="agents-board-new-thread" onClick={() => useUi.getState().setLauncherOpen(true)}><Plus size={20} /></button>}>{secondaryActions}</MobilePageHeader>
      {showToolbar && !showMobileBoard && !selectedExecution && (
        <div className="agents-board-toolbar">
          {!compact && secondaryActions}
          {searchAgents}
          {!compact && newAgent}
        </div>
      )}

      <div
        ref={boardContentRef}
        className="agents-board-content"
        data-execution-open={selectedExecution ? '' : undefined}
        tabIndex={selectedExecution ? -1 : undefined}
        onKeyDown={selectedExecution ? (event) => {
          // Portalled confirmations handle Escape in their own focus trap.
          if (event.key === 'Escape' && !event.defaultPrevented && event.currentTarget.contains(event.target as Node)) {
            setSelectedExecution(null);
          }
        } : undefined}
      >
      {selectedExecution && (
        <ExecutionJobDetails
          projectId={selectedExecution.projectId}
          executionId={selectedExecution.executionId}
          onClose={() => setSelectedExecution(null)}
        />
      )}
      {!showMobileBoard && boardCohorts}

      {pluginView ? (
        <PluginAgentsView
          slot={pluginView}
          projectId={scopedProject?.id ?? null}
          projects={(scopedProject ? [scopedProject] : projects).map(({ id, name, color }) => ({ id, name, color }))}
          {...projectAgentsView(visibleFleet, visibleExecutions, sensitivity, harnessNames)}
          population={pluginPopulation}
          includeScheduled={includeScheduled}
          searchQuery={q}
          onInspect={(key) => {
            const item = fleet.find((item) => fleetKey(item) === key);
            if (item) { inspect(item); return; }
            const execution = scopedExecutions.find((e) => executionKey(e) === key);
            if (execution) openExecution(execution.projectId, execution.executionId);
          }}
        />
      ) : boardView === 'flow' ? (
        <SquadFlowView
          projectId={scopedProject?.id}
          searchQuery={filter}
          onClearSearch={clearSearch}
          searchInputRef={searchInputRef}
          onInspectExecution={openExecution}
          onDismissExecution={handleRunClosed}
        />
      ) : boardView === 'list' ? (
        <AgentMonitor
          cards={visibleFleet}
          executions={executions}
          showProject={isGlobal}
          onInspectExecution={openExecution}
        />
      ) : pendingSquads && fleet.length === 0 && executions.length === 0 ? (
        <div className="agents-board-empty" role="status">Loading Squads…</div>
      ) : fleet.length === 0 && executions.length === 0 ? (
        <PaneEmptyState
          className="agents-board-empty agents-board-empty--launch"
          art="agents"
          title={hasHiddenThreads ? 'All conversations hidden' : isGlobal ? 'No agents' : 'No agents yet'}
          hint={
            hasHiddenThreads
              ? 'Use the toolbar to show hidden conversations.'
              : isGlobal
                ? 'Start an agent — it will appear here, across every project.'
                : 'Start an agent in this project and watch it move across the board.'
          }
        >
          {!showToolbar && (
            <button
              type="button"
              className="btn primary"
              data-testid="agents-board-new-thread"
              onClick={() => useUi.getState().setLauncherOpen(true)}
            >
              <Plus size={14} />
              New Chat
            </button>
          )}
        </PaneEmptyState>
      ) : !compact && q && visibleFleet.length === 0 && boardExecutions.length === 0 && !hasMoreExecutions ? (
        <div className="agents-board-empty">
          <Bot size={28} aria-hidden="true" />
          <h4>No matches</h4>
          <p>
            No agents match &ldquo;{filter.trim()}&rdquo;.{' '}
            <button type="button" className="list-empty-link" onClick={clearSearch}>
              Clear filter
            </button>
          </p>
        </div>
      ) : (
        <AgentBoardLanes
          cards={visibleFleet}
          activeId={activeId}
          onInspect={inspect}
          showProject={isGlobal}
          mobileSearch={showMobileBoard ? searchAgents : undefined}
          mobileCohorts={showMobileBoard ? boardCohorts : undefined}
          executions={boardExecutions}
          hasMoreExecutions={hasMoreExecutions}
          onLoadMoreExecutions={loadMoreExecutions}
          onDismissExecution={handleRunClosed}
          onCloseLaneAgents={(cards) => {
            setCloseIdleForce(true);
            setCloseIdleTarget(cards);
          }}
        />
      )}
      </div>

      {closeIdleTarget && (
        <CloseIdleAgentsDialog
          agents={closeIdleTarget}
          projectName={scopedProject?.name}
          action="close"
          force={closeIdleForce}
          onClose={() => {
            setCloseIdleTarget(null);
            setCloseIdleForce(false);
          }}
          onConfirm={confirmCloseIdle}
        />
      )}
    </div>
  );
}
