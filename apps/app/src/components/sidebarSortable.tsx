import { cloneElement, useRef, type HTMLAttributes, type ReactElement, type ReactNode } from 'react';
import {
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  rectIntersection,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { POST_DRAG_CLICK_SUPPRESS_MS, suppressPostDragClick } from '../lib/suppress-post-drag-click.js';
import {
  normalizeSidebarNavOrder,
  reorderSidebarNavItems,
  PROJECTS_SECTION_SORT_ID,
  PROJECT_SESSIONS_SECTION_SORT_ID,
  TRAILING_PROJECT_NAV_IDS
} from './sidebarNavOrder.js';
import { useUi } from '../store.js';

export { PROJECTS_SECTION_SORT_ID, PROJECT_SESSIONS_SECTION_SORT_ID, TRAILING_PROJECT_NAV_IDS };
/** @deprecated Use {@link PROJECTS_SECTION_SORT_ID}. */
export const WORKSPACES_SECTION_SORT_ID = PROJECTS_SECTION_SORT_ID;
export const GLOBAL_NAV_ORDER_KEY = 'zcc.sidebarNavOrder';
export const PROJECT_NAV_ORDER_KEY = 'zcc.projectSidebarNavOrder';
export const PINNED_PROJECT_NAV_IDS = ['home', 'inbox'] as const;

/** Dropping with dnd-kit's default layout transition animates the node back to
 *  its pre-drag slot, then React commits the new order — a one-frame blink. */
const disableSortableLayoutAnimation = () => false;

function sortableTranslateStyle(transform: Parameters<typeof CSS.Translate.toString>[0]) {
  return { transform: CSS.Translate.toString(transform), transition: undefined };
}

export function SortableNavItem({
  id,
  role,
  dropOnly = false,
  children
}: {
  id: string;
  role?: 'link';
  dropOnly?: boolean;
  children: ReactElement;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useSortable({
    id,
    disabled: { draggable: dropOnly },
    attributes: role ? { role } : undefined,
    animateLayoutChanges: disableSortableLayoutAnimation
  });
  if (dropOnly) return <div ref={setNodeRef} style={sortableTranslateStyle(transform)}>{children}</div>;
  return (
    <div
      ref={setNodeRef}
      className={`sidebar-nav-sortable ${isDragging ? 'is-dragging' : ''}`}
      data-sortable-nav-id={id}
      // The sidebar mixes compact rows with tall collection sections. Preserve a
      // dragged item's own dimensions instead of scaling it to the target's rect.
      style={sortableTranslateStyle(transform)}
    >
      {cloneElement(children, { ...attributes, ...listeners })}
    </div>
  );
}

export function SortableSidebarSection({
  id,
  children,
  footer,
  disabled = false,
}: {
  id: string;
  disabled?: boolean;
  footer?: ReactNode;
  children: ReactElement<{
    dragHandle?: HTMLAttributes<HTMLElement>;
    onNavigate?: (event: { preventDefault: () => void }) => void;
  }>;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useSortable({
    id,
    disabled,
    animateLayoutChanges: disableSortableLayoutAnimation
  });
  return (
    <div
      ref={setNodeRef}
      className={`sidebar-section-sortable ${isDragging ? 'is-dragging' : ''}`}
      data-sortable-sidebar-section-id={id}
      // See SortableNavItem: a section must translate between slots, not stretch
      // to the height of a nav row while it crosses one.
      style={sortableTranslateStyle(transform)}
    >
      {cloneElement(children, { dragHandle: disabled ? undefined : { ...attributes, ...listeners } })}
      {footer}
    </div>
  );
}

const navCollisionDetection: CollisionDetection = (args) => {
  // Keyboard moves align with the target's edge, which can be far from the
  // center of a tall collection. Test overlap before falling back to centers.
  const collisions = args.pointerCoordinates ? pointerWithin(args) : rectIntersection(args);
  return collisions.length > 0 ? collisions : closestCenter(args);
};

/** Shared drag-and-drop order for the global Sidebar and the project rail. */
export function useSortableSidebarNav(
  storageKey: string,
  availableIds: readonly string[],
  pinnedIds: readonly string[],
  trailingIds: readonly string[] = [],
  profileOrder?: { order: readonly string[]; onChange(order: string[]): void }
) {
  const storedNavOrder = useUi((s) =>
    storageKey === PROJECT_NAV_ORDER_KEY ? s.projectSidebarNavOrder : s.sidebarNavOrder
  );
  const suppressNavClickRef = useRef(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const orderedNavIds = normalizeSidebarNavOrder(profileOrder?.order ?? storedNavOrder, availableIds, pinnedIds, trailingIds);
  const pinnedSet = new Set(pinnedIds);
  if (availableIds.includes('home') && !pinnedSet.has('home')) pinnedSet.delete('inbox');
  const trailingSet = new Set(trailingIds);
  const pinnedNavIds = orderedNavIds.filter((id) => pinnedSet.has(id));
  const sortableNavIds = orderedNavIds.filter((id) => !pinnedSet.has(id) && !trailingSet.has(id));
  const trailingNavIds = orderedNavIds.filter((id) => trailingSet.has(id));

  // pointerup is followed by a click on the source/destination <Link>.
  // dnd-kit only stopPropagation's that click, so the native href still
  // navigates — preventDefault at capture, then drop the React fallback. A
  // fresh press or key starts a new gesture, so its click must go through.
  const releaseNavClick = () => {
    if (suppressNavClickRef.current) suppressPostDragClick();
    const clear = () => {
      suppressNavClickRef.current = false;
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', clear, true);
      document.removeEventListener('keydown', clear, true);
    };
    const timer = window.setTimeout(clear, POST_DRAG_CLICK_SUPPRESS_MS);
    document.addEventListener('pointerdown', clear, true);
    document.addEventListener('keydown', clear, true);
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    releaseNavClick();
    if (!over || active.id === over.id) return;
    const next = reorderSidebarNavItems(
      orderedNavIds,
      String(active.id),
      String(over.id),
      pinnedIds,
      trailingIds
    );
    if (profileOrder) profileOrder.onChange(next);
    else useUi.getState().setSidebarNavOrder(storageKey, next);
  };

  const onDragStart = ({ activatorEvent }: DragStartEvent) => {
    suppressNavClickRef.current = activatorEvent.type === 'pointerdown';
  };

  const onDragCancel = releaseNavClick;

  const consumeNavClick = () => {
    if (!suppressNavClickRef.current) return false;
    suppressNavClickRef.current = false;
    return true;
  };

  return {
    pinnedNavIds,
    sortableNavIds,
    trailingNavIds,
    sensors,
    collisionDetection: navCollisionDetection,
    onDragStart,
    onDragCancel,
    onDragEnd,
    consumeNavClick
  };
}
