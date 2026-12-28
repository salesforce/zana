import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import {
  canvasBreakpoint, canvasWidthScale, cardBounds, changeCanvasCard, clamp, constrainCamera, fitCanvas, initialCamera, readCanvasPreference,
  replaceCanvasCard, sameCanvasRect, toolbarZoom, writeCanvasPreference, zoomBounds, zoomCanvas,
  type CanvasCamera, type CanvasCard, type CanvasCardLimits, type CanvasGesture, type CanvasLayout, type CanvasPoint, type CanvasPreference, type CanvasSize,
} from './cockpit-canvas-model.js';

interface Session {
  preference?: CanvasPreference;
  // Remain visible through 100% and subsequent pans until the user chooses Fit.
  showZoom?: boolean;
  history: Array<CanvasCard[] | undefined>;
}
interface Gesture {
  pointerId: number;
  target: HTMLElement;
  start: CanvasPoint;
  camera: CanvasCamera;
  kind: CanvasGesture | 'pan';
  card?: CanvasCard;
  limits?: CanvasCardLimits;
  latest: CanvasPoint;
  nextCamera: CanvasCamera;
  nextCard?: CanvasCard;
  moved: boolean;
  widthScale: number;
}

const position = (event: { clientX: number; clientY: number }): CanvasPoint => ({ x: event.clientX, y: event.clientY });

export function useCockpitCanvas(storageKey: string, definitions: ReadonlyMap<string, CanvasCardLimits & { hidden?: boolean }>,
  defaultLayout: CanvasLayout, initialLayout?: CanvasLayout, stackBelow = canvasBreakpoint, fillWidth = false, hasHeader = false) {
  const viewport = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState({ width: 1000, height: 730 });
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      if (width && height) setBounds(previous => previous.width === width && previous.height === height ? previous : { width, height });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const size: CanvasSize = bounds.width < stackBelow ? 'narrow' : 'wide';
  const [sessions, setSessions] = useState<Record<CanvasSize, Session>>(() => ({
    wide: { preference: readCanvasPreference(storageKey + ':wide', definitions), history: [] },
    narrow: { preference: readCanvasPreference(storageKey + ':narrow', definitions), history: [] },
  }));
  const current = useRef(sessions);
  const { preference, history } = sessions[size];
  const layout = !preference && initialLayout ? initialLayout : defaultLayout;
  const defaults = useMemo(() => layout(bounds.width, size), [layout, bounds.width, size]);
  const saved = preference?.cards;
  const cards = useMemo(() => {
    if (!saved) return defaults;
    const kept = saved.filter(card => definitions.has(card.id));
    const ids = new Set(kept.map(card => card.id));
    return [...kept, ...defaults.filter(card => !ids.has(card.id))];
  }, [defaults, saved, definitions]);
  const visibleCards = useMemo(() => cards.filter(card => {
    const definition = definitions.get(card.id);
    return definition && !definition.hidden;
  }), [cards, definitions]);
  const header = useRef<HTMLDivElement>(null);
  const [headerHeight, setHeaderHeight] = useState(0);
  const showHeader = hasHeader && visibleCards.length > 0;
  useLayoutEffect(() => {
    const element = header.current;
    if (!element) return;
    // Measure in canvas coordinates. A transformed client rect would apply zoom twice.
    const measure = () => setHeaderHeight(element.offsetHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [showHeader]);
  const headerSpace = showHeader ? headerHeight + 14 : 0;
  const fit = preference?.fit === true;
  // Stretch and measure in layout coordinates only when geometry changes.
  const { widthScale, stretch, displayed, headerBounds, fitted } = useMemo(() => {
    const widthScale = fillWidth && size === 'wide' ? canvasWidthScale(visibleCards, bounds.width) : 1;
    const stretch = (card: CanvasCard): CanvasCard => ({ ...card, x: card.x * widthScale, width: card.width * widthScale });
    const displayed = visibleCards.map(stretch);
    const headerBounds = showHeader ? cardBounds(displayed) : undefined;
    const fitted = fit ? fitCanvas(displayed, bounds, headerSpace) : undefined;
    return { widthScale, stretch, displayed, headerBounds, fitted };
  }, [visibleCards, bounds, size, fillWidth, fit, showHeader, headerSpace]);
  const manual = preference?.camera ?? initialCamera;
  // Restore old off-screen positions against the current pane without rewriting the saved layout.
  const bound = (view: CanvasCamera) => headerBounds ? constrainCamera(view, headerBounds, bounds, headerSpace) : view;
  const camera = fitted ?? bound(manual);
  const showZoom = !fit && (sessions[size].showZoom ?? manual.scale !== initialCamera.scale);
  const zoom = (scale: number) => setCamera(toolbarZoom(camera, scale, displayed, bounds, headerSpace), { zoom: true });
  const [preview, setPreview] = useState<{ camera: CanvasCamera; card?: CanvasCard; panning: boolean }>();
  const [tool, setTool] = useState<'select' | 'hand'>('select');
  const gesture = useRef<Gesture | undefined>(undefined);
  const frame = useRef<number | undefined>(undefined);
  const wheelTimer = useRef(0);
  const wheelSize = useRef<CanvasSize | undefined>(undefined);
  const blockClick = useRef(false);
  const clickTimer = useRef(0);

  function apply(next: Session, delayed = false) {
    current.current = { ...current.current, [size]: next };
    setSessions(current.current);
    if (next.preference && !delayed) writeCanvasPreference(storageKey + ':' + size, next.preference);
  }

  function commitCards(next: CanvasCard[] | undefined, nextCamera?: CanvasCamera) {
    const active = current.current[size];
    const previous = active.preference?.cards ?? (initialLayout && !active.preference ? cards : undefined);
    apply({
      showZoom: next ? showZoom : false,
      preference: { cards: next, camera: nextCamera ?? active.preference?.camera ?? initialCamera,
        fit: nextCamera ? undefined : active.preference?.fit },
      history: [...active.history.slice(-24), previous],
    });
  }

  function undo() {
    const active = current.current[size];
    if (!active.history.length) return;
    apply({ ...active, preference: { cards: active.history.at(-1), camera: active.preference?.camera ?? initialCamera,
      fit: active.preference?.fit }, history: active.history.slice(0, -1) });
  }

  function setCamera(next: CanvasCamera, options: { fit?: boolean; delayed?: boolean; zoom?: boolean } = {}) {
    const active = current.current[size];
    const previous = active.preference?.cards ?? (initialLayout && !active.preference ? cards : undefined);
    apply({ ...active, showZoom: options.fit === undefined ? options.zoom || showZoom : active.showZoom,
      preference: { cards: previous, camera: next, fit: options.fit } }, options.delayed);
  }

  function flushWheel() {
    window.clearTimeout(wheelTimer.current);
    const target = wheelSize.current;
    wheelSize.current = undefined;
    const pending = target && current.current[target].preference;
    if (target && pending) writeCanvasPreference(storageKey + ':' + target, pending);
  }

  function draw(active: Gesture) {
    const dx = active.latest.x - active.start.x;
    const dy = active.latest.y - active.start.y;
    if (active.kind === 'pan') {
      active.nextCamera = bound({ ...active.camera, x: active.camera.x + dx, y: active.camera.y + dy });
    } else if (active.card && active.limits) {
      const { scale } = active.camera;
      active.nextCard = changeCanvasCard(active.card, active.kind,
        (dx + active.camera.x - active.nextCamera.x) / scale / active.widthScale, (dy + active.camera.y - active.nextCamera.y) / scale, active.limits);
    }
    setPreview({ camera: active.nextCamera, card: active.nextCard, panning: active.kind === 'pan' });
  }

  function stopEdgePan() {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
  }

  function tick() {
    frame.current = undefined;
    const active = gesture.current;
    const rect = viewport.current?.getBoundingClientRect();
    if (!rect || !active?.moved || active.kind === 'pan') return;
    const rate = (point: number, start: number, end: number) =>
      clamp((start + 25 - point) / 3, 0, 14) - clamp((point - end + 25) / 3, 0, 14);
    const x = rate(active.latest.x, rect.left, rect.right);
    const y = rate(active.latest.y, rect.top, rect.bottom);
    if (x || y) {
      active.nextCamera = { ...active.nextCamera, x: active.nextCamera.x + x, y: active.nextCamera.y + y };
      draw(active);
      // Continue only while panning. An interior drag needs no layout
      // reads until the next pointer movement.
      frame.current = requestAnimationFrame(tick);
    }
  }

  function start(event: PointerEvent<HTMLElement>, kind: Gesture['kind'], card?: CanvasCard) {
    if (gesture.current) return;
    flushWheel();
    const point = position(event);
    const target = event.currentTarget;
    target.setPointerCapture?.(event.pointerId);
    gesture.current = {
      pointerId: event.pointerId, target, start: point, latest: point, kind, card, limits: card && definitions.get(card.id),
      camera, nextCamera: camera, moved: false, widthScale,
    };
  }

  function armCard(event: PointerEvent<HTMLButtonElement>, card: CanvasCard, kind: CanvasGesture) {
    if (event.button !== 0 || event.defaultPrevented || tool !== 'hand') return;
    start(event, kind, card);
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current;
    if (!active || event.pointerId !== active.pointerId) return;
    active.latest = position(event);
    if (!active.moved && Math.hypot(active.latest.x - active.start.x, active.latest.y - active.start.y) < 3) return;
    if (active.card && frame.current === undefined) frame.current = requestAnimationFrame(tick);
    active.moved = true;
    draw(active);
  }

  function finish(accept: boolean) {
    const active = gesture.current;
    gesture.current = undefined;
    stopEdgePan();
    if (!active) return;
    if (active.target.hasPointerCapture?.(active.pointerId)) active.target.releasePointerCapture(active.pointerId);
    setPreview(undefined);
    if (active.moved || active.kind === 'pan') {
      blockClick.current = true;
      window.clearTimeout(clickTimer.current);
      clickTimer.current = window.setTimeout(() => { blockClick.current = false; }, 0);
    }
    if (!active.moved || !accept) return;
    if (active.nextCard && active.card && !sameCanvasRect(active.card, active.nextCard)) {
      commitCards(replaceCanvasCard(cards, active.nextCard, 'front'),
        active.nextCamera === active.camera ? undefined : active.nextCamera);
    } else if (active.kind === 'pan' || active.nextCamera !== active.camera) {
      setCamera(active.nextCamera);
    }
  }

  function pointerEnd(event: PointerEvent<HTMLDivElement>, accept: boolean) {
    if (gesture.current?.pointerId === event.pointerId) finish(accept);
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget && !gesture.current && !event.altKey && !event.metaKey && !event.ctrlKey) {
      const dx = event.key === 'ArrowLeft' ? 48 : event.key === 'ArrowRight' ? -48 : 0;
      const dy = event.key === 'ArrowUp' ? 48 : event.key === 'ArrowDown' ? -48 : 0;
      if (dx || dy) {
        event.preventDefault();
        setCamera(bound({ ...camera, x: camera.x + dx, y: camera.y + dy }));
      }
    }
    if (event.key === 'Escape' && gesture.current) {
      event.preventDefault();
      finish(false);
    }
  }

  const wheel = useRef<(event: WheelEvent, root: HTMLDivElement) => void>(() => {});
  wheel.current = (event, root) => {
    if (gesture.current || event.defaultPrevented) return;
    const modified = event.ctrlKey || event.metaKey;
    const active = current.current[size].preference;
    const base = active?.fit ? camera : bound(active?.camera ?? initialCamera);
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1;
    let next: CanvasCamera;
    if (modified) {
      event.preventDefault();
      if (!event.deltaY || (event.deltaY > 0 && base.scale <= zoomBounds.min)) return;
      const rect = root.getBoundingClientRect();
      next = zoomCanvas(base, base.scale * Math.exp(-event.deltaY * unit * .002), {
        x: event.clientX - rect.left, y: event.clientY - rect.top,
      });
      if (next.scale === base.scale) return;
      // Keep the pointer anchor until it would leave empty space beside clipped content.
      next = bound(next);
    } else {
      if (active?.fit || !displayed.length) return;
      const dx = event.deltaX || (event.shiftKey ? event.deltaY : 0);
      const dy = event.shiftKey ? 0 : event.deltaY;
      const horizontal = Math.abs(dx) > Math.abs(dy);
      // Keep vertical scrolling inside lists, and let nested horizontal scrollers handle swipes.
      if (!horizontal && event.target instanceof Element && event.target.closest('.zcc-canvas-card')) return;
      if (horizontal) {
        for (let node = event.target as Element | null; node && node !== root; node = node.parentElement) {
          if (node.scrollWidth > node.clientWidth && /auto|scroll/.test(getComputedStyle(node).overflowX)) return;
        }
      }
      if (!dx && !dy) return;
      event.preventDefault();
      const moved = { ...base, x: base.x - dx * unit, y: base.y - (horizontal ? 0 : dy * unit) };
      next = constrainCamera(moved, headerBounds ?? cardBounds(displayed), bounds, headerSpace);
      if (next.x === base.x && next.y === base.y) return;
    }
    if (wheelSize.current && wheelSize.current !== size) flushWheel();
    setCamera(next, { delayed: true, zoom: modified });
    wheelSize.current = size;
    window.clearTimeout(wheelTimer.current);
    wheelTimer.current = window.setTimeout(flushWheel, 140);
  };

  const cancel = useRef(finish);
  cancel.current = finish;
  useLayoutEffect(() => { cancel.current(false); }, [size]);
  useEffect(() => {
    const root = viewport.current;
    if (!root) return;
    const handleWheel = (event: WheelEvent) => wheel.current(event, root);
    const blur = () => cancel.current(false);
    root.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('blur', blur);
    return () => {
      root.removeEventListener('wheel', handleWheel);
      window.removeEventListener('blur', blur);
      stopEdgePan();
      window.clearTimeout(clickTimer.current);
      flushWheel();
    };
  }, [storageKey]);

  return {
    viewport, header, headerBounds, headerSpace, zoom, showZoom, cards, visibleCards, stretch, camera: preview?.camera ?? camera, preview, fit, tool, setTool, undo,
    canUndo: history.length > 0, setCamera,
    toggleFit: () => setCamera(current.current[size].preference?.camera ?? initialCamera, { fit: !fit }),
    commitCards, armCard, keyDown,
    viewportHandlers: {
      onPointerDownCapture: (event: PointerEvent<HTMLDivElement>) => {
        const target = event.target;
        if (!(target instanceof Element) || target.closest('a[href]')) return;
        const interactive = target.closest('button, input, select, textarea, label, [contenteditable], [role="button"], [role="slider"]');
        const surface = target === event.currentTarget || target.closest('.zcc-canvas-header') || tool === 'hand';
        const pan = event.button === 0 && (event.metaKey || event.ctrlKey || (surface && !interactive));
        if (pan || event.target === event.currentTarget) event.currentTarget.focus({ preventScroll: true });
        if (!pan) return;
        event.preventDefault();
        start(event, 'pan');
      },
      onClickCapture: (event: MouseEvent<HTMLDivElement>) => {
        if (!blockClick.current) return;
        event.preventDefault();
        event.stopPropagation();
      },
      onContextMenu: (event: MouseEvent<HTMLDivElement>) => {
        if (event.ctrlKey && (gesture.current?.kind === 'pan' || blockClick.current)) event.preventDefault();
      },
      onPointerMove: move,
      onPointerUp: (event: PointerEvent<HTMLDivElement>) => pointerEnd(event, true),
      onPointerCancel: (event: PointerEvent<HTMLDivElement>) => pointerEnd(event, false),
      onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => pointerEnd(event, false),
    },
  };
}
