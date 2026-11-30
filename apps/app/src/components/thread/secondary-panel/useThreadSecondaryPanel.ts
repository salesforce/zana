import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { product } from '../../../lib/product-client.js';
import { useData, useUi } from '../../../store.js';
import { closePanelTab, waitForPanelTerminalExit } from './panelTerminalLifecycle.js';
import { forgetAgentTerminal } from './useThreadOpenTerminalSignal.js';
import { forgetRetainedHtmlPreviewTab, observeRetainedHtmlPreviewTabs, retainHtmlPreviewOwnerTabs } from './htmlPreviewRetention.js';
import { useCompactLayout } from '../../../hooks/useCompactLayout.js';
import { createSecondaryPanelCommands } from './threadSecondaryPanelLogic.js';
import {
  applySecondaryPanelOpenWidth,
  closeClosableTab,
  closeSecondaryPanel,
  hasStoredSecondaryPanel,
  persistSecondaryPanel,
  restoreSecondaryPanel,
  scaleSecondaryPanelWidth,
  SECONDARY_PANEL_MODAL_OPEN_WIDTH_RATIO,
  SECONDARY_PANEL_OPEN_WIDTH_RATIO,
  secondaryPanelStatesEqual,
  type ThreadSecondaryPanelState
} from './threadSecondaryPanelState.js';
import {
  applyContractTabs,
  closableTabsToContract,
  contractTabsToClosable,
  revisionFromTabsResponse,
  tabsPutBody
} from './threadTabsContract.js';
import type { ThreadTab, ThreadTabsResponse } from '@zana-ai/zcc-server-contract';

const TABS_PUT_DEBOUNCE_MS = 300;

// Compare the fields this panel persists, in canonical property order. Incoming
// JSON order and server-only fields must not turn an SSE echo into another PUT.
function tabsSignature(tabs: ThreadTab[]): string {
  return JSON.stringify(closableTabsToContract(contractTabsToClosable(tabs)));
}

function isThreadTabsPayload(payload: unknown): payload is {
  threadId: string;
  revision: number;
  tabs: ThreadTab[];
} {
  if (!payload || typeof payload !== 'object') return false;
  const row = payload as Record<string, unknown>;
  return typeof row.threadId === 'string' && typeof row.revision === 'number' && Array.isArray(row.tabs);
}

export function useSecondaryPanel(
  ownerId: string | undefined,
  options?: {
    defaultOpen?: boolean;
    syncServer?: boolean;
    modal?: boolean;
    getContainerWidthPx?: () => number;
    getContainerElement?: () => HTMLElement | null | undefined;
  }
) {
  const compact = useCompactLayout();
  const defaultOpen = options?.defaultOpen === true;
  const syncServer = options?.syncServer === true;
  const layoutRef = useRef({
    compact,
    modal: options?.modal === true,
    getContainerWidthPx: options?.getContainerWidthPx,
    getContainerElement: options?.getContainerElement
  });
  layoutRef.current = {
    compact,
    modal: options?.modal === true,
    getContainerWidthPx: options?.getContainerWidthPx,
    getContainerElement: options?.getContainerElement
  };
  const ownerRef = useRef({ id: ownerId });
  if (ownerRef.current.id !== ownerId) ownerRef.current = { id: ownerId };
  const [state, setState] = useState<ThreadSecondaryPanelState>(() => {
    const restored = restoreSecondaryPanel(ownerId, { defaultOpen });
    return compact ? closeSecondaryPanel(restored) : restored;
  });
  const stateOwnerRef = useRef(ownerRef.current);
  const applyRemoteTabs = useCallback((tabs: ThreadTab[]) => {
    setState((current) => {
      const next = applyContractTabs(current, tabs);
      // Remote tabs must not take over the phone's conversation surface.
      return layoutRef.current.compact ? { ...next, isOpen: current.isOpen } : next;
    });
  }, []);
  useEffect(() => {
    if (ownerId && stateOwnerRef.current === ownerRef.current) {
      retainHtmlPreviewOwnerTabs(ownerId, new Set(state.tabs.map(tab => tab.id)));
    }
  }, [ownerId, state.tabs]);
  useEffect(() => {
    if (compact) setState((current) => closeSecondaryPanel(current));
  }, [compact]);
  const [hydratedOwner, setHydratedOwner] = useState<{ id: string | undefined } | null>(null);
  const serverHydrated = !syncServer || hydratedOwner === ownerRef.current;
  const revisionRef = useRef(0);
  const serverTabsRef = useRef<string | null>(null);
  const localVersionRef = useRef(0);
  const savedVersionRef = useRef(0);
  const savingRef = useRef(false);
  const pendingSaveRef = useRef<{
    owner: { id: string | undefined };
    state: ThreadSecondaryPanelState;
    version: number;
  } | null>(null);
  const mountedRef = useRef(true);
  const persistTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!ownerId || !syncServer || !serverHydrated || stateOwnerRef.current !== ownerRef.current || !serverTabsRef.current) return;
    // Hydration can create a preview after its HTTP response was observed.
    // Child layout effects mount the iframe before this passive effect runs.
    const savedTabs = JSON.parse(serverTabsRef.current) as ThreadTab[];
    observeRetainedHtmlPreviewTabs(ownerId, revisionRef.current, new Set(savedTabs.map(tab => tab.id)));
  }, [ownerId, syncServer, serverHydrated, state.tabs]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pendingSaveRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!ownerId) return;
    revisionRef.current = 0;
    serverTabsRef.current = null;
    localVersionRef.current = 0;
    savedVersionRef.current = 0;
    stateOwnerRef.current = ownerRef.current;
    const restored = restoreSecondaryPanel(ownerId, { defaultOpen });
    const next = layoutRef.current.compact ? closeSecondaryPanel(restored) : restored;
    setState((current) => (secondaryPanelStatesEqual(current, next) ? current : next));
  }, [defaultOpen, ownerId]);

  useEffect(() => {
    if (!syncServer || !ownerId) {
      return;
    }
    let cancelled = false;
    const owner = ownerRef.current;
    const initialVersion = localVersionRef.current;
    const hasLocalTabs = hasStoredSecondaryPanel(ownerId);
    const hydrate = async () => {
      try {
        const body = await product.threads.tabs(ownerId) as ThreadTabsResponse;
        if (cancelled) return;
        // Even a cached panel needs the current revision before its first PUT.
        if (body.revision < revisionRef.current) return;
        revisionRef.current = revisionFromTabsResponse(body);
        observeRetainedHtmlPreviewTabs(ownerId, revisionRef.current, new Set(body.tabs.map(tab => tab.id)));
        serverTabsRef.current = tabsSignature(body.tabs);
        if (!hasLocalTabs && body.tabs.length > 0 && localVersionRef.current === initialVersion) {
          applyRemoteTabs(body.tabs);
        }
      } catch {
        /* stay local */
      } finally {
        if (!cancelled) setHydratedOwner(owner);
      }
    };
    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [applyRemoteTabs, ownerId, syncServer]);

  useEffect(() => {
    if (!ownerId) return;
    if (syncServer && !serverHydrated) return;
    persistSecondaryPanel(ownerId, state);
    if (!syncServer) return;
    if (persistTimer.current) clearTimeout(persistTimer.current);
    const version = localVersionRef.current;
    const owner = ownerRef.current;
    persistTimer.current = setTimeout(() => {
      // Serialize saves, retaining only the latest pending snapshot, so a newer
      // snapshot uses the preceding save's revision without an unbounded queue.
      // Its SSE echo may arrive before the HTTP response; neither may replace
      // local tabs opened since that snapshot was captured.
      pendingSaveRef.current = { owner, state, version };
      if (savingRef.current) return;
      savingRef.current = true;
      void (async () => {
        try {
          while (pendingSaveRef.current) {
            const pending = pendingSaveRef.current;
            pendingSaveRef.current = null;
            if (!mountedRef.current || ownerRef.current !== pending.owner || !pending.owner.id) continue;
            try {
              const signature = tabsSignature(tabsPutBody(pending.state, 0).tabs);
              if (signature === serverTabsRef.current) {
                savedVersionRef.current = Math.max(savedVersionRef.current, pending.version);
                continue;
              }
              let body: ThreadTabsResponse;
              try {
                body = await product.threads.updateTabs(pending.owner.id, tabsPutBody(pending.state, revisionRef.current)) as ThreadTabsResponse;
              } catch (error) {
                if (!(error && typeof error === 'object' && 'status' in error && error.status === 409)) throw error;
                const latest = await product.threads.tabs(pending.owner.id) as ThreadTabsResponse;
                if (!mountedRef.current || ownerRef.current !== pending.owner) continue;
                revisionRef.current = Math.max(revisionRef.current, revisionFromTabsResponse(latest));
                serverTabsRef.current = tabsSignature(latest.tabs);
                // A newer queued edit supersedes this snapshot. Otherwise retry
                // once; a second conflict must not create an unbounded loop.
                if (pendingSaveRef.current) continue;
                body = signature === serverTabsRef.current ? latest
                  : await product.threads.updateTabs(pending.owner.id, tabsPutBody(pending.state, revisionRef.current)) as ThreadTabsResponse;
              }
              if (!mountedRef.current || ownerRef.current !== pending.owner) continue;
              observeRetainedHtmlPreviewTabs(pending.owner.id, body.revision, new Set(body.tabs.map(tab => tab.id)));
              if (body.revision >= revisionRef.current) serverTabsRef.current = tabsSignature(body.tabs);
              revisionRef.current = Math.max(revisionRef.current, revisionFromTabsResponse(body as ThreadTabsResponse));
              savedVersionRef.current = Math.max(savedVersionRef.current, pending.version);
            } catch { /* retain local state; a later edit retries the save */ }
          }
        } finally { savingRef.current = false; }
      })();
    }, TABS_PUT_DEBOUNCE_MS);
    return () => {
      if (persistTimer.current) clearTimeout(persistTimer.current);
    };
  }, [ownerId, serverHydrated, state, syncServer]);

  useEffect(() => {
    if (!ownerId) return;
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ threadId?: string }>).detail;
      if (detail?.threadId && detail.threadId !== ownerId) return;
      setState((current) => {
        const next = restoreSecondaryPanel(ownerId, { defaultOpen });
        return secondaryPanelStatesEqual(current, next) ? current : next;
      });
    };
    window.addEventListener('zcc:secondary-panel-changed', onChanged);
    return () => window.removeEventListener('zcc:secondary-panel-changed', onChanged);
  }, [defaultOpen, ownerId]);

  useEffect(() => {
    if (!syncServer || !ownerId) return;
    return product.threads.onTabs((payload) => {
      if (!isThreadTabsPayload(payload) || payload.threadId !== ownerId) return;
      if (payload.revision <= revisionRef.current) return;
      revisionRef.current = payload.revision;
      serverTabsRef.current = tabsSignature(payload.tabs);
      if (localVersionRef.current > savedVersionRef.current) return;
      applyRemoteTabs(payload.tabs);
    });
  }, [applyRemoteTabs, ownerId, syncServer]);

  const lastContainerWidthRef = useRef(0);
  const pendingOpenRatioRef = useRef<number | null>(null);
  const [containerElement, setContainerElement] = useState<HTMLElement | null>(null);
  // Track the mounted container element identity across delayed mounts and layout switches.
  useEffect(() => {
    const next = layoutRef.current.getContainerElement?.() ?? null;
    setContainerElement((current) => (current === next ? current : next));
  });

  const syncWidthToContainer = useCallback((observedWidthPx?: number) => {
    if (layoutRef.current.compact) return;
    const rawWidth = observedWidthPx !== undefined && observedWidthPx > 0
      ? observedWidthPx
      : (layoutRef.current.getContainerWidthPx?.() ?? 0);
    if (!(rawWidth > 0)) return;
    const previousWidth = lastContainerWidthRef.current;
    lastContainerWidthRef.current = rawWidth;
    const pendingRatio = pendingOpenRatioRef.current;
    pendingOpenRatioRef.current = null;
    setState((current) => {
      const target = pendingRatio !== null && current.isOpen && current.widthRatio === undefined
        ? { ...current, widthRatio: pendingRatio }
        : current;
      return scaleSecondaryPanelWidth(target, rawWidth, previousWidth);
    });
  }, []);

  useEffect(() => {
    lastContainerWidthRef.current = layoutRef.current.getContainerWidthPx?.() ?? 0;
    pendingOpenRatioRef.current = null;
  }, [ownerId]);

  useEffect(() => {
    if (compact || !state.isOpen || state.isMaximized) return;
    syncWidthToContainer();
  }, [compact, containerElement, ownerId, state.isMaximized, state.isOpen, syncWidthToContainer]);

  useEffect(() => {
    const onWindowResize = () => syncWidthToContainer();
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, [syncWidthToContainer]);

  useEffect(() => {
    if (!containerElement || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entryWidth = entries[0]?.contentRect?.width;
      const width = layoutRef.current.getContainerWidthPx?.() || entryWidth || 0;
      syncWidthToContainer(width);
    });
    observer.observe(containerElement);
    return () => observer.disconnect();
  }, [containerElement, ownerId, syncWidthToContainer]);

  const update = useCallback((recipe: (current: ThreadSecondaryPanelState) => ThreadSecondaryPanelState) => {
    setState((current) => {
      const containerWidthPx = layoutRef.current.getContainerWidthPx?.() ?? 0;
      const next = applySecondaryPanelOpenWidth(current, recipe(current), {
        containerWidthPx,
        modal: layoutRef.current.modal
      });
      if (!current.isOpen && next.isOpen && !(containerWidthPx > 0) && next.widthRatio === undefined) {
        pendingOpenRatioRef.current = layoutRef.current.modal
          ? SECONDARY_PANEL_MODAL_OPEN_WIDTH_RATIO
          : SECONDARY_PANEL_OPEN_WIDTH_RATIO;
      } else if (!next.isOpen || next.widthRatio !== undefined) {
        pendingOpenRatioRef.current = null;
      }
      if (!secondaryPanelStatesEqual(current, next)) localVersionRef.current++;
      return next;
    });
  }, []);

  const commands = useMemo(() => createSecondaryPanelCommands(update), [update]);
  const stateRef = useRef(state);
  stateRef.current = state;
  const closing = useRef(new Set<string>());
  const closeTab = useCallback(async (tabId: string) => {
    if (closing.current.has(tabId)) return;
    closing.current.add(tabId);
    const owner = ownerRef.current;
    const tabs = stateRef.current.tabs;
    try {
      await closePanelTab(tabs.find(tab => tab.id === tabId), tabs, {
        close: id => product.terminals.close(id),
        waitForExit: async id => {
          const projectId = Object.entries(useData.getState().terminals).find(([, sessions]) => sessions.some(session => session.id === id))?.[0];
          return !projectId || waitForPanelTerminalExit(id, () => product.terminals.list(projectId));
        },
        released: id => { forgetAgentTerminal(id); useData.getState().dismissTerminals([id]); },
        remove: id => {
          if (mountedRef.current && owner === ownerRef.current) {
            if (owner.id) forgetRetainedHtmlPreviewTab(owner.id, id);
            // The next bulk-close step may run before React renders this removal.
            // Keep shared terminal references current so their final tab stops the shell.
            stateRef.current = closeClosableTab(stateRef.current, id);
            commands.closeTab(id);
          }
        }
      });
    } catch (error) {
      useUi.getState().pushToast(error instanceof Error ? error.message : 'Could not close terminal', 'error');
    } finally { closing.current.delete(tabId); }
  }, [commands]);
  const closeTabs = useCallback(async (tabIds: string[]) => {
    const owner = ownerRef.current;
    for (const id of tabIds) {
      if (!mountedRef.current || owner !== ownerRef.current) return;
      await closeTab(id);
    }
  }, [closeTab]);
  return useMemo(() => ({ state, ...commands, closeTab, closeTabs }), [commands, state, closeTab, closeTabs]);
}

export function useThreadSecondaryPanel(
  threadId: string | undefined,
  options?: {
    modal?: boolean;
    getContainerWidthPx?: () => number;
    getContainerElement?: () => HTMLElement | null | undefined;
  }
) {
  return useSecondaryPanel(threadId, { syncServer: true, ...options });
}
