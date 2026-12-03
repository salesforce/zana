import { useEffect, useRef, useState } from 'react';
import { PanelBottomOpen, PanelRightOpen } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { TerminalSession } from '@zana-ai/zcc-domain/product';
import { useIsCompactViewport } from '../../hooks/useIsCompactViewport.js';
import { useBasicUi } from '../../lib/basic-ui.js';
import { countPanes, findPane, findPaneByContent, MAX_PANES, paneContentMatches, replacePaneContent, splitPane } from '../../lib/split-layout/ops.js';
import { paneContentRoute } from '../../lib/split-layout/splitThreadNavigation.js';
import { useSplitWorkspace } from '../../lib/split-layout/store.js';
import { useData } from '../../store.js';
import { useOptionalPaneContext } from '../thread-detail/PaneContext.js';

/** Pin the source shell by ID so selecting another project tab cannot replace it. */
export function TerminalSplitActions({ session }: { session: TerminalSession }) {
  const pane = useOptionalPaneContext();
  const navigate = useNavigate();
  const compact = useIsCompactViewport();
  const basic = useBasicUi();
  const full = useSplitWorkspace((s) => !!s.layout && countPanes(s.layout.root) >= MAX_PANES);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const current = useRef(false);
  useEffect(() => {
    current.current = true;
    return () => { current.current = false; };
  }, []);

  const paneId = pane?.paneId;
  if (!paneId || compact || basic || session.providerSignIn || session.environment === 'sandbox' || session.environment === 'microvm') return null;

  async function split(side: 'right' | 'bottom') {
    const start = useSplitWorkspace.getState();
    if (pending.current || !paneId || !start.layout || countPanes(start.layout.root) >= MAX_PANES) return;
    const source = findPane(start.layout.root, paneId);
    if (!source) return;
    const routeProjectId = source.content.kind === 'agent-session' ? source.content.projectId : session.projectId;
    const original = { kind: 'agent-session' as const, projectId: routeProjectId, sessionId: session.id };
    pending.current = true;
    setBusy(true);
    try {
      const created = await useData.getState().createTerminal(session.projectId, 'shell', 80, 24, {
        hostId: session.hostId,
        workspace: session.workspaceEnvironmentId ? { kind: 'reuse', environmentId: session.workspaceEnvironmentId } : undefined
      });
      if (!created) return;
      // The user can navigate away, close the source, or fill the final slot
      // while a remote shell is starting. Release that unused PTY in its project.
      const workspace = useSplitWorkspace.getState();
      const layout = workspace.layout;
      const target = layout && findPane(layout.root, paneId);
      if (!current.current || start.scopeKey !== workspace.scopeKey || !layout || !target ||
          !paneContentMatches(target.content, source.content) || countPanes(layout.root) >= MAX_PANES) {
        await useData.getState().closeTerminal(created.id, session.projectId);
        return;
      }
      // A shell may already have its own pane beside the project's tab strip.
      // Keep the strip in that case so the same session is never pinned twice.
      const pinned = source.content.kind === 'project-view' && !findPaneByContent(layout.root, original)
        ? replacePaneContent(layout, paneId, original) : layout;
      const added = { ...original, sessionId: created.id };
      workspace.setMaximizedPaneId(null);
      workspace.setLayout(splitPane(pinned, paneId, side, added));
      void navigate(paneContentRoute(added));
    } finally {
      pending.current = false;
      if (current.current) setBusy(false);
    }
  }

  const actions = [
    { side: 'right', label: 'Split right', Icon: PanelRightOpen },
    { side: 'bottom', label: 'Split below', Icon: PanelBottomOpen }
  ] as const;
  return (
    <div className="split-pane-header-actions" role="group" aria-label="Split terminal">
      {actions.map(({ side, label, Icon }) => (
        <button key={side} type="button" className="icon-btn" aria-label={label}
          title={full ? `All ${MAX_PANES} panes are open` : label}
          disabled={busy || full} onClick={() => void split(side)}>
          <Icon size={15} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
