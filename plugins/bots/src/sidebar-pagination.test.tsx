// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { botRailSizing, useBotRailSizing } from './sidebar-pagination.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('fits whole rows and accounts for the space occupied by the pagination buttons', () => {
  const base = { total: 10, rowHeight: 31, rowGap: 2, listInset: 0, footerHeight: 26, footerVisible: true };
  expect(botRailSizing({ ...base, bodyHeight: 97 })).toEqual({ capacity: 3, intrinsicHeight: 328 });
  expect(botRailSizing({ ...base, bodyHeight: 195 }).capacity).toBe(5);
  expect(botRailSizing({ ...base, bodyHeight: 196 }).capacity).toBe(6);
  expect(botRailSizing({ ...base, bodyHeight: 8 }).capacity).toBe(1);
  expect(botRailSizing({ ...base, bodyHeight: 97, footerVisible: false }).capacity).toBe(2);
  expect(botRailSizing({ ...base, total: 3, bodyHeight: 72, listInset: 1 }).capacity).toBe(3);
  const zoomed = { ...base, total: 3, rowHeight: 31.125 };
  expect(botRailSizing({ ...zoomed, bodyHeight: 71 }).capacity).toBe(3);
  expect(botRailSizing({ ...zoomed, bodyHeight: 97, footerVisible: false }).capacity).toBe(3);
});

it('responds to the body resize, exposes the full roster height, and stops observing when it closes', () => {
  let measure = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(read: () => void) { measure = read; }
    observe() {}
    disconnect = disconnect;
  });
  function Fixture({ total = 10 }: { total?: number }) {
    const body = useRef<HTMLDivElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const footer = useRef<HTMLElement>(null);
    const sizing = useBotRailSizing(total, 5, body, list, footer, undefined, true);
    return <section className="sidebar-section-sortable" data-sidebar-collection-pane="limited" data-testid="pane">
      <div ref={body} data-testid="body"><div ref={list} style={{ rowGap: '2px' }}>
        <div className="project-thread-row-wrap" data-testid="row" />
      </div></div>
      <footer ref={footer} data-testid="footer" />
      <output>{sizing.capacity} / {sizing.intrinsicHeight}</output>
    </section>;
  }
  const view = render(<Fixture />);
  const body = screen.getByTestId('body');
  let height = 97;
  let footerHeight = 26;
  vi.spyOn(body, 'getBoundingClientRect').mockImplementation(() => DOMRect.fromRect({ height }));
  vi.spyOn(screen.getByTestId('footer'), 'getBoundingClientRect').mockImplementation(() => DOMRect.fromRect({ height: footerHeight }));
  vi.spyOn(screen.getByTestId('row'), 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ height: 31 }));
  act(measure);
  expect(screen.getByText('3 / 328')).toBeTruthy();
  height = 196;
  act(measure);
  expect(screen.getByText('6 / 328')).toBeTruthy();
  const pane = screen.getByTestId('pane');
  vi.spyOn(pane, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ height: 160 }));
  pane.style.maxHeight = '226px';
  height = 130;
  act(measure);
  expect(screen.getByText('6 / 328')).toBeTruthy();
  body.parentElement!.dataset.sidebarCollectionPane = 'fill';
  footerHeight = 0;
  height = 97;
  act(measure);
  expect(screen.getByText('2 / 328')).toBeTruthy();
  body.parentElement!.removeAttribute('data-sidebar-collection-pane');
  act(measure);
  expect(screen.getByText('5 / 328')).toBeTruthy();
  view.rerender(<Fixture total={0} />);
  expect(disconnect).toHaveBeenCalledOnce();
});
