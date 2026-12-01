import { countPanes, findPane, findPaneByContent, MAX_PANES, replacePaneContent, setFocus, splitPane } from './ops.js';
import { createSinglePaneLayout, paneContentForPathname } from './splitThreadNavigation.js';
import type { PaneContent, SplitLayout, SplitSide } from './types.js';

export type SplitPlacement = { paneId: string; side: SplitSide | 'center' };

export function splitPlacementLayout(layout: SplitLayout | null, pathname: string): SplitLayout | null {
  const current = paneContentForPathname(pathname);
  if (!current) return null;
  return layout ?? createSinglePaneLayout(current);
}

/** Unlike a drag onto an occupied center, the placement menu only adds or fills. */
export function placeInSplit(
  layout: SplitLayout,
  content: PaneContent,
  placement: SplitPlacement
): SplitLayout | null {
  const existing = findPaneByContent(layout.root, content);
  if (existing) return setFocus(layout, existing.paneId);
  const target = findPane(layout.root, placement.paneId);
  if (!target) return null;
  if (target.content.kind === 'empty') return replacePaneContent(layout, target.paneId, content);
  if (placement.side === 'center' || countPanes(layout.root) >= MAX_PANES) return null;
  return splitPane(layout, target.paneId, placement.side, content);
}
