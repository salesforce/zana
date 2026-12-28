export interface CanvasCardLimits { minWidth: number; minHeight: number }
export type CanvasSize = 'wide' | 'narrow';
export type CanvasGesture = 'move' | 'resize-left' | 'resize-right' | 'resize-top' | 'resize-bottom';
export interface CanvasPoint { x: number; y: number }
export interface CanvasCamera extends CanvasPoint { scale: number }
export interface CanvasCard extends CanvasPoint { id: string; width: number; height: number }
export interface CanvasPreference { camera: CanvasCamera; cards?: CanvasCard[]; fit?: boolean }
export interface CanvasViewport { width: number; height: number }
export type CanvasLayout = (width: number, size: CanvasSize) => CanvasCard[];

export const canvasBreakpoint = 700;
const canvasInset = 8;
// Leave room for the resize grips below the fitted cards.
const trailingInset = 16;
export const initialCamera: CanvasCamera = { x: canvasInset, y: canvasInset, scale: 1 };
export const zoomBounds = { min: .2, max: 2 };
const maxDimension = 2000;
const maxPosition = 200_000;
export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round = (value: number) => Math.round(value * 10) / 10;

interface DefaultCockpitCard { id: string; height: number; narrowHeight?: number }

/** Default arrangement for role cockpits. Users can freely move the cards after opening the View. */
export function createCockpitLayout({
  summary, main, side,
}: {
  summary?: DefaultCockpitCard;
  main: readonly DefaultCockpitCard[];
  side: readonly DefaultCockpitCard[];
}): CanvasLayout {
  const gap = 14;
  return (viewportWidth, size) => {
    const width = clamp(viewportWidth - 24, 260, 1260);
    const narrow = size === 'narrow';
    const summaryHeight = summary ? (narrow ? summary.narrowHeight ?? summary.height : summary.height) : 0;
    const belowSummary = summary ? summaryHeight + gap : 0;
    const mainWidth = Math.round(clamp((width - gap) * .58, 280, width - gap - 260));
    function column(cards: readonly DefaultCockpitCard[], x: number, columnWidth: number) {
      let y = belowSummary;
      return cards.map(card => {
        const height = narrow ? card.narrowHeight ?? card.height : card.height;
        const rect = { id: card.id, x, y, width: columnWidth, height };
        y += height + gap;
        return rect;
      });
    }
    return [
      ...(summary ? [{ id: summary.id, x: 0, y: 0, width, height: summaryHeight }] : []),
      ...(narrow
        ? column([...side, ...main], 0, width)
        : [...column(main, 0, mainWidth), ...column(side, mainWidth + gap, width - mainWidth - gap)]),
    ];
  };
}

function read(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); }
  catch { return null; }
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export function readCanvasPreference(key: string, limits: ReadonlyMap<string, CanvasCardLimits>): CanvasPreference | undefined {
  const raw = read(key) as Partial<CanvasPreference> | null;
  const camera = raw?.camera;
  if (!camera || !finite(camera.x) || !finite(camera.y) || !finite(camera.scale)) return;
  const cards = raw.cards;
  const seen = new Set<string>();
  const validCards = Array.isArray(cards) ? cards.flatMap(card => {
    const limit = card && limits.get(card.id);
    if (!limit || seen.has(card.id) || !finite(card.x) || !finite(card.y) ||
      Math.abs(card.x) > maxPosition || Math.abs(card.y) > maxPosition ||
      !finite(card.width) || !finite(card.height)) return [];
    seen.add(card.id);
    return [{ id: card.id, x: card.x, y: card.y,
      width: clamp(card.width, limit.minWidth, maxDimension), height: clamp(card.height, limit.minHeight, maxDimension) }];
  }) : [];
  return {
    camera: { x: camera.x, y: camera.y, scale: clamp(camera.scale, zoomBounds.min, zoomBounds.max) },
    cards: validCards.length ? validCards : undefined,
    ...(raw.fit === true && { fit: true }),
  };
}

export function writeCanvasPreference(key: string, preference: CanvasPreference) {
  try { localStorage.setItem(key, JSON.stringify(preference)); }
  catch { /* The layout continues to work when local storage is unavailable. */ }
}

export function readHiddenCanvasCards(storageKey: string, defaults: readonly string[] = []): Set<string> {
  const saved = read(storageKey + ':hidden-cards');
  return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : defaults);
}

export function writeHiddenCanvasCards(storageKey: string, ids: ReadonlySet<string>) {
  try { localStorage.setItem(storageKey + ':hidden-cards', JSON.stringify([...ids])); }
  catch { /* Card visibility continues to work for the current session. */ }
}

export function changeCanvasCard(card: CanvasCard, kind: CanvasGesture, dx: number, dy: number, limits: CanvasCardLimits): CanvasCard {
  if (kind === 'move') return {
    ...card, x: round(clamp(card.x + dx, -maxPosition, maxPosition)), y: round(clamp(card.y + dy, -maxPosition, maxPosition)),
  };
  if (kind === 'resize-top') {
    const delta = clamp(dy, -maxPosition - card.y, maxPosition - card.y);
    const height = round(clamp(card.height - delta, limits.minHeight, maxDimension));
    return { ...card, height, y: round(card.y + card.height - height) };
  }
  const height = round(clamp(card.height + dy, limits.minHeight, maxDimension));
  if (kind === 'resize-bottom') return { ...card, height };
  const width = round(clamp(card.width + (kind === 'resize-left' ? -dx : dx), limits.minWidth, maxDimension));
  return { ...card, width, height, x: kind === 'resize-left' ? clamp(round(card.x + card.width - width), -maxPosition, maxPosition) : card.x };
}

export function replaceCanvasCard(cards: CanvasCard[], changed: CanvasCard, layer: 'keep' | 'front' | 'back' = 'keep'): CanvasCard[] {
  if (layer === 'keep') return cards.map(card => card.id === changed.id ? changed : card);
  const remaining = cards.filter(card => card.id !== changed.id);
  return layer === 'front' ? [...remaining, changed] : [changed, ...remaining];
}

export function sameCanvasRect(a: CanvasCard, b: CanvasCard) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function zoomCanvas(camera: CanvasCamera, requested: number, point: CanvasPoint): CanvasCamera {
  const scale = clamp(requested, zoomBounds.min, zoomBounds.max);
  const ratio = scale / camera.scale;
  return { scale, x: point.x - (point.x - camera.x) * ratio, y: point.y - (point.y - camera.y) * ratio };
}

export function cardBounds(cards: readonly CanvasCard[]) {
  const left = Math.min(...cards.map(card => card.x));
  const top = Math.min(...cards.map(card => card.y));
  const right = Math.max(...cards.map(card => card.x + card.width));
  const bottom = Math.max(...cards.map(card => card.y + card.height));
  return { left, top, width: right - left, height: bottom - top };
}

/** Keep small layouts fully visible and let larger ones pan between their two edges. */
export function constrainCamera(camera: CanvasCamera, frame: ReturnType<typeof cardBounds>, viewport: CanvasViewport, headerSpace = 0): CanvasCamera {
  const { scale } = camera;
  function offset(origin: number, start: number, length: number, available: number) {
    const first = canvasInset - start * scale;
    const last = available - trailingInset - (start + length) * scale;
    return clamp(origin, Math.min(first, last), Math.max(first, last));
  }
  return {
    scale,
    x: offset(camera.x, frame.left, frame.width, viewport.width),
    y: offset(camera.y, frame.top, frame.height + headerSpace, viewport.height),
  };
}

/** Keep the leading edges in place and recover clipped content as it fits again. */
export function toolbarZoom(camera: CanvasCamera, requested: number, cards: readonly CanvasCard[], viewport: CanvasViewport, headerSpace = 0): CanvasCamera {
  if (!cards.length) return zoomCanvas(camera, requested, initialCamera);
  const frame = cardBounds(cards);
  const next = zoomCanvas(camera, requested, {
    x: Math.max(canvasInset, camera.x + frame.left * camera.scale),
    y: Math.max(canvasInset, camera.y + frame.top * camera.scale),
  });
  return constrainCamera(next, frame, viewport, headerSpace);
}

export function fitCanvas(cards: readonly CanvasCard[], viewport: CanvasViewport, headerSpace = 0): CanvasCamera {
  if (!cards.length) return initialCamera;
  const { left, top, width, height } = cardBounds(cards);
  const padding = canvasInset + trailingInset;
  // A tall stack in a narrow pane may need a smaller overview than manual zoom allows.
  const scale = Math.min(Math.max(1, viewport.width - padding) / width, Math.max(1, viewport.height - padding) / (height + headerSpace), 1.15);
  return { scale, x: canvasInset - left * scale, y: canvasInset - top * scale };
}

/** Horizontal stretch that lets a saved arrangement fill a wider pane. Never shrinks below 1:1. */
export function canvasWidthScale(cards: readonly CanvasCard[], viewportWidth: number): number {
  if (!cards.length) return 1;
  const left = Math.min(0, ...cards.map(card => card.x));
  const right = Math.max(...cards.map(card => card.x + card.width));
  const available = viewportWidth - canvasInset * 2;
  return right - left > 0 ? Math.max(1, available / (right - left)) : 1;
}
