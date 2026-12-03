import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { PanelRight } from 'lucide-react';
import type { AgentState, CliPlanFile, SessionStats, TerminalSession } from '@zana-ai/zcc-domain/product';
import { product } from '../lib/product-client.js';
import { AgentDetailPanel } from './AgentDetailPanel.js';
import { AgentSessionHeader } from './AgentSessionHeader.js';
import { MobileMoreMenu } from './MobilePageHeader.js';
import { useCompactLayout } from '../hooks/useCompactLayout.js';
import { CliAgentSurface } from './CliAgentSurface.js';
import { AgentDiffPanel } from './AgentDiffPanel.js';
import { useSessionStats } from './AgentInsights.js';
import { ThreadSecondaryPanel } from './thread/secondary-panel/ThreadSecondaryPanel.js';
import { ThreadNewTabPage } from './thread/secondary-panel/ThreadNewTabPage.js';
import { ThreadFilePreviewTab } from './thread/secondary-panel/ThreadFilePreviewTab.js';
import { BrowserTabDeck } from './thread/secondary-panel/BrowserTabDeck.js';
import { DockedTerminalTab } from './thread/secondary-panel/DockedTerminalTab.js';
import { PluginTabDeck } from './thread/secondary-panel/PluginTabDeck.js';
import { ThreadPluginTab } from './thread/secondary-panel/ThreadPluginTab.js';
import { ThreadExplorerTab } from './thread/secondary-panel/ThreadExplorerTab.js';
import { ThreadInboxTab } from './thread/secondary-panel/ThreadInboxTab.js';
import { ThreadPlanPanel } from './thread/secondary-panel/ThreadPlanPanel.js';
import {
  planFileTabTitle,
  type ThreadPlanDocument
} from './thread/secondary-panel/thread-plan-document.js';
import { useSecondaryPanel } from './thread/secondary-panel/useThreadSecondaryPanel.js';
import { useInAppBrowserPanel } from './thread/secondary-panel/useInAppBrowserPanel.js';
import { useDesktopBrowserReveal } from '../lib/use-desktop-browser-reveal.js';
import { useThreadOpenFileSignal } from './thread/secondary-panel/useThreadOpenFileSignal.js';
import { appendThreadRecentItem, tabInputFromRecentItem } from './thread/secondary-panel/threadRecentItems.js';
import {
  activeClosableTab,
  activePinnedView
} from './thread/secondary-panel/threadSecondaryPanelState.js';
import { getDesktopBrowserApi } from '../lib/desktop-browser.js';
import { getBrowserUrlHost } from '../lib/browser-url.js';
import { useBasicUi } from '../lib/basic-ui.js';
import { useOptionalPaneContext } from '../views/thread-detail/PaneContext.js';
import { agentSessionPanelOwnerId, ThreadPanelOwnerProvider } from '../plugins/thread-panel-owner.js';
import { SplitPaneHeaderActions } from '../views/thread-detail/SplitPaneHeaderActions.js';
import { TerminalSplitActions } from '../views/project/TerminalSplitActions.js';
import { registerTerminalDock } from '../lib/terminal-dock-targets.js';

/**
 * CLI-agent inspector split: live PTY on the left, the same secondary-panel
 * chrome threads use on the right (Info / Diff / extra tabs). Hide/show,
 * resize, and maximize are the thread chrome — not AgentDetailPanel's rail.
 *
 * Sidecar terminals have individual portal targets so they can accompany the
 * live agent grid, including a shell carried over from New chat.
 */

function isAbsoluteFsPath(path: string): boolean {
  return path.startsWith('/') || /^[a-zA-Z]:[\\/]/u.test(path);
}

function trimTrailingSlash(path: string): string {
  if (path === '/') return '/';
  return path.replace(/\/+$/u, '');
}

/**
 * Make a transcript write path comparable to git status keys (absolute).
 * Relative paths resolve against `cwd`; `..` cannot climb out of cwd.
 * Absolute paths pass through. Empty / unresolvable paths are dropped.
 */
export function resolveWriteScopePath(path: string, cwd: string): string | null {
  if (!path) return null;
  const normalized = path.replace(/\\/g, '/');
  if (isAbsoluteFsPath(normalized) || isAbsoluteFsPath(path)) {
    return trimTrailingSlash(normalized);
  }
  if (!cwd) return null;
  const absCwd = trimTrailingSlash(cwd.replace(/\\/g, '/'));
  const win = /^[a-zA-Z]:/u.test(absCwd);
  const segs = absCwd.split('/').filter((seg, index) => seg !== '' || (index === 0 && !win));
  const cwdLen = segs.length;
  for (const seg of normalized.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (segs.length <= cwdLen) return null;
      segs.pop();
      continue;
    }
    segs.push(seg);
  }
  return segs.join('/') || '/';
}

export function agentWriteScope(stats: SessionStats | null, cwd = ''): Set<string> | null {
  if (!stats) return null;
  const paths = stats.files
    .filter((file) => file.op !== 'R')
    .map((file) => resolveWriteScopePath(file.path, cwd))
    .filter((path): path is string => Boolean(path));
  if (paths.length === 0) return null;
  return new Set(paths);
}

export function cliPlanDocument(snapshot: CliPlanFile | null): ThreadPlanDocument {
  return {
    markdown: snapshot?.markdown ?? null,
    filePath: snapshot?.path ?? null,
    prompt: null,
    source: snapshot ? 'durable' : 'empty'
  };
}

/** True when a plan file lives under the session cwd (safe for project file-preview). */
export function canPreviewCliPlanFile(path: string, cwd: string): boolean {
  if (!path || !cwd) return false;
  const prefix = cwd.endsWith('/') ? cwd : `${cwd}/`;
  return path === cwd || path.startsWith(prefix);
}

export function useCliPlanSnapshot(session: TerminalSession): CliPlanFile | null {
  const [snapshot, setSnapshot] = useState<CliPlanFile | null>(null);
  const intent = Boolean(session.cliPlanIntent);
  useEffect(() => {
    if (!intent) {
      setSnapshot(null);
      return;
    }
    let cancelled = false;
    const { cliPlan, cliPlanWatch, cliPlanUnwatch, onCliPlan } = product.terminals;
    void cliPlan(session.id).then((file) => {
      if (!cancelled) setSnapshot(file);
    }).catch(() => {
      if (!cancelled) setSnapshot(null);
    });
    const stop = onCliPlan((id, file) => {
      if (id === session.id) setSnapshot(file);
    });
    void cliPlanWatch(session.id);
    return () => {
      cancelled = true;
      stop();
      void cliPlanUnwatch(session.id);
    };
  }, [intent, session.id]);
  return snapshot;
}

export function AgentSessionView(props: ComponentProps<typeof DesktopAgentSessionView>) {
  return <CliAgentSurface><DesktopAgentSessionView {...props} /></CliAgentSurface>;
}

function DesktopAgentSessionView({
  session,
  projectId,
  projectName,
  projectColor,
  projectRemote = false,
  state,
  terminalAnchorId,
  footer,
  showProject = false,
  showIdentity = false,
  cohort = null,
  background = false,
  heartbeat = null,
  stats: providedStats,
  maxFiles,
  maxQueue,
  stageChrome,
  stageOverlay,
  focusDiffKey = 0,
  modal = false,
  mobileTitleInShell = false
}: {
  session: TerminalSession;
  projectId: string;
  projectName: string;
  projectColor?: string;
  projectRemote?: boolean;
  state: AgentState;
  terminalAnchorId: string;
  footer?: ReactNode;
  showProject?: boolean;
  showIdentity?: boolean;
  cohort?: { teamName: string; role: string } | null;
  background?: boolean;
  heartbeat?: { checked: boolean; onToggle: () => void } | null;
  stats?: SessionStats | null;
  maxFiles?: number;
  maxQueue?: number;
  stageChrome?: ReactNode;
  stageOverlay?: ReactNode;
  focusDiffKey?: number;
  modal?: boolean;
  mobileTitleInShell?: boolean;
}) {
  const basicUi = useBasicUi();
  const compact = useCompactLayout();
  const pane = useOptionalPaneContext();
  const viewRef = useRef<HTMLElement>(null);
  const terminalAnchor = useRef<HTMLDivElement>(null);
  const splitShell = !modal && session.profile === 'shell' && pane?.isSplitPane;
  useLayoutEffect(() => {
    if (splitShell && terminalAnchor.current) return registerTerminalDock(session.id, terminalAnchor.current);
  }, [splitShell, session.id]);
  const panelOwnerId = agentSessionPanelOwnerId(session.id, modal);
  const panel = useSecondaryPanel(panelOwnerId, {
    defaultOpen: !modal && session.profile !== 'shell',
    modal,
    getContainerWidthPx: () => viewRef.current?.clientWidth ?? 0
  });
  useInAppBrowserPanel(panelOwnerId, panel);
  useDesktopBrowserReveal({
    threadId: session.id,
    isFocused: !modal || pane?.isFocused !== false,
    browserTabs: panel.state.tabs.filter((tab) => tab.kind === 'browser'),
    activateTab: panel.activateTab,
    addTab: (tab) => panel.addTab(tab)
  });
  useThreadOpenFileSignal({
    threadId: session.id,
    environmentId: session.cwd || null,
    openTab: (tab) => {
      if (tab.kind === 'file-preview' && tab.path) {
        appendThreadRecentItem(session.id, { kind: 'file', source: 'workspace', path: tab.path });
      } else if (tab.kind === 'storage-preview' && tab.path) {
        appendThreadRecentItem(session.id, { kind: 'file', source: 'thread-storage', path: tab.path });
      }
      panel.addTab(tab);
    }
  });
  const exited = session.status === 'exited';
  const loadedStats = useSessionStats(session.id, projectId, exited, providedStats === undefined);
  const stats = providedStats ?? loadedStats;
  const writeScope = agentWriteScope(stats, session.cwd);
  const cliPlan = useCliPlanSnapshot(session);
  const showPlanPin = Boolean(session.cliPlanIntent) || Boolean(cliPlan);

  useEffect(() => {
    if (!focusDiffKey) return;
    panel.selectPin('diff');
    // selectPin is re-created each render; the nonce is the only trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusDiffKey]);

  const pin = activePinnedView(panel.state);
  const closable = activeClosableTab(panel.state);
  const panelOpen = panel.state.isOpen;
  const viewClass = [
    'thread-detail-view',
    'agent-session-view',
    modal ? 'thread-detail-view--modal' : '',
    pane?.isSplitPane ? 'thread-detail-view--split-pane' : '',
    pane?.isFocused === false ? 'is-pane-inactive' : '',
    panelOpen ? 'is-secondary-open' : '',
    panel.state.isMaximized ? 'is-secondary-maximized' : ''
  ].filter(Boolean).join(' ');

  let panelBody: ReactNode = null;
  if (pin === 'info') {
    panelBody = (
      <AgentDetailPanel
        variant="embedded"
        collapsible={false}
        showIdentity={showIdentity}
        session={session}
        projectId={projectId}
        projectName={projectName}
        projectColor={projectColor}
        state={state}
        showProject={showProject}
        cohort={cohort}
        background={background}
        heartbeat={heartbeat}
        maxFiles={maxFiles}
        maxQueue={maxQueue}
        stats={stats}
      />
    );
  } else if (pin === 'diff') {
    panelBody = (
      <AgentDiffPanel
        cwd={session.cwd}
        isRemote={projectRemote}
        exited={exited}
        scope={writeScope}
      />
    );
  } else if (pin === 'plan') {
    const document = cliPlanDocument(cliPlan);
    panelBody = (
      <ThreadPlanPanel
        document={document}
        emptyLabel="Waiting for the CLI to write a plan…"
        onOpenFile={
          document.filePath && canPreviewCliPlanFile(document.filePath, session.cwd)
            ? (path) => {
                panel.addTab({ kind: 'file-preview', title: planFileTabTitle(path), path });
              }
            : undefined
        }
      />
    );
  } else if (closable?.kind === 'new-tab') {
    panelBody = (
      <ThreadNewTabPage
        projectId={projectId}
        cwd={session.cwd}
        threadId={session.id}
        allowSidecarTerminal={false}
        onOpenFile={(path, title) => {
          appendThreadRecentItem(session.id, { kind: 'file', source: 'workspace', path });
          panel.addTab({ kind: 'file-preview', title, path });
        }}
        onOpenBrowser={() => panel.addTab({ kind: 'browser', title: 'Browser', url: '' })}
        onOpenExplorer={() => panel.addTab({ kind: 'explorer', title: 'Explorer' })}
        onOpenInbox={() => panel.addTab({ kind: 'inbox', title: 'Inbox' })}
        onOpenPlugin={(moduleId, title, options) => {
          appendThreadRecentItem(session.id, { kind: 'plugin', moduleId, actionId: options?.actionId, title });
          panel.addTab({
            kind: 'plugin',
            title,
            moduleId,
            actionId: options?.actionId,
            params: options?.params ?? null,
            layout: options?.layout
          });
        }}
        onOpenRecent={(item) => panel.addTab(tabInputFromRecentItem(item))}
        panelScope="agent-session"
      />
    );
  } else if ((closable?.kind === 'file-preview' || closable?.kind === 'storage-preview') && closable.path) {
    panelBody = (
      <ThreadFilePreviewTab
        threadId={session.id}
        previewId={closable.id}
        previewRevision={closable.previewRevision}
        path={closable.path}
        openerKey={closable.openerKey}
        projectId={projectId}
        storage={closable.kind === 'storage-preview'}
        lineNumber={closable.lineNumber ?? null}
      />
    );
  } else if (closable?.kind === 'browser') {
    panelBody = null;
  } else if (closable?.kind === 'explorer') {
    panelBody = <ThreadExplorerTab projectId={projectId} />;
  } else if (closable?.kind === 'inbox') {
    panelBody = <ThreadInboxTab projectId={projectId} />;
  } else if (closable?.kind === 'terminal') {
    panelBody = closable.sessionId ? <DockedTerminalTab sessionId={closable.sessionId} /> : null;
  }

  return (
    <ThreadPanelOwnerProvider ownerId={panelOwnerId}>
    <section
      ref={viewRef}
      className={viewClass}
      data-testid="agent-session-view"
      style={panelOpen ? { ['--thread-secondary-width' as string]: `${panel.state.widthPx}px` } : undefined}
    >
      <div className="thread-detail-split">
      <div className="thread-detail-main agent-session-main">
        <AgentSessionHeader title={session.title}
          useShellTitle={mobileTitleInShell && !modal && pane?.isFocused !== false}>
            {pane && !modal && session.profile === 'shell' && <TerminalSplitActions session={session} />}
            <SplitPaneHeaderActions />
            {!panelOpen && compact && <MobileMoreMenu title="Agent">
              <button type="button" onClick={panel.open}><PanelRight size={16} aria-hidden="true" /> Agent tools</button>
            </MobileMoreMenu>}
            {!panelOpen && !compact ? (
              <button
                type="button"
                className="icon-btn"
                title="Show right panel"
                aria-label="Show right panel"
                data-testid="thread-secondary-show"
                onClick={panel.open}
              >
                <PanelRight size={14} />
              </button>
            ) : null}
        </AgentSessionHeader>
        {stageChrome}
        <div className="agent-session-terminal" id={terminalAnchorId} ref={terminalAnchor} />
        {stageOverlay}
      </div>
      {panelOpen ? (
        <ThreadSecondaryPanel
          state={panel.state}
          showDiffPin
          showPlanPin={showPlanPin}
          footer={footer}
          onSelectInfo={() => panel.selectPin('info')}
          onSelectDiff={() => panel.selectPin('diff')}
          onSelectPlan={() => panel.selectPin('plan')}
          onNewTab={panel.openNewTab}
          onCloseTab={panel.closeTab}
          onCloseTabs={panel.closeTabs}
          onActivateTab={panel.activateTab}
          onToggleMaximized={panel.toggleMaximized}
          onHide={panel.close}
          onResize={panel.setWidth}
        >
          {panelBody}
          <PluginTabDeck
            tabs={panel.state.tabs}
            activeId={panel.state.activeId}
            ownerId={session.id}
            render={(tab, active) => (
              <ThreadPluginTab
                moduleId={tab.moduleId!}
                projectId={projectId}
                threadId={session.id}
                actionId={tab.actionId}
                params={tab.params}
                layout={tab.layout}
                surface="agent-session"
                tabId={tab.id}
                active={active}
                tabState={tab.tabState}
                onTabStateChange={(next) => panel.setTabState(tab.id, next)}
              />
            )}
          />
          <BrowserTabDeck
            browserTabs={panel.state.tabs.filter((tab) => tab.kind === 'browser')}
            activeBrowserTabId={closable?.kind === 'browser' ? closable.id : null}
            canShowNativeBrowserView={!basicUi && panelOpen && (modal || pane?.isFocused !== false)}
            threadId={session.id}
            onUpdate={({ tabId, url, title }) => {
              const nextTitle = title && title.length > 0 ? title : getBrowserUrlHost(url) || 'Browser';
              panel.patchTab(tabId, { url, title: nextTitle });
              if (url) appendThreadRecentItem(session.id, { kind: 'browser', url, title: nextTitle });
            }}
            onStopAutomation={(targetId) => {
              void getDesktopBrowserApi()?.releaseControl?.(
                panel.state.tabs.find((row) => row.automationTargetId === targetId)?.id ?? targetId
              );
              void getDesktopBrowserApi()?.stopAutomation?.(targetId);
              const tab = panel.state.tabs.find((row) => row.automationTargetId === targetId);
              if (tab) panel.patchTab(tab.id, { automationTargetId: null });
            }}
          />
        </ThreadSecondaryPanel>
      ) : null}
      </div>
    </section>
    </ThreadPanelOwnerProvider>
  );
}
