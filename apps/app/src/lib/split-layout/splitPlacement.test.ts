import { describe, expect, it } from 'vitest';
import { countPanes, findPane, MAX_PANES, splitPane } from './ops.js';
import { placeInSplit, splitPlacementLayout } from './splitPlacement.js';
import { createSinglePaneLayout, threadPaneContent } from './splitThreadNavigation.js';

const incoming = threadPaneContent('new-thread', null);

describe('split placement', () => {
  it('seeds only from a routable workspace page', () => {
    expect(splitPlacementLayout(null, '/settings')).toBeNull();
    const seeded = splitPlacementLayout(null, '/agents')!;
    expect(seeded.root).toMatchObject({ content: { kind: 'agents' } });
    expect(splitPlacementLayout(seeded, '/agents')).toBe(seeded);
  });

  it('rejects an occupied center and a pane that has disappeared', () => {
    const layout = createSinglePaneLayout({ kind: 'agents' });
    expect(placeInSplit(layout, incoming, { paneId: layout.focusedPaneId, side: 'center' })).toBeNull();
    expect(placeInSplit(layout, incoming, { paneId: 'missing', side: 'right' })).toBeNull();
  });

  it('allows filling an empty pane at the limit and refuses to replace occupied panes', () => {
    let layout = createSinglePaneLayout({ kind: 'agents' });
    const board = layout.focusedPaneId;
    while (countPanes(layout.root) < MAX_PANES) {
      layout = splitPane(layout, layout.focusedPaneId, 'right', { kind: 'empty' });
    }
    expect(placeInSplit(layout, incoming, { paneId: board, side: 'top' })).toBeNull();
    const filled = placeInSplit(layout, incoming, { paneId: layout.focusedPaneId, side: 'center' })!;
    expect(countPanes(filled.root)).toBe(MAX_PANES);
    expect(findPane(filled.root, board)?.content).toEqual({ kind: 'agents' });
    expect(findPane(filled.root, layout.focusedPaneId)?.content).toEqual(incoming);
    expect(placeInSplit(filled, incoming, { paneId: board, side: 'top' })).toBe(filled);
  });
});
