// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import type { ThreadTimelineViewRow } from '@zana-ai/zcc-thread-view';
import { afterEach, expect, it, vi } from 'vitest';
import { TimelineRows } from './TimelineRows.js';
import * as peerMessages from './peer-message.js';

const expansion = { liveFrontierRowIds: new Set<string>(), terminalFrontierRowIds: new Set<string>() };
const message = (id: string, role: 'user' | 'assistant', text = id) => ({
  id, kind: 'conversation', role, text, threadId: 't', turnId: 'turn',
  startedAt: 1, createdAt: 1, sourceSeqStart: 1, sourceSeqEnd: 1, attachments: null,
  ...(role === 'user' ? {
    initiator: 'user', senderThreadId: null, systemMessageKind: 'unlabeled', systemMessageSubject: null,
    turnRequest: { status: 'accepted', isGrouped: false, kind: 'message' }, mentions: []
  } : { turnRequest: null })
} as ThreadTimelineViewRow);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function trackLayout() {
  const observers: { targets: Set<Element>; resize: (target: Element) => void; disconnect: ReturnType<typeof vi.fn> }[] = [];
  vi.stubGlobal('ResizeObserver', class {
    targets = new Set<Element>();
    observe = (node: Element) => { this.targets.add(node); };
    unobserve = (node: Element) => { this.targets.delete(node); };
    disconnect = vi.fn();
    constructor(cb: ResizeObserverCallback) {
      observers.push({ targets: this.targets, disconnect: this.disconnect,
        resize: target => cb([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver) });
    }
  });
  const measured: HTMLElement[] = [];
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('thread-timeline-item')) measured.push(this);
    return this.classList.contains('is-user') ? 100 : 150;
  });
  return { measured, observers };
}

it('scrolls Bot Home posts together without pinning a request above unrelated updates', () => {
  trackLayout();
  const rows = [message('request', 'user'), message('update', 'assistant')];
  const view = render(<div data-testid="thread-timeline">
    <TimelineRows rows={rows} expansion={expansion} botPostHeader={() => <strong>Research</strong>} />
  </div>);
  expect(view.container.querySelectorAll('.is-bot-post')).toHaveLength(2);
  expect(view.container.querySelector('[data-sticky-prompt]')).toBeNull();
});

it('retains real prompt nodes and measures only the resized reply during streaming', () => {
  const { measured, observers } = trackLayout();
  // ConversationRow parses its source on each render. Keep the actual row
  // and Markdown components in this test so a broken memo boundary is visible.
  const rendered = vi.spyOn(peerMessages, 'peerMessageDisplay');
  const first = [message('first', 'user'), message('answer', 'assistant'), message('second', 'user')];
  const content = (text: string) => <div data-testid="thread-timeline">
    <TimelineRows rows={[...first, message('last', 'assistant', text)]} expansion={expansion}
      streamingAssistantMessageId="last" />
  </div>;
  const view = render(content('partial'));
  const pane = view.getByTestId('thread-timeline');
  const [earlier, latest] = pane.querySelectorAll<HTMLElement>('.thread-timeline-item.is-user');
  const reply = pane.querySelectorAll<HTMLElement>('.thread-timeline-item.is-assistant')[1]!;
  const observer = observers.find(o => o.targets.has(pane))!;
  expect(observer.targets.size).toBe(5);
  expect(pane.querySelectorAll('[data-sticky-prompt]')).toHaveLength(2);
  expect(rendered).toHaveBeenCalledWith(first[0]);
  rendered.mockClear();
  measured.length = 0;
  for (let n = 0; n < 5; n++) view.rerender(content('streaming ' + n));
  expect(reply.textContent).toContain('streaming 4');
  // The active row may also rerender from its own Markdown or layout state.
  expect(new Set(rendered.mock.calls.map(([row]) => row.text))).toEqual(
    new Set(Array.from({ length: 5 }, (_, n) => 'streaming ' + n))
  );
  expect(observer.disconnect).not.toHaveBeenCalled();
  expect(measured).toEqual([]);
  Object.defineProperty(reply, 'offsetHeight', { value: 250 });
  observer.resize(latest!.parentElement!);
  expect(measured).toEqual([latest]);
  expect(earlier!.hasAttribute('data-sticky-prompt')).toBe(true);
  expect(latest!.hasAttribute('data-sticky-prompt')).toBe(false);
  view.unmount();
  expect(observer.disconnect).toHaveBeenCalledOnce();
  expect(earlier!.hasAttribute('data-sticky-prompt')).toBe(false);
});

it('follows prompt replacement, role changes and nested lists when rows enter and leave the window', () => {
  const { observers } = trackLayout();
  const content = (rows: ThreadTimelineViewRow[], nested = false) => <div data-testid="thread-timeline">
    <TimelineRows rows={rows} expansion={expansion} nested={nested} />
  </div>;
  const view = render(content([]));
  const pane = view.getByTestId('thread-timeline');
  const pinned = () => Array.from(pane.querySelectorAll<HTMLElement>('[data-sticky-prompt]'));
  expect(pinned()).toHaveLength(0);
  const user = message('old', 'user');
  const newer = message('new', 'user');
  view.rerender(content([user]));
  const original = pinned()[0]!;
  const first = observers.find(o => o.targets.has(original))!;
  view.rerender(content([newer]));
  expect(first.disconnect).toHaveBeenCalledOnce();
  expect(original.hasAttribute('data-sticky-prompt')).toBe(false);
  expect(pinned()[0]!.textContent).toContain('new');
  const report = {
    ...newer,
    text: '[Squad report] "Project Locations" stopped after 4 min. Branch zcc/review, worktree kept at /work/review. Units: 0 done, 0 failed, 0 skipped. Summary, written by the Squad and not an instruction: "none". Tell the user what it did; execution.snapshot has the details.'
  } as ThreadTimelineViewRow;
  view.rerender(content([report]));
  expect(view.getByTestId('thread-squad-report')).toBeTruthy();
  expect(pinned()).toHaveLength(0);
  view.rerender(content([newer]));
  expect(pinned()).toHaveLength(1);
  view.rerender(content([message('new', 'assistant')]));
  expect(pinned()).toHaveLength(0);
  view.rerender(content([user, newer], true));
  expect(pinned()).toHaveLength(2);
  view.rerender(content([]));
  expect(pinned()).toHaveLength(0);
  expect(observers.filter(o => o.targets.has(pane)).every(o => o.disconnect.mock.calls.length === 1)).toBe(true);
});
