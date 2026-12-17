import type { AppConfig } from '@zana-ai/zcc-domain/product';

export type WindowBounds = Required<NonNullable<AppConfig['windowBounds']>>;

export type DisplayWorkArea = {
  id: number;
  workArea: WindowBounds;
  /** Full display rectangle; Electron's `Display` provides it. */
  bounds?: WindowBounds;
};

/** Display a window was last on, persisted so a zoomed window reopens on its own monitor. */
export type SavedWindowDisplay = NonNullable<AppConfig['windowDisplay']>;

export type RestoredWindowState = {
  bounds: WindowBounds;
  minWidth: number;
  minHeight: number;
  maximized: boolean;
};

const DEFAULT_BOUNDS: WindowBounds = { width: 1400, height: 900, x: 0, y: 0 };
const MIN_WIDTH = 900;
const MIN_HEIGHT = 600;

function overlap(a: WindowBounds, b: WindowBounds): number {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return width * height;
}

function contains(area: WindowBounds, bounds: WindowBounds): boolean {
  return (
    bounds.x >= area.x &&
    bounds.y >= area.y &&
    bounds.x + bounds.width <= area.x + area.width &&
    bounds.y + bounds.height <= area.y + area.height
  );
}

function normalDisplay(
  bounds: WindowBounds | undefined,
  displays: DisplayWorkArea[],
  primary: DisplayWorkArea
): DisplayWorkArea {
  if (!bounds) return primary;
  return displays.reduce(
    (best, display) => (overlap(bounds, display.workArea) > overlap(bounds, best.workArea) ? display : best),
    primary
  );
}

function sameRect(a: WindowBounds, b: WindowBounds): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** Prefer the display the window was last on (by id, then by exact bounds). */
function savedDisplayMatch(saved: SavedWindowDisplay | undefined, displays: DisplayWorkArea[]): DisplayWorkArea | undefined {
  if (!saved) return undefined;
  return displays.find((d) => d.id === saved.id) ?? displays.find((d) => d.bounds !== undefined && sameRect(d.bounds, saved.bounds));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * Select a visible display, then fit saved dimensions and position to its work area.
 * A saved display wins over the display under the saved normal bounds: a zoomed window
 * keeps stale pre-zoom bounds, which can sit on a different monitor.
 */
export function restoreWindowState(
  saved: AppConfig['windowBounds'] | undefined,
  maximized: boolean | undefined,
  displays: DisplayWorkArea[],
  primary: DisplayWorkArea,
  savedDisplay?: SavedWindowDisplay
): RestoredWindowState {
  const normalized = saved && saved.x !== undefined && saved.y !== undefined
    ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height }
    : undefined;
  const byOverlap = normalDisplay(normalized, displays, primary);
  const display = savedDisplayMatch(savedDisplay, displays) ?? byOverlap;
  const area = display.workArea;
  const width = Math.min(normalized?.width ?? DEFAULT_BOUNDS.width, area.width);
  const height = Math.min(normalized?.height ?? DEFAULT_BOUNDS.height, area.height);
  // Normal bounds on another display than the chosen one are stale: centre on the chosen display.
  const stale = normalized !== undefined && display.id !== byOverlap.id;
  const candidate: WindowBounds = stale
    ? {
        x: area.x + Math.round((area.width - width) / 2),
        y: area.y + Math.round((area.height - height) / 2),
        width,
        height
      }
    : { x: normalized?.x ?? area.x, y: normalized?.y ?? area.y, width, height };
  // Nudge a partly off-screen window into view instead of snapping it to the corner.
  // A window on a disconnected display (no overlap at all) still opens at the work-area corner.
  const bounds = contains(area, candidate)
    ? candidate
    : overlap(candidate, area) === 0
    ? { x: area.x, y: area.y, width, height }
    : {
        x: clamp(candidate.x, area.x, area.x + area.width - width),
        y: clamp(candidate.y, area.y, area.y + area.height - height),
        width,
        height
      };
  return {
    bounds,
    // Electron must not force dimensions larger than a small display's work area.
    minWidth: Math.min(MIN_WIDTH, area.width),
    minHeight: Math.min(MIN_HEIGHT, area.height),
    maximized: maximized === true
  };
}

export type BoundsWindow = {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isMaximized(): boolean;
  isNormal(): boolean;
  isFullScreen(): boolean;
  maximize(): void;
  unmaximize(): void;
  setBounds(bounds: WindowBounds): void;
  getNormalBounds(): WindowBounds;
};

export type BoundsStateController = {
  restore(state: Pick<RestoredWindowState, 'bounds' | 'maximized'>): void;
  scheduleBounds(): void;
  scheduleDisplay(): void;
  beginFullscreenTransition(): void;
  endFullscreenTransition(): void;
  setMaximized(maximized: boolean): void;
  flushForClose(): void;
  flush(): void;
};

export function createBoundsStateController(options: {
  win: BoundsWindow;
  initialBounds?: AppConfig['windowBounds'];
  initialMaximized?: boolean;
  /** Ignore native startup events until ready-to-show applies the saved state. */
  restorePending?: boolean;
  /** Display currently holding the window; saved with every write so zoomed windows keep their monitor. */
  getDisplay?: () => SavedWindowDisplay | undefined;
  write: (state: Pick<AppConfig, 'windowBounds' | 'windowMaximized' | 'windowDisplay'>) => void;
  delayMs?: number;
}): BoundsStateController {
  let timer: NodeJS.Timeout | null = null;
  let bounds = options.initialBounds;
  let pendingBounds: AppConfig['windowBounds'] | undefined;
  let boundsDirty = false;
  let maximizedDirty = false;
  let displayDirty = false;
  let fullscreenTransition = false;
  let restoring = options.restorePending === true;
  let maximized = options.initialMaximized ?? options.win.isMaximized();

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (restoring || options.win.isDestroyed() || (!boundsDirty && !maximizedDirty && !displayDirty)) return;
    if (pendingBounds) {
      bounds = pendingBounds;
      pendingBounds = undefined;
    }
    const display = options.getDisplay?.();
    options.write({
      windowBounds: bounds,
      windowMaximized: maximized,
      ...(display ? { windowDisplay: display } : {})
    });
    boundsDirty = false;
    maximizedDirty = false;
    displayDirty = false;
  };

  // A zoomed window ignores resize/move for bounds, but moving it to another monitor must still be saved.
  const scheduleDisplay = () => {
    if (
      !options.getDisplay ||
      options.win.isDestroyed() ||
      restoring ||
      fullscreenTransition ||
      options.win.isMinimized() ||
      options.win.isFullScreen()
    ) return;
    displayDirty = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, options.delayMs ?? 400);
  };

  const scheduleBounds = () => {
    if (
      options.win.isDestroyed() ||
      restoring ||
      fullscreenTransition ||
      options.win.isMinimized() ||
      maximized ||
      options.win.isMaximized() ||
      options.win.isFullScreen()
    ) return;
    pendingBounds = options.win.getNormalBounds();
    boundsDirty = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, options.delayMs ?? 400);
  };

  return {
    restore(state) {
      if (options.win.isDestroyed() || options.win.isFullScreen()) {
        restoring = false;
        return;
      }
      // These calls emit resize/unmaximize/maximize themselves. They restore
      // persisted intent; they must not be mistaken for new user choices.
      restoring = true;
      if (timer) clearTimeout(timer);
      timer = null;
      bounds = state.bounds;
      pendingBounds = undefined;
      boundsDirty = false;
      maximizedDirty = false;
      displayDirty = false;
      maximized = state.maximized;
      try {
        options.win.unmaximize();
        options.win.setBounds(state.bounds);
        if (state.maximized) options.win.maximize();
      } finally {
        restoring = false;
      }
    },
    scheduleBounds,
    scheduleDisplay,
    beginFullscreenTransition() {
      if (restoring) return;
      if (!options.win.isDestroyed()) {
        bounds = options.win.getNormalBounds();
        pendingBounds = undefined;
        boundsDirty = true;
      }
      // Native fullscreen is deliberately transient. Relaunch as a normal window.
      maximized = false;
      maximizedDirty = true;
      fullscreenTransition = true;
      flush();
    },
    endFullscreenTransition() {
      fullscreenTransition = false;
    },
    setMaximized(value) {
      if (restoring) return;
      maximized = value;
      maximizedDirty = true;
      if (value) {
        if (timer) clearTimeout(timer);
        timer = null;
        pendingBounds = undefined;
      }
      flush();
    },
    flushForClose() {
      if (restoring) return;
      if (!options.win.isDestroyed() && options.win.isFullScreen()) {
        maximized = false;
        maximizedDirty = true;
      } else if (!options.win.isDestroyed() && options.win.isMaximized()) {
        maximized = true;
        maximizedDirty = true;
      }
      flush();
    },
    flush
  };
}
