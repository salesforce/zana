import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCompactLayout } from '../hooks/useCompactLayout.js';
import { useIsCompactViewport } from '../hooks/useIsCompactViewport.js';
import { inspectRouteProjectId } from '../lib/inspect-session.js';
import { getThreadRoutePath } from '../lib/route-paths.js';
import { listPanes } from '../lib/split-layout/ops.js';
import { placeInSplit } from '../lib/split-layout/splitPlacement.js';
import { focusedPaneRoute, threadPaneContent } from '../lib/split-layout/splitThreadNavigation.js';
import { useSplitWorkspace } from '../lib/split-layout/store.js';
import { useData, useUi } from '../store.js';
import { ThreadModal } from './ThreadModal.js';

export function ThreadModalHost() {
  const classicSessionViewEnabled = useData((s) => s.classicSessionViewEnabled);
  const threadTabsEnabled = useData((s) => s.threadTabsEnabled);
  const isCompact = useIsCompactViewport();
  const fullPageView = useCompactLayout() || classicSessionViewEnabled || (threadTabsEnabled && !isCompact);
  const threadModal = useUi((s) => s.threadModal);
  const navigate = useNavigate();
  const close = () => useUi.getState().closeThreadModal();
  useEffect(() => {
    if (!fullPageView || !threadModal || threadModal.split) return;
    navigate(getThreadRoutePath(threadModal.threadId, inspectRouteProjectId(null)));
    useUi.getState().closeThreadModal();
  }, [fullPageView, threadModal, navigate]);
  if (!threadModal || (fullPageView && !threadModal.split)) return null;
  const openFullView = () => {
    const { split, threadId } = threadModal;
    const workspace = useSplitWorkspace.getState();
    if (!split || !workspace.layout || split.scopeKey !== workspace.scopeKey) return false;
    const empty = listPanes(workspace.layout.root).find((pane) => pane.content.kind === 'empty');
    const next = placeInSplit(workspace.layout, threadPaneContent(threadId, split.projectId), {
      paneId: empty?.paneId ?? split.paneId,
      side: 'right'
    });
    const destination = next && focusedPaneRoute(next);
    if (!next || !destination) return false;
    close();
    workspace.setLayout(next);
    workspace.setMaximizedPaneId(next.focusedPaneId);
    navigate(destination);
    return true;
  };
  return (
    <ThreadModal
      key={threadModal.threadId}
      threadId={threadModal.threadId}
      onClose={close}
      onOpenFullView={threadModal.split ? openFullView : undefined}
    />
  );
}
