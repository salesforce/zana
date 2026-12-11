// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ThreadTimeline } from './ThreadTimeline.js';
import { dispatchOptimisticUserMessage, dispatchThreadMessageSent, THREAD_MESSAGE_SENT_EVENT } from './timeline/thread-optimistic-events.js';

vi.mock('./timeline/TimelineRows.js', () => ({ TimelineRows: ({ onMessageExpand }: { onMessageExpand: () => void }) => <div>Conversation<button onClick={onMessageExpand}>Show more</button></div> }));
vi.mock('./timeline/ThreadBanners.js', () => ({
  ThreadGoalBanner: () => null,
  ThreadHostDisconnectedBanner: () => null,
  ThreadTimelineLoadError: () => null,
  ThreadWorkflowChips: () => null,
  ThreadWorkingIndicator: () => null,
  ThreadTodoCard: () => null,
  ThreadPromptModeCard: () => null
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function fixture(threadId: string | undefined = 'thread-1') {
  const observers: Array<{ resize: () => void; observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = [];
  vi.stubGlobal('ResizeObserver', class {
    observe = vi.fn();
    disconnect = vi.fn();
    constructor(public resize: () => void) { observers.push(this); }
  });
  const result = render(<ThreadTimeline threadId={threadId} rows={[]} status="idle" thinking={null} />);
  const pane = screen.getByTestId('thread-timeline');
  const size = { height: 600, content: 1800 };
  Object.defineProperties(pane, {
    clientHeight: { get: () => size.height },
    scrollHeight: { get: () => size.content }
  });
  act(() => observers.at(-1)!.resize());
  return { ...result, pane, size, observers };
}

it('reports when the welcome is replaced by activity and clears it on unmount', () => {
  const onWelcomeChange = vi.fn();
  const timeline = (status: 'idle' | 'active') => (
    <ThreadTimeline rows={[]} status={status} thinking={null} onWelcomeChange={onWelcomeChange} />
  );
  const { rerender, unmount } = render(timeline('idle'));
  expect(onWelcomeChange).toHaveBeenLastCalledWith(true);
  rerender(timeline('active'));
  expect(onWelcomeChange).toHaveBeenLastCalledWith(false);
  rerender(timeline('idle'));
  expect(onWelcomeChange).toHaveBeenLastCalledWith(true);
  unmount();
  expect(onWelcomeChange).toHaveBeenLastCalledWith(false);
});

it('keeps the newest message visible when keyboard/options resize the timeline', () => {
  const { pane, size, observers, unmount } = fixture();
  const observer = observers.at(-1)!;
  expect(observer.observe).toHaveBeenCalledWith(pane);
  expect(observer.observe).toHaveBeenCalledWith(pane.firstElementChild);
  expect(pane.scrollTop).toBe(1200);
  size.height = 300;
  act(() => observer.resize());
  expect(pane.scrollTop).toBe(1500);
  fireEvent.scroll(pane);
  expect(screen.queryByRole('button', { name: 'Scroll to bottom' })).toBeNull();
  size.height = 700;
  act(() => observer.resize());
  expect(pane.scrollTop).toBe(1100);
  unmount();
  expect(observer.disconnect).toHaveBeenCalled();
});

it('keeps following when keyboard layout delivers a shifted scroll before its resize notification', () => {
  const { pane, size, observers } = fixture();
  const observer = observers.at(-1)!;
  size.height = 300;
  pane.scrollTop = 1150; // WebKit focus pan before ResizeObserver delivery.
  fireEvent.scroll(pane);
  expect(pane.scrollTop).toBe(1500);
  expect(screen.queryByRole('button', { name: 'Scroll to bottom' })).toBeNull();
  expect(observer.disconnect).not.toHaveBeenCalled();
  act(() => observer.resize());
  expect(pane.scrollTop).toBe(1500);
  size.height = 900;
  pane.scrollTop = 850;
  fireEvent.scroll(pane);
  expect(pane.scrollTop).toBe(900);
  expect(observer.disconnect).not.toHaveBeenCalled();
});

it('keeps following when rewrapped content shifts WebKit scroll before ResizeObserver', () => {
  const { pane, size, observers } = fixture();
  const observer = observers.at(-1)!;
  // Narrowing the viewport grows wrapped rows without changing the pane height.
  size.content = 2500;
  pane.scrollTop = 1620;
  fireEvent.scroll(pane);
  expect(pane.scrollTop).toBe(1900);
  expect(screen.queryByRole('button', { name: 'Scroll to bottom' })).toBeNull();
  expect(observer.disconnect).not.toHaveBeenCalled();
  act(() => observer.resize());
  // Widening can clamp the native position before its notification too.
  size.content = 1800;
  pane.scrollTop = 1000;
  fireEvent.scroll(pane);
  expect(pane.scrollTop).toBe(1200);
  expect(observer.disconnect).not.toHaveBeenCalled();
});

it('preserves intentional scrollback when a keyboard resize also emits a scroll event', () => {
  const { pane, size } = fixture();
  pane.scrollTop = 100;
  fireEvent.scroll(pane);
  size.height = 300;
  fireEvent.scroll(pane);
  expect(pane.scrollTop).toBe(100);
  size.content += 700;
  fireEvent.scroll(pane);
  expect(pane.scrollTop).toBe(100);
  expect(screen.getByRole('button', { name: 'Scroll to bottom' })).toBeTruthy();
});

it('releases automatic following while the user reads an expanded prompt', () => {
  const { pane, observers, rerender } = fixture();
  // Give the timeline a row so it renders its conversation instead of the empty state.
  rerender(<ThreadTimeline threadId="thread-1" rows={[{
    id: 'message', kind: 'conversation', role: 'user', text: 'Long prompt',
    threadId: 'thread-1', turnId: 'turn-1', sourceSeqStart: 1, sourceSeqEnd: 1,
    createdAt: 1, startedAt: 1, attachments: null, initiator: 'user',
    senderThreadId: null, systemMessageKind: 'unlabeled', systemMessageSubject: null,
    turnRequest: { isGrouped: false, kind: 'message', status: 'accepted' }, mentions: []
  }]} status="idle" thinking={null} />);
  const observer = observers.at(-1)!;
  const previousTop = pane.scrollTop;
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
  expect(observer.disconnect).toHaveBeenCalled();
  expect(pane.scrollTop).toBe(previousTop);
  expect(screen.getByRole('button', { name: 'Scroll to bottom' })).toBeTruthy();
});

it('preserves scrollback until a local send, then follows the new reply', () => {
  const { pane, size, observers } = fixture();
  const previousObserver = observers.at(-1)!;
  pane.scrollTop = 100;
  fireEvent.scroll(pane);
  expect(previousObserver.disconnect).toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Scroll to bottom' })).toBeTruthy();
  act(() => {
    dispatchThreadMessageSent('other-thread');
    dispatchOptimisticUserMessage('thread-1', null);
    window.dispatchEvent(new Event(THREAD_MESSAGE_SENT_EVENT));
  });
  expect(pane.scrollTop).toBe(100);
  act(() => dispatchThreadMessageSent('thread-1'));
  expect(pane.scrollTop).toBe(1200);
  expect(screen.queryByRole('button', { name: 'Scroll to bottom' })).toBeNull();
  size.content += 400;
  act(() => observers.at(-1)!.resize());
  expect(pane.scrollTop).toBe(1600);
});

it('does not mistake a delayed programmatic scroll for scrollback after a reply grows', () => {
  const { pane, size, observers } = fixture();
  const observer = observers.at(-1)!;
  expect(pane.scrollTop).toBe(1200);
  // WebView delivers the pin's scroll event after the new response is laid out,
  // but before ResizeObserver has delivered the response's new dimensions.
  size.content += 400;
  fireEvent.scroll(pane);
  expect(screen.queryByRole('button', { name: 'Scroll to bottom' })).toBeNull();
  expect(observer.disconnect).not.toHaveBeenCalled();
  act(() => observer.resize());
  expect(pane.scrollTop).toBe(1600);
  // A real upward movement must still release following.
  pane.scrollTop = 1400;
  fireEvent.scroll(pane);
  expect(screen.getByRole('button', { name: 'Scroll to bottom' })).toBeTruthy();
});

it('resumes following for queued sends without optimistic rows and cleans up listeners', () => {
  const remove = vi.spyOn(window, 'removeEventListener');
  const { pane, rerender, unmount } = fixture();
  pane.scrollTop = 100;
  fireEvent.scroll(pane);
  act(() => dispatchThreadMessageSent('thread-1'));
  expect(pane.scrollTop).toBe(1200);
  rerender(<ThreadTimeline threadId="thread-2" rows={[]} status="idle" thinking={null} />);
  expect(remove).toHaveBeenCalledWith(THREAD_MESSAGE_SENT_EVENT, expect.any(Function));
  pane.scrollTop = 100;
  fireEvent.scroll(pane);
  act(() => dispatchThreadMessageSent('thread-1'));
  expect(pane.scrollTop).toBe(100);
  act(() => dispatchThreadMessageSent('thread-2'));
  expect(pane.scrollTop).toBe(1200);
  unmount();
  expect(remove.mock.calls.filter(([name]) => name === THREAD_MESSAGE_SENT_EVENT)).toHaveLength(2);
});

it('supports unscoped timelines and manual return to the latest message', () => {
  const { pane, rerender } = fixture();
  rerender(<ThreadTimeline rows={[]} status="idle" thinking={null} />);
  pane.scrollTop = 100;
  fireEvent.scroll(pane);
  act(() => dispatchThreadMessageSent('thread-1'));
  expect(pane.scrollTop).toBe(100);
  fireEvent.click(screen.getByRole('button', { name: 'Scroll to bottom' }));
  expect(pane.scrollTop).toBe(1200);
});

it('marks a timeline read on open or a new reply when it already sits at the bottom, not while scrolled back', () => {
  const onReachedBottom = vi.fn();
  const row = (id: string, seq: number) => ({
    id, kind: 'conversation' as const, role: 'assistant' as const, text: id,
    threadId: 'thread-1', turnId: 'turn-1', sourceSeqStart: seq, sourceSeqEnd: seq,
    createdAt: seq, startedAt: seq, attachments: null, initiator: 'user' as const,
    senderThreadId: null, systemMessageKind: 'unlabeled' as const, systemMessageSubject: null,
    turnRequest: { isGrouped: false, kind: 'message' as const, status: 'accepted' as const }, mentions: []
  });
  const { pane, rerender } = fixture();
  const show = (rows: ReturnType<typeof row>[]) => rerender(<ThreadTimeline threadId="thread-1" rows={rows as never} status="idle" thinking={null} onReachedBottom={onReachedBottom} />);
  show([row('a', 1)]);
  expect(onReachedBottom).toHaveBeenCalledTimes(1);
  show([row('a', 1)]);
  expect(onReachedBottom).toHaveBeenCalledTimes(1);
  pane.scrollTop = 100;
  fireEvent.scroll(pane);
  show([row('a', 1), row('b', 2)]);
  expect(onReachedBottom).toHaveBeenCalledTimes(1);
});
