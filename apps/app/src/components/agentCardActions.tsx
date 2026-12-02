import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { Archive, Puzzle, Trash2 } from 'lucide-react';
import { product } from '../lib/product-client.js';
import { useData, useIdleTriage, useUi } from '../store.js';
import { cardNeedsAttention, type AgentCard } from './AgentBoard.js';
import type { Project, TerminalSession } from '@zana-ai/zcc-domain/product';
import { profileHasNativeHistory } from '@zana-ai/zcc-domain/launch-provider';
import { isRemoteWorkspaceProject } from './composer-project-default.js';
import { isClaudeProfile } from '../lib/launchProfile.js';
import { resolveIcon } from '../lib/resolveIcon.js';
import { getScopedProjectId } from '../lib/windowScope.js';
import { getAgentSessionRoutePath } from '../lib/route-paths.js';
import { inspectAgentSession } from '../lib/inspect-session.js';
import { openAgentSessionInSplit } from '../lib/split-layout/openThreadInSplit.js';
import { isCompactViewport } from '../hooks/useIsCompactViewport.js';
import { useRouteState } from '../hooks/useRouteState.js';
import {
  availableAgentCardActions,
  invokeAgentCardAction
} from '../plugins/plugin-agent-actions.js';
import { listAgentCardActions, subscribePluginSlots } from '../plugins/plugin-slots.js';

/**
 * Shared agent-card lifecycle actions + right-click menu, used by the kanban
 * {@link AgentBoardLanes}. Extracted so actions drive the SAME real pty (no
 * parallel kill path) and expose a consistent menu — a card behaves identically
 * whether you right-click it in a lane or view its details.
 */

/** Open right-click menu: which card + where to anchor it (viewport coords). */
export interface CardMenu {
  card: AgentCard;
  x: number;
  y: number;
}

/**
 * Restart for a Squad worker goes through main so the new process keeps its slot and run binding
 * (a plain terminal restart would be ignored by the Squad). Main authorizes; this only chooses the
 * path. `not-squad-worker` (or an IPC failure on a non-worker) falls back to the ordinary restart.
 */
export async function restartAgentCard(
  c: AgentCard,
  deps: {
    restartTerminal: (sessionId: string, projectId: string) => unknown;
    toast: (message: string) => void;
  }
): Promise<void> {
  // Always ask main: the renderer's cohort copy is advisory, main's answer picks the path.
  let result: Awaited<ReturnType<typeof product.terminals.restartSquadWorker>>;
  try {
    result = await product.terminals.restartSquadWorker(c.session.id);
  } catch {
    // Main could not answer. A card that claims to be a worker is never turned into a plain terminal.
    if (c.session.cohort?.role === 'worker') {
      deps.toast('Could not restart the Squad worker.');
      return;
    }
    await deps.restartTerminal(c.session.id, c.projectId);
    return;
  }
  if (result.ok) return;
  // A finished card (kept, or left by an agent-initiated close) has no live session in main, so main
  // answers `not-found`. A non-worker card then resumes through its restore entry, independent of the
  // CLI-friendly setting, since the entry only exists when main wrote it; main's restore still denies a worker seat on its own.
  if (result.reason === 'not-squad-worker' || (result.reason === 'not-found' && c.session.cohort?.role !== 'worker')) {
    await deps.restartTerminal(c.session.id, c.projectId);
    return;
  }
  deps.toast(squadRestartRefusal(result));
}

/** A short, path-free message built from the reason code; main's detail is bounded and path-stripped again here. */
export function squadRestartRefusal(result: { reason: string; message?: string }): string {
  const detail = (result.message ?? result.reason)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/(?:[A-Za-z]:)?[\\/](?:[^\s\\/]+[\\/])+([^\s\\/]*)/g, '$1')
    .slice(0, 120);
  return `Could not restart the Squad worker (${result.reason}): ${detail}`;
}

export interface AgentCardActions {
  /** Interrupt a running agent (Ctrl-C). Non-destructive — session stays alive. */
  stop: (c: AgentCard) => void;
  /** Stop the process and relaunch with the same profile/args (confirms while live). */
  restart: (c: AgentCard) => void;
  /**
   * Re-attach a REMOTE tombstone whose `ssh` proxy died during sleep — spawns a
   * fresh local pty that re-attaches the live `cc-<id>` tmux session on the box
   * (or resumes the transcript when it's gone). The manual fallback for the
   * auto-reconnect-on-wake path. No confirm (non-destructive: the tombstone is a
   * dead pty already). Meaningful only for exited remote sessions.
   */
  reconnect: (c: AgentCard) => void;
  /** Detach a foreground agent to background, or pull a headless one forward. */
  toggleBackground: (c: AgentCard) => void;
  /**
   * Drop a card out of the "Needs you" lane WITHOUT touching the process. Clears
   * BOTH ways a card gets there: the sticky `blocked` overlay (the same clear the
   * Stop hook does, via main) AND a triage-promoted idle verdict (dropped from the
   * renderer triage slice, since main only re-triages on the next idle edge). Lets
   * you dismiss the nag for an agent you've decided to leave.
   */
  clearBlocked: (c: AgentCard) => void;
  rename: (c: AgentCard) => void;
  /**
   * Close a live Claude-family agent after summarizing to the inbox and filing
   * a follow-up if work is left. Same path as the agent-modal footer.
   */
  closeWithFollowup: (c: AgentCard) => void;
  /** Terminate + remove the card (confirms while live). */
  remove: (c: AgentCard) => void;
}

/** Live Claude-family sessions can leave a transcript; shells cannot. */
export function canCloseWithFollowup(
  session: Pick<TerminalSession, 'status' | 'profile'>
): boolean {
  return session.status !== 'exited' && isClaudeProfile(session.profile);
}

/**
 * With CLI-friendly mode on, opening a finished CLI agent continues it, as opening a Modern thread does.
 * Not for plain shells, scheduled runs or Squad members (those keep their own restart rules).
 */
export function opensByResuming(
  session: Pick<TerminalSession, 'status' | 'profile' | 'scheduled' | 'cohort'>,
  cliFriendlyMode: boolean
): boolean {
  return cliFriendlyMode && session.status === 'exited' && session.profile !== 'shell' && !session.scheduled && !session.cohort;
}

/**
 * Open a finished card by resuming it. The relaunch gets a new session id, so open that one; stay put if
 * it returned nothing (restartTerminal toasts its own failure) and toast if it threw.
 */
export async function resumeFinishedAgent(
  sessionId: string,
  projectId: string,
  deps: {
    restartTerminal: (sessionId: string, projectId: string) => Promise<{ id: string } | null | undefined>;
    open: (newSessionId: string) => void;
    toast: (message: string, kind: 'info' | 'error') => void;
  }
): Promise<void> {
  // Single flight: a second click while the restore is pending would reserve the same entry and fail.
  if (resumesInFlight.has(sessionId)) return;
  resumesInFlight.add(sessionId);
  deps.toast('Resuming agent…', 'info');
  try {
    const created = await deps.restartTerminal(sessionId, projectId);
    if (created) deps.open(created.id);
  } catch (err) {
    console.error(`resume agent ${sessionId} failed`, err);
    deps.toast('Could not resume the agent', 'error');
  } finally {
    resumesInFlight.delete(sessionId);
  }
}

const resumesInFlight = new Set<string>();

/** Live agents archive: the process stops and the conversation stays in History. Plain shells keep Delete. */
export function cliAgentArchives(session: Pick<TerminalSession, 'status' | 'profile'>): boolean {
  return session.status !== 'exited' && session.profile !== 'shell';
}

/** Exited: drop the card. Live agent: archive. Live plain shell: delete. */
export function cliAgentRemoveLabel(
  session: Pick<TerminalSession, 'status' | 'profile'>
): 'Dismiss' | 'Archive' | 'Delete' {
  if (session.status === 'exited') return 'Dismiss';
  return cliAgentArchives(session) ? 'Archive' : 'Delete';
}

/**
 * True only when archiving this agent leaves a conversation that History can
 * show: a live agent whose harness has a native History adapter, in a local
 * project. Remote projects and harnesses without an adapter (Mastra Code,
 * Agentforce Code) get neutral wording. An unknown project counts as not local.
 */
export function cliAgentKeepsHistory(
  session: Pick<TerminalSession, 'status' | 'profile'>,
  project: Pick<Project, 'remote' | 'hostId'> | null | undefined
): boolean {
  return (
    !!project &&
    cliAgentArchives(session) &&
    profileHasNativeHistory(session.profile) &&
    !isRemoteWorkspaceProject(project)
  );
}

/** Close with follow-up tooltip when it closes straight away (today's behaviour). */
export const CLOSE_FOLLOWUP_TITLE =
  'Close the agent, summarising its work to your inbox and filing a follow-up if it left something unfinished';

/** Close with follow-up tooltip when "Wrap up before closing" is on. */
export const CLOSE_FOLLOWUP_WRAP_UP_TITLE =
  'Ask the agent to wrap up, then close it with a summary in your inbox and a follow-up if work is left';

/** The Close with follow-up tooltip for the current "Wrap up before closing" setting. */
export function closeFollowupTitle(wrapUp: boolean): string {
  return wrapUp ? CLOSE_FOLLOWUP_WRAP_UP_TITLE : CLOSE_FOLLOWUP_TITLE;
}

/** {@link cliAgentKeepsHistory} for event handlers, resolving the project from the store by id. */
export function cliAgentKeepsHistoryIn(
  session: Pick<TerminalSession, 'status' | 'profile'>,
  projectId: string
): boolean {
  return cliAgentKeepsHistory(
    session,
    useData.getState().projects.find((p) => p.id === projectId)
  );
}

/** Confirm before ending a live session: Archive for an agent, Delete for a plain shell. */
export function cliAgentRemoveConfirm(
  session: Pick<TerminalSession, 'title' | 'profile'>,
  keepsHistory = false
): string {
  if (session.profile === 'shell') return `Delete “${session.title}”? The process will be terminated.`;
  return keepsHistory
    ? `Archive “${session.title}”? The agent stops and its conversation stays in History.`
    : `Archive “${session.title}”? The agent stops and is removed from the board.`;
}

function archiveBoardTitle(keepsHistory: boolean): string {
  return keepsHistory
    ? 'Stop the agent and remove it from the board. Its conversation stays in History.'
    : 'Stop the agent and remove it from the board.';
}

/** Every other live member of the lead's cohort also keeps a conversation in History. */
function teamKeepsHistory(lead: AgentCard): boolean {
  const cohortId = lead.session.cohort?.cohortId;
  const members = (useData.getState().terminals[lead.projectId] ?? []).filter(
    (t) => t.id !== lead.session.id && t.status !== 'exited' && !!cohortId && t.cohort?.cohortId === cohortId
  );
  return members.every((t) => cliAgentKeepsHistoryIn(t, lead.projectId));
}

/** Where a Dismiss / Archive / Delete control sits; the wording differs by what the control removes. */
export type CliAgentRemoveSurface = 'board' | 'modal' | 'focus' | 'tab';

/** Tooltip for the remove control: one place for the exited / archives / shell choice on every surface. */
export function cliAgentRemoveTitle(
  session: Pick<TerminalSession, 'status' | 'profile'>,
  surface: CliAgentRemoveSurface,
  keepsHistory = false
): string {
  const exited = session.status === 'exited';
  const archives = cliAgentArchives(session);
  switch (surface) {
    case 'focus':
      if (exited) return cliAgentRemoveLabel(session);
      return archives ? 'Archive (stops the agent)' : 'Delete (ends the process)';
    case 'tab':
      return archives
        ? keepsHistory
          ? 'Stop the agent and remove the tab. Its conversation stays in History.'
          : 'Stop the agent and remove the tab.'
        : 'Terminate this session and remove the tab. Reopen with ⌘⇧T.';
    case 'modal':
      return archives ? archiveBoardTitle(keepsHistory) : "Terminate the agent's process and close this view";
    case 'board':
    default:
      if (exited) return 'Dismiss this finished agent from the board. Its saved session is removed too.';
      return archives ? archiveBoardTitle(keepsHistory) : 'Terminate this agent and remove it from the board';
  }
}

export function cliAgentRestartLiveTitle(): string {
  return 'Stop the process and relaunch this session with the same profile and args';
}

export function cliAgentRestartConfirm(title: string): string {
  return `Stop the process and relaunch "${title}"?`;
}

/**
 * Confirm, then fold a work summary (+ follow-up if unfinished) and close.
 * Returns false if the user cancelled or the agent stayed open. Callers that hide the control behind
 * {@link canCloseWithFollowup} still go through this so confirm copy and the
 * store call stay in one place.
 */
export async function closeAgentWithFollowup(
  session: Pick<TerminalSession, 'id' | 'title'>,
  projectId: string
): Promise<boolean> {
  if (useData.getState().closingFollowupIds.has(session.id)) return false;
  const wrapUp = useData.getState().closeWrapUpEnabled;
  const prompt = wrapUp
    ? `Close “${session.title}” with follow-up? The agent first saves what it learnt and tidies up, then closes with a summary in your inbox. If it asks you something, it stays open.`
    : `Close “${session.title}” and file a follow-up if work is left?`;
  if (!globalThis.confirm(prompt)) {
    return false;
  }
  const res = await useData.getState().closeIdleAgents(projectId, [session.id], true, { force: true, keepFinished: true });
  // With the wrap-up on, only a real close counts: not one that stayed open (it asked something, was
  // typed in, or timed out), nor one whose close itself failed. Off keeps today's answer.
  return wrapUp ? res?.closed === 1 : true;
}

/**
 * Wires the card actions to the shared store (same methods the TabBar/sidebar
 * use) and owns the single open-menu state + its dismiss-on-outside-interaction
 * effect. Returns the menu state and the action set; the caller renders
 * {@link AgentCardMenu} with these.
 */
/** A rename the user initiated; drives the in-app {@link PromptModal}. */
export interface PendingRename {
  card: AgentCard;
}

export function useAgentCardActions(): {
  menu: CardMenu | null;
  setMenu: (m: CardMenu | null) => void;
  actions: AgentCardActions;
  /** Set when the user picks "Rename…"; render a PromptModal while non-null. */
  rename: PendingRename | null;
  /** Clear the rename modal (cancel). */
  closeRename: () => void;
  /** Commit a rename to the given trimmed value. */
  submitRename: (card: AgentCard, value: string) => void;
} {
  const closeTerminal = useData((s) => s.closeTerminal);
  const hideTerminal = useData((s) => s.hideTerminal);
  const restoreTerminal = useData((s) => s.restoreTerminal);
  const restartTerminal = useData((s) => s.restartTerminal);
  const reconnectRemote = useData((s) => s.reconnectRemote);
  const renameTerminal = useData((s) => s.renameTerminal);

  const [menu, setMenu] = useState<CardMenu | null>(null);
  const [rename, setRename] = useState<PendingRename | null>(null);

  // Dismiss the menu on any outside interaction — mirrors the TabBar menu:
  // mousedown anywhere, window blur, or any keypress closes it. The menu itself
  // stops mousedown propagation so a click inside doesn't self-close before the
  // action fires.
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', close);
    };
  }, [menu]);

  const actions: AgentCardActions = {
    stop: (c) => {
      void product.terminals.write(c.session.id, '\x03').catch(() => {});
    },
    restart: (c) => {
      const live = c.session.status !== 'exited';
      if (
        live &&
        !window.confirm(`Restart “${c.session.title}”? The current process is terminated and relaunched.`)
      ) {
        return;
      }
      void restartAgentCard(c, {
        restartTerminal,
        toast: (message) => useUi.getState().pushToast(message, 'error')
      });
    },
    reconnect: (c) => {
      void reconnectRemote(c.session.id, c.projectId);
    },
    toggleBackground: (c) => {
      if (c.session.headless) void restoreTerminal(c.session.id, c.projectId);
      else void hideTerminal(c.session.id, c.projectId);
    },
    clearBlocked: (c) => {
      // Blocked overlay lives in main (authorize there); the triage promotion is
      // a renderer-side advisory slice — clear both so the card leaves the lane
      // regardless of which path put it there.
      void product.terminals.clearAgentBlocked(c.projectId, c.session.id).catch(() => {});
      useIdleTriage.getState().clear(c.session.id);
    },
    // Open the in-app PromptModal — Electron's renderer disables window.prompt
    // (it throws "prompt() is not supported"). The caller renders the modal
    // from the returned `rename` state and calls submitRename on confirm.
    rename: (c) => {
      setRename({ card: c });
    },
    closeWithFollowup: (c) => {
      void closeAgentWithFollowup(c.session, c.projectId);
    },
    remove: (c) => {
      const live = c.session.status !== 'exited';
      // Closing the team LEAD (orchestrator) cascades: main tears down every
      // other live member of its cohort (the team dies with its lead). Warn
      // about that consequence so it's never a surprise — a plain worker/solo
      // close keeps the default single-session prompt.
      const isLead = c.session.cohort?.role === 'orchestrator';
      const keepsHistory = cliAgentKeepsHistoryIn(c.session, c.projectId);
      const message = isLead
        ? cliAgentArchives(c.session)
          ? `Archive “${c.session.title}”? It's the orchestrator, so archiving it also stops every other agent in “${c.session.cohort?.teamName}”.${
              keepsHistory && teamKeepsHistory(c) ? ' Their conversations stay in History.' : ''
            }`
          : `Close “${c.session.title}”? It's the orchestrator — closing it will also stop every other agent in “${c.session.cohort?.teamName}”.`
        : cliAgentRemoveConfirm(c.session, keepsHistory);
      if (live && !window.confirm(message)) {
        return;
      }
      void closeTerminal(c.session.id, c.projectId);
    }
  };

  const closeRename = () => setRename(null);
  const submitRename = (card: AgentCard, value: string) => {
    const v = value.trim();
    if (v && v !== card.session.title) renameTerminal(card.projectId, card.session.id, v);
    setRename(null);
  };

  return { menu, setMenu, actions, rename, closeRename, submitRename };
}

/** Project id stamped on a CLI-agent session route from the card menu. */
export function cliAgentMenuProjectId(route: {
  isProjectFocused: boolean;
  focusedProjectId: string | null;
}): string | null {
  return route.isProjectFocused ? route.focusedProjectId : (getScopedProjectId() ?? null);
}

interface AgentCardMenuProps {
  menu: CardMenu;
  setMenu: (m: CardMenu | null) => void;
  actions: AgentCardActions;
}

/**
 * The card right-click menu. Reuses the TabBar context-menu styling so it
 * matches the rest of the app; stopPropagation on mousedown keeps the global
 * close-on-mousedown from firing before a button's onClick.
 *
 * Portaled to `document.body` so the Agents kanban's container queries
 * (`container-type: inline-size` on `.agents-board`) cannot steal
 * `position: fixed` and shove the menu outside the window.
 */
export function AgentCardMenu({ menu, setMenu, actions }: AgentCardMenuProps) {
  const { card } = menu;
  const navigate = useNavigate();
  const location = useLocation();
  const route = useRouteState();
  const menuProjectId = cliAgentMenuProjectId(route);
  const exited = card.session.status === 'exited';
  // A remote tombstone can be re-attached to its still-live tmux session on the
  // box (the sleep-recovery path), unlike a local exited session which is truly
  // dead — so show Reconnect only for exited sessions in a remote project.
  const isRemote = useData((s) => !!s.projects.find((p) => p.id === card.projectId)?.remote);
  const keepsHistory = useData((s) =>
    cliAgentKeepsHistory(card.session, s.projects.find((p) => p.id === card.projectId))
  );
  const canReconnect = exited && isRemote;
  // CLI-friendly mode: a finished card has one way back, Open, which continues the conversation (same as clicking the card), so no separate Restart.
  const resumes = useData((s) => opensByResuming(card.session, s.cliFriendlyModeEnabled));
  // "Mark as Idle" clears the "Needs you" lane. A card reaches that lane two ways
  // (see AgentBoard LANES): a real `blocked` overlay, OR a triage-promoted idle
  // agent (its state is `idle`, not `blocked`). Offer the action for BOTH so a
  // triaged card isn't stuck nagging — gate on the same predicate the lane uses.
  const sensitivity = useData((s) => s.idleAttentionSensitivity);
  const closingWithFollowup = useData((s) => s.closingFollowupIds.has(card.session.id));
  const wrapUpClose = useData((s) => s.closeWrapUpEnabled);
  const needsYou = !exited && (card.state === 'blocked' || cardNeedsAttention(card, sensitivity));
  const pluginSlots = useSyncExternalStore(subscribePluginSlots, listAgentCardActions, listAgentCardActions);
  const pluginCtx = { sessionId: card.session.id, projectId: card.projectId };
  const pluginActions = availableAgentCardActions(pluginSlots, pluginCtx);
  const node = (
    <div
      className="tab-context-menu"
      style={{ top: menu.y, left: menu.x }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        onClick={() => {
          setMenu(null);
          if (resumes) {
            void resumeFinishedAgent(card.session.id, card.projectId, {
              restartTerminal: (sid, pid) => useData.getState().restartTerminal(sid, pid),
              open: (newId) => inspectAgentSession(newId, card.projectId, navigate),
              toast: (message, kind) => useUi.getState().pushToast(message, kind)
            });
            return;
          }
          navigate(getAgentSessionRoutePath(card.session.id, menuProjectId));
        }}
      >
        {exited && !resumes ? 'View' : 'Open'}
      </button>
      <button
        type="button"
        onClick={() => {
          setMenu(null);
          openAgentSessionInSplit({
            navigate,
            projectId: menuProjectId,
            sessionId: card.session.id,
            isCompact: isCompactViewport(),
            currentPathname: location.pathname
          });
        }}
      >
        Open in split
      </button>
      {canReconnect && (
        <button
          onClick={() => { setMenu(null); actions.reconnect(card); }}
          title="Re-attach the live session on the remote host (or resume it) — recovers a remote agent whose connection dropped while your machine slept"
        >
          Reconnect
        </button>
      )}
      {!exited && (
        <button
          onClick={() => { setMenu(null); actions.stop(card); }}
          title="Send Ctrl-C to interrupt the agent. The session stays alive."
        >
          Stop
        </button>
      )}
      {needsYou && (
        <button
          onClick={() => { setMenu(null); actions.clearBlocked(card); }}
          title="Clear the “Needs you” flag and mark this agent as Idle. The process keeps running."
        >
          Mark as Idle
        </button>
      )}
      {!resumes && <button
        onClick={() => { setMenu(null); actions.restart(card); }}
        title={
          exited
            ? 'Relaunch this session with the same profile and args'
            : cliAgentRestartLiveTitle()
        }
      >
        {exited ? 'Restart' : 'Restart…'}
      </button>}
      {!exited && (
        <button
          onClick={() => { setMenu(null); actions.toggleBackground(card); }}
          title={
            card.session.headless
              ? 'Bring this agent back into the tab strip'
              : 'Detach this agent to the background — keeps running headless'
          }
        >
          {card.session.headless ? 'Bring to foreground' : 'Send to background'}
        </button>
      )}
      <button onClick={() => { setMenu(null); actions.rename(card); }}>Rename…</button>
      {canCloseWithFollowup(card.session) && (
        <button
          type="button"
          disabled={closingWithFollowup}
          onClick={() => {
            if (closingWithFollowup) return;
            setMenu(null);
            actions.closeWithFollowup(card);
          }}
          title={closeFollowupTitle(wrapUpClose)}
        >
          {closingWithFollowup ? (wrapUpClose ? 'Wrapping up…' : 'Closing…') : 'Close with follow-up'}
        </button>
      )}
      {pluginActions.length > 0 ? <div className="tab-context-sep" /> : null}
      {pluginActions.map((slot) => {
        const Icon = slot.icon ? resolveIcon(slot.icon) : Puzzle;
        return (
          <button
            key={`${slot.pluginId}/${slot.id}`}
            type="button"
            data-testid={`agent-card-plugin-${slot.pluginId}-${slot.id}`}
            onClick={() => {
              setMenu(null);
              invokeAgentCardAction(slot, pluginCtx);
            }}
          >
            <Icon size={14} aria-hidden="true" />
            {slot.title}
          </button>
        );
      })}
      <div className="tab-context-sep" />
      <button
        className="tab-context-danger"
        onClick={() => { setMenu(null); actions.remove(card); }}
        title={cliAgentRemoveTitle(card.session, 'board', keepsHistory)}
      >
        {cliAgentRemoveLabel(card.session)}
      </button>
    </div>
  );
  return typeof document === 'undefined' ? node : createPortal(node, document.body);
}

/** Hover-revealed one-click archive (delete for a plain shell). Closes the PTY with no confirm, matching thread archive. */
export function AgentDeleteQuickAction({
  session,
  projectId
}: {
  session: Pick<TerminalSession, 'id' | 'title' | 'status' | 'profile'>;
  projectId: string;
}) {
  const closeTerminal = useData((s) => s.closeTerminal);
  const label = cliAgentRemoveLabel(session);
  return (
    <button
      type="button"
      className="project-terminal-close agent-delete-quick"
      data-testid="agent-delete-quick"
      aria-label={`${label} ${session.title}`}
      title={label}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void closeTerminal(session.id, projectId);
      }}
    >
      {cliAgentArchives(session) ? <Archive size={12} /> : <Trash2 size={12} />}
    </button>
  );
}

/** Clamp a right-click anchor so the menu (≈180×260) never clips the viewport
 *  edge — board/list rows live in the rightmost column, so a raw clientX would
 *  push it off-screen. */
export function clampMenuAnchor(e: { clientX: number; clientY: number }): { x: number; y: number } {
  return {
    x: Math.min(e.clientX, window.innerWidth - 196),
    y: Math.min(e.clientY, window.innerHeight - 272)
  };
}
