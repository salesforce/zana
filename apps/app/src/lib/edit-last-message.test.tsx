// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EDIT_LAST_BUSY,
  EDIT_LAST_NOT_EDITABLE,
  EDIT_LAST_NO_MESSAGE,
  clearMessageEditRequest,
  consumeMessageEditRequest,
  isEditLastShortcut,
  registerEditLastHandler,
  requestEditLast,
  requestMessageEdit,
  resolveEditLastMessage,
  useMessageEditRequested
} from './edit-last-message.js';

afterEach(cleanup);

describe('edit-last handler registry', () => {
  it('tries the queue handler before the message handler and stops at the first claim', () => {
    const calls: string[] = [];
    const stopQueue = registerEditLastHandler('queue', 'a', () => { calls.push('queue'); return true; });
    const stopMessage = registerEditLastHandler('message', 'a', () => { calls.push('message'); return true; });
    expect(requestEditLast('a')).toBe(true);
    expect(calls).toEqual(['queue']);
    stopQueue(); stopMessage();
  });

  it('falls through to the message handler when the queue declines, and reports no claim without handlers', () => {
    const message = vi.fn(() => true);
    const stopQueue = registerEditLastHandler('queue', 'b', () => false);
    const stopMessage = registerEditLastHandler('message', 'b', message);
    expect(requestEditLast('b')).toBe(true);
    expect(message).toHaveBeenCalledOnce();
    stopQueue(); stopMessage();
    expect(requestEditLast('b')).toBe(false);
    expect(requestEditLast('other')).toBe(false);
  });

  it('keeps a newer handler when a stale unregister runs', () => {
    const first = vi.fn(() => true);
    const second = vi.fn(() => true);
    const stopFirst = registerEditLastHandler('message', 'c', first);
    const stopSecond = registerEditLastHandler('message', 'c', second);
    stopFirst();
    expect(requestEditLast('c')).toBe(true);
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
    stopSecond();
  });
});

describe('isEditLastShortcut', () => {
  const up = { key: 'ArrowUp' };
  it('matches Ctrl+Up off macOS and Cmd+Up on macOS with an empty composer', () => {
    expect(isEditLastShortcut({ ...up, ctrlKey: true }, '', false)).toBe(true);
    expect(isEditLastShortcut({ ...up, metaKey: true }, ' \n', true)).toBe(true);
  });
  it('rejects other keys, modifiers, the wrong platform key and non-empty text', () => {
    expect(isEditLastShortcut({ key: 'ArrowDown', ctrlKey: true }, '', false)).toBe(false);
    expect(isEditLastShortcut(up, '', false)).toBe(false);
    expect(isEditLastShortcut({ ...up, ctrlKey: true, altKey: true }, '', false)).toBe(false);
    expect(isEditLastShortcut({ ...up, ctrlKey: true, shiftKey: true }, '', false)).toBe(false);
    expect(isEditLastShortcut({ ...up, ctrlKey: true }, '', true)).toBe(false);
    expect(isEditLastShortcut({ ...up, ctrlKey: true, metaKey: true }, '', false)).toBe(false);
    expect(isEditLastShortcut({ ...up, metaKey: true, ctrlKey: true }, '', true)).toBe(false);
    expect(isEditLastShortcut({ ...up, ctrlKey: true }, 'draft', false)).toBe(false);
  });
});

describe('message edit requests', () => {
  function Probe({ threadId, rowId }: { threadId?: string; rowId: string }) {
    return <span data-testid="p">{String(useMessageEditRequested(threadId, rowId))}</span>;
  }

  it('flags only the requested row and clears once consumed', () => {
    const view = render(<><Probe threadId="t" rowId="r1" /><Probe threadId="t" rowId="r2" /></>);
    const read = () => Array.from(view.container.querySelectorAll('span')).map((node) => node.textContent);
    expect(read()).toEqual(['false', 'false']);
    act(() => requestMessageEdit('t', 'r2'));
    expect(read()).toEqual(['false', 'true']);
    expect(consumeMessageEditRequest('t', 'r1')).toBe(false);
    expect(consumeMessageEditRequest('other', 'r2')).toBe(false);
    act(() => { expect(consumeMessageEditRequest('t', 'r2')).toBe(true); });
    expect(read()).toEqual(['false', 'false']);
    expect(consumeMessageEditRequest('t', 'r2')).toBe(false);
  });

  it('drops a request nobody picked up in time and on clear', () => {
    vi.useFakeTimers();
    try {
      requestMessageEdit('t', 'r1');
      vi.advanceTimersByTime(6000);
      expect(consumeMessageEditRequest('t', 'r1')).toBe(false);
      requestMessageEdit('t', 'r1');
      clearMessageEditRequest('other');
      clearMessageEditRequest('t');
      expect(consumeMessageEditRequest('t', 'r1')).toBe(false);
      requestMessageEdit('t', 'r1');
      clearMessageEditRequest('other');
      expect(consumeMessageEditRequest('t', 'r1')).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('ignores rows when the thread id is missing', () => {
    const view = render(<Probe rowId="r" />);
    act(() => requestMessageEdit('t', 'r'));
    expect(view.getByTestId('p').textContent).toBe('false');
    act(() => { consumeMessageEditRequest('t', 'r'); });
  });
});

describe('resolveEditLastMessage', () => {
  const user = (id: string, turnRequest: { kind: string; status: string } | null = { kind: 'message', status: 'accepted' }) => ({ kind: 'conversation', id, role: 'user', turnRequest });
  const agent = (id: string) => ({ kind: 'conversation', id, role: 'agent' });

  it('picks the newest user row when idle', () => {
    expect(resolveEditLastMessage([user('u1'), agent('a1'), user('u2'), agent('a2')], true)).toEqual({ ok: true, rowId: 'u2' });
  });
  it('finds a user row nested in turn children', () => {
    const rows = [user('u1'), { kind: 'turn', id: 't', children: [agent('a'), user('u-nested')] }];
    expect(resolveEditLastMessage(rows, true)).toEqual({ ok: true, rowId: 'u-nested' });
    expect(resolveEditLastMessage([{ kind: 'turn', id: 't', children: [agent('a')] }, user('u1')], true)).toEqual({ ok: true, rowId: 'u1' });
    expect(resolveEditLastMessage([user('u1'), { kind: 'turn', id: 't' }], true)).toEqual({ ok: true, rowId: 'u1' });
  });
  it('reports why nothing can be edited', () => {
    expect(resolveEditLastMessage([agent('a')], true)).toEqual({ ok: false, reason: EDIT_LAST_NO_MESSAGE });
    expect(resolveEditLastMessage([user('u')], false)).toEqual({ ok: false, reason: EDIT_LAST_BUSY });
    expect(resolveEditLastMessage([user('u', { kind: 'message', status: 'queued' })], true)).toEqual({ ok: false, reason: EDIT_LAST_NOT_EDITABLE });
    expect(resolveEditLastMessage([user('u', { kind: 'command', status: 'accepted' })], true)).toEqual({ ok: false, reason: EDIT_LAST_NOT_EDITABLE });
    expect(resolveEditLastMessage([user('u', null)], true)).toEqual({ ok: false, reason: EDIT_LAST_NOT_EDITABLE });
  });
});
