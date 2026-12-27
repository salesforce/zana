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
const openControls = () => fireEvent.click(button('Canvas controls'));
const region = () => screen.getByRole('region', { name: 'Delivery canvas' });
const card = (id: string) => region().querySelector<HTMLDivElement>(`[data-block="${id}"]`)!;
const camera = () => region().querySelector<HTMLDivElement>('.zcc-canvas-plane')!.style.transform;

beforeEach(() => {
  width = 1060;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, 830));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

it('keeps Select and Hand available and preserves the tool when closing the gear', () => {
  const shortcut = vi.fn();
  const { container } = render(<CockpitCanvas {...props} toolbarActions={
    <button type="button" onClick={shortcut}>Open work tracker</button>
  } />);
  const cockpit = container.firstElementChild!;
  const hasGrid = () => getComputedStyle(cockpit).backgroundImage.includes('radial-gradient(');
  const gear = button('Canvas controls');

  expect(gear.getAttribute('aria-expanded')).toBe('false');
  expect(button('Select tool').getAttribute('aria-pressed')).toBe('true');
  expect(button('Hand tool').getAttribute('aria-pressed')).toBe('false');
  expect(screen.queryByRole('button', { name: 'Fit visible cards' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Cards' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Open work tracker' })).toBeNull();
  expect(hasGrid()).toBe(false);
  fireEvent.click(button('Hand tool'));
  expect(hasGrid()).toBe(true);
  openControls();
  expect(gear.getAttribute('aria-expanded')).toBe('true');
  expect(button('Fit visible cards')).toBeTruthy();
  fireEvent.click(button('Open work tracker'));
  expect(shortcut).toHaveBeenCalledOnce();
  fireEvent.click(button('Zoom in'));
  const zoomed = camera();
  fireEvent.keyDown(button('Zoom in'), { key: 'Escape' });
  expect(gear.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(gear);
  expect(screen.queryByRole('button', { name: 'Reset layout' })).toBeNull();
  expect(button('Hand tool').getAttribute('aria-pressed')).toBe('true');
  expect(hasGrid()).toBe(true);
  expect(camera()).toBe(zoomed);
  fireEvent.click(button('Select tool'));
  expect(hasGrid()).toBe(false);

  openControls();
  expect(button('Select tool').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(button('Cards'));
  fireEvent.click(gear);
  expect(screen.queryByRole('region', { name: 'Cards' })).toBeNull();
  openControls();
  expect(button('Cards').getAttribute('aria-expanded')).toBe('false');
});

it('shows only zoom and Fit on a gesture, even below 100%, until Fit returns focus to the gear', () => {
  render(<CockpitCanvas {...props} toolbarActions={<button>Open tracker</button>} />);
  const gear = button('Canvas controls');
  const compact = () => screen.queryByRole('group', { name: 'Zoom controls' });
  const wheel = (deltaY: number) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY });
    Object.defineProperties(event, { ctrlKey: { value: true }, clientX: { value: 410 }, clientY: { value: 220 } });
    fireEvent(region(), event);
  };
  fireEvent.wheel(region(), { deltaX: -20 });
  expect(compact()).toBeNull();
  wheel(47);
  expect(gear.getAttribute('aria-expanded')).toBe('false');
  expect(within(compact()!).getAllByRole('button').map(item => item.getAttribute('aria-label')))
    .toEqual(['Zoom out', 'Zoom 91%, reset to 100%', 'Zoom in', 'Fit visible cards']);
  fireEvent.click(button('Zoom 91%, reset to 100%'));
  expect(button('Zoom 100%, reset to 100%')).toBeTruthy();
  fireEvent.click(button('Zoom in'));
  expect(button('Zoom 120%, reset to 100%')).toBeTruthy();
  const fit = button('Fit visible cards');
  fit.focus();
  fireEvent.click(fit);
  expect(compact()).toBeNull();
  expect(document.activeElement).toBe(gear);
  expect(camera()).toContain('scale(1.15)');
  expect(screen.queryByRole('button', { name: 'Fit visible cards' })).toBeNull();
  wheel(-40);
  expect(compact()).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Open tracker' })).toBeNull();
});

it('keeps Fit visible in settings, then hides it on close until the next manual zoom', () => {
  localStorage.setItem('test:delivery:wide', JSON.stringify({ camera: { scale: .91, x: 8, y: 8 } }));
  render(<CockpitCanvas {...props} />);
  const gear = button('Canvas controls');
  expect(button('Zoom 91%, reset to 100%')).toBeTruthy();
  fireEvent.click(gear);
  fireEvent.click(button('Fit visible cards'));
  expect(button('Fit visible cards').getAttribute('aria-pressed')).toBe('true');
  expect(button('Cards')).toBeTruthy();
  fireEvent.click(gear);
  expect(screen.queryByRole('button', { name: 'Zoom in' })).toBeNull();
  fireEvent.click(gear);
  fireEvent.click(button('Zoom in'));
  fireEvent.click(gear);
  expect(button('Fit visible cards').getAttribute('aria-pressed')).toBe('false');
  expect(screen.queryByRole('button', { name: 'Cards' })).toBeNull();
  fireEvent.click(gear);
  fireEvent.click(button('Reset layout'));
  fireEvent.click(gear);
  expect(screen.queryByRole('button', { name: 'Fit visible cards' })).toBeNull();
});

it('zooms from the saved card edges and resets zoom without changing the layout', () => {
  const key = 'test:delivery:wide';
  const saved = props.defaultLayout().map(card => ({ ...card, x: card.x - 100, y: card.y + 50 }));
  localStorage.setItem(key, JSON.stringify({ camera: { x: 69, y: -22.5, scale: .61 }, cards: saved }));
  render(<CockpitCanvas {...props} header={<h2>Delivery shortcuts</h2>} />);
  openControls();
  fireEvent.click(button('Zoom in'));
  expect(camera()).toContain('scale(0.732)');
  fireEvent.click(button('Zoom out'));
  expect(camera()).toBe('translate(69px, -22.5px) scale(0.61)');
  fireEvent.click(button('Zoom 61%, reset to 100%'));
  expect(camera()).toBe('translate(108px, -42px) scale(1)');
  expect(JSON.parse(localStorage.getItem(key)!).cards).toEqual(saved);
  expect(button('Undo').hasAttribute('disabled')).toBe(true);
});

it('recovers an off-screen 83% view and measures the header in unscaled pixels for Fit', () => {
  const saved = { camera: { scale: .83, x: -240, y: -190 }, cards: props.defaultLayout() };
  localStorage.setItem('test:delivery:wide', JSON.stringify(saved));
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(108);
  render(<CockpitCanvas {...props} header={<h2>Delivery shortcuts</h2>} />);
  expect(camera()).toBe('translate(8px, 8px) scale(0.83)');
  expect(card('notes').style.transform).toBe('translate(0px, 122px)');
  expect(region().querySelector<HTMLElement>('.zcc-canvas-header')!.style.width).toBe('900px');
  openControls();
  fireEvent.click(button('Fit visible cards'));
  expect(camera()).toBe('translate(8px, 8px) scale(1)');
  fireEvent.click(button('Fit visible cards'));
  expect(camera()).toBe('translate(8px, 8px) scale(0.83)');
  expect(JSON.parse(localStorage.getItem('test:delivery:wide')!).cards).toEqual(saved.cards);
});

it('moves a zoomed layout both ways via horizontal wheel, Shift + wheel, keys and drag', () => {
  localStorage.setItem('test:delivery:wide', JSON.stringify({ camera: { scale: 2, x: 8, y: 8 } }));
  render(<CockpitCanvas {...props} header={<header><h2>Delivery</h2><button>Refresh</button></header>} />);
  const heading = screen.getAllByText('Delivery')[0];
  fireEvent.wheel(card('queue'), { deltaX: 150, deltaY: 1 });
  expect(camera()).toBe('translate(-142px, 8px) scale(2)');
  const shift = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -50 });
  Object.defineProperty(shift, 'shiftKey', { value: true });
  fireEvent(heading, shift);
  expect(camera()).toBe('translate(-92px, 8px) scale(2)');
  fireEvent.keyDown(region(), { key: 'ArrowRight' });
  expect(camera()).toBe('translate(-140px, 8px) scale(2)');
  fireEvent.keyDown(button('Refresh'), { key: 'ArrowLeft' });
  expect(camera()).toBe('translate(-140px, 8px) scale(2)');
  function drag(target: HTMLElement, dx: number) {
    fireEvent.pointerDown(target, { clientX: 300, clientY: 150, button: 0, pointerId: 4 });
    fireEvent.pointerMove(region(), { clientX: 300 + dx, clientY: 150, pointerId: 4 });
    fireEvent.pointerUp(region(), { pointerId: 4 });
  }
  drag(button('Refresh'), 50);
  expect(camera()).toBe('translate(-140px, 8px) scale(2)');
  drag(heading, 100);
  expect(camera()).toBe('translate(-40px, 8px) scale(2)');
  drag(region(), -60);
  expect(camera()).toBe('translate(-100px, 8px) scale(2)');
  fireEvent.click(button('Hand tool'));
  drag(card('queue'), 80);
  expect(camera()).toBe('translate(-20px, 8px) scale(2)');
  fireEvent.wheel(region(), { deltaX: -5000 });
  expect(camera()).toBe('translate(8px, 8px) scale(2)');
  fireEvent.wheel(region(), { deltaY: 200 });
  expect(camera()).toBe('translate(8px, -192px) scale(2)');
});

it('leaves horizontal wheel events to scrollable content and shows the header with all cards hidden', () => {
  render(<CockpitCanvas {...props} header={<h2>Delivery shortcuts</h2>} />);
  const inner = screen.getByText('Meetings');
  inner.style.overflowX = 'auto';
  Object.defineProperties(inner, { clientWidth: { value: 100 }, scrollWidth: { value: 400 } });
  expect(fireEvent.wheel(inner, { deltaX: -30 })).toBe(true);
  expect(camera()).toBe('translate(8px, 8px) scale(1)');
  openControls();
  fireEvent.click(button('Cards'));
  for (const option of screen.getAllByRole('checkbox')) fireEvent.click(option);
  expect(screen.getByText('Delivery shortcuts').closest('.zcc-canvas-empty-header')).toBeTruthy();
  expect(button('Choose cards')).toBeTruthy();
});

it('applies a burst of modified wheel events cumulatively from Fit and keeps the pointer anchored', () => {
  render(<CockpitCanvas {...props} />);
  openControls();
  fireEvent.click(button('Fit visible cards'));
  const scroll = (deltaY: number, deltaMode: number) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY, deltaMode });
    // happy-dom's WheelEvent omits mouse coordinates.
    Object.defineProperties(event, { metaKey: { value: true }, clientX: { value: 100 }, clientY: { value: 60 } });
    fireEvent(region(), event);
    expect(event.defaultPrevented).toBe(true);
  };
  scroll(0, 0);
  expect(button('Fit visible cards').getAttribute('aria-pressed')).toBe('true');
  act(() => { scroll(2, 1); scroll(1, 2); });
  const { camera: saved } = JSON.parse(localStorage.getItem('test:delivery:wide')!);
  expect(saved.scale).toBe(1); // Wheel writes are debounced.
  const scale = 1.15 * Math.exp(-(32 + 830) * .002);
  const [x, y, actual] = camera().match(/-?[\d.]+/g)!.map(Number);
  expect(actual).toBeCloseTo(scale, 6);
  expect((100 - x) / actual).toBeCloseTo((100 - 8) / 1.15);
  expect((60 - y) / actual).toBeCloseTo((60 - 8) / 1.15);
  scroll(-10000, 0);
  const atLimit = camera();
  scroll(-1, 0);
  expect(camera()).toBe(atLimit);
});

it('moves and resizes by exact deltas, preserves neighbors and lets a card overlap', () => {
  render(<CockpitCanvas {...props} />);
  expect(screen.queryByRole('button', { name: 'Move Agenda' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Resize from left Agenda' })).toBeNull();
  openControls();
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
  openControls();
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

it.each(['metaKey', 'ctrlKey'])('preserves link activation with %s held', modifier => {
  const open = vi.fn((event: React.MouseEvent) => { event.preventDefault(); });
  render(<CockpitCanvas {...props} cards={[{
    ...cards[0],
    render: () => <a href="https://example.test" onClick={open}><span>Open pipeline</span></a>,
  }, ...cards.slice(1)]} />);
  const text = screen.getByText('Open pipeline');
  const before = camera();
  const pointer = { pointerId: 1, button: 0, [modifier]: true };
  expect(fireEvent.pointerDown(text, pointer)).toBe(true);
  fireEvent.pointerUp(text, pointer);
  fireEvent.click(text, pointer);
  expect(open).toHaveBeenCalledOnce();
  expect(camera()).toBe(before);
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
  openControls();
  fireEvent.click(button('Hand tool'));
  fireEvent.wheel(scroller, { deltaY: 45 });
  expect(camera()).toBe(before);
  fireEvent.click(button('Resize Agenda'));
  fireEvent(screen.getByRole('dialog', { name: 'Arrange Agenda' }), new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('dialog', { name: 'Arrange Agenda' })).toBeNull();
  fireEvent.click(button('Fit visible cards'));
  expect(button('Fit visible cards').getAttribute('aria-pressed')).toBe('true');
  const fitted = camera();
  fireEvent.wheel(scroller, { deltaY: 90 });
  expect(camera()).toBe(fitted);
  fireEvent.pointerDown(region(), { clientX: 50, clientY: 41, pointerId: 1, button: 0, metaKey: true });
  fireEvent.pointerMove(region(), { clientX: 73, clientY: 69, pointerId: 1 });
  fireEvent.pointerUp(region(), { pointerId: 1 });
  expect(camera()).not.toBe(fitted);
  expect(button('Fit visible cards').getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(button('Select tool'));
  expect(screen.queryByRole('button', { name: 'Move Agenda' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Resize Agenda' })).toBeNull();
});

it('pans near the edge during a drag and restores the last saved view when the pointer is canceled', () => {
  let tick: FrameRequestCallback | undefined;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { tick = callback; return 1; });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => { tick = undefined; });
  render(<CockpitCanvas {...props} />);
  openControls();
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
  openControls();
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

it('saves visibility per View across layouts and restores the moved card in place', () => {
  const wideLayout = { camera: { x: -3, y: 9, scale: .8 }, cards: props.defaultLayout() };
  wideLayout.cards[2] = { id: 'meeting-list', x: 562, y: 196, width: 399, height: 512 };
  const key = 'test:delivery:wide';
  localStorage.setItem(key, JSON.stringify(wideLayout));
  const wide = render(<CockpitCanvas {...props} />);
  const before = card('queue').style.transform;
  openControls();
  fireEvent.click(button('Cards'));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Agenda' }));
  expect(screen.getByText('2 of 3 visible')).toBeTruthy();
  expect(card('meeting-list')).toBeNull();
  expect(card('queue').style.transform).toBe(before);
  expect(localStorage.getItem(key)).toBe(JSON.stringify(wideLayout));
  wide.unmount();

  width = 350;
  const narrow = render(<CockpitCanvas {...props} />);
  expect(card('meeting-list')).toBeNull();
  narrow.rerender(<CockpitCanvas {...props} storageKey="test:another-view" />);
  expect(card('meeting-list')).not.toBeNull();
  narrow.unmount();

  width = 1060;
  render(<CockpitCanvas {...props} />);
  expect(card('meeting-list')).toBeNull();
  openControls();
  fireEvent.click(button('Cards'));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Agenda' }));
  expect(card('meeting-list').style.transform).toBe('translate(562px, 196px)');
  expect(card('meeting-list').style.width).toBe('399px');
  expect(card('meeting-list').style.height).toBe('512px');
});

it('fits the visible bounds, restores the previous camera and recovers an empty canvas', () => {
  render(<CockpitCanvas {...props} />);
  openControls();
  const fit = button('Fit visible cards');
  const toggle = button('Cards');
  const manualCamera = camera();
  fireEvent.click(fit);
  const fittedCamera = camera();
  expect(fittedCamera).not.toBe(manualCamera);

  fireEvent.click(toggle);
  const menu = screen.getByRole('region', { name: 'Cards' });
  const [summary, queue, agenda] = within(menu).getAllByRole('checkbox');
  expect(document.activeElement).toBe(summary);
  fireEvent.click(agenda);
  fireEvent.click(summary);
  expect(camera()).not.toBe(fittedCamera);
  fireEvent.click(queue);
  expect(screen.getByText('All cards are hidden')).toBeTruthy();
  expect(fit.hasAttribute('disabled')).toBe(true);
  fireEvent.keyDown(queue, { key: 'Escape' });
  expect(document.activeElement).toBe(toggle);

  fireEvent.click(button('Canvas controls'));
  fireEvent.click(button('Choose cards'));
  expect(button('Canvas controls').getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(screen.getByRole('checkbox', { name: 'Summary' }), { key: 'Escape' });
  expect(document.activeElement).toBe(button('Choose cards'));
  fireEvent.click(button('Choose cards'));
  fireEvent.click(button('Show all cards'));
  expect(screen.queryByText('All cards are hidden')).toBeNull();
  expect(screen.getByText('3 of 3 visible')).toBeTruthy();
  fireEvent.pointerDown(region());
  expect(screen.queryByRole('region', { name: 'Cards' })).toBeNull();
  fireEvent.click(fit);
  expect(camera()).toBe(manualCamera);
});

it('only lists available cards and keeps their visibility separate from layout reset', () => {
  render(<CockpitCanvas {...props} cards={[...cards.slice(0, 2), { ...cards[2], hidden: true }]} />);
  openControls();
  fireEvent.click(button('Cards'));
  const menu = screen.getByRole('region', { name: 'Cards' });
  expect(within(menu).queryByRole('checkbox', { name: 'Agenda' })).toBeNull();
  fireEvent.click(within(menu).getByRole('checkbox', { name: 'Work queue' }));
  fireEvent.pointerDown(button('Canvas controls'));
  fireEvent.click(button('Reset layout'));
  expect(card('queue')).toBeNull();
  fireEvent.click(button('Cards'));
  fireEvent.click(button('Show all cards'));
  expect(card('queue')).not.toBeNull();
  expect(card('meeting-list')).toBeNull();
});

it('keeps the header on the zoom plane but outside card choices and respects saved visibility over defaults', () => {
  const focused = { ...props, header: <h2>Delivery shortcuts</h2>, defaultHiddenCardIds: ['queue'] };
  const first = render(<CockpitCanvas {...focused} />);
  expect(card('queue')).toBeNull();
  expect(screen.getByRole('heading', { name: 'Delivery shortcuts' }).closest('.zcc-canvas-plane')).toBeTruthy();
  openControls();
  fireEvent.click(button('Cards'));
  const choices = within(screen.getByRole('region', { name: 'Cards' }));
  expect(choices.queryByRole('checkbox', { name: 'Delivery shortcuts' })).toBeNull();
  expect(choices.getByText('2 of 3 visible')).toBeTruthy();
  fireEvent.click(choices.getByRole('button', { name: 'Show all cards' }));
  first.unmount();
  render(<CockpitCanvas {...focused} />);
  expect(card('queue')).not.toBeNull();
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

it('fills a wide pane when asked, keeping stored geometry and drag deltas 1:1', () => {
  const key = 'test:delivery:wide';
  width = 1816; // 900px arrangement + 8px inset each side, stretched exactly 2x
  render(<CockpitCanvas {...props} fillWidth />);
  expect(card('notes').style.width).toBe('1800px');
  expect(card('meeting-list').style.transform).toBe('translate(898px, 164px)');
  expect(card('meeting-list').style.height).toBe('520px');
  openControls();
  fireEvent.click(button('Hand tool'));
  const move = button('Move Agenda');
  fireEvent.pointerDown(move, { clientX: 900, clientY: 200, pointerId: 7, button: 0 });
  fireEvent.pointerMove(move, { clientX: 860, clientY: 210, pointerId: 7 });
  fireEvent.pointerUp(move, { pointerId: 7 });
  expect(card('meeting-list').style.transform).toBe('translate(858px, 174px)');
  const stored = JSON.parse(localStorage.getItem(key)!).cards.find((saved: CanvasCard) => saved.id === 'meeting-list');
  expect(stored).toMatchObject({ x: 429, y: 174, width: 420 });
  cleanup();

  width = 340;
  render(<CockpitCanvas {...props} fillWidth />);
  expect(card('notes').style.width).toBe('900px');
});

it('keeps card bodies and layouts stable through movement, pan, zoom and menu updates', () => {
  const renderNotes = vi.fn(() => <input aria-label="Draft notes" />);
  const renderQueue = vi.fn(() => <p>Queue</p>);
  const renderAgenda = vi.fn(() => <p>Agenda</p>);
  const definitions = [
    { ...cards[0], render: renderNotes }, { ...cards[1], render: renderQueue }, { ...cards[2], render: renderAgenda },
  ];
  const layout = vi.fn(props.defaultLayout);
  const view = render(<CockpitCanvas {...props} cards={definitions} defaultLayout={layout} />);
  // The measured width differs from the initial guess, but these sizes are fixed.
  expect([renderNotes, renderQueue, renderAgenda].map(fn => fn.mock.calls.length)).toEqual([1, 1, 1]);
  const notes = screen.getByRole('textbox', { name: 'Draft notes' }) as HTMLInputElement;
  fireEvent.input(notes, { target: { value: 'Keep this' } });
  layout.mockClear();
  openControls();
  fireEvent.click(button('Hand tool'));
  const move = button('Move Work queue');
  fireEvent.pointerDown(move, { clientX: 120, clientY: 180, pointerId: 1, button: 0 });
  fireEvent.pointerMove(move, { clientX: 180, clientY: 205, pointerId: 1 });
  fireEvent.pointerMove(move, { clientX: 240, clientY: 240, pointerId: 1 });
  fireEvent.pointerUp(move, { pointerId: 1 });
  expect(card('queue').style.transform).toBe('translate(120px, 224px)');
  fireEvent.pointerDown(region(), { clientX: 100, clientY: 100, pointerId: 2, button: 0, metaKey: true });
  fireEvent.pointerMove(region(), { clientX: 180, clientY: 150, pointerId: 2 });
  fireEvent.pointerUp(region(), { pointerId: 2 });
  fireEvent.click(button('Zoom in'));
  fireEvent.click(button('Fit visible cards'));
  view.rerender(<CockpitCanvas {...props} cards={definitions} defaultLayout={layout} header={<p>Total 12</p>} />);
  expect(layout).not.toHaveBeenCalled();
  expect([renderNotes, renderQueue, renderAgenda].map(fn => fn.mock.calls.length)).toEqual([1, 1, 1]);
  expect(screen.getByRole('textbox')).toBe(notes);
  expect(notes.value).toBe('Keep this');
});

it('refreshes the resized card and a replaced renderer, and never reuses the previous View’s state', () => {
  const renderNotes = vi.fn(() => <input aria-label="Draft notes" />);
  const renderQueue = vi.fn(({ width }: { width: number }) => <p>Queue {width}</p>);
  const definitions = [{ ...cards[0], render: renderNotes }, { ...cards[1], render: renderQueue }, cards[2]];
  const view = render(<CockpitCanvas {...props} cards={definitions} />);
  const notes = screen.getByRole('textbox') as HTMLInputElement;
  fireEvent.input(notes, { target: { value: 'Private draft' } });
  fireEvent.click(button('Hand tool'));
  const resize = button('Resize Work queue');
  fireEvent.pointerDown(resize, { clientX: 400, clientY: 300, pointerId: 5, button: 0 });
  fireEvent.pointerMove(resize, { clientX: 430, clientY: 300, pointerId: 5 });
  expect(screen.getByText('Queue 465')).toBeTruthy();
  fireEvent.pointerUp(resize, { pointerId: 5 });
  expect(renderQueue).toHaveBeenCalledTimes(2);
  expect(renderNotes).toHaveBeenCalledOnce();
  const updated = [definitions[0], { ...definitions[1], render: () => <p>Updated queue</p> }, cards[2]];
  view.rerender(<CockpitCanvas {...props} cards={updated} />);
  expect(screen.getByText('Updated queue')).toBeTruthy();
  expect(screen.getByRole('textbox')).toBe(notes);
  expect(notes.value).toBe('Private draft');
  expect(renderNotes).toHaveBeenCalledOnce();
  view.rerender(<CockpitCanvas {...props} cards={updated} storageKey="test:another-view" />);
  expect(screen.getByRole('textbox')).not.toBe(notes);
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('');
  expect(renderNotes).toHaveBeenCalledTimes(2);
});

it('stops polling layout while stationary inside the pane and resumes at an edge', () => {
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(fn => { frames.set(next, fn); return next++; });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id); });
  function advance() {
    const batch = [...frames.values()];
    frames.clear();
    act(() => batch.forEach(fn => fn(0)));
  }
  const view = render(<CockpitCanvas {...props} />);
  fireEvent.click(button('Hand tool'));
  const control = button('Move Work queue');
  fireEvent.pointerDown(control, { clientX: 200, clientY: 200, pointerId: 3, button: 0 });
  const move = (clientX: number) => fireEvent.pointerMove(control, { clientX, clientY: 205, pointerId: 3 });
  move(220);
  move(230);
  expect(frames.size).toBe(1);
  advance();
  expect(frames.size).toBe(0);
  const before = camera();
  move(1058);
  advance();
  expect(camera()).not.toBe(before);
  expect(frames.size).toBe(1);
  move(420);
  advance();
  expect(frames.size).toBe(0);
  move(1058);
  expect(frames.size).toBe(1);
  view.unmount();
  expect(frames.size).toBe(0);
});
