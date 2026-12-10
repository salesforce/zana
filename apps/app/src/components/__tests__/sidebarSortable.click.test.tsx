// @vitest-environment jsdom
import { act, render, renderHook, screen } from '@testing-library/react';
import type { CollisionDetection, DragEndEvent, DragStartEvent } from '@dnd-kit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUi } from '../../store.js';
import { POST_DRAG_CLICK_SUPPRESS_MS } from '../../lib/suppress-post-drag-click.js';
import { PROJECT_NAV_ORDER_KEY, SortableNavItem, useSortableSidebarNav } from '../sidebarSortable.js';

function renderRail() {
  return renderHook(() => useSortableSidebarNav(PROJECT_NAV_ORDER_KEY, ['agents', 'explorer'], []));
}

function pointerDrag(rail: ReturnType<typeof renderRail>, end: 'end' | 'cancel') {
  act(() => {
    rail.result.current.onDragStart({ activatorEvent: new Event('pointerdown') } as DragStartEvent);
    if (end === 'end') {
      rail.result.current.onDragEnd({ active: { id: 'agents' }, over: null } as unknown as DragEndEvent);
    } else {
      rail.result.current.onDragCancel();
    }
  });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('useSortableSidebarNav post-drag clicks', () => {
  it('swallows the click the drag itself leaves behind', () => {
    const rail = renderRail();
    pointerDrag(rail, 'end');
    expect(rail.result.current.consumeNavClick()).toBe(true);
    expect(rail.result.current.consumeNavClick()).toBe(false);
  });

  it('lets a fresh press through even before the timeout', () => {
    const rail = renderRail();
    pointerDrag(rail, 'cancel');
    document.dispatchEvent(new Event('pointerdown'));
    expect(rail.result.current.consumeNavClick()).toBe(false);
  });

  it('lets a fresh key through even before the timeout', () => {
    const rail = renderRail();
    pointerDrag(rail, 'end');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Meta' }));
    expect(rail.result.current.consumeNavClick()).toBe(false);
  });

  it('stops swallowing once the timeout passes', () => {
    const rail = renderRail();
    pointerDrag(rail, 'cancel');
    vi.advanceTimersByTime(POST_DRAG_CLICK_SUPPRESS_MS);
    expect(rail.result.current.consumeNavClick()).toBe(false);
  });

  it('never swallows clicks after a keyboard reorder', () => {
    const rail = renderRail();
    act(() => {
      rail.result.current.onDragStart({ activatorEvent: new KeyboardEvent('keydown') } as DragStartEvent);
      rail.result.current.onDragCancel();
    });
    expect(rail.result.current.consumeNavClick()).toBe(false);
  });
});

it('reorders view destinations without changing the global sidebar order', () => {
  const saveLayout = vi.fn();
  const globalOrder = vi.spyOn(useUi.getState(), 'setSidebarNavOrder').mockImplementation(() => {});
  try {
    const renderOrder = (profile?: { order: string[]; onChange(order: string[]): void }) =>
      renderHook(() => useSortableSidebarNav(PROJECT_NAV_ORDER_KEY, ['agents', 'explorer'], [], [], profile));
    const profile = renderOrder({ order: ['explorer', 'agents'], onChange: saveLayout });
    expect(profile.result.current.sortableNavIds).toEqual(['explorer', 'agents']);
    const move = { active: { id: 'agents' }, over: { id: 'explorer' } } as DragEndEvent;
    act(() => profile.result.current.onDragEnd(move));
    expect(saveLayout).toHaveBeenCalledWith(['agents', 'explorer']);
    expect(globalOrder).not.toHaveBeenCalled();
    const ordinary = renderOrder();
    act(() => ordinary.result.current.onDragEnd(move));
    expect(globalOrder).toHaveBeenCalledWith(PROJECT_NAV_ORDER_KEY, ['explorer', 'agents']);
  } finally { globalOrder.mockRestore(); }
});

it('keeps a draggable navigation row accessible as a link', () => {
  render(<SortableNavItem id="inbox" role="link"><a href="/inbox">Inbox</a></SortableNavItem>);
  expect(screen.getByRole('link', { name: 'Inbox' }).getAttribute('aria-roledescription')).toBe('sortable');
});

it('targets rows by pointer, keyboard overlap, and the closest center in a gap', () => {
  const { result } = renderRail();
  const rect = (top: number) => ({ top, bottom: top + 30, left: 0, right: 100, width: 100, height: 30 });
  const droppableRects = new Map([['agents', rect(0)], ['explorer', rect(80)]]);
  const droppableContainers = [...droppableRects].map(([id, bounds]) => ({
    id, key: id, disabled: false, data: { current: {} }, node: { current: null }, rect: { current: bounds },
  }));
  const shared: Parameters<CollisionDetection>[0] = {
    active: { id: 'agents', data: { current: {} }, rect: { current: { initial: rect(0), translated: rect(70) } } },
    droppableRects, droppableContainers, collisionRect: rect(70), pointerCoordinates: null,
  };
  expect(result.current.collisionDetection({ ...shared, pointerCoordinates: { x: 50, y: 5 } })[0]?.id).toBe('agents');
  expect(result.current.collisionDetection(shared)[0]?.id).toBe('explorer');
  expect(result.current.collisionDetection({ ...shared, collisionRect: rect(45), pointerCoordinates: { x: 50, y: 60 } })[0]?.id).toBe('explorer');
});
