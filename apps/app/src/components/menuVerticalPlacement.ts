import { useLayoutEffect, useState, type RefObject } from 'react';

const VIEWPORT_MARGIN = 8;

/**
 * Top edge for a fixed-position menu anchored at `anchorY`. Opens downward when
 * it fits, flips to open upward (bottom edge at the anchor) when it would run
 * past the bottom of the window, and clamps to the window when neither fits.
 */
export function placeMenuVertically(anchorY: number, menuHeight: number, viewportHeight: number): number {
  const maxTop = viewportHeight - menuHeight - VIEWPORT_MARGIN;
  if (anchorY <= maxTop) return Math.max(VIEWPORT_MARGIN, anchorY);
  const flipped = anchorY - menuHeight;
  if (flipped >= VIEWPORT_MARGIN) return flipped;
  return Math.max(VIEWPORT_MARGIN, maxTop);
}

/**
 * Measures the rendered menu and returns the top offset that keeps it inside the
 * window, or `fallbackTop` until it has been measured. `active` is false while
 * the menu is not rendered (renaming, placement picker).
 */
export function useMenuVerticalPlacement(
  ref: RefObject<HTMLElement | null>,
  anchorY: number,
  fallbackTop: number,
  active: boolean
): number {
  const [top, setTop] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    setTop(placeMenuVertically(anchorY, element.getBoundingClientRect().height, window.innerHeight));
  });
  return top ?? fallbackTop;
}
