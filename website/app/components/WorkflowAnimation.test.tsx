// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowAnimation } from './WorkflowAnimation';

let visible: (ratio: number) => void;
let motionPreference: (matches: boolean) => void;
const disconnect = vi.fn();
const removeListener = vi.fn();
const play = vi.fn<() => Promise<void>>();
const pause = vi.fn();

beforeEach(() => {
  play.mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause);
  const preference = {
    matches: false,
    addEventListener: (_event: string, listener: () => void) => {
      motionPreference = (matches) => {
        preference.matches = matches;
        act(listener);
      };
    },
    removeEventListener: removeListener
  };
  vi.stubGlobal('matchMedia', () => preference);
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: unknown[]) => void) {
      visible = (ratio) => act(() => callback([{
        isIntersecting: ratio > 0,
        intersectionRatio: ratio
      }]));
    }
    observe() {}
    disconnect = disconnect;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function expectCapture(name: RegExp, file: string) {
  const image = screen.getByRole('img', { name });
  expect(image.getAttribute('src')).toContain(`workflow-atlas-${file}.webp`);
  expect(screen.getAllByRole('img')).toHaveLength(1);
}

function setTime(media: HTMLVideoElement, time: number) {
  media.currentTime = time;
  fireEvent.timeUpdate(media);
}

describe('Homepage workflow animation', () => {
  it('plays in view, follows the footage chapters, and returns to the composer on replay', () => {
    const { container } = render(<WorkflowAnimation />);
    const media = container.querySelector('video')!;
    visible(0.2);
    expect(play).not.toHaveBeenCalled();
    expectCapture(/request to build Atlas Weekends/, 'ask');

    visible(0.7);
    expect(play).toHaveBeenCalledOnce();
    expect(media.currentTime).toBe(3.5);
    fireEvent.playing(media);
    expect(media.dataset.visible).toBe('true');
    setTime(media, 12.1);
    expectCapture(/destination cards/, 'try');

    visible(0);
    expect(pause).toHaveBeenCalledOnce();
    visible(1);
    expect(play).toHaveBeenCalledTimes(2);
    expect(media.currentTime).toBe(12.1);

    setTime(media, 19.5);
    expectCapture(/itinerary added/, 'refine');
    fireEvent.ended(media);
    fireEvent.click(screen.getByRole('button', { name: 'Replay' }));
    expectCapture(/request to build Atlas Weekends/, 'ask');
    expect(media.currentTime).toBe(3.5);
    setTime(media, 3.8);
    expectCapture(/request to build Atlas Weekends/, 'ask');
  });

  it('uses one control to pause on the current frame and resume from it', () => {
    const { container } = render(<WorkflowAnimation />);
    const media = container.querySelector('video')!;
    visible(1);
    fireEvent.playing(media);
    setTime(media, 6);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(pause).toHaveBeenCalledOnce();
    expect(media.dataset.visible).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(play).toHaveBeenCalledTimes(2);
    expect(media.currentTime).toBe(6);
  });

  it('respects motion preference changes and releases its observers and playback', () => {
    const { unmount, container } = render(<WorkflowAnimation />);
    const media = container.querySelector('video')!;
    motionPreference(true);
    visible(1);
    expect(play).not.toHaveBeenCalled();
    expectCapture(/request to build Atlas Weekends/, 'ask');
    motionPreference(false);
    expect(play).toHaveBeenCalledOnce();
    fireEvent.playing(media);
    motionPreference(true);
    expect(pause).toHaveBeenCalledOnce();
    expect(media.dataset.visible).toBe('false');
    motionPreference(false);
    unmount();
    expect(removeListener).toHaveBeenCalledWith('change', expect.any(Function));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(pause).toHaveBeenCalledTimes(2);
  });

  it('plays in browsers without IntersectionObserver', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    render(<WorkflowAnimation />);
    expect(play).toHaveBeenCalledOnce();
  });

  it('offers a manual retry when the browser blocks autoplay', async () => {
    play.mockRejectedValueOnce(new Error('Playback blocked'));
    render(<WorkflowAnimation />);
    visible(1);
    const button = await screen.findByRole('button', { name: 'Play' });
    fireEvent.click(button);
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('shows the current still and removes the control after a media failure', () => {
    const { container } = render(<WorkflowAnimation />);
    visible(1);
    const media = container.querySelector('video')!;
    fireEvent.playing(media);
    setTime(media, 19.5);
    fireEvent.error(media);
    expectCapture(/itinerary added/, 'refine');
    expect(media.dataset.visible).toBe('false');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
