// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { canvasWidthScale, changeCanvasCard, createCockpitLayout, fitCanvas, initialCamera, readCanvasPreference, readHiddenCanvasCards, toolbarZoom, writeCanvasPreference, writeHiddenCanvasCards, zoomCanvas } from './cockpit-canvas-model.js';

const limits = { minWidth: 235, minHeight: 310 };
const meeting = { id: 'meetings', x: 5, y: 60, width: 370, height: 350 };
afterEach(() => localStorage.clear());

it('arranges the same role cards in columns on desktop and stacks agenda first in a narrow pane', () => {
  const layout = createCockpitLayout({
    summary: { id: 'summary', height: 180, narrowHeight: 220 },
    main: [{ id: 'queue', height: 350 }, { id: 'activity', height: 200 }],
    side: [{ id: 'agenda', height: 525, narrowHeight: 368 }],
  });
  expect(layout(1200, 'wide')).toEqual([
    { id: 'summary', x: 0, y: 0, width: 1176, height: 180 },
    { id: 'queue', x: 0, y: 194, width: 674, height: 350 },
    { id: 'activity', x: 0, y: 558, width: 674, height: 200 },
    { id: 'agenda', x: 688, y: 194, width: 488, height: 525 },
  ]);
  expect(layout(400, 'narrow')).toEqual([
    { id: 'summary', x: 0, y: 0, width: 376, height: 220 },
    { id: 'agenda', x: 0, y: 234, width: 376, height: 368 },
    { id: 'queue', x: 0, y: 616, width: 376, height: 350 },
    { id: 'activity', x: 0, y: 980, width: 376, height: 200 },
  ]);
  expect(layout(240, 'narrow')[0]?.width).toBe(260);
  expect(layout(1800, 'wide')[0]?.width).toBe(1260);
});

it('keeps the opposite edge fixed when resizing height and constrains minimum sizes', () => {
  expect(changeCanvasCard(meeting, 'resize-top', 80, -30, limits)).toEqual({ ...meeting, y: 30, height: 380 });
  expect(changeCanvasCard(meeting, 'resize-top', -80, 100, limits)).toEqual({ ...meeting, y: 100, height: 310 });
  expect(changeCanvasCard(meeting, 'resize-bottom', 80, 30, limits)).toEqual({ ...meeting, height: 380 });
  expect(changeCanvasCard(meeting, 'resize-bottom', -80, -100, limits)).toEqual({ ...meeting, height: 310 });
  expect(changeCanvasCard(meeting, 'resize-left', 300, -900, limits)).toEqual({ ...meeting, x: 140, width: 235, height: 310 });
  const nearEdge = { ...meeting, y: -199_990 };
  expect(changeCanvasCard(nearEdge, 'resize-top', 0, -30, limits)).toEqual({ ...nearEdge, y: -200_000, height: 360 });
});

it('fits the card group at the top-left and bounds zoom around the pointer', () => {
  const viewport = { width: 1200, height: 504 };
  expect(fitCanvas([], viewport)).toBe(initialCamera);
  const first = { ...meeting, id: 'summary', x: -90, y: 60, height: 150 };
  const second = { ...meeting, x: -10, y: 230, height: 430 };
  const { x, y, scale } = fitCanvas([first, second], viewport);
  expect(x + first.x * scale).toBeCloseTo(8);
  expect(y + first.y * scale).toBeCloseTo(8);
  expect(y + (second.y + second.height) * scale).toBeCloseTo(488);
  expect(zoomCanvas(initialCamera, 9, { x: 10, y: 12 })).toEqual({ x: 6, y: 4, scale: 2 });
});

it('keeps the leading edges stable at 61% and brings a clipped group back into view', () => {
  const viewport = { width: 1200, height: 800 };
  const cards = [{ ...meeting, x: -100, y: 50, width: 1500, height: 1000 }];
  const view = { x: 93, y: 0.5, scale: .61 };
  const larger = toolbarZoom(view, .732, cards, viewport);
  expect(larger.x - 100 * larger.scale).toBeCloseTo(32);
  expect(larger.y + 50 * larger.scale).toBeCloseTo(31);
  const clipped = toolbarZoom({ x: -400, y: -200, scale: 1 }, .61, cards, viewport);
  expect(clipped.x - 100 * clipped.scale).toBeCloseTo(8);
  expect(clipped.y + 50 * clipped.scale).toBeCloseTo(8);
  expect(toolbarZoom(initialCamera, 3, [], viewport)).toEqual({ x: 8, y: 8, scale: 2 });
});

it('fits tall narrow stacks below the manual zoom floor without inverting a collapsed viewport', () => {
  const cards = [meeting, { ...meeting, id: 'last', y: 3500 }];
  const view = fitCanvas(cards, { width: 380, height: 450 });
  expect(view.scale).toBeLessThan(.2);
  expect(view.y + 3850 * view.scale).toBeCloseTo(434);
  expect(fitCanvas(cards, { width: 8, height: 8 }).scale).toBeGreaterThan(0);
});

it('preserves valid rectangles and bounds dimensions in older preferences', () => {
  const key = 'test:canvas:wide';
  const definitions = new Map([[meeting.id, limits]]);
  localStorage.setItem(key, '{');
  expect(readCanvasPreference(key, definitions)).toBeUndefined();
  writeCanvasPreference(key, {
    camera: { x: -3, y: 9, scale: 5 }, fit: true,
    cards: [{ ...meeting, width: 50 }, meeting, { ...meeting, id: 'unknown' }],
  });
  expect(readCanvasPreference(key, definitions)).toEqual({
    camera: { x: -3, y: 9, scale: 2 }, fit: true, cards: [{ ...meeting, width: limits.minWidth }],
  });
});

it('recovers invalid visibility preferences and stores stable card IDs', () => {
  const key = 'test:canvas';
  localStorage.setItem(key + ':hidden-cards', '{');
  expect(readHiddenCanvasCards(key)).toEqual(new Set());
  localStorage.setItem(key + ':hidden-cards', JSON.stringify(['work', 'work', 9, null]));
  expect(readHiddenCanvasCards(key)).toEqual(new Set(['work']));
  writeHiddenCanvasCards(key, new Set(['meetings']));
  expect(readHiddenCanvasCards(key)).toEqual(new Set(['meetings']));
  expect(readHiddenCanvasCards(key + ':other-view')).toEqual(new Set());
});

it('starts a canvas without a summary at the top and applies optional visibility defaults', () => {
  const layout = createCockpitLayout({ main: [{ id: 'work', height: 300 }], side: [{ id: 'meetings', height: 450 }] });
  expect(layout(1060, 'wide').map(({ id, y }) => [id, y])).toEqual([['work', 0], ['meetings', 0]]);
  expect(layout(360, 'narrow').map(({ id, y }) => [id, y])).toEqual([['meetings', 0], ['work', 464]]);
  expect(readHiddenCanvasCards('test:defaults', ['meetings'])).toEqual(new Set(['meetings']));
  writeHiddenCanvasCards('test:defaults', new Set());
  expect(readHiddenCanvasCards('test:defaults', ['meetings'])).toEqual(new Set());
});

it('stretches the arrangement to fill a wider pane and never shrinks it', () => {
  const row = [{ id: 'a', x: 0, y: 0, width: 400, height: 100 }, { id: 'b', x: 414, y: 0, width: 400, height: 100 }];
  expect(canvasWidthScale(row, 1644)).toBeCloseTo(2);
  expect(canvasWidthScale(row, 600)).toBe(1);
  expect(canvasWidthScale([{ ...row[0], x: -200 }, row[1]], 1030)).toBe(1);
  expect(canvasWidthScale([], 2000)).toBe(1);
  expect(canvasWidthScale([{ ...row[0], width: 0 }], 2000)).toBe(1);
});
