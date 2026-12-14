// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openThreadMenu, ThreadCardMenu, type ThreadMenu } from './threadCardActions.js';
import { placeMenuVertically } from './menuVerticalPlacement.js';
import type { ThreadListItem } from '../thread-store.js';

const thread: ThreadListItem = {
  id: '11111111-1111-4111-8111-111111111111',
  projectId: 'p1',
  hostId: 'h1',
  environmentId: null,
  providerId: 'claude-code',
  status: 'idle',
  title: 'hello',
  createdAt: 1,
  cwd: null,
  branchName: null,
  isWorktree: false
};

const WINDOW_HEIGHT = 600;
const MENU_HEIGHT = 420;

function stubViewport() {
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(WINDOW_HEIGHT);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = this.dataset.testid === 'thread-context-menu' ? MENU_HEIGHT : 0;
    return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: height, width: 200, height, toJSON: () => ({}) };
  });
}

function renderMenu(menu: ThreadMenu) {
  render(
    <MemoryRouter>
      <ThreadCardMenu menu={menu} setMenu={() => undefined} />
    </MemoryRouter>
  );
  return screen.getByTestId('thread-context-menu');
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('placeMenuVertically', () => {
  it('opens downward when the menu fits', () => {
    expect(placeMenuVertically(100, 300, 800)).toBe(100);
  });

  it('opens upward from the anchor when it would run past the bottom', () => {
    expect(placeMenuVertically(560, 300, 800)).toBe(260);
  });

  it('stays fully inside the window when neither side of the anchor fits', () => {
    expect(placeMenuVertically(200, 700, 800)).toBe(92);
  });

  it('clamps to the window top when the menu is taller than the window', () => {
    expect(placeMenuVertically(200, 900, 800)).toBe(8);
    expect(placeMenuVertically(-50, 300, 800)).toBe(8);
  });
});

describe('ThreadCardMenu vertical placement', () => {
  it('opens upward for a row low in the window so Archive stays visible', () => {
    stubViewport();
    const anchorY = 560;
    const node = renderMenu({ thread, x: 20, y: WINDOW_HEIGHT - 272, anchorY });
    expect(node.style.top).toBe(`${anchorY - MENU_HEIGHT}px`);
    expect(screen.getByText('Archive')).toBeTruthy();
  });

  it('keeps opening downward when the menu fits below the anchor', () => {
    stubViewport();
    const node = renderMenu({ thread, x: 20, y: 40, anchorY: 40 });
    expect(node.style.top).toBe('40px');
  });

  it('keeps the whole menu in the window when neither side of the anchor fits', () => {
    stubViewport();
    const node = renderMenu({ thread, x: 20, y: 300, anchorY: 300 });
    expect(node.style.top).toBe(`${WINDOW_HEIGHT - MENU_HEIGHT - 8}px`);
  });

  it('falls back to the clamped anchor when no raw anchor is known', () => {
    stubViewport();
    const node = renderMenu({ thread, x: 20, y: 100 });
    expect(node.style.top).toBe('100px');
  });
});

describe('openThreadMenu', () => {
  it('keeps the unclamped click y so the menu can flip upward', () => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(WINDOW_HEIGHT);
    const setMenu = vi.fn();
    openThreadMenu(
      { clientX: 30, clientY: 580, preventDefault: vi.fn(), stopPropagation: vi.fn() },
      thread,
      setMenu
    );
    expect(setMenu).toHaveBeenCalledWith(expect.objectContaining({ anchorY: 580, y: WINDOW_HEIGHT - 272 }));
  });
});
