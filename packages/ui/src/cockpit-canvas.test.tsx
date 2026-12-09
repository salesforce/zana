// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CockpitCanvas, createCockpitLayout, type CanvasCard } from './cockpit-canvas.js';
const cards = [
  { id: 'notes', title: 'Summary', minWidth: 225, minHeight: 120, render: () => <h1>Delivery</h1> },
  { id: 'queue', title: 'Work queue', minWidth: 250, minHeight: 230, render: () => <p>Work queue</p> },
  { id: 'meeting-list', title: 'Agenda', minWidth: 235, minHeight: 310, render: () => <p>Meetings</p> },
];
const props = {
  label: 'Delivery canvas',
  storageKey: 'test:delivery',
  cards,
  defaultLayout: (): CanvasCard[] => [
    { id: 'notes', x: 0, y: 0, width: 900, height: 150 },
    { id: 'queue', x: 0, y: 164, width: 435, height: 380 },
    { id: 'meeting-list', x: 449, y: 164, width: 420, height: 520 },
  ],
};
let width = 1060;
const button = (name: string) => screen.getByRole('button', { name });
const region = () => screen.getByRole('region', { name: 'Delivery canvas' });
const card = (id: string) => region().querySelector<HTMLDivElement>(`[data-block="${id}"]`)!;
const camera = () => region().querySelector<HTMLDivElement>('.zcc-canvas-plane')!.style.transform;

beforeEach(() => {
  width = 1060;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, 830));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

it('moves and resizes by exact deltas, preserves neighbors and lets a card overlap', () => {
  render(<CockpitCanvas {...props} />);
  expect(screen.queryByRole('button', { name: 'Move Agenda' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Resize from left Agenda' })).toBeNull();
  fireEvent.click(button('Hand tool'));
  const before = card('queue').style.transform;
  const move = button('Move Agenda');
  const original = card('meeting-list').style.transform;
  fireEvent.pointerDown(move, { clientX: 320, clientY: 200, pointerId: 1, button: 0 });
  fireEvent.pointerMove(move, { clientX: 121, clientY: 239, pointerId: 1 });
  expect(card('meeting-list').dataset.active).toBe('true');
  fireEvent.pointerUp(move, { pointerId: 1 });
  expect(card('meeting-list').style.transform).not.toBe(original);
  expect(card('queue').style.transform).toBe(before);
  expect(Number(card('meeting-list').style.zIndex)).toBeGreaterThan(Number(card('queue').style.zIndex));
  fireEvent.click(button('Undo'));
  expect(card('meeting-list').style.transform).toBe(original);

  const resize = button('Resize from left Agenda');
  const startWidth = parseFloat(card('meeting-list').style.width);
  fireEvent.pointerDown(resize, { clientX: 440, clientY: 460, pointerId: 2, button: 0 });
  fireEvent.pointerMove(resize, { clientX: 478, clientY: 483, pointerId: 2 });
  expect(parseFloat(card('meeting-list').style.width)).toBe(startWidth - 38);
  fireEvent.keyDown(region(), { key: 'Escape' });
  expect(parseFloat(card('meeting-list').style.width)).toBe(startWidth);
});

it.each([['Select tool', 'metaKey'], ['Hand tool', 'ctrlKey']])('pans over a card in %s with %s held', (tool, modifier) => {
  const open = vi.fn();
  render(<CockpitCanvas {...props} cards={[{ ...cards[0], render: () => <button type="button" onClick={open}>Open pipeline</button> }, ...cards.slice(1)]} />);
  fireEvent.click(button(tool));
  const surface = button('Open pipeline');
  const before = camera();
  fireEvent.click(surface);
  expect(open).toHaveBeenCalledTimes(1);
  const start = { clientX: 100, clientY: 100, pointerId: 1, button: 0 };
  const end = { clientX: 130, clientY: 150, pointerId: 1 };
  fireEvent.pointerDown(surface, start);
  fireEvent.pointerMove(surface, end);
  fireEvent.pointerUp(surface, end);
  expect(camera()).toBe(before);
  fireEvent.pointerDown(surface, { ...start, [modifier]: true });
  if (modifier === 'ctrlKey') expect(fireEvent.contextMenu(surface, { ctrlKey: true })).toBe(false);
  fireEvent.pointerMove(surface, end);
  fireEvent.pointerUp(surface, end);
  fireEvent.click(surface);
  expect(open).toHaveBeenCalledTimes(1);
  expect(camera()).toContain('translate(38px, 58px)');
  const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -200, clientX: 80, clientY: 90 });
  Object.defineProperty(wheel, 'ctrlKey', { value: true });
  fireEvent(surface, wheel);
  expect(camera()).toContain('scale(1.49');
});

it('keeps wheel scrolling inside cards in either mode and leaves Fit on a modified drag', () => {
  render(<CockpitCanvas {...props} cards={[cards[0], { ...cards[1], render: () => <div data-testid="scroller" /> }, cards[2]]} />);
  const scroller = screen.getByTestId('scroller');
  Object.defineProperties(scroller, { scrollHeight: { value: 300 }, clientHeight: { value: 120 } });
  scroller.scrollTop = 40;
  const before = camera();
  fireEvent.wheel(scroller, { deltaY: 45 });
  expect(camera()).toBe(before);
  scroller.scrollTop = 180;
  fireEvent.wheel(scroller, { deltaY: 45 });
  expect(camera()).toBe(before);
  fireEvent.pointerDown(region(), { button: 0, pointerId: 1 });
  expect(document.activeElement).toBe(region());
  fireEvent.click(button('Hand tool'));
  fireEvent.wheel(scroller, { deltaY: 45 });
  expect(camera()).toBe(before);
  fireEvent.click(button('Resize Agenda'));
  fireEvent(screen.getByRole('dialog', { name: 'Arrange Agenda' }), new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('dialog', { name: 'Arrange Agenda' })).toBeNull();
  fireEvent.click(button('Fit all cards'));
  expect(button('Fit all cards').getAttribute('aria-pressed')).toBe('true');
  const fitted = camera();
  fireEvent.wheel(scroller, { deltaY: 90 });
  expect(camera()).toBe(fitted);
  fireEvent.pointerDown(region(), { clientX: 50, clientY: 41, pointerId: 1, button: 0, metaKey: true });
  fireEvent.pointerMove(region(), { clientX: 73, clientY: 69, pointerId: 1 });
  fireEvent.pointerUp(region(), { pointerId: 1 });
  expect(camera()).not.toBe(fitted);
  expect(button('Fit all cards').getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(button('Select tool'));
  expect(screen.queryByRole('button', { name: 'Move Agenda' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Resize Agenda' })).toBeNull();
});

it('pans near the edge during a drag and restores the last saved view when the pointer is canceled', () => {
  let tick: FrameRequestCallback | undefined;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { tick = callback; return 1; });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => { tick = undefined; });
  render(<CockpitCanvas {...props} />);
  fireEvent.click(button('Hand tool'));
  const original = camera();
  const geometry = card('meeting-list').style.transform;
  const move = button('Move Agenda');
  fireEvent.pointerDown(move, { clientX: 870, clientY: 230, pointerId: 4, button: 0 });
  fireEvent.pointerMove(move, { clientX: 1056, clientY: 302, pointerId: 4 });
  act(() => { tick?.(5); });
  expect(camera()).not.toBe(original);
  fireEvent.pointerCancel(move, { pointerId: 4 });
  expect(camera()).toBe(original);
  expect(card('meeting-list').style.transform).toBe(geometry);
  expect(tick).toBeUndefined();
});

it('retains saved geometry through card additions, removals and viewport changes', () => {
  const saved = { id: 'notes', x: 14, y: 18, width: 770, height: 175 };
  localStorage.setItem('test:delivery:wide', JSON.stringify({
    camera: { x: -3, y: 9, scale: .8 },
    cards: [saved, { ...saved, id: 'retired' }],
  }));
  const wide = render(<CockpitCanvas {...props} cards={[...cards.slice(0, 2), { ...cards[2], hidden: true }]} />);
  expect(card('notes').style.width).toBe('770px');
  expect(card('notes').style.transform).toBe('translate(14px, 18px)');
  expect(card('queue').style.width).toBe('435px');
  expect(card('meeting-list')).toBeNull();
  expect(card('retired')).toBeNull();
  expect(camera()).toBe('translate(-3px, 9px) scale(0.8)');
  fireEvent.click(button('Reset layout'));
  expect(card('notes').style.width).toBe('900px');
  fireEvent.click(button('Undo'));
  expect(card('notes').style.width).toBe('770px');
  wide.unmount();

  width = 340;
  const narrow = render(<CockpitCanvas {...props} />);
  expect(card('notes').style.width).toBe('900px');
  expect(camera()).toContain('scale(1)');
  narrow.unmount();

  width = 1060;
  render(<CockpitCanvas {...props} />);
  expect(card('notes').style.width).toBe('770px');
  expect(card('meeting-list').style.width).toBe('420px');
  expect(camera()).toContain('scale(1)');
});

it('starts with supplied geometry and keeps a keyboard-focused card control on screen', () => {
  const initialLayout = (): CanvasCard[] => props.defaultLayout().map(item => ({ ...item, width: item.width + 20 }));
  render(<CockpitCanvas {...props} className="example-canvas" initialLayout={initialLayout}
    cards={cards.map(item => item.id === 'queue' ? { ...item, render: () => <button>Open work</button> } : item)} />);
  expect(card('queue').style.width).toBe('455px');
  expect(region().closest('.example-canvas')).toBeTruthy();
  const open = button('Open work');
  vi.spyOn(open, 'matches').mockReturnValue(true);
  const bounds = vi.fn(() => new DOMRect(-30, -30, 100, 28));
  Object.defineProperty(open, 'getBoundingClientRect', { value: bounds });
  const original = camera();
  fireEvent.focusIn(open);
  expect(camera()).not.toBe(original);
  expect(card('queue').style.width).toBe('455px');

  bounds.mockReturnValue(new DOMRect(1100, 850, 100, 28));
  const fromLeft = camera();
  fireEvent.focusIn(open);
  expect(camera()).not.toBe(fromLeft);
  bounds.mockReturnValue(new DOMRect(100, 100, 100, 28));
  const inside = camera();
  fireEvent.focusIn(open);
  expect(camera()).toBe(inside);
});

it('switches at the configured pane width and restores each layout without saving the resize', () => {
  let measure = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { measure = callback; }
    observe() {}
    disconnect() {}
  });
  const saved = JSON.stringify({ camera: { x: 8, y: 8, scale: 1 }, cards: props.defaultLayout(), fit: true });
  localStorage.setItem('test:delivery:wide', saved);
  const resize = (nextWidth: number) => act(() => { width = nextWidth; measure(); });
  try {
    render(<CockpitCanvas {...props} stackBelow={940} defaultLayout={createCockpitLayout({
      summary: { id: 'notes', height: 150 },
      main: [{ id: 'queue', height: 380 }],
      side: [{ id: 'meeting-list', height: 520 }]
    })} />);

    resize(940);
    expect(card('meeting-list').style.transform).toBe('translate(449px, 164px)');
    resize(939);
    expect(card('meeting-list').style.width).toBe('915px');
    expect(card('meeting-list').style.transform).toBe('translate(0px, 164px)');
    expect(camera()).toBe('translate(8px, 8px) scale(1)');
    expect(localStorage.getItem('test:delivery:narrow')).toBeNull();
    resize(1000);
    expect(card('meeting-list').style.transform).toBe('translate(449px, 164px)');
    expect(localStorage.getItem('test:delivery:wide')).toBe(saved);
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});
