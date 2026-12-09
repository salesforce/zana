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
  // A zoomed layout can round its aggregate height by a fraction of a pixel.
  // Treat that boundary the same with and without the pagination footer.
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
  rowSelector = '.project-thread-row-wrap'
) {
  const [sizing, setSizing] = useState({ capacity: defaultCapacity, intrinsicHeight: 0 });

  useLayoutEffect(() => {
    const body = bodyRef.current;
    const list = listRef.current;
    if (!body || !list || total === 0) return;

    function measure() {
      const row = list!.querySelector<HTMLElement>(rowSelector);
      const rowHeight = row?.getBoundingClientRect().height ?? 0;
      if (!rowHeight) return;
      const pane = body!.closest<HTMLElement>('[data-sidebar-collection-pane]')?.dataset.sidebarCollectionPane;
      const footer = footerRef.current;
      const visibleFooterHeight = footer?.getBoundingClientRect().height ?? 0;
      const next = botRailSizing({
        total,
        rowHeight,
        rowGap: parseFloat(getComputedStyle(list!).rowGap) || 0,
        listInset: list!.offsetTop,
        bodyHeight: body!.getBoundingClientRect().height,
        footerHeight: visibleFooterHeight || parseFloat(getComputedStyle(body!).getPropertyValue('--bt-rail-footer-height')) || 26,
        footerVisible: visibleFooterHeight > 0
      });
      if (pane !== 'limited' && pane !== 'fill') next.capacity = defaultCapacity;
      setSizing(previous => previous.capacity === next.capacity && previous.intrinsicHeight === next.intrinsicHeight ? previous : next);
    }

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    observer.observe(list);
    return () => observer.disconnect();
  }, [total, defaultCapacity, bodyRef, listRef, footerRef, rowSelector]);

  return sizing;
}
