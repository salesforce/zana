import type { AppConfig } from '@zana-ai/zcc-domain/product';

export type WindowBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DisplayWorkArea = {
  id: number;
  workArea: WindowBounds;
};

export type DisplaySnapshot = {
  displays: DisplayWorkArea[];
  primary: DisplayWorkArea;
};

export type RestoredWindowState = {
  bounds: WindowBounds;
  minWidth: number;
  minHeight: number;
  maximized: boolean;
  displayId: number;
};

const DEFAULT_BOUNDS: WindowBounds = { width: 1400, height: 900, x: 0, y: 0 };
const MIN_WIDTH = 900;
const MIN_HEIGHT = 600;

function overlap(a: WindowBounds, b: WindowBounds): number {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return width * height;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function sameBounds(a: WindowBounds, b: WindowBounds): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function selectDisplay(
  bounds: WindowBounds | undefined,
  savedDisplayId: number | undefined,
  displays: DisplayWorkArea[],
  primary: DisplayWorkArea
): DisplayWorkArea {
  if (savedDisplayId !== undefined) {
    const matched = displays.find((display) => display.id === savedDisplayId);
    if (matched) return matched;
  }
  if (!bounds) return primary;
  return displays.reduce(
    (best, display) => (overlap(bounds, display.workArea) > overlap(bounds, best.workArea) ? display : best),
    primary
  );
}

function fitToWorkArea(bounds: WindowBounds | undefined, area: WindowBounds): WindowBounds {
  const width = Math.min(bounds?.width ?? DEFAULT_BOUNDS.width, area.width);
  const height = Math.min(bounds?.height ?? DEFAULT_BOUNDS.height, area.height);
  if (!bounds || overlap(bounds, area) === 0) {
    return { x: area.x, y: area.y, width, height };
  }
  return {
    x: clamp(bounds.x, area.x, area.x + area.width - width),
    y: clamp(bounds.y, area.y, area.y + area.height - height),
    width,
    height
  };
}

/** Select a visible display, then fit saved dimensions and position to its work area. */
export function restoreWindowState(
  saved: AppConfig['windowBounds'] | undefined,
  maximized: boolean | undefined,
  displays: DisplayWorkArea[],
  primary: DisplayWorkArea
): RestoredWindowState {
  const normalized = saved && saved.x !== undefined && saved.y !== undefined
    ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height }
    : undefined;
  const savedDisplayId = typeof saved?.displayId === 'number' && Number.isSafeInteger(saved.displayId)
    ? saved.displayId
    : undefined;
  const display = selectDisplay(normalized, savedDisplayId, displays, primary);
  const area = display.workArea;
  return {
    bounds: fitToWorkArea(normalized, area),
    // Electron must not force dimensions larger than a small display's work area.
    minWidth: Math.min(MIN_WIDTH, area.width),
    minHeight: Math.min(MIN_HEIGHT, area.height),
    maximized: maximized === true,
    displayId: display.id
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
  getBounds?: () => WindowBounds;
};

export type BoundsStateController = {
  restore(state: Pick<RestoredWindowState, 'bounds' | 'maximized'> & { displayId?: number }): void;
  scheduleBounds(): void;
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
  getDisplays?: () => DisplaySnapshot;
  write: (state: Pick<AppConfig, 'windowBounds' | 'windowMaximized'>) => void;
  delayMs?: number;
}): BoundsStateController {
  let timer: NodeJS.Timeout | null = null;
  let bounds = options.initialBounds;
  let pendingBounds: AppConfig['windowBounds'] | undefined;
  let boundsDirty = false;
  let maximizedDirty = false;
  let fullscreenTransition = false;
  let restoring = options.restorePending === true;
  let maximized = options.initialMaximized ?? options.win.isMaximized();

  const withDisplay = (rect: WindowBounds): NonNullable<AppConfig['windowBounds']> => {
    const snapshot = options.getDisplays?.();
    if (!snapshot) return rect;
    const display = selectDisplay(rect, undefined, snapshot.displays, snapshot.primary);
    return { ...rect, displayId: display.id };
  };

  const syncMaximizedDisplay = (): boolean => {
    if (!options.getDisplays || !options.win.getBounds) return false;
    const snapshot = options.getDisplays();
    const display = selectDisplay(options.win.getBounds(), undefined, snapshot.displays, snapshot.primary);
    const current = bounds;
    const onTargetDisplay =
      current !== undefined &&
      current.x !== undefined &&
      current.y !== undefined &&
      overlap({ x: current.x, y: current.y, width: current.width, height: current.height }, display.workArea) > 0;
    if (current?.displayId === display.id && onTargetDisplay) return false;
    const width = Math.min(current?.width ?? DEFAULT_BOUNDS.width, display.workArea.width);
    const height = Math.min(current?.height ?? DEFAULT_BOUNDS.height, display.workArea.height);
    bounds = onTargetDisplay
      ? { ...current, displayId: display.id }
      : { x: display.workArea.x, y: display.workArea.y, width, height, displayId: display.id };
    boundsDirty = true;
    return true;
  };

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (restoring || options.win.isDestroyed() || (!boundsDirty && !maximizedDirty)) return;
    if (pendingBounds) {
      bounds = pendingBounds;
      pendingBounds = undefined;
    }
    options.write({ windowBounds: bounds, windowMaximized: maximized });
    boundsDirty = false;
    maximizedDirty = false;
  };

  const scheduleBounds = () => {
    if (
      options.win.isDestroyed() ||
      restoring ||
      fullscreenTransition ||
      options.win.isMinimized() ||
      options.win.isFullScreen()
    ) return;
    if (maximized || options.win.isMaximized()) {
      if (syncMaximizedDisplay()) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(flush, options.delayMs ?? 400);
      }
      return;
    }
    pendingBounds = withDisplay(options.win.getNormalBounds());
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
      bounds = state.displayId !== undefined ? { ...state.bounds, displayId: state.displayId } : state.bounds;
      pendingBounds = undefined;
      boundsDirty = false;
      maximizedDirty = false;
      maximized = state.maximized;
      try {
        options.win.unmaximize();
        options.win.setBounds(state.bounds);
        // Moving across displays with different scale factors can drift on the first call.
        if (options.win.getBounds && !sameBounds(options.win.getBounds(), state.bounds)) {
          options.win.setBounds(state.bounds);
        }
        if (state.maximized) options.win.maximize();
      } finally {
        restoring = false;
      }
    },
    scheduleBounds,
    beginFullscreenTransition() {
      if (restoring) return;
      if (!options.win.isDestroyed()) {
        bounds = withDisplay(options.win.getNormalBounds());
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
        syncMaximizedDisplay();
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
        syncMaximizedDisplay();
      }
      flush();
    },
    flush
  };
}
