import { useLayoutEffect, useRef } from 'react';
import { readLocalStorageItem, writeLocalStorageItem } from '../../lib/safe-local-storage.js';

const DEFAULT_SHARE = 1 / 3;
const DIVIDER_HEIGHT = 8;
const KEY_STEP = 16;
// A collection opts in by marking its scrollable body. The rail owns sizing.
const BODY_SELECTOR = ':scope > section > [data-sidebar-collection-body]';

interface Bounds {
  available: number;
  min: number;
  max: number;
}

interface CollectionLayout {
  wrapper: HTMLElement;
  nav: HTMLElement;
  projects: HTMLElement;
  tree: HTMLElement;
  collection: HTMLElement;
  body: HTMLElement;
  projectsFirst: boolean;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function collectionBounds(
  space: number, collectionChrome: number, contentHeight: number, projectsChrome: number
): Bounds {
  const available = Math.max(0, space - DIVIDER_HEIGHT);
  const min = collectionChrome + Math.min(32, contentHeight);
  const max = Math.max(min, Math.min(collectionChrome + contentHeight, available - projectsChrome - 52));
  return { available, min, max };
}

function readLayout(divider: HTMLElement): CollectionLayout | undefined {
  const wrapper = divider.parentElement;
  const nav = wrapper?.parentElement;
  const projects = wrapper?.querySelector<HTMLElement>(':scope > .sidebar-projects');
  const tree = projects?.querySelector<HTMLElement>(':scope > .sidebar-projects-body');
  if (!wrapper || !nav || !projects || !tree) return;
  for (const sibling of [wrapper.previousElementSibling, wrapper.nextElementSibling]) {
    if (!(sibling instanceof HTMLElement) || !sibling.classList.contains('sidebar-section-sortable')) continue;
    const body = sibling.querySelector<HTMLElement>(BODY_SELECTOR);
    if (body) return { wrapper, nav, projects, tree, collection: sibling, body, projectsFirst: sibling === wrapper.nextElementSibling };
  }
}

function availableHeight({ wrapper, nav, collection }: CollectionLayout): number {
  const style = getComputedStyle(nav);
  const pixels = (value: string) => parseFloat(value) || 0;
  const rows = Array.from(nav.children).filter(row => row instanceof HTMLElement && row.offsetHeight > 0) as HTMLElement[];
  return nav.clientHeight - pixels(style.paddingTop) - pixels(style.paddingBottom)
    - pixels(style.rowGap) * Math.max(0, rows.length - 1)
    - rows.reduce((height, row) => height + (row === wrapper || row === collection ? 0 : row.offsetHeight), 0);
}

export function SidebarCollectionDivider({ storageKey }: { storageKey: string }) {
  const dividerRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const divider = dividerRef.current;
    const nav = divider?.parentElement?.parentElement;
    if (!divider || !nav) return;
    const key = `zcc.sidebarCollectionShare/${storageKey}`;
    const saved = parseFloat(readLocalStorageItem(key) ?? '');
    let share = Number.isFinite(saved) ? clamp(saved, 0, 1) : DEFAULT_SHARE;
    let layout: CollectionLayout | undefined;
    let bounds: Bounds | undefined;
    let height = 0;
    let measureFrame = 0;
    let dragFrame = 0;
    let drag: { id: number; startY: number; y: number; startHeight: number } | undefined;
    const observed = new Set<Element>();

    function clearLayout() {
      if (!layout) return;
      delete layout.nav.dataset.sidebarCollectionSplit;
      delete layout.wrapper.dataset.sidebarCollectionPane;
      delete layout.collection.dataset.sidebarCollectionPane;
      layout.collection.style.removeProperty('--sidebar-collection-height');
    }

    // Drag frames only write the cached size. Layout is measured independently
    // when the rail, neighboring rows, or list contents change.
    function apply(value: number) {
      if (!layout || !bounds) return;
      const { collection, projectsFirst } = layout;
      const { available, min, max } = bounds;
      height = clamp(value, min, max);
      collection.style.setProperty('--sidebar-collection-height', `${height}px`);
      const percent = (size: number) => Math.round(size / available * 100);
      if (available > 0 && max > min) {
        divider!.setAttribute('aria-valuemin', String(percent(projectsFirst ? available - max : min)));
        divider!.setAttribute('aria-valuemax', String(percent(projectsFirst ? available - min : max)));
        divider!.setAttribute('aria-valuenow', String(percent(projectsFirst ? available - height : height)));
      }
    }

    function finish(commit: boolean) {
      if (!drag) return;
      cancelAnimationFrame(dragFrame);
      dragFrame = 0;
      const current = drag;
      drag = undefined;
      delete divider!.dataset.dragging;
      if (divider!.hasPointerCapture(current.id)) divider!.releasePointerCapture(current.id);
      if (!bounds) return;
      if (commit && current.y !== current.startY) {
        apply(current.startHeight + (current.y - current.startY) * (layout?.projectsFirst ? -1 : 1));
        share = height / bounds.available;
        writeLocalStorageItem(key, String(share));
      } else {
        apply(share * bounds.available);
      }
    }

    function scheduleMeasure() {
      if (!measureFrame) measureFrame = requestAnimationFrame(measure);
    }

    const sizes = new ResizeObserver(scheduleMeasure);
    function measure() {
      measureFrame = 0;
      const next = readLayout(divider!);
      if (!next || next.collection !== layout?.collection || next.body !== layout?.body) {
        finish(false);
        clearLayout();
      }
      layout = next;
      const fixed = Array.from(nav!.children).filter(row => row !== next?.wrapper && row !== next?.collection);
      const monitor = new Set([nav!, ...fixed]);
      for (const node of observed) if (!monitor.has(node)) { sizes.unobserve(node); observed.delete(node); }
      for (const node of monitor) if (!observed.has(node)) { sizes.observe(node); observed.add(node); }
      if (!next) {
        bounds = undefined;
        if (!divider!.hidden) divider!.hidden = true;
        return;
      }
      const { collection, body, wrapper, tree, projects, projectsFirst } = next;
      const bothOpen = !body.hidden && !tree.hidden;
      if (!bothOpen) finish(false);
      nav!.dataset.sidebarCollectionSplit = '';
      collection.dataset.sidebarCollectionPane = body.hidden ? 'closed' : bothOpen ? 'limited' : 'fill';
      wrapper.dataset.sidebarCollectionPane = tree.hidden ? 'closed' : 'fill';
      divider!.dataset.side = projectsFirst ? 'after' : 'before';
      // A paged collection can report its full list height while it renders only the current page.
      const intrinsicHeight = Number(body.dataset.sidebarCollectionIntrinsicHeight);
      const contentHeight = Number.isFinite(intrinsicHeight) && intrinsicHeight > 0 ? intrinsicHeight : body.scrollHeight;
      const chrome = Math.max(collection.getBoundingClientRect().height, collection.scrollHeight) - body.getBoundingClientRect().height;
      bounds = bothOpen ? collectionBounds(
        availableHeight(next), chrome, contentHeight, projects.offsetHeight - tree.offsetHeight
      ) : undefined;
      const hidden = !bounds || bounds.max <= bounds.min;
      if (divider!.hidden !== hidden) divider!.hidden = hidden;
      if (hidden) finish(false);
      if (!bounds) {
        collection.style.removeProperty('--sidebar-collection-height');
        return;
      }
      const projectsName = projects.querySelector('.sidebar-projects-heading')?.textContent?.trim() || 'Projects';
      const sectionName = body.parentElement?.getAttribute('aria-label') || 'collection';
      divider!.setAttribute('aria-label', `Resize ${projectsFirst ? projectsName : sectionName} and ${projectsFirst ? sectionName : projectsName}`);
      divider!.setAttribute('aria-controls', projectsFirst ? tree.id : body.id);
      if (!drag) apply(share * bounds.available);
    }

    function start(event: PointerEvent) {
      if (event.button !== 0 || divider!.hidden || drag) return;
      event.preventDefault();
      divider!.focus({ preventScroll: true });
      divider!.setPointerCapture(event.pointerId);
      divider!.dataset.dragging = '';
      drag = { id: event.pointerId, startY: event.clientY, y: event.clientY, startHeight: height };
    }
    function move(event: PointerEvent) {
      if (event.pointerId !== drag?.id) return;
      drag.y = event.clientY;
      if (!dragFrame) dragFrame = requestAnimationFrame(() => {
        dragFrame = 0;
        if (drag) apply(drag.startHeight + (drag.y - drag.startY) * (layout?.projectsFirst ? -1 : 1));
      });
    }
    function end(event: PointerEvent) {
      if (event.pointerId !== drag?.id) return;
      drag.y = event.clientY;
      finish(true);
    }
    function cancel(event: PointerEvent) {
      if (event.pointerId === drag?.id) finish(false);
    }
    function reset() {
      if (!bounds || divider!.hidden) return;
      share = DEFAULT_SHARE;
      apply(share * bounds.available);
      writeLocalStorageItem(key, String(share));
    }
    function keydown(event: KeyboardEvent) {
      if (event.key === 'Escape' && drag) {
        event.preventDefault();
        finish(false);
        return;
      }
      if (!bounds || !layout || divider!.hidden || drag) return;
      const direction = layout.projectsFirst ? -1 : 1;
      const next = {
        ArrowUp: height - KEY_STEP * direction,
        ArrowDown: height + KEY_STEP * direction,
        Home: layout.projectsFirst ? bounds.max : bounds.min,
        End: layout.projectsFirst ? bounds.min : bounds.max
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      apply(next);
      share = height / bounds.available;
      writeLocalStorageItem(key, String(share));
    }

    const changes = new MutationObserver(scheduleMeasure);
    changes.observe(nav, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'data-sidebar-collection-intrinsic-height'] });
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    divider.addEventListener('pointerdown', start, options);
    divider.addEventListener('pointermove', move, options);
    divider.addEventListener('pointerup', end, options);
    divider.addEventListener('pointercancel', cancel, options);
    divider.addEventListener('lostpointercapture', cancel, options);
    divider.addEventListener('dblclick', reset, options);
    divider.addEventListener('keydown', keydown, options);
    measure();
    return () => {
      listeners.abort();
      finish(false);
      clearLayout();
      changes.disconnect();
      sizes.disconnect();
      cancelAnimationFrame(measureFrame);
    };
  }, [storageKey]);

  return <div ref={dividerRef} className="sidebar-collection-divider" hidden tabIndex={0}
    role="separator" aria-orientation="horizontal" title="Drag to resize · Double-click to reset" />;
}
