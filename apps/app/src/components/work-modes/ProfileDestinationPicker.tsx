import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { ArrowDown, ArrowUp, GripVertical, Search } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ProfileDestination } from '../../lib/profile-destinations.js';
import { PopoverPicklist } from '../ui/PopoverPicklist.js';
import { canShowInBasic } from '../../lib/basic-view-page.js';
import { orderBasicSidebarItems } from '../../lib/basic-sidebar-layout.js';
import { reorderSidebarNavItems } from '../sidebarNavOrder.js';

function isOnSidebar(row: ProfileDestination, home: string): boolean {
  return row.visible || row.id === home || !!row.fixedVisible;
}

type SidebarDraft = {
  rows: ProfileDestination[];
  home: string;
  labels: ReadonlyMap<string, string>;
  onChange(rows: ProfileDestination[]): void;
};

type SidebarOrderRow = {
  id: string;
  label: string;
  item: ReactNode;
  show?: ReactNode;
};

function SortableSidebarRow({ row, index, count, move }: { row: SidebarOrderRow; index: number; count: number; move(to: number): void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging, transform, transition } = useSortable({ id: row.id, disabled: count < 2 });
  return <tr ref={setNodeRef} className={isDragging ? 'is-dragging' : undefined}
    style={{ transform: transform ? `translateY(${transform.y}px)` : undefined, transition }}>
    <th scope="row">{row.item}</th>
    <td>{row.show}</td>
    <td><div className="profile-sidebar-order">
      <button {...attributes} {...listeners} ref={setActivatorNodeRef} type="button" className="icon-btn profile-sidebar-grip"
        aria-label={`Reorder ${row.label}`} title={`Reorder ${row.label}`} disabled={count < 2}
        onKeyDownCapture={event => { if (isDragging && event.key === 'Escape') event.preventDefault(); }}>
        <GripVertical size={16} aria-hidden="true" />
      </button>
      <button type="button" className="icon-btn" aria-label={`Move ${row.label} up`}
        disabled={index === 0} onClick={() => move(index - 1)}><ArrowUp size={14} /></button>
      <button type="button" className="icon-btn" aria-label={`Move ${row.label} down`}
        disabled={index === count - 1} onClick={() => move(index + 1)}><ArrowDown size={14} /></button>
    </div></td>
  </tr>;
}

function SidebarOrderTable({ rows, move }: { rows: SidebarOrderRow[]; move(from: number, to: number): void }) {
  const ids = rows.map(row => row.id);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  return <div className="profile-sidebar-grid">
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => {
      if (!over || active.id === over.id) return;
      const from = rows.findIndex(row => row.id === active.id);
      const to = rows.findIndex(row => row.id === over.id);
      if (from >= 0 && to >= 0) move(from, to);
    }}>
      <table className="profile-sidebar-table" aria-label="On sidebar">
        <thead><tr><th scope="col">Item</th><th scope="col">Show</th><th scope="col">Order</th></tr></thead>
        <tbody><SortableContext items={ids} strategy={verticalListSortingStrategy}>
          {rows.map((row, index) => <SortableSidebarRow key={row.id} row={row} index={index} count={rows.length} move={to => move(index, to)} />)}
        </SortableContext></tbody>
      </table>
    </DndContext>
  </div>;
}

export function ProfileDestinationPicker({ rows, home, labels, onChange }: SidebarDraft) {
  const itemId = useId();
  const [query, setQuery] = useState('');
  const [announcement, announce] = useState('');
  const fieldset = useRef<HTMLFieldSetElement>(null);
  const focusAfterToggle = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (focusAfterToggle.current !== null) {
      const checkbox = Array.from(fieldset.current?.querySelectorAll<HTMLInputElement>('input[type="checkbox"][value]') ?? [])
        .find(element => element.value === focusAfterToggle.current);
      (checkbox ?? fieldset.current?.querySelector<HTMLInputElement>('input[type="search"]'))?.focus();
      focusAfterToggle.current = null;
    }
  }, [rows]);
  const visible = (row: ProfileDestination) => isOnSidebar(row, home);
  const configurable = rows.filter(row => row.id !== 'app:new');
  const selected = configurable.filter(visible);
  const available = configurable.filter(row => !visible(row));
  const groups = new Map<string, ProfileDestination[]>();
  const filter = query.trim().toLowerCase();
  for (const row of available) {
    const group = row.group || row.owner?.panel.title || 'App';
    if (!(row.label + ' ' + group).toLowerCase().includes(filter)) continue;
    const items = groups.get(group);
    if (items) items.push(row);
    else groups.set(group, [row]);
  }
  function toggle(row: ProfileDestination) {
    const show = !visible(row);
    focusAfterToggle.current = row.id;
    if (!show || available.length === 1) setQuery('');
    onChange(rows.map(item => item.id === row.id ? { ...item, visible: show } : item));
    announce(labels.get(row.id) + (show ? ' added to the sidebar.' : ' removed from the sidebar.'));
  }
  function move(from: number, to: number) {
    const ordered = arrayMove(selected, from, to);
    // Replace visible slots in order while keeping the positions of hidden rows.
    let index = 0;
    onChange(rows.map(row => row.id !== 'app:new' && visible(row) ? ordered[index++]! : row));
    announce(labels.get(selected[from]!.id) + ' moved to position ' + (to + 1) + ' of ' + selected.length + '.');
  }
  const choice = (row: ProfileDestination, checked: boolean, id?: string) =>
    <input id={id} type="checkbox" aria-label={`Show ${labels.get(row.id)} in sidebar`} value={row.id} checked={checked}
      disabled={row.id === home || row.fixedVisible || (!checked && !row.available)}
      onChange={() => toggle(row)} />;
  return <fieldset ref={fieldset} className="profile-destinations profile-composer">
    <legend>Sidebar</legend>
    <span className="sr-only" aria-live="polite">{announcement}</span>
    <SidebarOrderTable move={move} rows={selected.map((row, index) => {
      const checkboxId = itemId + '-' + index;
      return {
        id: row.id,
        label: labels.get(row.id) ?? row.label,
        item: <>
          <label htmlFor={checkboxId}>{row.label}</label>
          {row.group && <small>{row.group}</small>}
          {!row.available && <small>Unavailable</small>}
        </>,
        show: <label className="profile-sidebar-check">{choice(row, true, checkboxId)}</label>,
      };
    })} />
    {available.length > 0 &&
      <section className="profile-sidebar-catalog" aria-label="Available to add">
        <h3>Available to add</h3>
        <label className="profile-catalog-search"><Search size={14} aria-hidden="true" />
          <input type="search" aria-label="Search available items" placeholder="Search items or sources" value={query} onChange={e => setQuery(e.target.value)} />
        </label>
        <div className="profile-composer-items">
          {Array.from(groups, ([group, items]) => <div key={group}>
            <h4>{group}</h4>
            {items.map(row => <div key={row.id} className="profile-destination"><label>
              {choice(row, false)}
              <span>{row.label}{!row.available && <small>Unavailable</small>}</span>
            </label></div>)}
          </div>)}
          {!groups.size && <p className="profile-bot-note" role="status">No matching items.</p>}
        </div>
      </section>}
  </fieldset>;
}

export function BasicProfileSidebar({ rows, home, labels, onChange, basicHome, onBasicHome, sections, order, onOrder }: SidebarDraft & {
  basicHome?: string;
  onBasicHome(id: string | undefined): void;
  sections: readonly { id: string; label: string }[];
  order?: readonly string[];
  onOrder(order: string[]): void;
}) {
  const [announcement, announce] = useState('');
  const fieldset = useRef<HTMLFieldSetElement>(null);
  const focusAfterToggle = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!focusAfterToggle.current) return;
    Array.from(fieldset.current?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [])
      .find(element => element.value === focusAfterToggle.current)?.focus();
    focusAfterToggle.current = undefined;
  }, [rows]);
  const pages = rows.filter(row => isOnSidebar(row, home) && canShowInBasic(row));
  const onSidebar = orderBasicSidebarItems([
    ...pages.filter(row => row.basic).map(page => ({ id: page.id, label: labels.get(page.id) ?? page.label, page })),
    ...sections.map(section => ({ ...section, page: undefined })),
  ], order);
  const shortcuts = onSidebar.flatMap(item => item.page ? [item.page] : []);
  const available = pages.filter(row => !row.basic);
  const choice = (page: ProfileDestination) =>
    <input type="checkbox" aria-label={`Show ${labels.get(page.id)} in Basic`} value={page.id} checked={page.basic === true}
      onChange={event => {
        focusAfterToggle.current = page.id;
        onChange(rows.map(row => row.id === page.id ? { ...row, basic: event.target.checked } : row));
      }} />;
  function move(from: number, to: number) {
    const ids = onSidebar.map(item => item.id);
    const item = onSidebar[from]!;
    onOrder(reorderSidebarNavItems(ids, item.id, ids[to]!, []));
    announce(item.label + ' moved to position ' + (to + 1) + ' of ' + ids.length + '.');
  }
  return <fieldset ref={fieldset} className="profile-destinations profile-composer">
    <legend>Sidebar</legend>
    <span className="sr-only" aria-live="polite">{announcement}</span>
    <SidebarOrderTable move={move} rows={onSidebar.map(({ id, label, page }) => ({
      id, label, item: label, show: page && <label className="profile-sidebar-check">{choice(page)}</label>,
    }))} />
    {available.length > 0 && <section className="profile-sidebar-catalog" aria-label="Available to add">
      <h3>Available to add</h3>
      <div className="profile-composer-items">
        {available.map(page => <div className="profile-destination" key={page.id}>
          <label>{choice(page)}<span>{labels.get(page.id)}</span></label>
        </div>)}
      </div>
    </section>}
    {shortcuts.length > 0 && <label className="profile-basic-home">Basic home
      <PopoverPicklist ariaLabel="Basic home" value={basicHome ?? ''} searchable={shortcuts.length > 8}
        options={[{ value: '', label: shortcuts.some(row => row.defaultBasicHome) ? 'View default' : 'First page' }, ...shortcuts.map(row => ({ value: row.id, label: labels.get(row.id)! }))]}
        onChange={id => onBasicHome(id || undefined)} />
    </label>}
  </fieldset>;
}
