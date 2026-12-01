import { describe, expect, it, vi } from 'vitest';
import { fullscreenMenuItem, windowMenuTail } from './window-menu.js';

describe('fullscreenMenuItem', () => {
  it('uses Electron’s fullscreen role outside macOS', () => {
    expect(fullscreenMenuItem(false)).toEqual({ role: 'togglefullscreen' });
  });

  it('uses a custom command and toggles the eligible window on macOS', () => {
    const item = fullscreenMenuItem(true);
    expect(item).toMatchObject({ label: 'Toggle Full Screen', accelerator: 'Control+Command+F' });
    expect(item.role).toBeUndefined();

    const win = {
      isFullScreenable: vi.fn().mockReturnValue(true),
      isFullScreen: vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true),
      setFullScreen: vi.fn()
    };
    const click = (target?: typeof win) =>
      item.click!({} as Electron.MenuItem, target as Electron.BaseWindow | undefined, {});
    click(win);
    click(win);
    expect(win.setFullScreen.mock.calls).toEqual([[true], [false]]);

    win.isFullScreenable.mockReturnValue(false);
    click(win);
    click();
    expect(win.setFullScreen).toHaveBeenCalledTimes(2);
  });
});

describe('windowMenuTail', () => {
  it('ends with Bring All to Front on macOS and never nests the window role', () => {
    const tail = windowMenuTail(true);
    expect(tail).toEqual([{ type: 'separator' }, { role: 'front' }]);
    expect(tail.some((item) => item.role === 'window')).toBe(false);
  });

  it('ends with Close elsewhere', () => {
    expect(windowMenuTail(false)).toEqual([{ role: 'close' }]);
  });
});
