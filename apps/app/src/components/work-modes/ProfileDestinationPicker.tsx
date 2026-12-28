import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCenter, pointerWithin,
  useDraggable, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type Modifier } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { ArrowDown, ArrowUp, ChevronRight, GripVertical, House, ListPlus, LockKeyhole, Minus, PanelLeft, Plus, Search } from 'lucide-react';
import { createPortal } from 'react-dom';
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import type { ProfileDestination } from '../../lib/profile-destinations.js';
import { PopoverPicklist } from '../ui/PopoverPicklist.js';
import { canShowInBasic } from '../../lib/basic-view-page.js';
import { basicConversationsSection, orderBasicSidebarItems } from '../../lib/basic-sidebar-layout.js';
import { resolveIcon } from '../../lib/resolveIcon.js';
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
  icon: string;
  item: ReactNode;
  details?: ReactNode;
  show?: ReactNode;
  home?: boolean;
  remove?(): void;
};

function DestinationIcon({ name }: { name: string }) {
  const Icon = resolveIcon(name);
  return <Icon className="profile-destination-icon" size={16} aria-hidden="true" />;
}

function SidebarChoice({ id, row, label, checked, basic, locked, onChange }: {
  id?: string; row: ProfileDestination; label: string; checked: boolean; basic?: boolean;
  locked?: string; onChange(): void;
}) {
  const Icon = locked ? LockKeyhole : checked ? Minus : Plus;
  return <span className="profile-sidebar-check" title={locked ?? (checked ? 'Remove ' : 'Add ') + label}>
    <input id={id} type="checkbox" value={row.id} checked={checked} disabled={!!locked}
      aria-label={`Show ${label} in ${basic ? 'Basic' : 'sidebar'}`} aria-description={locked} onChange={onChange} />
    <Icon size={locked ? 13 : 16} aria-hidden="true" />
  </span>;
}

function CatalogHeading({ count }: { count: number }) {
  return <div className="profile-card-header">
    <h2><ListPlus size={16} aria-hidden="true" />Available to add<span className="profile-count" aria-hidden="true">{count}</span></h2>
  </div>;
}

function CatalogItem({ row, label, children, disclosure }: {
  row: ProfileDestination; label: string; children: ReactNode; disclosure?: ReactNode;
}) {
  // Pointer users can grab anywhere on the label. Space on its checkbox still adds the item.
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: row.id, disabled: !row.available, data: { catalog: true, label },
  });
  // The pin disclosure and the + checkbox must be independently operable.
  const Row = disclosure ? 'div' : 'label';
  return <div ref={setNodeRef} className={`profile-destination${isDragging ? ' is-dragging' : ''}`}>
    <Row className="profile-catalog-row" onPointerDown={event => listeners?.onPointerDown?.(event)}>
      <GripVertical className="profile-catalog-grip" size={15} aria-hidden="true" />
      <DestinationIcon name={row.icon} />
      <span className="profile-catalog-label">{disclosure ?? label}{!row.available && <small>Unavailable</small>}</span>
      {children}
    </Row>
  </div>;
}

function SortableSidebarRow({ row, index, count, move }: { row: SidebarOrderRow; index: number; count: number; move(to: number): void }) {
  const disabled = count < 2 && !row.remove;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging, transform, transition, isOver, active } =
    useSortable({ id: row.id, disabled, data: { label: row.label } });
  const insertBefore = isOver && active?.data.current?.catalog;
  return <tbody ref={setNodeRef} className={isDragging ? 'is-dragging' : insertBefore ? 'is-insertion' : undefined}
    style={{ transform: transform ? `translateY(${transform.y}px)` : undefined, transition }}>
    <tr>
      <td>
        <button {...attributes} {...listeners} ref={setActivatorNodeRef} type="button" className="icon-btn profile-sidebar-grip"
          aria-label={`Reorder ${row.label}`} title={`Reorder ${row.label}`} disabled={disabled}
          onKeyDownCapture={event => { if (isDragging && event.key === 'Escape') event.preventDefault(); }}>
          <GripVertical size={16} aria-hidden="true" />
        </button>
      </td>
      <th scope="row">
        <div className="profile-sidebar-item" onPointerDown={event => listeners?.onPointerDown?.(event)}>
          <DestinationIcon name={row.icon} />
          <span className="profile-sidebar-label">{row.item}</span>
          {row.home && <span className="profile-home-badge">Home</span>}
        </div>
      </th>
      <td><div className="profile-sidebar-order">
        <button type="button" className="icon-btn" aria-label={`Move ${row.label} up`}
          disabled={index === 0} onClick={() => move(index - 1)}><ArrowUp size={14} aria-hidden="true" /></button>
        <button type="button" className="icon-btn" aria-label={`Move ${row.label} down`}
          disabled={index === count - 1} onClick={() => move(index + 1)}><ArrowDown size={14} aria-hidden="true" /></button>
      </div></td>
      <td>{row.show}</td>
    </tr>
    {row.details && <tr><td colSpan={4}>{row.details}</td></tr>}
  </tbody>;
}

// Destination IDs are strings, so these card targets cannot alias plugin page IDs.
const CATALOG = -1;
const APPEND = -2;

// Keep the preview in the viewport even when the user grabs a long label by its far edge.
const followPointer: Modifier = ({ activatorEvent, transform, overlayNodeRect, windowRect }) => {
  if (!(activatorEvent instanceof PointerEvent)) return transform;
  const x = activatorEvent.clientX + transform.x + 12;
  const y = activatorEvent.clientY + transform.y + 12;
  if (!overlayNodeRect || !windowRect) return { ...transform, x, y };
  return {
    ...transform,
    x: Math.max(0, Math.min(x, windowRect.width - overlayNodeRect.width - 8)),
    y: Math.max(0, Math.min(y, windowRect.height - overlayNodeRect.height - 8)),
  };
};

function SidebarCard({ catalog, enabled, children }: { catalog?: boolean; enabled: boolean; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: catalog ? CATALOG : APPEND, disabled: !enabled });
  return catalog
    ? <section ref={setNodeRef} className="profile-sidebar-catalog" data-drop-target={isOver} aria-label="Available to add">{children}</section>
    : <div ref={setNodeRef} className="profile-sidebar-grid" data-drop-target={isOver} data-pointer-drag={enabled || undefined}>{children}</div>;
}

function SidebarComposer({ rows, move, available, add, children }: {
  rows: SidebarOrderRow[];
  move(from: number, to: number): void;
  available: ProfileDestination[];
  add(row: ProfileDestination, position: number): void;
  children: ReactNode;
}) {
  const ids = rows.map(row => row.id);
  const [pointerId, setPointerId] = useState<string>();
  useEffect(() => {
    if (pointerId === undefined) return;
    // A label drag can leave focus on the heading. Let the sensor consume Escape before the editor closes.
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') event.preventDefault(); };
    document.addEventListener('keydown', cancel, true);
    return () => document.removeEventListener('keydown', cancel, true);
  }, [pointerId]);
  const dragged = rows.find(row => row.id === pointerId);
  const adding = available.find(row => row.id === pointerId);
  const item = adding ?? dragged;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const collisions: CollisionDetection = args => {
    if (!args.pointerCoordinates) return closestCenter(args);
    // Never snap an outside drop to the nearest list. Prefer the row inside the card.
    const hits = pointerWithin(args);
    const row = hits.find(hit => typeof hit.id === 'string');
    if (!row) {
      // The header is above the first drop slot. The space below the rows appends.
      const first = ids[0];
      const top = first && args.droppableRects.get(first)?.top;
      if (hits[0]?.id === APPEND && typeof top === 'number' && args.pointerCoordinates.y < top) return [{ id: first! }];
      return hits;
    }
    const rect = args.droppableRects.get(row.id);
    if (args.active.data.current?.catalog && rect && args.pointerCoordinates.y > rect.top + rect.height / 2) {
      return [{ id: ids[ids.indexOf(String(row.id)) + 1] ?? APPEND }];
    }
    return [row];
  };
  function drop({ active, over }: DragEndEvent) {
    setPointerId(undefined);
    if (!over || active.id === over.id) return;
    const from = rows.findIndex(row => row.id === active.id);
    if (over.id === CATALOG) {
      rows[from]?.remove?.();
      return;
    }
    const to = over.id === APPEND ? rows.length : rows.findIndex(row => row.id === over.id);
    if (to < 0) return;
    if (from >= 0) {
      const index = Math.min(to, rows.length - 1);
      if (index !== from) move(from, index);
    } else {
      const page = available.find(row => row.id === active.id && row.available);
      if (page) add(page, to);
    }
  }
  return <DndContext sensors={sensors} collisionDetection={collisions}
    accessibility={{ announcements: {
      onDragStart: ({ active }) => `Picked up ${active.data.current?.label}.`,
      onDragOver: ({ over }) => {
        if (!over) return undefined;
        if (over.id === CATALOG) return 'Release to remove from the sidebar.';
        const position = over.id === APPEND ? rows.length + (adding ? 1 : 0) : ids.indexOf(String(over.id)) + 1;
        return `Position ${position} of ${rows.length + (adding ? 1 : 0)}.`;
      },
      onDragCancel: () => 'Drag canceled. Sidebar unchanged.',
      onDragEnd: ({ active, over }) => !over || active.id === over.id ? 'Sidebar unchanged.' : undefined,
    } }}
    onDragStart={({ active, activatorEvent }) => {
      if (activatorEvent instanceof PointerEvent) setPointerId(String(active.id));
    }}
    onDragCancel={() => setPointerId(undefined)} onDragEnd={drop}>
    <SidebarCard enabled={!!item}>
      <div className="profile-card-header">
        <h2><PanelLeft size={16} aria-hidden="true" />Sidebar<span className="profile-count" aria-hidden="true">{rows.length}</span></h2>
      </div>
      <table className="profile-sidebar-table" aria-label="On sidebar">
        <thead><tr>
          <th scope="col"><span className="sr-only">Reorder</span></th>
          <th scope="col"><span className="sr-only">Item</span></th>
          <th scope="col"><span className="sr-only">Order</span></th>
          <th scope="col"><span className="sr-only">Show</span></th>
        </tr></thead>
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          {rows.map((row, index) => <SortableSidebarRow key={row.id} row={row} index={index} count={rows.length} move={to => move(index, to)} />)}
        </SortableContext>
      </table>
      {available.length > 0 && <div className="profile-drop-hint" aria-hidden="true">
        <GripVertical size={15} />{item ? 'Drop here to place last' : 'Drag items here or use the + button'}
      </div>}
    </SidebarCard>
    {(available.length > 0 || dragged?.remove) && <SidebarCard catalog enabled={!!dragged?.remove}>
      <CatalogHeading count={available.length} />
      {dragged && <div className="profile-drop-hint" aria-hidden="true">
        {dragged.remove ? 'Drop here to remove from sidebar' : 'This item stays on the sidebar'}
      </div>}
      {children}
    </SidebarCard>}
    {/* Keyboard sorting measures the actual row. A pointer overlay at the viewport origin would move its starting position. */}
    {item && createPortal(<DragOverlay dropAnimation={null} modifiers={[followPointer]}
      style={{ pointerEvents: 'none', left: 0, top: 0, width: 'max-content', height: 'auto' }}>
      <div className="profile-drag-preview" aria-hidden="true">
        <GripVertical size={15} /><DestinationIcon name={item.icon} /><span>{item.label}</span>
      </div>
    </DragOverlay>, document.body)}
  </DndContext>;
}

export function ProfileDestinationPicker({ rows, home, labels, onChange, botPins }: SidebarDraft & {
  botPins?: { count: number; focus: boolean; editor: ReactNode };
}) {
  const itemId = useId();
  const pinPanelId = useId();
  const pinButton = useRef<HTMLButtonElement>(null);
  const [pinsOpen, setPinsOpen] = useState(botPins?.focus ?? false);
  function handlePinKey(event: ReactKeyboardEvent) {
    if (!pinsOpen || event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    setPinsOpen(false);
    pinButton.current?.focus();
  }
  const pinToggle = botPins && <button type="button" ref={pinButton} className="profile-pin-toggle"
    aria-expanded={pinsOpen} aria-controls={pinsOpen ? pinPanelId : undefined}
    onKeyDown={handlePinKey} onClick={() => setPinsOpen(open => !open)}>
    Bots
    <span>{botPins.count} pinned</span>
    <ChevronRight size={15} aria-hidden="true" />
  </button>;
  const pinPanel = botPins && pinsOpen && <div id={pinPanelId} onKeyDown={handlePinKey}>{botPins.editor}</div>;
  const [query, setQuery] = useState('');
  const [announcement, announce] = useState('');
  const fieldset = useRef<HTMLFieldSetElement>(null);
  const focusAfterToggle = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (focusAfterToggle.current !== null) {
      const checkbox = Array.from(fieldset.current?.querySelectorAll<HTMLInputElement>('input[type="checkbox"][value]') ?? [])
        .find(element => !element.disabled && element.value === focusAfterToggle.current);
      (checkbox ?? fieldset.current?.querySelector<HTMLInputElement>('input[type="search"]'))?.focus();
      focusAfterToggle.current = null;
    }
  }, [rows]);
  const visible = (row: ProfileDestination) => isOnSidebar(row, home);
  const selected = rows.filter(visible);
  const available = rows.filter(row => !visible(row));
  const groups = new Map<string, ProfileDestination[]>();
  const filter = query.trim().toLowerCase();
  for (const row of available) {
    const group = row.group || row.owner?.panel.title || 'App';
    if (!(row.label + ' ' + group).toLowerCase().includes(filter)) continue;
    const items = groups.get(group);
    if (items) items.push(row);
    else groups.set(group, [row]);
  }
  function toggle(row: ProfileDestination, position?: number) {
    const show = !visible(row);
    if (row.section === 'bots') setPinsOpen(false);
    focusAfterToggle.current = row.id;
    if (!show || available.length === 1) setQuery('');
    if (show && position !== undefined) {
      const ordered = [...selected];
      ordered.splice(position, 0, { ...row, visible: true });
      // Only the newly occupied slot and currently visible slots may change.
      let index = 0;
      onChange(rows.map(item => visible(item) || item.id === row.id ? ordered[index++]! : item));
    } else {
      onChange(rows.map(item => item.id === row.id ? { ...item, visible: show } : item));
    }
    announce(labels.get(row.id) + (show ? ' added to the sidebar.' : ' removed from the sidebar.'));
  }
  function move(from: number, to: number) {
    const ordered = arrayMove(selected, from, to);
    // Replace visible slots in order while keeping the positions of hidden rows.
    let index = 0;
    onChange(rows.map(row => visible(row) ? ordered[index++]! : row));
    announce(labels.get(selected[from]!.id) + ' moved to position ' + (to + 1) + ' of ' + selected.length + '.');
  }
  const choice = (row: ProfileDestination, checked: boolean, id?: string) => {
    const locked = row.fixedVisible ? 'Always shown in the sidebar'
      : row.id === home ? 'Choose another Home to remove this item'
      : !checked && !row.available ? 'Unavailable' : undefined;
    return <SidebarChoice id={id} row={row} label={labels.get(row.id) ?? row.label} checked={checked} locked={locked} onChange={() => toggle(row)} />;
  };
  return <fieldset ref={fieldset} className="profile-composer" aria-label="Sidebar">
    <span className="sr-only" aria-live="polite">{announcement}</span>
    <SidebarComposer move={move} available={available} add={toggle} rows={selected.map((row, index) => {
      const checkboxId = itemId + '-' + index;
      return {
        id: row.id,
        icon: row.icon,
        home: row.id === home,
        remove: row.fixedVisible || row.id === home ? undefined : () => toggle(row),
        label: labels.get(row.id) ?? row.label,
        details: row.section === 'bots' && pinPanel,
        item: row.section === 'bots' && pinToggle ? pinToggle : <>
          <label htmlFor={checkboxId}>{row.label}</label>
          {row.group && row.group !== 'App' && <small>{row.group}</small>}
          {!row.available && <small>Unavailable</small>}
        </>,
        show: choice(row, true, checkboxId),
      };
    })}>
      {available.length > 0 && <>
        <label className="profile-catalog-search"><Search size={14} aria-hidden="true" />
          <input type="search" aria-label="Search available items" placeholder="Search items or sources" value={query} onChange={e => setQuery(e.target.value)} />
        </label>
        <div className="profile-composer-items">
          {Array.from(groups, ([group, items]) => <div key={group}>
            <h3>{group}</h3>
            {items.map(row => <Fragment key={row.id}>
              <CatalogItem row={row} label={row.label} disclosure={row.section === 'bots' ? pinToggle : undefined}>
                {choice(row, false)}
              </CatalogItem>
              {row.section === 'bots' && pinPanel}
            </Fragment>)}
          </div>)}
          {!groups.size && <p className="profile-bot-note" role="status">No matching items.</p>}
        </div>
      </>}
    </SidebarComposer>
  </fieldset>;
}

export function BasicProfileSidebar({ rows, home, labels, onChange, basicHome, onBasicHome, actions, sections, order, onOrder }: SidebarDraft & {
  basicHome?: string;
  onBasicHome(id: string | undefined): void;
  actions: readonly { id: string; label: string }[];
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
    ...actions.map(action => ({ ...action, page: undefined })),
    ...pages.filter(row => row.basic).map(page => ({ id: page.id, label: labels.get(page.id) ?? page.label, page })),
    ...sections.map(section => ({ ...section, page: undefined })),
  ], order);
  const shortcuts = onSidebar.flatMap(item => item.page ? [item.page] : []);
  const available = pages.filter(row => !row.basic);
  function toggle(page: ProfileDestination, position?: number) {
    focusAfterToggle.current = page.id;
    onChange(rows.map(row => row.id === page.id ? { ...row, basic: !page.basic } : row));
    if (!page.basic && position !== undefined) {
      const ids = onSidebar.map(item => item.id);
      ids.splice(position, 0, page.id);
      onOrder(ids);
    }
    announce(labels.get(page.id) + (page.basic ? ' removed from Basic.' : ' added to Basic.'));
  }
  const choice = (page: ProfileDestination) =>
    <SidebarChoice basic row={page} label={labels.get(page.id) ?? page.label} checked={page.basic === true} onChange={() => toggle(page)} />;
  function move(from: number, to: number) {
    const ids = onSidebar.map(item => item.id);
    const item = onSidebar[from]!;
    onOrder(reorderSidebarNavItems(ids, item.id, ids[to]!, []));
    announce(item.label + ' moved to position ' + (to + 1) + ' of ' + ids.length + '.');
  }
  return <>
    {shortcuts.length > 0 && <label className="profile-editor-home"><House size={14} aria-hidden="true" />Basic home
      <PopoverPicklist ariaLabel="Basic home" value={basicHome ?? ''} searchable={shortcuts.length > 8}
        options={[{ value: '', label: shortcuts.some(row => row.defaultBasicHome) ? 'View default' : 'First page' }, ...shortcuts.map(row => ({ value: row.id, label: labels.get(row.id)! }))]}
        onChange={id => onBasicHome(id || undefined)} />
    </label>}
    <fieldset ref={fieldset} className="profile-composer" aria-label="Sidebar">
      <span className="sr-only" aria-live="polite">{announcement}</span>
      <SidebarComposer move={move} available={available} add={toggle} rows={onSidebar.map(({ id, label, page }) => ({
        id, label, icon: page?.icon ?? (id === basicConversationsSection.id ? 'MessagesSquare' : 'PanelLeft'),
        item: label, show: page && choice(page), remove: page && (() => toggle(page)),
      }))}>
        {available.length > 0 && <div className="profile-composer-items">
          {available.map(page => <CatalogItem key={page.id} row={page} label={labels.get(page.id) ?? page.label}>
            {choice(page)}
          </CatalogItem>)}
        </div>}
      </SidebarComposer>
    </fieldset>
  </>;
}
