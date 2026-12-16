/** @vitest-environment happy-dom */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { ThreadSecondaryPanel } from './ThreadSecondaryPanel.js';
import {
  emptySecondaryPanelState,
  openSecondaryPanel,
  setSecondaryPanelWidth,
  toggleSecondaryPanelMaximized
} from './threadSecondaryPanelState.js';

vi.mock('../../../hooks/useCompactLayout.js', () => ({ useCompactLayout: () => false }));
vi.mock('../../../lib/product-client.js', () => ({ product: {} }));

afterEach(cleanup);

const noop = () => undefined;

let width = 1200;
const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width });
afterAll(() => { if (original) Object.defineProperty(HTMLElement.prototype, 'clientWidth', original); });

function mount(state: ReturnType<typeof openSecondaryPanel>, onResize: (w: number, c: number) => void) {
  const view = render(
    <div data-testid="host">
      <ThreadSecondaryPanel state={state} onSelectInfo={noop} onSelectDiff={noop} onNewTab={noop}
        onCloseTab={noop} onActivateTab={noop} onToggleMaximized={noop} onHide={noop} onResize={onResize}>
        <div />
      </ThreadSecondaryPanel>
    </div>
  );
  width = 1200;
  void view;
  return { setContainer: (w: number) => { width = w; act(() => { window.dispatchEvent(new Event('resize')); }); } };
}

describe('secondary panel window resize (#886)', () => {
  it('rescales the stored width to keep its share of the container', () => {
    const onResize = vi.fn();
    const state = setSecondaryPanelWidth(openSecondaryPanel(emptySecondaryPanelState()), 600, 1200);
    const { setContainer } = mount(state, onResize);
    setContainer(1800);
    expect(onResize).toHaveBeenCalledWith(900, 1800);
  });

  it('does nothing while maximized', () => {
    const onResize = vi.fn();
    const state = toggleSecondaryPanelMaximized(openSecondaryPanel(emptySecondaryPanelState()));
    const { setContainer } = mount(state, onResize);
    setContainer(1800);
    expect(onResize).not.toHaveBeenCalled();
  });
});
