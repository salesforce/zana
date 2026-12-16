/** @vitest-environment happy-dom */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { ThreadSecondaryPanel } from './ThreadSecondaryPanel.js';
import {
  emptySecondaryPanelState,
  openSecondaryPanel,
  setSecondaryPanelWidth,
  toggleSecondaryPanelMaximized,
  type ThreadSecondaryPanelState
} from './threadSecondaryPanelState.js';

vi.mock('../../../hooks/useCompactLayout.js', () => ({ useCompactLayout: () => false }));
vi.mock('../../../lib/product-client.js', () => ({ product: {} }));

let width = 1200;
let observers: Array<() => void> = [];
const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width });

class FakeResizeObserver {
  constructor(private readonly callback: () => void) {}
  observe() { observers.push(this.callback); }
  disconnect() { observers = observers.filter((cb) => cb !== this.callback); }
  unobserve() {}
}

beforeEach(() => {
  width = 1200;
  observers = [];
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
afterAll(() => { if (original) Object.defineProperty(HTMLElement.prototype, 'clientWidth', original); });

const noop = () => undefined;

function panel(state: ThreadSecondaryPanelState, onResize: (w: number, c: number) => void) {
  return (
    <ThreadSecondaryPanel state={state} onSelectInfo={noop} onSelectDiff={noop} onNewTab={noop}
      onCloseTab={noop} onActivateTab={noop} onToggleMaximized={noop} onHide={noop} onResize={onResize}>
      <div />
    </ThreadSecondaryPanel>
  );
}

const containerResizes = (to: number) => {
  width = to;
  act(() => { observers.forEach((cb) => cb()); });
};

const open = (widthPx: number) =>
  setSecondaryPanelWidth(openSecondaryPanel(emptySecondaryPanelState()), widthPx, 1200);

describe('secondary panel container resize (#886)', () => {
  it('rescales the stored width to keep its share of the container', () => {
    const onResize = vi.fn();
    render(panel(open(600), onResize));
    containerResizes(1800);
    expect(onResize).toHaveBeenCalledWith(900, 1800);
  });

  it('tracks container changes that are not window resizes (sidebar toggle)', () => {
    const onResize = vi.fn();
    render(panel(open(600), onResize));
    containerResizes(1500);
    expect(onResize).toHaveBeenLastCalledWith(750, 1500);
    containerResizes(1600);
    expect(onResize).toHaveBeenLastCalledWith(800, 1600);
  });

  it('restores the original share after the minimum width clamped the panel', () => {
    const onResize = vi.fn();
    render(panel(open(300), onResize));
    containerResizes(600);
    expect(onResize).toHaveBeenLastCalledWith(288, 600);
    containerResizes(1200);
    expect(onResize).toHaveBeenLastCalledWith(300, 1200);
  });

  it('does nothing while maximized', () => {
    const onResize = vi.fn();
    render(panel(toggleSecondaryPanelMaximized(open(600)), onResize));
    expect(observers).toHaveLength(0);
    containerResizes(1800);
    expect(onResize).not.toHaveBeenCalled();
  });

  it('ignores a zero-width container and stops observing on unmount', () => {
    const onResize = vi.fn();
    const view = render(panel(open(600), onResize));
    containerResizes(0);
    expect(onResize).not.toHaveBeenCalled();
    view.unmount();
    expect(observers).toHaveLength(0);
  });
});
