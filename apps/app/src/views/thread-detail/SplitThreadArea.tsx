import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction
} from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { HomeView } from '../home/HomeView.js';
import { InboxView } from '../inbox/InboxView.js';
import { AgentsView } from '../agents/AgentsView.js';
import { AgentSessionPage } from '../agents/AgentSessionPage.js';
import { NewThreadView } from '../threads/NewThreadView.js';
import { ThreadDetail } from '../threads/DeferredThreadDetail.js';
import { DelayedStencilList } from '../../components/ui/Skeleton.js';
import { useRouteState } from '../../hooks/useRouteState.js';
import { useIsCompactViewport } from '../../hooks/useIsCompactViewport.js';
import { useBasicUi } from '../../lib/basic-ui.js';
import { useData, useUi } from '../../store.js';
import { getScopedProjectId } from '../../lib/windowScope.js';
import {
  beginSplitDrag,
  decidePaneDrop,
  SPLIT_PANE_DATA_ATTR
} from '../../lib/split-drag/index.js';
import {
  computePaneRects,
  countPanes,
  findPane,
  listPanes,
  movePane,
  removePane,
  replacePaneContent,
  resizeSplit,
  setFocus,
  swapPanes,
  type LayoutNode,
  type PaneContent,
  type PaneNode,
  type SplitLayout,
  splitLayoutScopeKey,
  type SplitPath,
  type SplitSide
} from '../../lib/split-layout/index.js';
import { useSplitWorkspace } from '../../lib/split-layout/store.js';
import {
  getAdjacentPaneId,
  getDirectionalPaneId,
  PANE_FOCUS_INDEX_COMMANDS,
  paneCommandDirection,
  paneCommandFocusIndex,
  registerPaneCommandHandler,
  type PaneCommandId
} from '../../lib/split-layout/paneCommands.js';
import { commandForShortcutEvent } from '../../lib/keyboard-shortcut-settings.js';
import { onThreadArchived } from '../../thread-store.js';
import {
  focusedPaneRoute,
  paneContentForPathname,
  paneContentRoute,
  reconcileLayoutForContent
} from '../../lib/split-layout/splitThreadNavigation.js';
import {
  PaneContextProvider,
  usePaneContextValue,
  type PaneSecondaryPanelRegistry
} from './PaneContext.js';
import { PluginPanelPaneView } from './PluginPanelPaneView.js';
import { SplitDivider } from './SplitDivider.js';
import { SplitPaneBar } from './SplitPaneBar.js';
import { paneUsesHostBar } from './split-pane-bar-title.js';
import { ProjectModePane } from '../project/ProjectModePane.js';
import { connectedDomParkingHost, moveConnectedElement, supportsConnectedMove } from '../../lib/connected-dom-parking.js';

const SchedulerView = lazy(() =>
  import('../scheduler/SchedulerView.js').then((m) => ({ default: m.SchedulerView }))
);
const ScheduleDetailPage = lazy(() =>
  import('../scheduler/ScheduleDetailPage.js').then((m) => ({ default: m.ScheduleDetailPage }))
);

const EMPTY_PATH: SplitPath = [];
const PANE_DRAG_ENGAGE_DISTANCE_PX = 8;

type NavigateInPane = (paneId: string, threadId: string, projectId: string | null) => void;
type BeginPaneDrag = (paneId: string, event: ReactPointerEvent, label: string) => void;

export function SplitThreadArea({ routeContent }: { routeContent: PaneContent }) {
  const navigate = useNavigate();
  const isCompact = useIsCompactViewport();
  const basicUi = useBasicUi();
  const route = useRouteState();
  const storeFocusedProjectId = useUi((s) => s.focusedProjectId);
  const focusedProjectId = route.focusedProjectId ?? storeFocusedProjectId;
  const scopeKey = splitLayoutScopeKey({
    scopedProjectId: getScopedProjectId(),
    nav: route.nav,
    focusedProjectId
  });
  const storedScopeKey = useSplitWorkspace((s) => s.scopeKey);
  const layoutFromStore = useSplitWorkspace((s) => s.layout);
  const savedScopeSlot = useSplitWorkspace((s) => s.scopes[scopeKey]);
  const setLayout = useSplitWorkspace((s) => s.setLayout);
  const updateLayout = useSplitWorkspace((s) => s.updateLayout);
  const dimsInactiveSplits = useSplitWorkspace((s) => s.dimInactiveSplits);
  const maximizedFromStore = useSplitWorkspace((s) => s.maximizedPaneId);
  const setMaximizedPaneIdAtom = useSplitWorkspace((s) => s.setMaximizedPaneId);
  const routeKey = paneContentRoute(routeContent);
  const cancelDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelDrag.current?.(), [scopeKey, isCompact, basicUi]);

  // Render must not switch the shared scope. A route render React discards
  // would flip it under the tree on screen, which flips it back, and the
  // navigation never lands (#532). Until the scope is active, show its saved
  // slot; activate it before any passive effect writes the layout. This
  // assumes one mounted instance per window (the store has one active scope),
  // which `split-thread-area-single-mount.guard.test.ts` holds.
  const scopeActive = storedScopeKey === scopeKey;
  const layout = scopeActive ? layoutFromStore : savedScopeSlot?.layout ?? null;
  const maximizedPaneId = scopeActive ? maximizedFromStore : savedScopeSlot?.maximizedPaneId ?? null;

  useLayoutEffect(() => {
    useSplitWorkspace.getState().activateScope(scopeKey);
  }, [scopeKey, storedScopeKey]);

  useEffect(() => {
    updateLayout((previous) =>
      reconcileLayoutForContent(previous, paneContentForPathname(routeKey) ?? routeContent)
    );
    // Reconstruct from the path key. Depending on the `routeContent` object
    // re-runs this on every parent render and hits React #185.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, scopeKey, updateLayout]);

  // Reconcile on this render so `/sessions/:id` replaces a stored Agents board
  // immediately. The effect below persists the same layout; do not write the
  // store here.
  const effectiveLayout: SplitLayout = reconcileLayoutForContent(layout, routeContent);
  const panes = listPanes(effectiveLayout.root);
  // Basic presents the focused conversation while retaining every portal host
  // and the saved Advanced layout, just like the existing compact presentation.
  const isSplitActive = !isCompact && !basicUi && panes.length > 1;
  const focusedPaneId = effectiveLayout.focusedPaneId;
  const paneCount = countPanes(effectiveLayout.root);
  // Portal hosts outlive tree slots. Reparenting a slot must not remount editors,
  // reset unsent composers, or discard plugin-local state.
  const hostCache = useRef(new Map<string, HTMLDivElement>());
  const hosts = new Map<string, HTMLDivElement>();
  const paneKeys = new Map<string, string>();
  for (const pane of panes) {
    const key = `${scopeKey}:${paneContentKey(pane)}`;
    const host = hostCache.current.get(key) ?? document.createElement('div');
    host.className = 'split-pane-host';
    hosts.set(pane.paneId, host);
    paneKeys.set(pane.paneId, key);
  }
  const nextHostCache = new Map(panes.map((pane) => [paneKeys.get(pane.paneId)!, hosts.get(pane.paneId)!]));
  // Keep the cache in step with what is on screen: a discarded render must not
  // drop the hosts the mounted panes live in, or they remount.
  useLayoutEffect(() => {
    hostCache.current = nextHostCache;
  });
  const maximizedPane =
    maximizedPaneId !== null ? findPane(effectiveLayout.root, maximizedPaneId) : null;
  const maximizedPaneMissing = maximizedPaneId !== null && maximizedPane === null;
  const effectiveMaximizedPaneId =
    paneCount > 1 && maximizedPaneId !== null && maximizedPane !== null
      ? maximizedPaneId
      : null;

  const setMaximizedPaneId = useCallback(
    (next: SetStateAction<string | null>) => {
      const value = typeof next === 'function' ? next(useSplitWorkspace.getState().maximizedPaneId) : next;
      setMaximizedPaneIdAtom(value);
    },
    [setMaximizedPaneIdAtom]
  );

  useEffect(() => {
    if (maximizedPaneId === null) return;
    if (paneCount < 2 || maximizedPaneMissing) {
      setMaximizedPaneId(null);
      return;
    }
    if (focusedPaneId !== maximizedPaneId) {
      setMaximizedPaneId(focusedPaneId);
    }
  }, [focusedPaneId, maximizedPaneId, maximizedPaneMissing, paneCount, setMaximizedPaneId]);

  const navigateInPane = useCallback<NavigateInPane>(
    (paneId, threadId, projectId) => {
      const content: PaneContent = { kind: 'thread', projectId, threadId };
      const next = replacePaneContent(useSplitWorkspace.getState().layout ?? effectiveLayout, paneId, content);
      setLayout(next);
      navigate(paneContentRoute(content));
    },
    [effectiveLayout, navigate, setLayout]
  );

  const focusPane = useCallback(
    (paneId: string) => {
      const current = useSplitWorkspace.getState().layout ?? effectiveLayout;
      if (current.focusedPaneId === paneId) return;
      const pane = findPane(current.root, paneId);
      const next = setFocus(current, paneId);
      setLayout(next);
      if (useSplitWorkspace.getState().maximizedPaneId !== null) setMaximizedPaneId(paneId);
      if (pane !== null && pane.content.kind !== 'empty') {
        navigate(paneContentRoute(pane.content), { replace: true });
      }
    },
    [effectiveLayout, navigate, setLayout, setMaximizedPaneId]
  );

  const closePane = useCallback(
    (paneId: string) => {
      const current = useSplitWorkspace.getState().layout ?? effectiveLayout;
      const next = removePane(current, paneId);
      if (next === current) return;
      setLayout(next);
      if (useSplitWorkspace.getState().maximizedPaneId === paneId) setMaximizedPaneId(null);
      if (next.focusedPaneId !== current.focusedPaneId) {
        const route = focusedPaneRoute(next);
        if (route !== null) navigate(route, { replace: true });
      }
    },
    [effectiveLayout, navigate, setLayout, setMaximizedPaneId]
  );

  const toggleMaximizePane = useCallback(
    (paneId: string) => {
      const current = useSplitWorkspace.getState().layout ?? effectiveLayout;
      const pane = findPane(current.root, paneId);
      if (countPanes(current.root) < 2 || pane === null) return;
      if (current.focusedPaneId !== paneId) {
        const next = setFocus(current, paneId);
        setLayout(next);
        const route = focusedPaneRoute(next);
        if (route !== null) navigate(route, { replace: true });
      }
      setMaximizedPaneId((previous) => (previous === paneId ? null : paneId));
    },
    [effectiveLayout, navigate, setLayout, setMaximizedPaneId]
  );

  const movePaneToSide = useCallback(
    (paneId: string, side: SplitSide) => {
      const current = useSplitWorkspace.getState().layout ?? effectiveLayout;
      if (countPanes(current.root) < 2) return;
      const rects = computePaneRects(current.root);
      const candidates = listPanes(current.root).filter((pane) => pane.paneId !== paneId);
      const edgePosition = (candidateId: string) => {
        const rect = rects.get(candidateId);
        if (rect === undefined) return 0;
        switch (side) {
          case 'left':
            return rect.x;
          case 'right':
            return -(rect.x + rect.w);
          case 'top':
            return rect.y;
          case 'bottom':
            return -(rect.y + rect.h);
        }
      };
      const target = candidates.sort(
        (first, second) => edgePosition(first.paneId) - edgePosition(second.paneId)
      )[0];
      if (target === undefined) return;
      const next = movePane(current, paneId, target.paneId, side);
      if (next === current) return;
      setLayout(next);
      const route = focusedPaneRoute(next);
      if (route !== null) navigate(route, { replace: true });
    },
    [effectiveLayout, navigate, setLayout]
  );

  const resize = useCallback(
    (splitPath: SplitPath, childIndex: number, fraction: number) => {
      updateLayout((previous) =>
        previous === null ? previous : resizeSplit(previous, splitPath, childIndex, fraction)
      );
    },
    [updateLayout]
  );

  const beginPaneDrag = useCallback<BeginPaneDrag>(
    (paneId, event, label) => {
      if (event.button !== 0) return;
      const startScope = useSplitWorkspace.getState().scopeKey;
      const startLayout = useSplitWorkspace.getState().layout ?? effectiveLayout;
      if (countPanes(startLayout.root) < 2) return;
      const restoreMaximizeAfterDrag = useSplitWorkspace.getState().maximizedPaneId === paneId;
      const sourceEl =
        event.currentTarget instanceof Element
          ? event.currentTarget.closest<HTMLElement>(`[${SPLIT_PANE_DATA_ATTR}]`)
          : null;
      const startX = event.clientX;
      const startY = event.clientY;
      cancelDrag.current = beginSplitDrag({
        pointerId: event.pointerId,
        ghostLabel: label,
        sourceEl,
        shouldEngage: (x, y) => Math.hypot(x - startX, y - startY) > PANE_DRAG_ENGAGE_DISTANCE_PX,
        onEngage: restoreMaximizeAfterDrag ? () => setMaximizedPaneId(null) : undefined,
        onEnd: restoreMaximizeAfterDrag
          ? () => {
              const current = useSplitWorkspace.getState().layout;
              if (useSplitWorkspace.getState().scopeKey === startScope && current !== null && findPane(current.root, current.focusedPaneId) !== null) {
                setMaximizedPaneId(current.focusedPaneId);
              }
            }
          : undefined,
        decide: (targetPaneId, zone) => useSplitWorkspace.getState().scopeKey === startScope
          ? decidePaneDrop({ zone, isSelf: targetPaneId === paneId }) : null,
        onDrop: (target) => {
          const current = useSplitWorkspace.getState().layout ?? startLayout;
          const next =
            target.zone === 'center'
              ? swapPanes(current, paneId, target.paneId)
              : movePane(current, paneId, target.paneId, target.zone);
          if (next === current) return;
          setLayout(next);
          const route = focusedPaneRoute(next);
          if (route !== null) navigate(route, { replace: true });
        }
      });
    },
    [effectiveLayout, navigate, setLayout, setMaximizedPaneId]
  );

  useSplitPaneShortcuts({
    enabled: isSplitActive,
    layout: effectiveLayout,
    focusPane,
    closePane,
    toggleMaximizePane
  });
  usePruneArchivedThreadPanes(closePane);

  const treeProps: SplitTreeProps = {
    node: effectiveLayout.root,
    path: EMPTY_PATH,
    dimsInactiveSplits,
    focusedPaneId: effectiveMaximizedPaneId ?? focusedPaneId,
    maximizedPaneId: isSplitActive ? effectiveMaximizedPaneId : null,
    onFocusPane: focusPane,
    onClosePane: closePane,
    onToggleMaximizePane: toggleMaximizePane,
    onMovePaneToSide: movePaneToSide,
    onResize: resize,
    onNavigateInPane: navigateInPane,
    onBeginPaneDrag: beginPaneDrag,
    paneHosts: hosts
  };
  return (
    <div className="split-workspace" data-testid="split-workspace" data-split={isSplitActive ? 'true' : 'false'}>
      {isSplitActive ? <SplitTree key={scopeKey} {...treeProps} /> : panes.map((pane) => (
        <PaneSlot key={pane.paneId} host={hosts.get(pane.paneId)!} hidden={pane.paneId !== focusedPaneId} />
      ))}
      {panes.map((pane) => createPortal(
        <SplitPane {...treeProps} node={pane} isSplitPane={isSplitActive} />,
        hosts.get(pane.paneId)!,
        paneKeys.get(pane.paneId)
      ))}
    </div>
  );
}

const PANE_SHORTCUT_COMMANDS: readonly PaneCommandId[] = [
  ...PANE_FOCUS_INDEX_COMMANDS,
  'pane.focus.left',
  'pane.focus.right',
  'pane.focus.up',
  'pane.focus.down',
  'pane.focus.previous',
  'pane.focus.next',
  'pane.maximize.toggle',
  'pane.close'
];

/** Code editors own their arrow chords (Monaco: ⌘⌥↑/↓ adds cursors). */
function editorOwnsArrowChord(event: KeyboardEvent): boolean {
  if (!event.key.startsWith('Arrow')) return false;
  const target = event.target;
  return target instanceof Element && target.closest('.monaco-editor') !== null;
}

/**
 * A thread archived elsewhere (another window, CLI, agent board) leaves the
 * split: other scopes are stripped silently, the visible split closes the
 * pane through `closePane` so focus and route follow. A lone pane stays.
 */
function usePruneArchivedThreadPanes(closePane: (paneId: string) => void): void {
  const closePaneRef = useRef(closePane);
  closePaneRef.current = closePane;
  useEffect(
    () =>
      onThreadArchived((threadId) => {
        useSplitWorkspace.getState().closePanesForThreads([threadId], { inactiveScopesOnly: true });
        for (;;) {
          const current = useSplitWorkspace.getState().layout;
          if (current === null || countPanes(current.root) < 2) return;
          const stale = listPanes(current.root).find(
            (pane) => pane.content.kind === 'thread' && pane.content.threadId === threadId
          );
          if (stale === undefined) return;
          closePaneRef.current(stale.paneId);
          if (useSplitWorkspace.getState().layout === current) return;
        }
      }),
    []
  );
}

function useSplitPaneShortcuts(props: {
  enabled: boolean;
  layout: SplitLayout;
  focusPane: (paneId: string) => void;
  closePane: (paneId: string) => void;
  toggleMaximizePane: (paneId: string) => void;
}) {
  const latest = useRef(props);
  latest.current = props;
  const [run] = useState(() => (command: PaneCommandId): boolean => {
    const { enabled, layout, focusPane, closePane, toggleMaximizePane } = latest.current;
    if (!enabled) return false;
    // Palette runs can follow each other before a rerender; read live state.
    const current = useSplitWorkspace.getState().layout ?? layout;
    const panes = listPanes(current.root);
    const index = paneCommandFocusIndex(command);
    if (index !== null) {
      const pane = panes[index];
      if (!pane) return false;
      focusPane(pane.paneId);
      return true;
    }
    const direction = paneCommandDirection(command);
    if (direction !== null) {
      const target = getDirectionalPaneId(current.root, current.focusedPaneId, direction);
      if (target === null) return false;
      focusPane(target);
      return true;
    }
    switch (command) {
      case 'pane.focus.previous':
      case 'pane.focus.next': {
        const target = getAdjacentPaneId(panes, current.focusedPaneId, command === 'pane.focus.next' ? 1 : -1);
        if (target === null) return false;
        focusPane(target);
        return true;
      }
      case 'pane.maximize.toggle': {
        const maximized = useSplitWorkspace.getState().maximizedPaneId;
        toggleMaximizePane(
          maximized !== null && findPane(current.root, maximized) !== null ? maximized : current.focusedPaneId
        );
        return true;
      }
      case 'pane.close':
        closePane(current.focusedPaneId);
        return true;
      default:
        return false;
    }
  });
  useEffect(() => (props.enabled ? registerPaneCommandHandler(run) : undefined), [props.enabled, run]);
  // Subscribed once: re-adding the capture listener on every layout change
  // would queue it behind the global shortcuts handler (⌘N tab switching).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!latest.current.enabled) return;
      // Plain typing never reaches a binding; skip the binding lookup for it.
      if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.length === 1) return;
      const command = commandForShortcutEvent(PANE_SHORTCUT_COMMANDS, event, undefined, {
        acceptControlAsMod: true
      });
      if (command === null || editorOwnsArrowChord(event)) return;
      // ⌘N past the last pane keeps its non-split meaning (tab switching).
      const index = paneCommandFocusIndex(command);
      if (index !== null && !listPanes(latest.current.layout.root)[index]) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      run(command);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [run]);
}

interface SplitTreeProps {
  paneHosts: ReadonlyMap<string, HTMLDivElement>;
  node: LayoutNode;
  path: SplitPath;
  dimsInactiveSplits: boolean;
  focusedPaneId: string;
  maximizedPaneId: string | null;
  onFocusPane: (paneId: string) => void;
  onClosePane: (paneId: string) => void;
  onToggleMaximizePane: (paneId: string) => void;
  onMovePaneToSide: (paneId: string, side: SplitSide) => void;
  onResize: (splitPath: SplitPath, childIndex: number, fraction: number) => void;
  onNavigateInPane: NavigateInPane;
  onBeginPaneDrag: BeginPaneDrag;
}

function PaneSlot({ host, hidden = false }: { host: HTMLDivElement; hidden?: boolean }) {
  const attach = useCallback((slot: HTMLDivElement | null) => {
    if (slot) {
      if (host.parentElement !== slot) moveConnectedElement(slot, host);
      // Navigation can reuse a slot with a different portal host. Clear only
      // the obsolete siblings, without detaching the newly attached iframe.
      for (const child of [...slot.children]) if (child !== host) child.remove();
    } else if (host.isConnected && supportsConnectedMove(host.ownerDocument)) {
      // The split tree can change shape without unmounting its portal. Keep
      // its iframe contexts connected between the old and new slot refs.
      const parking = connectedDomParkingHost(host.ownerDocument);
      moveConnectedElement(parking, host);
      queueMicrotask(() => {
        // A closed pane has no replacement slot; release its empty host.
        if (host.parentElement === parking) host.remove();
      });
    }
  }, [host]);
  return <div className="split-pane-slot" hidden={hidden} ref={attach} />;
}

function SplitPane(props: SplitTreeProps & { node: PaneNode; isSplitPane: boolean }) {
  const { node, focusedPaneId, isSplitPane } = props;
  const isFocused = node.paneId === focusedPaneId;
  const isMaximized = isSplitPane && node.paneId === props.maximizedPaneId;
  const isHiddenByMaximize = isSplitPane && props.maximizedPaneId !== null && !isMaximized;
  return (
    <div
      onPointerDown={() => props.onFocusPane(node.paneId)}
      onFocus={() => props.onFocusPane(node.paneId)}
      className={[
        'split-pane',
        isFocused ? 'is-focused' : '',
        isMaximized ? 'is-maximized' : '',
        isHiddenByMaximize ? 'is-hidden' : ''
      ]
        .filter(Boolean)
        .join(' ')}
      data-split-pane-id={node.paneId}
      data-focused={isFocused ? 'true' : 'false'}
      data-maximized={isMaximized ? 'true' : undefined}
      aria-hidden={isHiddenByMaximize || undefined}
    >
      {isSplitPane && paneUsesHostBar(node.content) ? (
        <SplitPaneBar
          content={node.content}
          isMaximized={isMaximized}
          onClose={() => props.onClosePane(node.paneId)}
          onMoveToSide={(side) => props.onMovePaneToSide(node.paneId, side)}
          onToggleMaximize={() => props.onToggleMaximizePane(node.paneId)}
          onBeginDrag={(event, label) => props.onBeginPaneDrag(node.paneId, event, label)}
        />
      ) : null}
      <WorkspacePaneContent
        content={node.content}
        timelineEnabled={!isHiddenByMaximize && (isSplitPane || isFocused)}
        paneId={node.paneId}
        isFocused={isFocused}
        isSplitPane={isSplitPane}
        secondaryPanelRegistry={null}
        onRequestClose={isSplitPane ? () => props.onClosePane(node.paneId) : null}
        isMaximized={isMaximized}
        onToggleMaximize={isSplitPane ? () => props.onToggleMaximizePane(node.paneId) : null}
        onMoveToSide={isSplitPane ? (side) => props.onMovePaneToSide(node.paneId, side) : undefined}
        isBoundedPane={isSplitPane}
        navigateInPane={props.onNavigateInPane}
        onBeginPaneDrag={isSplitPane ? props.onBeginPaneDrag : undefined}
      />
      {isSplitPane && <div
        aria-hidden
        className={`split-pane-scrim${isFocused || !props.dimsInactiveSplits ? '' : ' is-dimmed'}`}
      />}
    </div>
  );
}

function SplitTree(props: SplitTreeProps) {
  const { node, path } = props;
  if (node.type === 'pane') {
    return <PaneSlot host={props.paneHosts.get(node.paneId)!} />;
  }

  return (
    <div className={`split-tree split-tree--${node.dir}`}>
      {node.children.map((child, index) => (
        <Fragment key={paneKey(child)}>
          {index > 0 ? (
            <SplitDivider
              key={JSON.stringify([path, paneKey(node.children[index - 1]!), paneKey(child)])}
              dir={node.dir}
              fraction={(node.sizes[index - 1] ?? 1) / ((node.sizes[index - 1] ?? 1) + (node.sizes[index] ?? 1))}
              hidden={props.maximizedPaneId !== null}
              onResize={(fraction) => props.onResize(path, index - 1, fraction)}
            />
          ) : null}
          <div className="split-tree-child" style={{ flex: `${node.sizes[index] ?? 1} 1 0` }}>
            <SplitTree {...props} node={child} path={[...path, index]} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

function WorkspacePaneContent({
  content,
  timelineEnabled = true,
  paneId,
  isFocused,
  isSplitPane,
  secondaryPanelRegistry,
  onRequestClose,
  isMaximized,
  onToggleMaximize,
  onMoveToSide,
  isBoundedPane,
  navigateInPane,
  onBeginPaneDrag
}: {
  content: PaneContent;
  timelineEnabled?: boolean;
  paneId: string;
  isFocused: boolean;
  isSplitPane: boolean;
  secondaryPanelRegistry: PaneSecondaryPanelRegistry | null;
  onRequestClose: (() => void) | null;
  isMaximized: boolean;
  onToggleMaximize: (() => void) | null;
  onMoveToSide?: (side: SplitSide) => void;
  isBoundedPane: boolean;
  navigateInPane: NavigateInPane;
  onBeginPaneDrag?: BeginPaneDrag;
}) {
  const beginPaneDrag = useMemo(
    () =>
      onBeginPaneDrag
        ? (event: ReactPointerEvent, label: string) => onBeginPaneDrag(paneId, event, label)
        : undefined,
    [onBeginPaneDrag, paneId]
  );
  const navigateInThisPane = useCallback(
    (threadId: string, projectId: string | null) => navigateInPane(paneId, threadId, projectId),
    [navigateInPane, paneId]
  );
  const value = usePaneContextValue({
    paneId,
    isFocused,
    isSplitPane,
    secondaryPanelRegistry,
    onRequestClose,
    isMaximized,
    onToggleMaximize,
    onMoveToSide,
    isBoundedPane,
    beginPaneDrag,
    navigateInPane: navigateInThisPane
  });

  return (
    <PaneContextProvider value={value}>
      <PaneBody content={content} paneId={paneId} timelineEnabled={timelineEnabled} />
    </PaneContextProvider>
  );
}

function PaneBody({
  content,
  timelineEnabled,
  paneId
}: {
  content: PaneContent;
  timelineEnabled: boolean;
  paneId: string;
}) {
  const projects = useData((s) => s.projects);
  if (content.kind === 'thread') {
    return <ThreadDetail key={content.threadId} threadId={content.threadId} timelineEnabled={timelineEnabled} />;
  }
  if (content.kind === 'agent-session') {
    return (
      <AgentSessionPage
        key={content.sessionId}
        projectId={content.projectId}
        sessionId={content.sessionId}
      />
    );
  }
  if (content.kind === 'home') {
    return <HomeView />;
  }
  if (content.kind === 'inbox') {
    return <InboxView />;
  }
  if (content.kind === 'agents') {
    return <AgentsView />;
  }
  if (content.kind === 'scheduler' || content.kind === 'schedule' || content.kind === 'new-schedule') {
    return (
      <Suspense fallback={<DelayedStencilList label="Loading scheduler" className="zcc-stencil-padded" />}>
        {content.kind === 'scheduler' ? <SchedulerView /> : (
          <ScheduleDetailPage
            key={content.kind === 'schedule' ? content.scheduleId : `new:${content.projectId ?? ''}`}
            projectId={content.projectId ?? null}
            scheduleId={content.kind === 'schedule' ? content.scheduleId : null}
          />
        )}
      </Suspense>
    );
  }
  if (content.kind === 'new-thread') {
    const project = content.projectId
      ? projects.find((row) => row.id === content.projectId)
      : undefined;
    return <NewThreadView project={project} />;
  }
  if (content.kind === 'plugin-panel') {
    return (
      <PluginPanelPaneView
        pluginId={content.pluginId}
        panelPath={content.panelPath}
        subPath={content.subPath}
      />
    );
  }
  if (content.kind === 'project-view') {
    return (
      <ProjectModePane
        visible={timelineEnabled}
        projectId={content.projectId}
        mode={content.mode}
        paneId={paneId}
      />
    );
  }
  if (content.kind === 'empty') {
    return <EmptySplitPane />;
  }
  return <div className="split-pane-empty">This page cannot live in a split pane.</div>;
}

function EmptySplitPane() {
  return (
    <section className="split-pane-empty-well" data-testid="split-pane-empty">
      <div className="split-pane-empty">
        <p className="split-pane-empty-copy">Drop a view here</p>
        <p className="split-pane-empty-hint">Or choose a view from the sidebar.</p>
      </div>
    </section>
  );
}

function paneKey(node: LayoutNode): string {
  return node.type === 'pane' ? node.paneId : listPanes(node).map((pane) => pane.paneId).join('-');
}


/** Routable identity, independent of location in the split tree. */
function paneContentKey(pane: PaneNode): string {
  const content = pane.content;
  switch (content.kind) {
    case 'empty': return JSON.stringify(['empty', pane.paneId]);
    case 'plugin-panel': return JSON.stringify(['plugin-panel', content.pluginId, content.panelPath]);
    case 'agent-session': return JSON.stringify(['agent-session', content.sessionId]);
    case 'schedule': return JSON.stringify(['schedule', content.scheduleId]);
    default: return paneContentRoute(content);
  }
}
