import { useLayoutEffect, useState, type RefObject } from 'react';

interface BotRailGeometry {
  total: number;
  rowHeight: number;
  rowGap: number;
  listInset: number;
  bodyHeight: number;
  footerHeight: number;
  footerVisible: boolean;
}

export function botRailSizing({
  total, rowHeight, rowGap, listInset, bodyHeight, footerHeight, footerVisible
}: BotRailGeometry) {
  const pitch = rowHeight + rowGap;
  const intrinsicHeight = listInset + Math.max(0, total * pitch - rowGap);
  const withoutFooter = bodyHeight + (footerVisible ? footerHeight : 0);
  if (withoutFooter + 0.5 >= intrinsicHeight) return { capacity: total, intrinsicHeight };
  const capacity = Math.max(1, Math.floor((withoutFooter - footerHeight - listInset + rowGap) / pitch));
  return { capacity, intrinsicHeight };
}

export function useBotRailSizing(
  total: number,
  defaultCapacity: number,
  bodyRef: RefObject<HTMLDivElement | null>,
  listRef: RefObject<HTMLDivElement | null>,
  footerRef: RefObject<HTMLElement | null>,
  rowSelector = '.project-thread-row-wrap',
  fitContent = false
) {
  const [sizing, setSizing] = useState({ capacity: defaultCapacity, intrinsicHeight: 0, firstRowHeight: 0, rowPitch: 0 });

  useLayoutEffect(() => {
    const body = bodyRef.current;
    const list = listRef.current;
    if (!body || !list || total === 0) return;

    function measure() {
      const row = list!.querySelector<HTMLElement>(rowSelector);
      const rowHeight = row?.getBoundingClientRect().height ?? 0;
      if (!rowHeight) return;
      const pane = body!.closest<HTMLElement>('[data-sidebar-collection-pane]');
      const mode = pane?.dataset.sidebarCollectionPane;
      const footer = footerRef.current;
      const visibleFooterHeight = footer?.getBoundingClientRect().height ?? 0;
      let bodyHeight = body!.getBoundingClientRect().height;
      if (fitContent && pane && mode === 'limited') {
        const paneHeight = pane.getBoundingClientRect().height;
        const limit = parseFloat(getComputedStyle(pane).maxHeight);
        // The viewport can be shorter than the pane's resize limit when a page
        // ends between row boundaries. Measure against the limit in that case.
        if (Number.isFinite(limit)) bodyHeight += limit - paneHeight;
      }
      const listInset = list!.offsetTop;
      const rowGap = parseFloat(getComputedStyle(list!).rowGap) || 0;
      const next = botRailSizing({
        total,
        rowHeight,
        rowGap,
        listInset,
        bodyHeight,
        footerHeight: visibleFooterHeight || parseFloat(getComputedStyle(body!).getPropertyValue('--bt-rail-footer-height')) || 26,
        footerVisible: visibleFooterHeight > 0
      });
      if (mode !== 'limited' && mode !== 'fill') next.capacity = defaultCapacity;
      const firstRowHeight = rowHeight + listInset;
      const rowPitch = rowHeight + rowGap;
      setSizing(previous => previous.capacity === next.capacity && previous.intrinsicHeight === next.intrinsicHeight &&
        previous.firstRowHeight === firstRowHeight && previous.rowPitch === rowPitch ? previous : { ...next, firstRowHeight, rowPitch });
    }

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    observer.observe(list);
    const pane = fitContent ? body.closest<HTMLElement>('.sidebar-section-sortable') : null;
    const paneChanges = pane && new MutationObserver(measure);
    if (pane && paneChanges) {
      observer.observe(pane);
      paneChanges.observe(pane, { attributes: true, attributeFilter: ['style', 'data-sidebar-collection-pane'] });
    }
    return () => {
      observer.disconnect();
      paneChanges?.disconnect();
    };
  }, [total, defaultCapacity, bodyRef, listRef, footerRef, rowSelector, fitContent]);

  return sizing;
}
