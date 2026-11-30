// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SquadFlowDemo } from './SquadFlowDemo';

let now: number;
let nextFrame: FrameRequestCallback | undefined;
let visibility: (ratio: number) => void;
let motion: (matches: boolean) => void;
const disconnect = vi.fn();
const removeListener = vi.fn();

beforeEach(() => {
  now = 0;
  nextFrame = undefined;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { nextFrame = callback; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { nextFrame = undefined; });
  vi.stubGlobal('IntersectionObserver', class {
    constructor(update: (entries: unknown[]) => void) {
      visibility = ratio => act(() => update([{ isIntersecting: ratio > 0, intersectionRatio: ratio }]));
    }
    observe() {}
    disconnect = disconnect;
  });
  const preference = {
    matches: false,
    addEventListener: (_event: string, update: () => void) => {
      motion = matches => {
        preference.matches = matches;
        act(update);
      };
    },
    removeEventListener: removeListener
  };
  vi.stubGlobal('matchMedia', () => preference);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function advance(milliseconds: number) {
  act(() => {
    const stop = now + milliseconds;
    while (now < stop) {
      now = Math.min(now + 50, stop);
      nextFrame?.(now);
    }
  });
}

function playback(action: string) {
  return screen.getByRole('button', { name: action, exact: true });
}

describe('homepage Squad Flow', () => {
  it('waits until visible, pauses in place, and brings both workers’ drafts into review', () => {
    const { container, unmount } = render(<SquadFlowDemo />);
    visibility(.2);
    expect(nextFrame).toBeUndefined();
    visibility(.8);
    advance(6000);
    expect(screen.getByText('2 agents working')).toBeTruthy();
    expect(container.querySelectorAll('[data-status="active"]')).toHaveLength(2);
    expect(container.querySelectorAll('animateMotion')).toHaveLength(4);

    fireEvent.click(playback('Pause'));
    advance(10000);
    expect(screen.getByText('2 agents working')).toBeTruthy();
    fireEvent.click(playback('Resume'));
    advance(8500);
    expect(screen.getByText('In review')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Reviewer.*Checking on mobile/i })).toBeTruthy();
    expect(container.querySelectorAll('[data-active="true"]')).toHaveLength(2);
    advance(15000);
    expect(screen.getByText('Preview ready')).toBeTruthy();
    expect(playback('Replay')).toBeTruthy();

    fireEvent.click(playback('Replay'));
    expect(within(screen.getByRole('button', { name: /Orchestrator/ })).getByText('Planning')).toBeTruthy();
    unmount();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(removeListener).toHaveBeenCalledWith('change', expect.any(Function));
  });

  it('shows role details on demand and dismisses them using the same card or Escape', () => {
    render(<SquadFlowDemo />);
    const researcher = screen.getByRole('button', { name: /Travel researcher/ });
    expect(researcher.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(researcher);
    expect(screen.getByText(/Curates a two-day Lisbon guide/)).toBeTruthy();
    expect(researcher.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(researcher, { key: 'Enter' });
    expect(researcher.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(researcher, { key: 'Escape' });
    expect(researcher.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(researcher);
    fireEvent.click(researcher);
    expect(researcher.getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps arrows static with reduced motion and accepts explicit playback', () => {
    const { container } = render(<SquadFlowDemo />);
    motion(true);
    visibility(1);
    advance(8000);
    expect(nextFrame).toBeUndefined();
    expect(container.querySelectorAll('animateMotion')).toHaveLength(0);
    fireEvent.click(playback('Play'));
    advance(8000);
    expect(screen.getByText('2 agents working')).toBeTruthy();
    expect(container.querySelectorAll('animateMotion')).toHaveLength(0);
    motion(false);
    expect(container.querySelectorAll('animateMotion')).toHaveLength(4);
  });

  it('plays in browsers without IntersectionObserver', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    render(<SquadFlowDemo />);
    advance(8000);
    expect(screen.getByText('2 agents working')).toBeTruthy();
  });
});
