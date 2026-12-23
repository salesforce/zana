// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PeerMessageReviews } from './PeerMessageReviews.js';
const api = vi.hoisted(() => ({ json: vi.fn(), send: vi.fn(), subscribe: vi.fn(() => vi.fn()) }));
vi.mock('../../../lib/product-client.js', () => ({ product: { threads: { sendNextTurn: api.send, onUpdated: api.subscribe } } }));
vi.mock('../../../lib/fetch-with-app-surface.js', () => ({ apiJson: api.json }));
const item = { id: 'peer_1', text: 'Please review parser.ts', updatedAt: 1, status: 'pending', from: 'Builder', senderThreadId: 'builder-id', to: 'Reviewer', recipientKind: 'thread' };
let items: typeof item[], enabled: boolean, paused: boolean;
beforeEach(() => {
  vi.clearAllMocks(); items = [{ ...item }]; enabled = true; paused = false;
  api.json.mockImplementation(async (_path, options) => {
    if (options?.method === 'DELETE') { items = []; return { ok: true }; }
    return { items: [...items], enabled, paused };
  });
  api.send.mockImplementation(async () => { items = []; });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });
it('shows pending content for review and invokes trusted delivery only on click', async () => {
  render(<PeerMessageReviews threadId="reviewer" />);
  await screen.findByText('Please review parser.ts');
  expect(api.send).not.toHaveBeenCalled();
  expect(screen.getByRole('link', { name: 'Builder' }).getAttribute('href')).toBe('/threads/builder-id');
  fireEvent.click(screen.getByRole('button', { name: 'Review and deliver…' }));
  await waitFor(() => expect(api.send).toHaveBeenCalledWith('reviewer', 'peer_1'));
  await waitFor(() => expect(screen.queryByTestId('thread-peer-reviews')).toBeNull());
});
it('discards the exact revision without dispatching', async () => {
  render(<PeerMessageReviews threadId="reviewer" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(api.json).toHaveBeenCalledWith('/threads/reviewer/peer-messages/peer_1', { method: 'DELETE', body: JSON.stringify({ expectedUpdatedAt: 1 }) }));
  expect(api.send).not.toHaveBeenCalled();
});
it('keeps delivery disabled while communication is off but allows discard', async () => {
  enabled = false;
  render(<PeerMessageReviews threadId="reviewer" />);
  const button = await screen.findByRole('button', { name: 'Review and deliver…' });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Discard' }) as HTMLButtonElement).disabled).toBe(false);
});
it('offers Resume and deliver for a stopped recipient and sends once on click', async () => {
  paused = true;
  render(<PeerMessageReviews threadId="reviewer" />);
  const button = await screen.findByRole('button', { name: 'Resume and deliver' });
  expect((button as HTMLButtonElement).disabled).toBe(false);
  expect(screen.queryByRole('button', { name: 'Review and deliver…' })).toBeNull();
  expect(screen.getByText(/This thread was stopped\. Delivering resumes it/)).toBeTruthy();
  expect(api.send).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(api.send).toHaveBeenCalledExactlyOnceWith('reviewer', 'peer_1'));
});
it('keeps a failed resume visible and the message reviewable', async () => {
  paused = true; api.send.mockRejectedValue(new Error('Recipient is still stopping. Try again in a moment.'));
  render(<PeerMessageReviews threadId="reviewer" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Resume and deliver' }));
  expect((await screen.findByRole('alert')).textContent).toContain('still stopping');
  expect(screen.getByRole('button', { name: 'Resume and deliver' })).toBeTruthy();
});
it('keeps the CLI Agent label when the thread queue is paused', async () => {
  paused = true; items = [{ ...item, recipientKind: 'cli-agent' }];
  render(<PeerMessageReviews threadId="reviewer" />);
  await screen.findByRole('button', { name: 'Deliver to CLI Agent' });
  expect(screen.queryByText(/This thread was stopped/)).toBeNull();
});
it('shows confirmation failure and leaves the pending message reviewable', async () => {
  api.send.mockRejectedValue(new Error('Delivery cancelled'));
  render(<PeerMessageReviews threadId="reviewer" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Review and deliver…' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Delivery cancelled');
  expect(screen.getByText('Please review parser.ts')).toBeTruthy();
});
it('renders CLI recipients, approved state, and releases subscription on unmount', async () => {
  items = [{ ...item, status: 'approved', senderThreadId: null as never, recipientKind: 'cli-agent' }];
  const stop = vi.fn(); api.subscribe.mockReturnValueOnce(stop);
  const { unmount } = render(<PeerMessageReviews threadId="reviewer" />);
  await screen.findByText('Reviewed · waiting for delivery');
  expect(screen.queryByRole('button', { name: /Deliver/ })).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();
  unmount(); expect(stop).toHaveBeenCalledOnce();
});
it('does not carry another thread’s pending content across navigation', async () => {
  const { rerender } = render(<PeerMessageReviews threadId="one" />);
  await screen.findByText('Please review parser.ts');
  api.json.mockReturnValue(new Promise(() => {}));
  rerender(<PeerMessageReviews threadId="two" />);
  expect(screen.queryByText('Please review parser.ts')).toBeNull();
});
it('refreshes on this thread’s updates and renders pending CLI delivery', async () => {
  items = [{ ...item, recipientKind: 'cli-agent' }];
  render(<PeerMessageReviews threadId="reviewer" />);
  await screen.findByRole('button', { name: 'Deliver to CLI Agent' });
  const update = (api.subscribe.mock.calls as unknown as Array<[(value: unknown) => void]>)[0][0];
  const before = api.json.mock.calls.length;
  update({ id: 'another' }); expect(api.json.mock.calls.length).toBe(before);
  enabled = false; update({ id: 'reviewer' });
  await waitFor(() => expect((screen.getByRole('button', { name: 'Deliver to CLI Agent' }) as HTMLButtonElement).disabled).toBe(true));
});
it('collapses an approved message to one line and expands it on demand', async () => {
  items = [{ ...item, status: 'approved', text: 'Short summary line\n\nLong detail that should stay hidden' }];
  render(<PeerMessageReviews threadId="reviewer" />);
  await screen.findByText('Reviewed · waiting for delivery');
  expect(screen.getByText('Short summary line')).toBeTruthy();
  expect(screen.getByText('from Builder')).toBeTruthy();
  expect(screen.queryByText(/Long detail/)).toBeNull();
  expect(screen.queryByText(/after its current turn/)).toBeNull();
  const toggle = screen.getByRole('button', { name: 'Expand' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle);
  expect(screen.getByText(/Long detail that should stay hidden/)).toBeTruthy();
  expect(screen.getByText(/after its current turn/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
  expect(screen.queryByText(/Long detail/)).toBeNull();
});
it('keeps a pending message fully expanded with no collapse control', async () => {
  items = [{ ...item, text: 'Pending first line\nPending second line' }];
  render(<PeerMessageReviews threadId="reviewer" />);
  await screen.findByRole('button', { name: 'Review and deliver…' });
  expect(screen.getByTestId('thread-peer-reviews').textContent).toContain('Pending second line');
  expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull();
});
it('expands an approved CLI Agent message with its recipient and no sender link', async () => {
  items = [{ ...item, status: 'approved', senderThreadId: null as never, recipientKind: 'cli-agent', text: 'CLI first\r\nCLI second' }];
  render(<PeerMessageReviews threadId="reviewer" />);
  await screen.findByText('CLI first');
  fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
  expect(screen.getByText('To Reviewer · CLI Agent')).toBeTruthy();
  expect(screen.getByText('Builder · CLI Agent')).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.getByRole('button', { name: 'Collapse' }).getAttribute('aria-expanded')).toBe('true');
});
it('collapses an approved message with no text to just the status and sender', async () => {
  items = [{ ...item, status: 'approved', text: '\n  \n' }];
  render(<PeerMessageReviews threadId="reviewer" />);
  await screen.findByText('Reviewed · waiting for delivery');
  expect(screen.getByText('from Builder')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
  expect(screen.getByRole('link', { name: 'Builder' }).getAttribute('href')).toBe('/threads/builder-id');
});
it('shows a pending CLI Agent message with its recipient and no sender link', async () => {
  items = [{ ...item, senderThreadId: null as never, recipientKind: 'cli-agent' }];
  render(<PeerMessageReviews threadId="reviewer" />);
  await screen.findByRole('button', { name: 'Deliver to CLI Agent' });
  expect(screen.getByText('To Reviewer · CLI Agent')).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull();
});
it('falls back to a generic message when delivery rejects with a non-Error value', async () => {
  api.send.mockRejectedValue('boom');
  render(<PeerMessageReviews threadId="reviewer" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Review and deliver…' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Peer review failed');
});

it('stops pending and scheduled reads while hidden and rejects the stale result on reveal', async () => {
  vi.useFakeTimers();
  const stale = Promise.withResolvers<unknown>();
  api.json.mockReturnValueOnce(stale.promise);
  const { rerender } = render(<PeerMessageReviews threadId="one" />);
  const signal = api.json.mock.calls[0][1].signal;
  const oldUpdate = (api.subscribe.mock.calls as unknown as Array<[(value: unknown) => void]>)[0][0];
  oldUpdate({ id: 'one' });
  rerender(<PeerMessageReviews threadId="one" active={false} />);
  expect(signal.aborted).toBe(true);
  oldUpdate({ id: 'one' });
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(api.json).toHaveBeenCalledOnce();
  rerender(<PeerMessageReviews threadId="one" />);
  await act(async () => { stale.resolve({ items: [] }); });
  expect(api.json).toHaveBeenCalledTimes(2);
  expect(screen.getByText(item.text)).toBeTruthy();
});

it('keeps approved messages expanded and defers action follow-up reads until reveal', async () => {
  const approved = { ...item, id: 'second', status: 'approved', text: 'Retain\nDetails' };
  items.push(approved);
  const pending = Promise.withResolvers<void>();
  api.send.mockReturnValueOnce(pending.promise);
  const { rerender } = render(<PeerMessageReviews threadId="one" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Expand' }));
  fireEvent.click(screen.getByRole('button', { name: 'Review and deliver…' }));
  rerender(<PeerMessageReviews threadId="one" active={false} />);
  await act(async () => { pending.resolve(); });
  expect(api.json).toHaveBeenCalledOnce();
  items = [approved];
  rerender(<PeerMessageReviews threadId="one" />);
  await waitFor(() => expect(screen.queryByText(item.text)).toBeNull());
  expect(screen.getByText(/Details/)).toBeTruthy();
  expect(api.json).toHaveBeenCalledTimes(2);
});

it('coalesces concurrent notifications and recovers from a failed read', async () => {
  const slow = Promise.withResolvers<unknown>();
  api.json.mockReturnValueOnce(slow.promise);
  render(<PeerMessageReviews threadId="one" />);
  const update = (api.subscribe.mock.calls as unknown as Array<[(value: unknown) => void]>)[0][0];
  for (let i = 0; i < 10; i++) update({ id: 'one' });
  expect(api.json).toHaveBeenCalledOnce();
  await act(async () => { slow.reject(new Error('disconnected')); });
  expect(screen.getByText(item.text)).toBeTruthy();
  expect(api.json).toHaveBeenCalledTimes(2);
});

it('bounds a stalled poll, retaining the review and retrying on the next tick', async () => {
  vi.useFakeTimers();
  const { unmount } = render(<PeerMessageReviews threadId="one" />);
  await act(async () => {});
  api.json.mockImplementationOnce((_, { signal }: RequestInit) => new Promise((_, reject) => {
    signal!.addEventListener('abort', () => reject(new Error('aborted')));
  }));
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(api.json).toHaveBeenCalledTimes(2);
  expect(screen.getByText(item.text)).toBeTruthy();
  items = [];
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(api.json.mock.calls[1][1].signal.aborted).toBe(true);
  expect(screen.queryByText(item.text)).toBeNull();
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
