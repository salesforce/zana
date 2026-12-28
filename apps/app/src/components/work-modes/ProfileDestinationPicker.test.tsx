// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DndContextProps, DragEndEvent } from '@dnd-kit/core';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProfileDestination } from '../../lib/profile-destinations.js';
import { BasicProfileSidebar, ProfileDestinationPicker } from './ProfileDestinationPicker.js';

const drag = vi.hoisted(() => ({ end: undefined as DndContextProps['onDragEnd'], activeId: '' }));
vi.mock('@dnd-kit/core', async importOriginal => {
  const kit = await importOriginal<typeof import('@dnd-kit/core')>();
  return { ...kit, DndContext: (props: DndContextProps) => {
    drag.end = props.onDragEnd;
    return <kit.DndContext {...props} />;
  } };
});

vi.mock('@dnd-kit/sortable', async importOriginal => {
  const kit = await importOriginal<typeof import('@dnd-kit/sortable')>();
  return { ...kit, useSortable: (options: Parameters<typeof kit.useSortable>[0]) => {
    const row = kit.useSortable(options);
    return options.id === drag.activeId
      ? { ...row, isDragging: true, transform: { x: 0, y: -24, scaleX: 1, scaleY: 1 } }
      : row;
  } };
});

afterEach(() => { cleanup(); drag.end = undefined; drag.activeId = ''; });

const destination = (id: string, label: string, visible = true): ProfileDestination => ({
  id, label, icon: 'Inbox', available: true, visible
});
function drop(active: string, over: string | null) {
  act(() => drag.end?.({ active: { id: active }, over: over ? { id: over } : null } as DragEndEvent));
}

it('reorders visible Advanced rows while preserving hidden slots and ignoring invalid drops', () => {
  const rows = [destination('inbox', 'Inbox'), destination('library', 'Library', false), destination('scheduler', 'Scheduler')];
  const labels = new Map(rows.map(row => [row.id, row.label]));
  const onChange = vi.fn();
  drag.activeId = 'scheduler';
  render(<ProfileDestinationPicker rows={rows} home="" labels={labels} onChange={onChange} />);
  const handle = screen.getByRole('button', { name: 'Reorder Scheduler' });
  expect(handle.closest('tbody')?.style.transform).toBe('translateY(-24px)');
  expect(fireEvent.keyDown(handle, { key: 'ArrowUp' })).toBe(true);
  expect(fireEvent.keyDown(handle, { key: 'Escape' })).toBe(false);
  drop('scheduler', null);
  drop('scheduler', 'scheduler');
  drop('missing', 'inbox');
  drop('scheduler', 'missing');
  expect(onChange).not.toHaveBeenCalled();
  drop('scheduler', 'inbox');
  expect(onChange).toHaveBeenCalledWith([rows[2], rows[1], rows[0]]);
  expect(screen.getByText('Scheduler moved to position 1 of 2.')).toBeTruthy();
});

it('moves New Chat across hidden slots without offering to hide it', () => {
  const newChat = { ...destination('app:new', 'New Chat'), fixedVisible: true };
  const rows = [newChat, destination('library', 'Library', false), destination('inbox', 'Inbox')];
  const onChange = vi.fn();
  render(<ProfileDestinationPicker rows={rows} home="inbox" labels={new Map(rows.map(row => [row.id, row.label]))} onChange={onChange} />);
  expect(screen.getByRole('button', { name: 'Reorder New Chat' })).toBeTruthy();
  expect(screen.getByRole('checkbox', { name: 'Show New Chat in sidebar' }).hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('checkbox', { name: 'Show New Chat in sidebar' }).getAttribute('aria-description')).toContain('Always shown');
  drop('app:new', 'inbox');
  expect(onChange).toHaveBeenCalledWith([rows[2], rows[1], newChat]);
});

it('keeps missing items removable and prevents adding them again while unavailable', () => {
  const missing = { ...destination('missing', 'Missing page'), available: false };
  const props = { home: '', labels: new Map([[missing.id, missing.label]]), onChange: vi.fn() };
  const { rerender } = render(<ProfileDestinationPicker {...props} rows={[missing]} />);
  const choice = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Show Missing page in sidebar' });
  expect(choice().disabled).toBe(false);
  fireEvent.click(choice());
  expect(props.onChange).toHaveBeenCalledWith([{ ...missing, visible: false }]);
  rerender(<ProfileDestinationPicker {...props} rows={[{ ...missing, visible: false }]} />);
  expect(choice().disabled).toBe(true);
  expect(choice().getAttribute('aria-description')).toBe('Unavailable');
  expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search available items' }));
});

it('uses the same drop ordering for Basic pages and conversation sections', () => {
  const scheduler = { ...destination('scheduler', 'Scheduler'), href: '/scheduler', basic: true };
  const sections = [{ id: 'conversations', label: 'Conversations' }];
  const onOrder = vi.fn();
  render(<BasicProfileSidebar actions={[]} rows={[scheduler]} home="" labels={new Map([['scheduler', 'Scheduler']])}
    onChange={vi.fn()} onBasicHome={vi.fn()} sections={sections} onOrder={onOrder} />);
  drop('conversations', 'scheduler');
  expect(onOrder).toHaveBeenCalledWith(['conversations', 'scheduler']);
});

// Give the real pointer sensor two columns in happy-dom, which has no layout engine.
function measureColumns() {
  const measure = (element: Element, x: number, y: number, height: number) => {
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(x, y, 350, height));
  };
  const table = screen.getByRole('table', { name: 'On sidebar' });
  measure(table.parentElement!, 10, 10, 240);
  table.querySelectorAll('tbody').forEach((row, i) => measure(row, 10, 50 + i * 48, 48));
  const catalog = screen.getByRole('region', { name: 'Available to add' });
  measure(catalog, 380, 10, 240);
  catalog.querySelectorAll('.profile-destination').forEach((row, i) => measure(row, 380, 70 + i * 36, 36));
}

function pointerDrag(source: HTMLElement, x: number, y: number, escapeTarget?: HTMLElement) {
  const point = (clientX: number, clientY: number) => ({ clientX, clientY, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0 });
  const startX = source.closest('table') ? 20 : 400;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    fireEvent.pointerDown(source, point(startX, 75));
    fireEvent.pointerMove(document, point(startX + 10, 75));
    fireEvent.pointerMove(document, point(x, y));
    if (escapeTarget) fireEvent.keyDown(escapeTarget, { key: 'Escape', code: 'Escape' });
    fireEvent.pointerUp(document, point(x, y));
  } finally {
    act(() => { vi.runOnlyPendingTimers(); });
    vi.useRealTimers();
  }
}

it('places a searched item on either side of a row, in the final slot or at the top, keeping other hidden slots', () => {
  const rows = [destination('inbox', 'Inbox'), destination('hidden', 'Hidden', false),
    destination('clock', 'Scheduler'), destination('library', 'Library', false)];
  const onChange = vi.fn();
  render(<ProfileDestinationPicker rows={rows} home="inbox" labels={new Map(rows.map(row => [row.id, row.label]))} onChange={onChange} />);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Lib' } });
  measureColumns();
  const source = screen.getByText('Library');
  const added = { ...rows[3], visible: true };
  pointerDrag(source, 45, 58);
  expect(onChange).toHaveBeenLastCalledWith([added, rows[1], rows[0], rows[2]]);
  pointerDrag(source, 45, 90);
  expect(onChange).toHaveBeenLastCalledWith([rows[0], rows[1], added, rows[2]]);
  pointerDrag(source, 45, 230);
  expect(onChange).toHaveBeenLastCalledWith([rows[0], rows[1], rows[2], added]);
  pointerDrag(source, 45, 20);
  expect(onChange).toHaveBeenLastCalledWith([added, rows[1], rows[0], rows[2]]);
  pointerDrag(source, 780, 300);
  expect(onChange).toHaveBeenCalledTimes(4);
});

it('supports dragging a lone item back, ignores unavailable sources, and cancels without closing the editor', () => {
  const rows = [destination('inbox', 'Inbox'), { ...destination('missing', 'Missing', false), available: false }];
  const onChange = vi.fn(), close = vi.fn();
  render(<div onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) close(); }}>
    <ProfileDestinationPicker rows={rows} home="" labels={new Map(rows.map(row => [row.id, row.label]))} onChange={onChange} />
  </div>);
  measureColumns();
  const handle = screen.getByRole('button', { name: 'Reorder Inbox' });
  pointerDrag(screen.getByText('Missing'), 25, 80);
  pointerDrag(handle, 430, 45, screen.getByRole('searchbox'));
  expect(close).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
  pointerDrag(handle, 430, 45);
  expect(onChange).toHaveBeenCalledExactlyOnceWith([{ ...rows[0], visible: false }, rows[1]]);
  fireEvent.keyDown(handle, { key: 'Escape', code: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
});

it('keeps fixed, Home and section rows in place on a drop over the catalogue', () => {
  const rows = [{ ...destination('new', 'New Chat'), fixedVisible: true },
    destination('inbox', 'Inbox'), destination('clock', 'Scheduler', false)];
  const onChange = vi.fn();
  render(<ProfileDestinationPicker rows={rows} home="inbox" labels={new Map(rows.map(row => [row.id, row.label]))} onChange={onChange} />);
  measureColumns();
  pointerDrag(screen.getByRole('button', { name: 'Reorder New Chat' }), 420, 50);
  pointerDrag(screen.getByRole('button', { name: 'Reorder Inbox' }), 420, 50);
  expect(onChange).not.toHaveBeenCalled();
});

it('inserts and removes a Basic shortcut independently of the Advanced order and keeps required sections', () => {
  const rows = [{ ...destination('inbox', 'Inbox'), href: '/inbox', basic: true },
    { ...destination('clock', 'Scheduler'), href: '/scheduler' }];
  const onOrder = vi.fn(), onChange = vi.fn();
  render(<BasicProfileSidebar actions={[]} rows={rows} home="inbox" labels={new Map(rows.map(row => [row.id, row.label]))}
    sections={[{ id: 'conversation', label: 'Conversations' }]} onChange={onChange} onBasicHome={vi.fn()} onOrder={onOrder} />);
  measureColumns();
  pointerDrag(screen.getByRole('button', { name: 'Reorder Conversations' }), 430, 50);
  expect(onChange).not.toHaveBeenCalled();
  pointerDrag(screen.getByText('Scheduler'), 45, 105);
  expect(onOrder).toHaveBeenCalledExactlyOnceWith(['inbox', 'clock', 'conversation']);
  expect(onChange).toHaveBeenCalledExactlyOnceWith([rows[0], { ...rows[1], basic: true }]);
  pointerDrag(screen.getByRole('button', { name: 'Reorder Inbox' }), 420, 55);
  expect(onChange).toHaveBeenLastCalledWith([{ ...rows[0], basic: false }, rows[1]]);
  expect(screen.getByText('Inbox removed from Basic.')).toBeTruthy();
});
