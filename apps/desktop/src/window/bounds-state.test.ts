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
  const macbook: DisplayWorkArea = { id: 10, workArea: { x: 0, y: 38, width: 1512, height: 944 } };
  const dellAbove: DisplayWorkArea = { id: 20, workArea: { x: -436, y: -1415, width: 2560, height: 1415 } };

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

  it('restores onto a negative-Y offset-X secondary display above primary', () => {
    expect(
      restoreWindowState(
        { x: -300, y: -1200, width: 1400, height: 900, displayId: dellAbove.id },
        true,
        [macbook, dellAbove],
        macbook
      )
    ).toEqual({
      bounds: { x: -300, y: -1200, width: 1400, height: 900 },
      minWidth: 900,
      minHeight: 600,
      maximized: true,
      displayId: dellAbove.id
    });
  });

  it('prefers saved displayId when connected even if normal coordinates are on another display', () => {
    expect(
      restoreWindowState(
        { x: 80, y: 80, width: 1200, height: 800, displayId: dellAbove.id },
        true,
        [macbook, dellAbove],
        macbook
      )
    ).toEqual({
      bounds: { x: -436, y: -1415, width: 1200, height: 800 },
      minWidth: 900,
      minHeight: 600,
      maximized: true,
      displayId: dellAbove.id
    });
  });

  it('falls back to coordinate overlap when saved displayId changed, and to primary when display is missing', () => {
    const repluggedDell: DisplayWorkArea = { id: 99, workArea: dellAbove.workArea };
    expect(
      restoreWindowState(
        { x: -200, y: -1100, width: 1200, height: 800, displayId: dellAbove.id },
        false,
        [macbook, repluggedDell],
        macbook
      )
    ).toMatchObject({
      bounds: { x: -200, y: -1100, width: 1200, height: 800 },
      displayId: repluggedDell.id
    });

    expect(
      restoreWindowState(
        { x: -200, y: -1100, width: 1200, height: 800, displayId: dellAbove.id },
        false,
        [macbook],
        macbook
      )
    ).toMatchObject({
      bounds: { x: 0, y: 38, width: 1200, height: 800 },
      displayId: macbook.id
    });
  });

  it('nudges partly off-screen windows into the target display instead of snapping to top-left', () => {
    // Slightly past left edge of negative-coordinate display: keep Y, clamp X only.
    expect(
      restoreWindowState(
        { x: -480, y: -1100, width: 1400, height: 800, displayId: dellAbove.id },
        false,
        [macbook, dellAbove],
        macbook
      )
    ).toMatchObject({
      bounds: { x: -436, y: -1100, width: 1400, height: 800 },
      displayId: dellAbove.id
    });

    // Slightly past right and bottom edges of secondary display: nudge back inside workArea.
    expect(
      restoreWindowState(
        { x: 1000, y: -700, width: 1400, height: 800, displayId: dellAbove.id },
        false,
        [macbook, dellAbove],
        macbook
      )
    ).toMatchObject({
      bounds: { x: 724, y: -800, width: 1400, height: 800 },
      displayId: dellAbove.id
    });
  });
});

describe('multi-monitor persistence and restoration', () => {
  const macbook: DisplayWorkArea = { id: 10, workArea: { x: 0, y: 38, width: 1512, height: 944 } };
  const dellAbove: DisplayWorkArea = { id: 20, workArea: { x: -436, y: -1415, width: 2560, height: 1415 } };
  const getDisplays = () => ({ displays: [macbook, dellAbove], primary: macbook });

  it('records displayId on normal moves and fullscreen transitions', () => {
    vi.useFakeTimers();
    const write = vi.fn();
    const controller = createBoundsStateController({
      win: windowStub({
        getNormalBounds: () => ({ x: -200, y: -1200, width: 1200, height: 800 }),
        getBounds: () => ({ x: -200, y: -1200, width: 1200, height: 800 })
      }),
      getDisplays,
      write
    });
    controller.scheduleBounds();
    vi.advanceTimersByTime(400);
    expect(write).toHaveBeenLastCalledWith({
      windowBounds: { x: -200, y: -1200, width: 1200, height: 800, displayId: dellAbove.id },
      windowMaximized: false
    });

    controller.beginFullscreenTransition();
    expect(write).toHaveBeenLastCalledWith({
      windowBounds: { x: -200, y: -1200, width: 1200, height: 800, displayId: dellAbove.id },
      windowMaximized: false
    });
  });

  it('persists external display when zoomed on secondary monitor even if normal bounds were on primary', () => {
    vi.useFakeTimers();
    const write = vi.fn();
    let liveBounds = { x: 80, y: 80, width: 1200, height: 800 };
    let zoomed = false;
    const controller = createBoundsStateController({
      win: windowStub({
        isMaximized: () => zoomed,
        getNormalBounds: () => ({ x: 80, y: 80, width: 1200, height: 800 }),
        getBounds: () => liveBounds
      }),
      initialBounds: { x: 80, y: 80, width: 1200, height: 800, displayId: macbook.id },
      getDisplays,
      write
    });

    // User moves/zooms Zana onto the external Dell monitor above the MacBook.
    liveBounds = { ...dellAbove.workArea };
    zoomed = true;
    controller.setMaximized(true);

    expect(write).toHaveBeenLastCalledWith({
      windowBounds: { x: -436, y: -1415, width: 1200, height: 800, displayId: dellAbove.id },
      windowMaximized: true
    });

    // Next restart restores directly onto the Dell display and maximizes there.
    const savedState = write.mock.calls.at(-1)?.[0];
    expect(
      restoreWindowState(savedState.windowBounds, savedState.windowMaximized, [macbook, dellAbove], macbook)
    ).toEqual({
      bounds: { x: -436, y: -1415, width: 1200, height: 800 },
      minWidth: 900,
      minHeight: 600,
      maximized: true,
      displayId: dellAbove.id
    });
  });

  it('tracks moving an already-zoomed window onto another monitor and flushes on close without maximize event', () => {
    vi.useFakeTimers();
    const write = vi.fn();
    let liveBounds = { ...macbook.workArea };
    const controller = createBoundsStateController({
      win: windowStub({
        isMaximized: () => true,
        getNormalBounds: () => ({ x: 80, y: 80, width: 1200, height: 800 }),
        getBounds: () => liveBounds
      }),
      initialBounds: { x: 80, y: 80, width: 1200, height: 800, displayId: macbook.id },
      initialMaximized: false,
      getDisplays,
      write
    });

    // Same display move while zoomed is a no-op.
    controller.scheduleBounds();
    vi.advanceTimersByTime(400);
    expect(write).not.toHaveBeenCalled();

    // Window tiled/moved onto external Dell while zoomed (no maximize event emitted).
    liveBounds = { ...dellAbove.workArea };
    controller.scheduleBounds();
    vi.advanceTimersByTime(400);
    expect(write).toHaveBeenLastCalledWith({
      windowBounds: { x: -436, y: -1415, width: 1200, height: 800, displayId: dellAbove.id },
      windowMaximized: false
    });

    // Closing detects native zoom and persists both maximized state and external display.
    controller.flushForClose();
    expect(write).toHaveBeenLastCalledWith({
      windowBounds: { x: -436, y: -1415, width: 1200, height: 800, displayId: dellAbove.id },
      windowMaximized: true
    });
  });

  it('preserves exact normal coordinates when maximizing on the same display', () => {
    const write = vi.fn();
    const controller = createBoundsStateController({
      win: windowStub({
        isMaximized: () => true,
        getNormalBounds: () => ({ x: 80, y: 120, width: 1100, height: 700 }),
        getBounds: () => ({ ...macbook.workArea })
      }),
      initialBounds: { x: 80, y: 120, width: 1100, height: 700 },
      getDisplays,
      write
    });
    controller.setMaximized(true);
    expect(write).toHaveBeenLastCalledWith({
      windowBounds: { x: 80, y: 120, width: 1100, height: 700, displayId: macbook.id },
      windowMaximized: true
    });
  });

  it('retains displayId through restore and re-applies setBounds once on cross-DPI drift', () => {
    const write = vi.fn();
    const target = { x: -436, y: -1415, width: 1200, height: 800 };
    let actual = { x: 0, y: 0, width: 1200, height: 800 };
    const setBounds = vi.fn((next) => {
      // Simulate first cross-DPI move drifting in coordinates, second call landing exactly.
      actual = setBounds.mock.calls.length === 1 ? { ...next, x: next.x + 100 } : { ...next };
    });
    const maximize = vi.fn();
    const controller = createBoundsStateController({
      win: windowStub({
        setBounds,
        getBounds: () => actual,
        maximize
      }),
      restorePending: true,
      getDisplays,
      write
    });

    controller.restore({ bounds: target, maximized: true, displayId: dellAbove.id });
    expect(setBounds).toHaveBeenCalledTimes(2);
    expect(setBounds).toHaveBeenNthCalledWith(1, target);
    expect(setBounds).toHaveBeenNthCalledWith(2, target);
    expect(maximize).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();

    // When getBounds already matches on the first setBounds, do not call it twice.
    setBounds.mockClear();
    setBounds.mockImplementation((next) => { actual = { ...next }; });
    controller.restore({ bounds: target, maximized: false, displayId: dellAbove.id });
    expect(setBounds).toHaveBeenCalledTimes(1);

    // Subsequent maximize flush retains the restored displayId.
    controller.setMaximized(true);
    expect(write).toHaveBeenLastCalledWith({
      windowBounds: { ...target, displayId: dellAbove.id },
      windowMaximized: true
    });
  });

  it('discards stale pending normal bounds when maximized moves across displays without a maximize event', () => {
    vi.useFakeTimers();
    for (const finish of ['debounce', 'close'] as const) {
      const write = vi.fn();
      let zoomed = false;
      let normalBounds = { x: 120, y: 140, width: 1100, height: 700 };
      let liveBounds = normalBounds;
      const controller = createBoundsStateController({
        win: windowStub({
          isMaximized: () => zoomed,
          getNormalBounds: () => normalBounds,
          getBounds: () => liveBounds
        }),
        initialBounds: { x: 80, y: 80, width: 1100, height: 700, displayId: macbook.id },
        initialMaximized: false,
        getDisplays,
        write
      });

      // Normal move on primary queues pendingBounds before debounce elapses.
      controller.scheduleBounds();

      // Window then becomes zoomed on the external Dell without emitting `maximize`.
      zoomed = true;
      liveBounds = { ...dellAbove.workArea };
      if (finish === 'debounce') {
        controller.scheduleBounds();
        vi.advanceTimersByTime(400);
        expect(write).toHaveBeenLastCalledWith({
          windowBounds: { x: -436, y: -1415, width: 1100, height: 700, displayId: dellAbove.id },
          windowMaximized: false
        });
      } else {
        controller.flushForClose();
        expect(write).toHaveBeenLastCalledWith({
          windowBounds: { x: -436, y: -1415, width: 1100, height: 700, displayId: dellAbove.id },
          windowMaximized: true
        });
      }
    }
  });

  it('persists live displayId on close for a view window started maximized without an initial displayId', () => {
    // Saved bounds without displayId (e.g. legacy view config) closed without move/resize.
    const writeWithBounds = vi.fn();
    const withBounds = createBoundsStateController({
      win: windowStub({
        isMaximized: () => true,
        getBounds: () => ({ ...dellAbove.workArea })
      }),
      initialBounds: { x: -200, y: -1100, width: 1200, height: 800 },
      initialMaximized: true,
      getDisplays,
      write: writeWithBounds
    });
    withBounds.flushForClose();
    expect(writeWithBounds).toHaveBeenLastCalledWith({
      windowBounds: { x: -200, y: -1100, width: 1200, height: 800, displayId: dellAbove.id },
      windowMaximized: true
    });

    // Brand-new view window (no initialBounds at all) opened maximized and closed without move/resize.
    const writeEmpty = vi.fn();
    const withoutBounds = createBoundsStateController({
      win: windowStub({
        isMaximized: () => true,
        getBounds: () => ({ ...dellAbove.workArea })
      }),
      initialMaximized: true,
      getDisplays,
      write: writeEmpty
    });
    withoutBounds.flushForClose();
    expect(writeEmpty).toHaveBeenLastCalledWith({
      windowBounds: { x: -436, y: -1415, width: 1400, height: 900, displayId: dellAbove.id },
      windowMaximized: true
    });
  });

  it('ignores setMaximized(true) on a destroyed window without querying live bounds', () => {
    const write = vi.fn();
    const getBounds = vi.fn(() => ({ ...dellAbove.workArea }));
    const controller = createBoundsStateController({
      win: windowStub({
        isDestroyed: () => true,
        getBounds
      }),
      initialBounds: { x: 80, y: 80, width: 1200, height: 800, displayId: macbook.id },
      getDisplays,
      write
    });
    expect(() => controller.setMaximized(true)).not.toThrow();
    expect(getBounds).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});
