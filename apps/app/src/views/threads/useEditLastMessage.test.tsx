// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { consumeMessageEditRequest, requestEditLast } from '../../lib/edit-last-message.js';
import { useUi } from '../../store.js';
import { useEditLastMessage } from './useEditLastMessage.js';

const user = { kind: 'conversation', id: 'u1', role: 'user', turnRequest: { kind: 'message', status: 'accepted' } };

afterEach(() => vi.restoreAllMocks());

it('raises an edit request for the last user message when idle', () => {
  const toast = vi.spyOn(useUi.getState(), 'pushToast');
  renderHook(() => useEditLastMessage('t', [user], true));
  expect(requestEditLast('t')).toBe(true);
  expect(consumeMessageEditRequest('t', 'u1')).toBe(true);
  expect(toast).not.toHaveBeenCalled();
});

it('uses the latest rows and idle state without re-registering, and toasts the reason', () => {
  const toast = vi.spyOn(useUi.getState(), 'pushToast');
  const view = renderHook(({ rows, idle }) => useEditLastMessage('t', rows, idle), { initialProps: { rows: [] as unknown[] as typeof user[], idle: true } });
  expect(requestEditLast('t')).toBe(true);
  expect(toast).toHaveBeenLastCalledWith('There is no message to edit yet.', 'info');
  view.rerender({ rows: [user], idle: false });
  expect(requestEditLast('t')).toBe(true);
  expect(toast).toHaveBeenLastCalledWith(expect.stringContaining('idle'), 'info');
  expect(consumeMessageEditRequest('t', 'u1')).toBe(false);
});

it('registers nothing without a thread id and unregisters on unmount', () => {
  renderHook(() => useEditLastMessage(undefined, [user], true));
  const view = renderHook(() => useEditLastMessage('t2', [user], true));
  expect(requestEditLast('t2')).toBe(true);
  consumeMessageEditRequest('t2', 'u1');
  view.unmount();
  expect(requestEditLast('t2')).toBe(false);
});

it('drops an unconsumed request when the thread view goes away', () => {
  const view = renderHook(() => useEditLastMessage('t3', [user], true));
  expect(requestEditLast('t3')).toBe(true);
  view.unmount();
  expect(consumeMessageEditRequest('t3', 'u1')).toBe(false);
});
