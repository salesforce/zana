import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { Archive, Puzzle } from 'lucide-react';
import { runningProcessCount, withRunningProcessWarning } from '../lib/thread-running-processes.js';
import { threadCloseFollowupConfirm, threadCloseFollowupToast } from '../lib/thread-close-followup.js';
import { product } from '../lib/product-client.js';
import { errorMessage, useData, useUi } from '../store.js';
import { getAgentsRoutePath, getProjectRoutePath, getThreadRoutePath, projectIdFromThreadPath, threadIdFromPath } from '../lib/route-paths.js';
import { openThreadInSplit } from '../lib/split-layout/openThreadInSplit.js';
import { useSplitWorkspace } from '../lib/split-layout/store.js';
import { focusedPaneRoute, threadPaneContent } from '../lib/split-layout/splitThreadNavigation.js';
import { findPaneByContent } from '../lib/split-layout/ops.js';
import { placeInSplit, splitPlacementLayout, type SplitPlacement } from '../lib/split-layout/splitPlacement.js';
import { useBasicUi } from '../lib/basic-ui.js';
import { isCompactViewport } from '../hooks/useIsCompactViewport.js';
import { useRouteState } from '../hooks/useRouteState.js';
import { useThreads, type ThreadListItem } from '../thread-store.js';
import { SHOW_THREAD_FORK } from './thread/ThreadDetailOverflow.js';
import { shouldShowThreadStop } from './thread/thread-timeline-model.js';
import { clampMenuAnchor } from './agentCardActions.js';
import { PromptModal } from './PromptModal.js';
import { SplitPlacementPicker } from './SplitPlacementPicker.js';
import { useSessionMove } from '../lib/session-move.js';
import { ThreadNotificationLevelControl } from './thread/ThreadNotificationLevel.js';
import { isUnreadThread } from '../lib/unread-threads.js';
import { resolveIcon } from '../lib/resolveIcon.js';
import {
  availableThreadCardActions,
  invokeThreadCardAction
} from '../plugins/plugin-agent-actions.js';
import { listThreadCardActions, subscribePluginSlots } from '../plugins/plugin-slots.js';

/** Open right-click menu: which thread + where to anchor it (viewport coords). */
export interface ThreadMenu {
  thread: ThreadListItem;
  x: number;
  y: number;
  renaming?: boolean;
  opener?: HTMLElement;
}

export type ThreadMenuAction = 'open' | 'open-split' | 'open-split-down' | 'stop' | 'fork' | 'archive' | 'close-followup' | 'pin' | 'unpin' | 'read' | 'unread';

export interface ThreadMenuContext {
  navigate: (path: string) => void;
  pathname: string;
  projectId?: string | null;
  confirm: (message: string) => boolean;
  stop: (id: string) => Promise<unknown>;
  fork: (id: string) => Promise<{ ok: boolean; value?: { id: string } }>;
  archive: (id: string) => Promise<{ ok?: boolean }>;
  closeFollowup: (id: string) => Promise<{ ok?: boolean; summarized?: number; followedUp?: number; wrappingUp?: boolean; keptOpen?: 'asks-you' }>;
  pin: (id: string) => Promise<unknown>;
  unpin: (id: string) => Promise<unknown>;
  read: (id: string) => Promise<unknown>;
  unread: (id: string) => Promise<unknown>;
  rename: (id: string, title: string) => Promise<unknown>;
  remove: (id: string) => void;
}

export function upsertReturnedThread(value: unknown): void {
  if (!value || typeof value !== 'object' || !('thread' in value)) return;
  const thread = value.thread;
  if (!thread || typeof thread !== 'object' || !('id' in thread) || typeof thread.id !== 'string') return;
  useThreads.getState().upsert(thread as ThreadListItem);
}

export async function renameThread(
  thread: Pick<ThreadListItem, 'id' | 'title'>,
  title: string,
  ctx: Pick<ThreadMenuContext, 'rename'>
): Promise<boolean> {
  const next = title.trim();
  if (!next || next === thread.title?.trim()) return false;
  const result = await ctx.rename(thread.id, next);
  upsertReturnedThread(result);
  return true;
}

export function threadTitle(thread: Pick<ThreadListItem, 'title'>): string {
  return thread.title?.trim() || 'Untitled agent';
}

export function viewingThread(pathname: string, threadId: string): boolean {
  return threadIdFromPath(pathname) === threadId;
}

export async function runThreadMenuAction(
  action: ThreadMenuAction,
  thread: Pick<ThreadListItem, 'id' | 'title' | 'activity'>,
  ctx: ThreadMenuContext
): Promise<void> {
  const projectId = ctx.projectId || projectIdFromThreadPath(ctx.pathname) || undefined;
  if (action === 'open') {
    ctx.navigate(getThreadRoutePath(thread.id, projectId));
    return;
  }
  if (action === 'open-split' || action === 'open-split-down') {
    openThreadInSplit({
      navigate: ctx.navigate,
      projectId: projectId ?? null,
      threadId: thread.id,
      isCompact: isCompactViewport(),
      currentPathname: ctx.pathname,
      side: action === 'open-split-down' ? 'bottom' : 'right'
    });
    return;
  }
  if (action === 'stop') {
    await ctx.stop(thread.id);
    return;
  }
  if (action === 'fork') {
    const forked = await ctx.fork(thread.id);
    if (forked.ok && forked.value?.id) ctx.navigate(getThreadRoutePath(forked.value.id, projectId));
    return;
  }
  if (action === 'pin' || action === 'unpin' || action === 'read' || action === 'unread') {
    const result = await ctx[action](thread.id);
    upsertReturnedThread(result);
    return;
  }
  const title = threadTitle(thread);
  if (action === 'close-followup') {
    const prompt = threadCloseFollowupConfirm(title, useData.getState().closeWrapUpEnabled);
    if (ctx.confirm && !ctx.confirm(withRunningProcessWarning(prompt, thread))) return;
    const result = await ctx.closeFollowup(thread.id);
    if (result && result.ok === false) return;
    // Kept open, or wrapping up (the thread archives itself when it finishes): it stays until the thread updates remove it.
    const leftInPlace = threadCloseFollowupToast(title, result);
    if (leftInPlace) {
      useUi.getState().pushToast(leftInPlace, 'info');
      return;
    }
    ctx.remove(thread.id);
    const closed = useSplitWorkspace.getState().closePanesForThreads([thread.id]);
    if (closed.removedAny && closed.focusedRouteContent) {
      const route = focusedPaneRoute(closed.focusedRouteContent);
      if (route) {
        ctx.navigate(route);
        return;
      }
    }
    if (viewingThread(ctx.pathname, thread.id)) {
      const scoped = ctx.projectId || projectIdFromThreadPath(ctx.pathname) || undefined;
      ctx.navigate(scoped ? getProjectRoutePath(scoped) : getAgentsRoutePath());
    }
    return;
  }
  if (action === 'archive' && ctx.confirm && !ctx.confirm(withRunningProcessWarning(`Archive “${title}”?`, thread))) return;
  await archiveThreadWithoutConfirm(thread, ctx);
}

export async function archiveThreadWithoutConfirm(
  thread: Pick<ThreadListItem, 'id' | 'title'>,
  ctx: Pick<ThreadMenuContext, 'archive' | 'remove' | 'navigate' | 'pathname' | 'projectId'>,
  fallbackPath?: string
): Promise<void> {
  const result = await ctx.archive(thread.id);
  if (result && result.ok === false) return;
  ctx.remove(thread.id);
  const closed = useSplitWorkspace.getState().closePanesForThreads([thread.id]);
  if (closed.removedAny && closed.focusedRouteContent) {
    const route = focusedPaneRoute(closed.focusedRouteContent);
    if (route) {
      ctx.navigate(route);
      return;
    }
  }
  if (viewingThread(ctx.pathname, thread.id)) {
    const projectId = ctx.projectId || projectIdFromThreadPath(ctx.pathname) || undefined;
    ctx.navigate(fallbackPath ?? (projectId ? getProjectRoutePath(projectId) : getAgentsRoutePath()));
  }
}

export function openThreadMenu(
  e: { preventDefault(): void; stopPropagation(): void; currentTarget?: EventTarget | null } &
    ({ clientX: number; clientY: number } | { key: string; shiftKey: boolean }),
  thread: ThreadListItem,
  setMenu: (menu: ThreadMenu | null) => void
): boolean {
  const opener = e.currentTarget instanceof HTMLElement ? e.currentTarget : undefined;
  let point;
  if ('key' in e) {
    if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return false;
    const rect = opener?.getBoundingClientRect();
    point = { clientX: rect?.left ?? 0, clientY: rect?.bottom ?? 0 };
  } else {
    point = e;
  }
  e.preventDefault();
  e.stopPropagation();
  setMenu({ thread, ...clampMenuAnchor(point), opener });
  return true;
}

/**
 * Right-click menu state for conversation threads. Same dismiss-on-outside
 * interaction as {@link useAgentCardActions} so a thread row and an agent row
 * feel identical in the Agents list.
 */
export function useThreadCardActions(): {
  menu: ThreadMenu | null;
  setMenu: (menu: ThreadMenu | null) => void;
} {
  const [menu, setMenu] = useState<ThreadMenu | null>(null);

  useEffect(() => {
    if (!menu || menu.renaming) return;
    const close = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('[data-testid="thread-context-menu"]')) return;
      setMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key !== 'Escape') {
        close(event);
        return;
      }
      setMenu(null);
      if (menu.opener?.isConnected) menu.opener.focus({ preventScroll: true });
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  return { menu, setMenu };
}

interface ThreadCardMenuProps {
  menu: ThreadMenu;
  setMenu: (menu: ThreadMenu | null) => void;
}

/**
 * Thread right-click menu. Reuses the TabBar context-menu styling; stopPropagation
 * on mousedown keeps the global close-on-mousedown from firing before a click.
 *
 * Portaled to `document.body` so the Agents kanban's container queries
 * (`container-type: inline-size` on `.agents-board`) cannot steal
 * `position: fixed` and shove the menu outside the window.
 */
export function ThreadCardMenu({ menu, setMenu }: ThreadCardMenuProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const route = useRouteState();
  const { thread } = menu;
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!menu.renaming) menuRef.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [menu]);
  const canStop = shouldShowThreadStop(thread.id, thread.status);
  const projectId = route.isProjectFocused ? route.focusedProjectId : null;
  const [busy, setBusy] = useState(false);
  const [placementScope, setPlacementScope] = useState<{ key: string; pathname: string } | null>(null);
  const splitLayout = useSplitWorkspace((s) => s.layout);
  const splitScopeKey = useSplitWorkspace((s) => s.scopeKey);
  const basicUi = useBasicUi();
  const pluginSlots = useSyncExternalStore(subscribePluginSlots, listThreadCardActions, listThreadCardActions);
  const pluginCtx = { threadId: thread.id, projectId: thread.projectId ?? null };
  const pluginActions = availableThreadCardActions(pluginSlots, pluginCtx);
  const unread = isUnreadThread(thread);
  const ctx: ThreadMenuContext = {
    navigate,
    pathname: location.pathname,
    projectId,
    confirm: (message) => window.confirm(message),
    stop: (id) => product.threads.stop(id),
    fork: (id) => product.threads.fork(id),
    archive: (id) => product.threads.archive(id),
    closeFollowup: (id) => product.threads.closeFollowup(id),
    pin: (id) => product.threads.pin(id),
    unpin: (id) => product.threads.unpin(id),
    read: (id) => product.threads.read(id),
    unread: (id) => product.threads.unread(id),
    rename: (id, title) => product.threads.rename(id, title),
    remove: (id) => useThreads.getState().remove(id)
  };

  const run = async (action: ThreadMenuAction) => {
    if (busy) return;
    setMenu(null);
    setBusy(true);
    try {
      await runThreadMenuAction(action, thread, ctx);
    } catch (error) {
      useUi.getState().pushToast(errorMessage(error, `Failed to ${action} agent`), 'error');
    } finally {
      setBusy(false);
    }
  };

  const rename = async (title: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await renameThread(thread, title, ctx);
      setMenu(null);
    } catch (error) {
      useUi.getState().pushToast(errorMessage(error, 'Failed to rename agent'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const splitContent = threadPaneContent(thread.id, projectId ?? projectIdFromThreadPath(location.pathname) ?? null);
  const placementLayout = splitPlacementLayout(splitLayout, location.pathname);
  const dismissPlacement = () => {
    setMenu(null);
    if (menu.opener?.isConnected) menu.opener.focus({ preventScroll: true });
  };
  const place = (placement: SplitPlacement) => {
    const workspace = useSplitWorkspace.getState();
    if (placementScope && (workspace.scopeKey !== placementScope.key || location.pathname !== placementScope.pathname)) {
      dismissPlacement();
      return;
    }
    const layout = splitPlacementLayout(workspace.layout, location.pathname);
    if (!layout) return;
    const existing = findPaneByContent(layout.root, splitContent);
    const next = placeInSplit(layout, splitContent, placement);
    const destination = next && focusedPaneRoute(next);
    if (!next || !destination) return;
    setMenu(null);
    if (next !== workspace.layout) workspace.setLayout(next);
    if (workspace.maximizedPaneId !== null) {
      workspace.setMaximizedPaneId(existing ? next.focusedPaneId : null);
    }
    navigate(destination, existing ? { replace: true } : undefined);
  };
  const selectSplit = () => {
    if (!placementLayout || basicUi || isCompactViewport()) {
      void run('open-split');
      return;
    }
    const existing = findPaneByContent(placementLayout.root, splitContent);
    if (existing) {
      place({ paneId: existing.paneId, side: 'center' });
      return;
    }
    setPlacementScope({ key: splitScopeKey, pathname: location.pathname });
  };

  if (placementScope && placementLayout && placementScope.key === splitScopeKey && placementScope.pathname === location.pathname) {
    return createPortal(
      <SplitPlacementPicker
        layout={placementLayout}
        title={threadTitle(thread)}
        x={menu.x}
        y={menu.y}
        onChoose={place}
        onDismiss={dismissPlacement}
      />,
      document.body
    );
  }

  const node = (
    <div
      ref={menuRef}
      className="tab-context-menu"
      data-testid="thread-context-menu"
      style={{ top: menu.y, left: menu.x }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <button type="button" disabled={busy} onClick={() => void run('open')}>
        Open
      </button>
      <button type="button" disabled={busy} onClick={selectSplit}>
        Open in split…
      </button>
      {canStop && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run('stop')}
          title="Stop this agent. The conversation stays in the list."
        >
          Stop
        </button>
      )}
      {SHOW_THREAD_FORK ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run('fork')}
          title="Start a new agent from this conversation"
        >
          Fork
        </button>
      ) : null}
      {!thread.archivedAt && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run('close-followup')}
          title="Close the agent, summarising its work to your inbox and filing a follow-up if it left something unfinished"
        >
          Close with follow-up
        </button>
      )}
      <div className="tab-context-sep" />
      {!thread.archivedAt && <button type="button" disabled={busy} onClick={() => {
        setMenu(null);
        useSessionMove.getState().open(thread.id);
      }}>Move to project…</button>}
      <button type="button" disabled={busy} onClick={() => void run(thread.pinnedAt ? 'unpin' : 'pin')}>
        {thread.pinnedAt ? 'Unpin' : 'Pin'}
      </button>
      <button type="button" disabled={busy} onClick={() => void run(unread ? 'read' : 'unread')}>
        {unread ? 'Mark read' : 'Mark unread'}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setMenu({ ...menu, renaming: true });
        }}
      >
        Rename
      </button>
      {!thread.archivedAt && <ThreadNotificationLevelControl threadId={thread.id} />}
      {pluginActions.length > 0 ? <div className="tab-context-sep" /> : null}
      {pluginActions.map((slot) => {
        const Icon = slot.icon ? resolveIcon(slot.icon) : Puzzle;
        return (
          <button
            key={`${slot.pluginId}/${slot.id}`}
            type="button"
            data-testid={`thread-card-plugin-${slot.pluginId}-${slot.id}`}
            onClick={() => {
              setMenu(null);
              invokeThreadCardAction(slot, pluginCtx);
            }}
          >
            <Icon size={14} aria-hidden="true" />
            {slot.title}
          </button>
        );
      })}
      <div className="tab-context-sep" />
      <button
        type="button"
        className="tab-context-danger"
        disabled={busy}
        onClick={() => void run('archive')}
        title="Archive this agent and remove it from the list"
      >
        Archive
      </button>
    </div>
  );
  return (
    <>
       {!menu.renaming && (typeof document === 'undefined' ? node : createPortal(node, document.body))}
      {menu.renaming ? (
        <PromptModal
          title="Rename agent"
          label="Title"
          initialValue={threadTitle(thread)}
          confirmLabel="Rename"
          onClose={() => {
            setMenu(null);
          }}
           onSubmit={(title) => void rename(title)}
        />
      ) : null}
    </>
  );
}

/** Hover-revealed one-click archive. Same lifecycle as the menu; confirms only when processes are still running. */
export function ThreadArchiveQuickAction({ thread }: { thread: ThreadListItem }) {
  const navigate = useNavigate();
  const location = useLocation();
  const route = useRouteState();
  const projectId = route.isProjectFocused ? route.focusedProjectId : null;
  return (
    <button
      type="button"
      className="project-terminal-close thread-archive-quick"
      data-testid="thread-archive-quick"
      aria-label={`Archive ${threadTitle(thread)}`}
      title="Archive agent"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (runningProcessCount(thread) > 0
          && !window.confirm(withRunningProcessWarning(`Archive “${threadTitle(thread)}”?`, thread))) return;
        void archiveThreadWithoutConfirm(thread, {
          navigate,
          pathname: location.pathname,
          projectId,
          archive: (id) => product.threads.archive(id),
          remove: (id) => useThreads.getState().remove(id)
        });
      }}
    >
      <Archive size={12} />
    </button>
  );
}
