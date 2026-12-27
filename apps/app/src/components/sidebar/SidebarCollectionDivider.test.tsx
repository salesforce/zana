// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SidebarCollectionDivider } from './SidebarCollectionDivider.js';

let refresh: () => void;
let nextFrame: number;
let frames: Map<number, FrameRequestCallback>;
const storageKey = 'zcc.sidebarCollectionShare/view-profile/engineering';

beforeEach(() => {
  nextFrame = 0;
  frames = new Map();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { refresh = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  localStorage.removeItem(storageKey);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function flush() {
  const callbacks = [...frames.values()];
  frames.clear();
  callbacks.forEach(callback => callback(0));
}

function setup({ reverse = false, content = 320, space = 600, neighbor = true, basic = false, defaultShare = 1 / 3 } = {}) {
  const bots = <div key="bots" className="sidebar-section-sortable">
    <section aria-label="Bots"><header>Bots</header><div id="bots-body" data-sidebar-collection-body /></section>
  </div>;
  const projects = <div key="projects" className="sidebar-section-sortable">
    {basic ? <div data-sidebar-collection-fill="Conversations"><header>Conversations</header><div id="tree" data-sidebar-collection-body /></div>
      : <section className="sidebar-projects">
      <button className="sidebar-projects-heading">Machines</button><div id="tree" className="sidebar-projects-body" />
      </section>}
    <SidebarCollectionDivider storageKey="view-profile/engineering" defaultShare={defaultShare} />
  </div>;
  const view = render(<nav><button>Home</button>{neighbor && !reverse && bots}{projects}{neighbor && reverse && bots}</nav>);
  const nav = view.container.querySelector('nav')!;
  const projectsSection = nav.querySelector<HTMLElement>('.sidebar-projects, [data-sidebar-collection-fill]')!;
  const tree = nav.querySelector<HTMLElement>('#tree')!;
  const body = nav.querySelector<HTMLElement>('#bots-body');
  const wrapper = body?.closest<HTMLElement>('.sidebar-section-sortable');
  const divider = nav.querySelector<HTMLElement>('.sidebar-collection-divider')!;
  divider.style.flexBasis = '8px';
  Object.defineProperty(nav, 'clientHeight', { value: space, configurable: true });
  Object.defineProperty(nav.firstElementChild, 'offsetHeight', { value: 30 });
  Object.defineProperty(projectsSection, 'offsetHeight', { value: 300 });
  Object.defineProperty(tree, 'offsetHeight', { value: 240 });
  if (body && wrapper) {
    vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ height: 196.25 }));
    vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ height: 160.25 }));
    Object.defineProperty(body, 'scrollHeight', { value: content });
  }
  let captured: number | undefined;
  Object.assign(divider, {
    hasPointerCapture: (id: number) => captured === id,
    setPointerCapture: vi.fn((id: number) => { captured = id; }),
    releasePointerCapture: vi.fn(() => { captured = undefined; })
  });
  refresh();
  flush();
  return { ...view, nav, divider, wrapper, body, tree };
}

describe('sidebar collection divider', () => {
  it('restores the larger Basic default after manual resizing', () => {
    const { divider } = setup({ basic: true, defaultShare: 0.45 });
    expect(divider.getAttribute('aria-valuenow')).toBe('45');
    fireEvent.keyDown(divider, { key: 'ArrowUp' });
    expect(Number(divider.getAttribute('aria-valuenow'))).toBeLessThan(45);
    fireEvent.doubleClick(divider);
    expect(divider.getAttribute('aria-valuenow')).toBe('45');
  });

  it('reserves only the space the drag target occupies between lists', () => {
    const { divider, wrapper } = setup({ content: 600 });
    divider.style.marginTop = divider.style.marginBottom = '-2px';
    refresh();
    flush();
    fireEvent.keyDown(divider, { key: 'End' });
    expect(wrapper!.style.getPropertyValue('--sidebar-collection-height')).toBe('454px');
  });

  it('keeps a full row visible at minimum height even when the list has scrolled', () => {
    const { body, divider, wrapper } = setup();
    const list = document.createElement('div');
    list.dataset.sidebarCollectionContent = '';
    const row = document.createElement('button');
    list.append(row);
    body!.append(list);
    body!.scrollTop = 80;
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ y: -78, height: 35.5 }));
    refresh();
    flush();
    fireEvent.keyDown(divider, { key: 'Home' });
    expect(wrapper!.style.getPropertyValue('--sidebar-collection-height')).toBe('74px');
  });

  it('makes room for a revealed page within the split budget and restores the saved height', () => {
    localStorage.setItem(storageKey, '0.4');
    const { body, divider, wrapper } = setup({ content: 600 });
    const height = () => parseFloat(wrapper!.style.getPropertyValue('--sidebar-collection-height'));
    const baseline = height();
    const reveal = (pixels?: number, count?: number) => {
      if (pixels) body!.dataset.sidebarCollectionRevealedHeight = String(pixels);
      else delete body!.dataset.sidebarCollectionRevealedHeight;
      if (count) body!.dataset.sidebarCollectionRevealedCount = String(count);
      else delete body!.dataset.sidebarCollectionRevealedCount;
      refresh();
      flush();
    };
    reveal(300);
    expect(height()).toBe(336);
    reveal(600);
    expect(height()).toBe(450);
    expect(localStorage.getItem(storageKey)).toBe('0.4');
    reveal();
    expect(height()).toBe(baseline);
    reveal(300, 6);
    fireEvent.keyDown(divider, { key: 'Home' });
    const manualHeight = height();
    reveal(301, 6);
    expect(height()).toBe(manualHeight);
    reveal(400, 8);
    expect(height()).toBe(436);
    reveal();
    expect(height()).toBe(manualHeight);
  });

  it('coalesces pointer movement, then persists the final share on release', () => {
    const { divider, wrapper, unmount } = setup();
    const height = () => parseFloat(wrapper!.style.getPropertyValue('--sidebar-collection-height'));
    const initial = height();
    fireEvent.pointerDown(divider, { pointerId: 1, button: 2, clientY: 200 });
    expect(divider.setPointerCapture).not.toHaveBeenCalled();
    fireEvent.pointerDown(divider, { pointerId: 1, button: 0, clientY: 200 });
    fireEvent.pointerMove(divider, { pointerId: 2, clientY: 270 });
    expect(frames.size).toBe(0);
    fireEvent.pointerMove(divider, { pointerId: 1, clientY: 215 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientY: 230 });
    expect(frames.size).toBe(1);
    expect(height()).toBe(initial);
    flush();
    expect(height()).toBe(initial + 30);
    expect(localStorage.getItem(storageKey)).toBeNull();
    fireEvent.pointerUp(divider, { pointerId: 1, clientY: 240 });
    expect(height()).toBe(initial + 40);
    expect(divider.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(Number(localStorage.getItem(storageKey))).toBeCloseTo((initial + 40) / 562);
    unmount();
    const restored = setup();
    expect(restored.wrapper!.style.getPropertyValue('--sidebar-collection-height')).toBe(`${initial + 40}px`);
    fireEvent.doubleClick(restored.divider);
    expect(restored.wrapper!.style.getPropertyValue('--sidebar-collection-height')).toBe(`${initial}px`);
  });

  it('uses document order for controls and gives the open list the space when a section collapses', () => {
    const { body, divider, tree, wrapper, nav } = setup({ reverse: true });
    expect(screen.getByRole('separator', { name: 'Resize Machines and Bots' })).toBe(divider);
    expect(divider.getAttribute('aria-controls')).toBe('tree');
    const value = () => Number(divider.getAttribute('aria-valuenow'));
    const initial = value();
    fireEvent.keyDown(divider, { key: 'ArrowDown' });
    expect(value()).toBeGreaterThan(initial);
    fireEvent.keyDown(divider, { key: 'ArrowUp' });
    expect(value()).toBe(initial);
    fireEvent.keyDown(divider, { key: 'Home' });
    expect(value()).toBe(Number(divider.getAttribute('aria-valuemin')));
    fireEvent.keyDown(divider, { key: 'End' });
    expect(value()).toBe(Number(divider.getAttribute('aria-valuemax')));
    fireEvent.keyDown(divider, { key: 'Tab' });
    expect(value()).toBe(Number(divider.getAttribute('aria-valuemax')));
    tree.hidden = true;
    refresh();
    flush();
    expect(divider.hidden).toBe(true);
    expect(wrapper!.dataset.sidebarCollectionPane).toBe('fill');
    tree.hidden = false;
    body!.hidden = true;
    refresh();
    flush();
    expect(wrapper!.dataset.sidebarCollectionPane).toBe('closed');
    expect(tree.parentElement!.parentElement!.dataset.sidebarCollectionPane).toBe('fill');
    wrapper!.remove();
    refresh();
    flush();
    expect(nav.hasAttribute('data-sidebar-collection-split')).toBe(false);
  });

  it.each([false, true])('keeps keyboard endpoints at the new bounds after reflow (reversed: %s)', reverse => {
    const { divider, nav } = setup({ reverse, content: 800 });
    fireEvent.keyDown(divider, { key: 'Home' });
    Object.defineProperty(nav, 'clientHeight', { value: 850 });
    refresh();
    flush();
    expect(divider.getAttribute('aria-valuenow')).toBe(divider.getAttribute('aria-valuemin'));
    fireEvent.keyDown(divider, { key: 'End' });
    Object.defineProperty(nav, 'clientHeight', { value: 1000 });
    refresh();
    flush();
    expect(divider.getAttribute('aria-valuenow')).toBe(divider.getAttribute('aria-valuemax'));
  });

  it('restores the committed size after a canceled drag', () => {
    localStorage.setItem(storageKey, '0.4');
    const { divider, wrapper } = setup();
    const initial = wrapper!.style.getPropertyValue('--sidebar-collection-height');
    for (const action of ['pointerCancel', 'lostPointerCapture', 'keyDown'] as const) {
      fireEvent.pointerDown(divider, { pointerId: 1, button: 0, clientY: 200 });
      fireEvent.pointerMove(divider, { pointerId: 1, clientY: 240 });
      flush();
      expect(wrapper!.style.getPropertyValue('--sidebar-collection-height')).not.toBe(initial);
      fireEvent[action](divider, { pointerId: 1, key: 'Escape' });
      expect(wrapper!.style.getPropertyValue('--sidebar-collection-height')).toBe(initial);
    }
    expect(localStorage.getItem(storageKey)).toBe('0.4');
  });

  it('resizes a Basic collection alongside Conversations with either section first', () => {
    const { nav, divider, wrapper, tree } = setup({ basic: true });
    expect(divider.getAttribute('aria-label')).toBe('Resize Bots and Conversations');
    expect(divider.getAttribute('aria-controls')).toBe('bots-body');
    const initial = Number(divider.getAttribute('aria-valuenow'));
    fireEvent.keyDown(divider, { key: 'ArrowDown' });
    expect(Number(divider.getAttribute('aria-valuenow'))).toBeGreaterThan(initial);
    nav.append(wrapper!);
    refresh();
    flush();
    expect(divider.getAttribute('aria-label')).toBe('Resize Conversations and Bots');
    expect(divider.getAttribute('aria-controls')).toBe('tree');
    tree.hidden = true;
    refresh();
    flush();
    expect(divider.hidden).toBe(true);
    expect(wrapper!.dataset.sidebarCollectionPane).toBe('fill');
  });

  it.each([{ content: 20 }, { space: 140 }, { neighbor: false }])(
    'keeps the separator hidden when there is no movable range (%o)',
    options => {
      const { divider } = setup(options);
      expect(divider.hidden).toBe(true);
    }
  );
});
