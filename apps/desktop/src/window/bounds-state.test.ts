import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBoundsStateController, restoreWindowState, type BoundsWindow, type DisplayWorkArea } from './bounds-state.js';

const primary: DisplayWorkArea = { id: 1, workArea: { x: 0, y: 0, width: 1440, height: 900 } };
const secondary: DisplayWorkArea = { id: 2, workArea: { x: 1440, y: 0, width: 1280, height: 800 } };

function windowStub(overrides: Partial<BoundsWindow> = {}): BoundsWindow {
  return {
    isDestroyed: () => false,
    isMinimized: () => false,
    isMaximized: () => false,
    isNormal: () => true,
    isFullScreen: () => false,
    maximize: () => {},
    unmaximize: () => {},
    setBounds: () => {},
    getNormalBounds: () => ({ x: 10, y: 20, width: 1000, height: 700 }),
    ...overrides
  };
}

// External 2560x1440 above the laptop, shifted left (reporter layout from #867).
const laptop: DisplayWorkArea = {
  id: 10,
  workArea: { x: 0, y: 25, width: 1512, height: 957 },
  bounds: { x: 0, y: 0, width: 1512, height: 982 }
};
const external: DisplayWorkArea = {
  id: 20,
  workArea: { x: -436, y: -1415, width: 2560, height: 1415 },
  bounds: { x: -436, y: -1440, width: 2560, height: 1440 }
};

afterEach(() => vi.useRealTimers());

describe('createBoundsStateController', () => {
  it('keeps startup native events from replacing the state saved before an update', () => {
    vi.useFakeTimers();
    let nativeMaximized = true;
    const saved = { bounds: { x: 80, y: 80, width: 1000, height: 700 }, minWidth: 900, minHeight: 600, maximized: false };
    let nativeBounds = { x: 0, y: 0, width: 1440, height: 900 };
    const write = vi.fn();
    const win = windowStub({
      isMaximized: () => nativeMaximized,
      unmaximize: () => { nativeMaximized = false; controller.setMaximized(false); },
      getNormalBounds: () => nativeBounds,
      setBounds: value => { nativeBounds = value; controller.scheduleBounds(); }
    });
    const controller = createBoundsStateController({
      win, initialBounds: saved.bounds, initialMaximized: false, restorePending: true, write
    });
    // Native restoration can report zoom before ready-to-show reasserts our saved geometry.
    controller.setMaximized(true);
    controller.scheduleBounds();
    controller.flushForClose();
    vi.advanceTimersByTime(400);
    expect(write).not.toHaveBeenCalled();

    controller.restore(saved);
    expect(nativeMaximized).toBe(false);
    expect(write).not.toHaveBeenCalled();
    controller.scheduleBounds();
    vi.advanceTimersByTime(400);
    expect(write).toHaveBeenLastCalledWith({ windowBounds: saved.bounds, windowMaximized: false });
  });

  it('restores an intentionally maximized window without persisting its intermediate unmaximize', () => {
    const write = vi.fn();
    const saved = { bounds: { x: 80, y: 80, width: 1000, height: 700 }, maximized: true };
    const maximize = vi.fn(() => controller.setMaximized(true));
    const setBounds = vi.fn(() => controller.scheduleBounds());
    const win = windowStub({
      unmaximize: () => controller.setMaximized(false),
      maximize,
      setBounds
    });
    const controller = createBoundsStateController({ win, restorePending: true, write });
    controller.restore(saved);
    expect(setBounds).toHaveBeenCalledWith(saved.bounds);
    expect(maximize).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
    controller.flush();
    expect(write).not.toHaveBeenCalled();
    controller.setMaximized(true);
    expect(write).toHaveBeenCalledWith({ windowBounds: saved.bounds, windowMaximized: true });
  });

  it('cancels pending geometry when restoring saved bounds', () => {
    vi.useFakeTimers();
    const write = vi.fn();
    const controller = createBoundsStateController({ win: windowStub(), write });
    controller.scheduleBounds();
    controller.restore({ bounds: { x: 80, y: 80, width: 1000, height: 700 }, maximized: false });
    vi.runAllTimers();
    expect(write).not.toHaveBeenCalled();
  });

  it.each(['destroyed', 'fullscreen'] as const)('does not restore a %s window', kind => {
    const unmaximize = vi.fn();
    const setBounds = vi.fn();
    const write = vi.fn();
    const controller = createBoundsStateController({
      win: windowStub({ isDestroyed: () => kind === 'destroyed', isFullScreen: () => kind === 'fullscreen', unmaximize, setBounds }),
      restorePending: true, write
    });
    controller.restore({ bounds: { x: 80, y: 80, width: 1000, height: 700 }, maximized: false });
    expect(unmaximize).not.toHaveBeenCalled();
    expect(setBounds).not.toHaveBeenCalled();
    controller.setMaximized(false);
    expect(write).toHaveBeenCalledTimes(kind === 'destroyed' ? 0 : 1);
  });

  it('resumes persistence if native restoration fails', () => {
    const write = vi.fn();
    const controller = createBoundsStateController({
      win: windowStub({ setBounds: () => { throw new Error('native window failure'); } }),
      restorePending: true, write
    });
    expect(() => controller.restore({ bounds: { x: 80, y: 80, width: 1000, height: 700 }, maximized: false })).toThrow('native window failure');
    controller.setMaximized(true);
    expect(write).toHaveBeenCalledOnce();
  });

  it('ignores fullscreen events until saved state has been restored', () => {
    const write = vi.fn();
    const controller = createBoundsStateController({ win: windowStub(), restorePending: true, write });
    controller.beginFullscreenTransition();
    controller.endFullscreenTransition();
    controller.flush();
    expect(write).not.toHaveBeenCalled();
    controller.restore({ bounds: { x: 80, y: 80, width: 1000, height: 700 }, maximized: false });
    controller.beginFullscreenTransition();
    expect(write).toHaveBeenCalledOnce();
  });

  it('flushes latest bounds once when closed before debounce expires', () => {
    vi.useFakeTimers();
    const write = vi.fn();
    const controller = createBoundsStateController({ win: windowStub(), write });
    controller.scheduleBounds();
    controller.flush();
    vi.advanceTimersByTime(400);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith({
      windowBounds: { x: 10, y: 20, width: 1000, height: 700 },
      windowMaximized: false
    });
  });

  it('does not save minimized, maximized, or fullscreen geometry', () => {
    const write = vi.fn();
    for (const win of [
      windowStub({ isMinimized: () => true, isNormal: () => false }),
      windowStub({ isFullScreen: () => true, isNormal: () => false })
    ]) {
      const controller = createBoundsStateController({ win, write });
      controller.scheduleBounds();
    }
    expect(write).not.toHaveBeenCalled();
  });

  it('persists maximize without replacing retained normal bounds', () => {
    const write = vi.fn();
    const controller = createBoundsStateController({
      win: windowStub(),
      initialBounds: { x: 80, y: 80, width: 1000, height: 700 },
      write
    });
    controller.setMaximized(true);
    controller.flushForClose();
    expect(write).toHaveBeenCalledWith({
      windowBounds: { x: 80, y: 80, width: 1000, height: 700 },
      windowMaximized: true
    });
  });

  it('detects a window already maximized before controller setup', () => {
    const write = vi.fn();
    const controller = createBoundsStateController({
      win: windowStub({ isMaximized: () => true }),
      initialBounds: { x: 80, y: 80, width: 1000, height: 700 },
      write
    });
    controller.flushForClose();
    expect(write).toHaveBeenCalledWith({
      windowBounds: { x: 80, y: 80, width: 1000, height: 700 },
      windowMaximized: true
    });
  });

  it('discards resize geometry emitted while native maximize starts', () => {
    vi.useFakeTimers();
    let nativeBounds = { x: 10, y: 20, width: 1000, height: 700 };
    const write = vi.fn();
    const controller = createBoundsStateController({
      win: windowStub({ getNormalBounds: () => nativeBounds }),
      initialBounds: nativeBounds,
      write
    });
    nativeBounds = { x: 0, y: 0, width: 1440, height: 900 };
    controller.scheduleBounds();
    controller.setMaximized(true);
    vi.advanceTimersByTime(400);
    controller.flushForClose();
    expect(write).toHaveBeenCalledWith({
      windowBounds: { x: 10, y: 20, width: 1000, height: 700 },
      windowMaximized: true
    });
  });

  it('snapshots normal bounds before fullscreen transition and ignores transition geometry', () => {
    const write = vi.fn();
    const controller = createBoundsStateController({ win: windowStub(), write });
    controller.beginFullscreenTransition();
    controller.scheduleBounds();
    controller.flush();
    expect(write).toHaveBeenCalledWith({
      windowBounds: { x: 10, y: 20, width: 1000, height: 700 },
      windowMaximized: false
    });
  });

  it('treats native fullscreen as transient', () => {
    const write = vi.fn();
    const controller = createBoundsStateController({
      win: windowStub({ isFullScreen: () => true }),
      initialBounds: { x: 10, y: 20, width: 1000, height: 700 },
      write
    });
    controller.beginFullscreenTransition();
    expect(write).toHaveBeenCalledWith({
      windowBounds: { x: 10, y: 20, width: 1000, height: 700 },
      windowMaximized: false
    });
  });

  it('does not write after window destruction', () => {
    const write = vi.fn();
    const controller = createBoundsStateController({ win: windowStub({ isDestroyed: () => true }), write });
    controller.scheduleBounds();
    controller.flush();
    expect(write).not.toHaveBeenCalled();
  });

  it('keeps native maximize state on close', () => {
    const write = vi.fn();
    const controller = createBoundsStateController({
      win: windowStub({ isMaximized: () => true, isNormal: () => false }),
      initialBounds: { x: 10, y: 20, width: 1000, height: 700 },
      write
    });
    controller.setMaximized(true);
    controller.flushForClose();
    expect(write).toHaveBeenCalledWith({
      windowBounds: { x: 10, y: 20, width: 1000, height: 700 },
      windowMaximized: true
    });
  });
});

describe('restoreWindowState', () => {
  it('relocates stale bounds and clamps dimensions to target work area', () => {
    expect(restoreWindowState({ x: 5000, y: 0, width: 2000, height: 1000 }, undefined, [primary, secondary], primary)).toMatchObject({
      bounds: { x: 0, y: 0, width: 1440, height: 900 }
    });
  });

  it('restores zoom/maximize independently from normal bounds', () => {
    expect(
      restoreWindowState(
        { x: 100, y: 80, width: 1000, height: 700 },
        true,
        [primary, secondary],
        primary
      )
    ).toMatchObject({
      bounds: { x: 100, y: 80, width: 1000, height: 700 },
      maximized: true
    });
  });


  it('reopens a zoomed window on the saved display even when normal bounds are on another', () => {
    const restored = restoreWindowState(
      { x: 100, y: 100, width: 1000, height: 700 },
      true,
      [laptop, external],
      laptop,
      { id: 20, bounds: { x: -436, y: -1440, width: 2560, height: 1440 } }
    );
    expect(restored.maximized).toBe(true);
    // Centred on the external work area, so the window is created there (no laptop flash).
    expect(restored.bounds).toEqual({ x: 344, y: -1057, width: 1000, height: 700 });
  });

  it('matches the saved display by bounds when its id changed', () => {
    const restored = restoreWindowState(
      { x: 100, y: 100, width: 1000, height: 700 },
      true,
      [laptop, external],
      laptop,
      { id: 999, bounds: { x: -436, y: -1440, width: 2560, height: 1440 } }
    );
    expect(restored.bounds.y).toBeLessThan(0);
  });

  it('restores normal bounds on a secondary display with negative coordinates', () => {
    expect(
      restoreWindowState({ x: -200, y: -1300, width: 1200, height: 800 }, false, [laptop, external], laptop)
    ).toMatchObject({ bounds: { x: -200, y: -1300, width: 1200, height: 800 } });
  });

  it('falls back to overlap when the saved display is gone', () => {
    const restored = restoreWindowState(
      { x: 100, y: 100, width: 1000, height: 700 },
      true,
      [laptop],
      laptop,
      { id: 20, bounds: { x: -436, y: -1440, width: 2560, height: 1440 } }
    );
    expect(restored.bounds).toEqual({ x: 100, y: 100, width: 1000, height: 700 });
  });

  it('nudges a partly off-screen window into view instead of snapping to the corner', () => {
    expect(
      restoreWindowState({ x: 1000, y: 600, width: 1000, height: 700 }, false, [primary, secondary], primary)
    ).toMatchObject({ bounds: { x: 440, y: 200, width: 1000, height: 700 } });
  });

  it('ignores a saved display that has no bounds data to match', () => {
    const bare: DisplayWorkArea = { id: 5, workArea: { x: 0, y: 0, width: 1000, height: 800 } };
    expect(
      restoreWindowState({ x: 10, y: 10, width: 500, height: 500 }, false, [bare], bare, {
        id: 6,
        bounds: { x: 0, y: 0, width: 1000, height: 800 }
      }).bounds
    ).toEqual({ x: 10, y: 10, width: 500, height: 500 });
  });
});

describe('window display persistence', () => {
  const display = { id: 20, bounds: { x: -436, y: -1440, width: 2560, height: 1440 } };

  it('saves the display with every write and when a zoomed window moves monitors', () => {
    vi.useFakeTimers();
    const write = vi.fn();
    const controller = createBoundsStateController({
      win: windowStub({ isMaximized: () => true }),
      initialBounds: { x: 1, y: 2, width: 1000, height: 700 },
      initialMaximized: true,
      getDisplay: () => display,
      write
    });
    controller.scheduleBounds();
    controller.scheduleDisplay();
    vi.advanceTimersByTime(400);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith({
      windowBounds: { x: 1, y: 2, width: 1000, height: 700 },
      windowMaximized: true,
      windowDisplay: display
    });
  });

  it('omits the display when none is reported', () => {
    vi.useFakeTimers();
    const write = vi.fn();
    const controller = createBoundsStateController({
      win: windowStub(), initialBounds: { x: 1, y: 2, width: 1000, height: 700 }, getDisplay: () => undefined, write
    });
    controller.scheduleDisplay();
    vi.advanceTimersByTime(400);
    expect(write).toHaveBeenCalledWith({ windowBounds: { x: 1, y: 2, width: 1000, height: 700 }, windowMaximized: false });
  });

  it.each([
    ['restoring', { restorePending: true }, windowStub()],
    ['minimized', {}, windowStub({ isMinimized: () => true })],
    ['fullscreen', {}, windowStub({ isFullScreen: () => true })],
    ['destroyed', {}, windowStub({ isDestroyed: () => true })]
  ])('does not schedule a display write while %s', (_name, extra, win) => {
    vi.useFakeTimers();
    const write = vi.fn();
    const controller = createBoundsStateController({ win, getDisplay: () => display, write, ...extra });
    controller.scheduleDisplay();
    vi.advanceTimersByTime(400);
    expect(write).not.toHaveBeenCalled();
  });

  it('is a no-op without a display source', () => {
    vi.useFakeTimers();
    const write = vi.fn();
    const controller = createBoundsStateController({ win: windowStub(), write });
    controller.scheduleDisplay();
    vi.advanceTimersByTime(400);
    expect(write).not.toHaveBeenCalled();
  });
});
