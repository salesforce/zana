// @vitest-environment jsdom
import { afterEach, it, vi, expect } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { callPluginRpc, requestApproval } from '@zana-ai/zcc-plugin-sdk/app';
import { InboundActivity } from './InboundActivity.js';
vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({ callPluginRpc: vi.fn(), requestApproval: vi.fn() }));
const rpc = vi.mocked(callPluginRpc);
const a = {
  origin: 'a',
  conversation: 'a',
  id: '1',
  source: 'Origin',
  question: 'Test',
  answer: 'First answer',
  state: 'replied',
  at: 1000,
};
const page = {
  mode: 'live',
  machine: 'Remote',
  running: true,
  waiting: 1,
  checked: 2000,
  syncedAt: 3000,
  rows: [a, { ...a, conversation: 'b', id: '2', question: 'Previous', answer: 'Second answer' }],
};
const show = () => render(<InboundActivity plugin="source" bot="inbound" />);
afterEach(() => {
  cleanup();
  rpc.mockReset();
});
it('retains the selected topic across refresh and shows saved time offline', async () => {
  rpc
    .mockResolvedValueOnce({ ...page, mode: 'saved' })
    .mockResolvedValueOnce(page)
    .mockResolvedValue({ ...page, mode: 'saved' });
  show();
  await screen.findByText('Running on Remote');
  expect(screen.getByText('First answer')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Previous/ }));
  expect(screen.getByText('Second answer')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh remote activity' }));
  await screen.findByText(/Connection unconfirmed/);
  expect(screen.getByText('Second answer')).toBeTruthy();
  expect(screen.getByText(/Saved/)).toBeTruthy();
  expect(rpc.mock.calls.every(([, method]) => method === 'inboundActivity')).toBe(true);
});
it('isolates a normal bot and rejects an invalid response', async () => {
  rpc.mockResolvedValueOnce(null);
  const view = show();
  await waitFor(() => expect(rpc).toHaveBeenCalledOnce());
  expect(view.container.textContent).toBe('');
  view.unmount();
  rpc
    .mockResolvedValueOnce({ ...page, rows: [{}] })
    .mockResolvedValue({ ...page, mode: 'history', rows: [] });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await screen.findByText('Previous machine activity');
});
it('asks before linking and clears the saved view without moving the listener', async () => {
  const offer = { ...page, mode: 'offer', offers: [{ name: 'Remote', id: 'host' }], rows: [] };
  rpc
    .mockResolvedValueOnce(offer)
    .mockResolvedValueOnce({ plugin: 'reader', result: { key: 'k', approval: {} } })
    .mockResolvedValueOnce({ result: { observing: true } })
    .mockResolvedValueOnce({ ...page, mode: 'saved', observing: true })
    .mockResolvedValueOnce({ ...page, observing: true })
    .mockResolvedValueOnce({ result: { forgotten: true } })
    .mockResolvedValue(offer);
  vi.mocked(requestApproval).mockResolvedValue({ approved: true, token: 'approved', expiresAt: 100 });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'View activity on Remote' }));
  await screen.findByText('Running on Remote');
  expect(rpc).toHaveBeenCalledWith('source', 'inboundFollowup', {
    op: 'confirm',
    hostId: 'host',
    key: 'k',
    token: 'approved',
    bot: 'inbound',
  });
  fireEvent.click(screen.getByText('Stop viewing'));
  await screen.findByText('View activity on Remote');
  expect(screen.queryByText('First answer')).toBeNull();
});
it('handles private continuation cancellation, acceptance and no automatic repeat', async () => {
  const current = { ...page, eligible: ['1'], origin: 'a' };
  const approval = { plugin: 'reader', result: { key: 'ticket', approval: {} } };
  rpc
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(approval)
    .mockResolvedValueOnce(approval)
    .mockResolvedValueOnce({ result: { accepted: true } })
    .mockResolvedValue(current);
  vi.mocked(requestApproval)
    .mockResolvedValueOnce({ approved: false, reason: 'unavailable' })
    .mockResolvedValueOnce({ approved: true, token: 'approved', expiresAt: 100 });
  show();
  const field = await screen.findByLabelText('Private follow-up');
  fireEvent.change(field, { target: { value: 'Tell me more' } });
  fireEvent.click(screen.getByText('Review private message'));
  await screen.findByText(/Cancelled/);
  expect(rpc.mock.calls.filter((c) => (c[2] as any).op === 'send')).toHaveLength(0);
  fireEvent.click(screen.getByText('Review private message'));
  await waitFor(() => expect(rpc.mock.calls.filter((c) => (c[2] as any).op === 'send')).toHaveLength(1));
  expect(rpc).toHaveBeenCalledWith('source', 'inboundFollowup', {
    bot: 'inbound',
    op: 'send',
    key: 'ticket',
    token: 'approved',
  });
});
