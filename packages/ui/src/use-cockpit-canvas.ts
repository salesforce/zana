import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import {
  canvasBreakpoint, canvasWidthScale, changeCanvasCard, clamp, fitCanvas, initialCamera, readCanvasPreference,
  replaceCanvasCard, sameCanvasRect, writeCanvasPreference, zoomCanvas,
  type CanvasCamera, type CanvasCard, type CanvasCardLimits, type CanvasGesture, type CanvasLayout, type CanvasPoint, type CanvasPreference, type CanvasSize,
} from './cockpit-canvas-model.js';

interface Session {
  preference?: CanvasPreference;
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
  defaultLayout: CanvasLayout, initialLayout?: CanvasLayout, stackBelow = canvasBreakpoint, fillWidth = false) {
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
  const fit = preference?.fit === true;
  // Stretch the saved arrangement horizontally so it fills the pane. Stored geometry is unchanged.
  const { widthScale, stretch, fitted } = useMemo(() => {
    const widthScale = fillWidth && size === 'wide' ? canvasWidthScale(visibleCards, bounds.width) : 1;
    const stretch = (card: CanvasCard): CanvasCard => ({ ...card, x: card.x * widthScale, width: card.width * widthScale });
    return { widthScale, stretch, fitted: fit ? fitCanvas(visibleCards.map(stretch), bounds) : undefined };
  }, [visibleCards, bounds, size, fillWidth, fit]);
  const camera = fitted ?? preference?.camera ?? initialCamera;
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
      preference: { cards: next, camera: nextCamera ?? active.preference?.camera ?? initialCamera,
        fit: nextCamera ? undefined : active.preference?.fit },
      history: [...active.history.slice(-24), previous],
    });
  }

  function undo() {
    const active = current.current[size];
    if (!active.history.length) return;
    apply({ preference: { cards: active.history.at(-1), camera: active.preference?.camera ?? initialCamera,
      fit: active.preference?.fit }, history: active.history.slice(0, -1) });
  }

  function setCamera(next: CanvasCamera, options: { fit?: boolean; delayed?: boolean } = {}) {
    const active = current.current[size];
    const previous = active.preference?.cards ?? (initialLayout && !active.preference ? cards : undefined);
    apply({ ...active, preference: { cards: previous, camera: next, fit: options.fit } }, options.delayed);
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
      active.nextCamera = { ...active.camera, x: active.camera.x + dx, y: active.camera.y + dy };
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
    if (event.key === 'Escape' && gesture.current) {
      event.preventDefault();
      finish(false);
    }
  }

  const wheel = useRef<(event: WheelEvent, root: HTMLDivElement) => void>(() => {});
  wheel.current = (event, root) => {
    if (gesture.current || (!event.ctrlKey && !event.metaKey)) return;
    event.preventDefault();
    if (wheelSize.current && wheelSize.current !== size) flushWheel();
    const activeCamera = fit ? camera : current.current[size].preference?.camera ?? initialCamera;
    const rect = root.getBoundingClientRect();
    const next = zoomCanvas(activeCamera, activeCamera.scale * Math.exp(-event.deltaY * .002), {
      x: event.clientX - rect.left, y: event.clientY - rect.top,
    });
    setCamera(next, { delayed: true });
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
    viewport, bounds, cards, visibleCards, stretch, camera: preview?.camera ?? camera, preview, fit, tool, setTool, undo,
    canUndo: history.length > 0, setCamera,
    toggleFit: () => setCamera(current.current[size].preference?.camera ?? initialCamera, { fit: !fit }),
    commitCards, armCard, keyDown,
    viewportHandlers: {
      onPointerDownCapture: (event: PointerEvent<HTMLDivElement>) => {
        const link = event.target instanceof Element && event.target.closest('a[href]');
        const pan = !link && event.button === 0 && (event.metaKey || event.ctrlKey);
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
