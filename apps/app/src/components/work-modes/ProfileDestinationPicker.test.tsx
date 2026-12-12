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
  expect(handle.closest('tr')?.style.transform).toBe('translateY(-24px)');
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
  drop('app:new', 'inbox');
  expect(onChange).toHaveBeenCalledWith([rows[2], rows[1], newChat]);
});

it('uses the same drop ordering for Basic pages and conversation sections', () => {
  const scheduler = { ...destination('scheduler', 'Scheduler'), href: '/scheduler', basic: true };
  const sections = [{ id: 'conversations', label: 'Conversations' }];
  const onOrder = vi.fn();
  render(<BasicProfileSidebar rows={[scheduler]} home="" labels={new Map([['scheduler', 'Scheduler']])}
    onChange={vi.fn()} onBasicHome={vi.fn()} sections={sections} onOrder={onOrder} />);
  drop('conversations', 'scheduler');
  expect(onOrder).toHaveBeenCalledWith(['conversations', 'scheduler']);
});
