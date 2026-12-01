// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RecordBotComposer, type PanelBotDraft } from './RecordBotComposer.js';

const target: PanelBotDraft = { contributorId: 'helpers', botId: 'local-123', recordKind: 'crm/Case', connectionLabel: 'Test org',
  page: { pluginId: 'crm', panel: 'support', view: 'case-key',
    page: { title: 'Shipping fault', view: 'case-key', mention: { providerId: 'records', itemId: 'case-key' } } } };
const onThread = vi.fn();
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const props = { target, name: 'Case Triage', prompt: 'Draft a reply', onThread };
const message = () => screen.findByRole('textbox', { name: 'Message about this record' });
const send = () => screen.getByRole('button', { name: 'Send message' });

it('resolves existing conversations without sending and displays an unavailable record or bot', async () => {
  const recordThread = vi.fn().mockResolvedValue('existing-id');
  const root = render(<RecordBotComposer {...props} recordThread={recordThread} />);
  await waitFor(() => expect(onThread).toHaveBeenCalledWith('existing-id'));
  expect(recordThread.mock.calls).toEqual([[target.contributorId, target.botId, target.page]]);
  root.rerender(<RecordBotComposer {...props} target={{ ...target, page: undefined }} recordThread={recordThread} />);
  expect(screen.getByRole('alert').textContent).toContain('unavailable');
  root.rerender(<RecordBotComposer {...props} />);
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('retries lookup and sends only on an explicit user action with the captured record', async () => {
  const recordThread = vi.fn().mockRejectedValueOnce(new Error('Disconnected')).mockResolvedValueOnce(null).mockResolvedValueOnce('new-id');
  render(<RecordBotComposer {...props} recordThread={recordThread} />);
  expect((await screen.findByRole('alert')).textContent).toContain('Disconnected');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  const textarea = await message();
  expect((textarea as HTMLTextAreaElement).value).toBe('Draft a reply');
  fireEvent.change(textarea, { target: { value: '   ' } });
  expect((send() as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(textarea, { target: { value: ' Edited message ' } });
  fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
  await waitFor(() => expect(onThread).toHaveBeenCalledWith('new-id'));
  expect(recordThread.mock.calls[2]).toEqual([target.contributorId, target.botId, target.page,
    { prompt: 'Edited message', requestId: expect.any(String) }]);
});

it('reuses the request ID for retries, gives edited messages a fresh ID, and suppresses double submission', async () => {
  let finish!: (id: string) => void;
  const recordThread = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Communication failed'))
    .mockResolvedValueOnce(null).mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
  render(<RecordBotComposer {...props} recordThread={recordThread} />);
  const textarea = await message();
  fireEvent.click(send());
  expect((await screen.findByRole('alert')).textContent).toContain('Communication failed');
  fireEvent.click(send());
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('could not start'));
  expect(recordThread.mock.calls[1]![3]).toEqual(recordThread.mock.calls[2]![3]);
  fireEvent.change(textarea, { target: { value: 'Edited' } });
  fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
  fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
  expect(recordThread).toHaveBeenCalledTimes(4);
  expect(recordThread.mock.calls[1]![3].requestId).not.toEqual(recordThread.mock.calls[3]![3].requestId);
  await act(async () => finish('ok'));
  expect(onThread).toHaveBeenCalledOnce();
});

it('ignores pending sends and reads when the provider disappears or the composer closes', async () => {
  let complete!: (id: string) => void;
  const deferred = () => new Promise<string>(resolve => { complete = resolve; });
  const service = vi.fn().mockResolvedValueOnce(null).mockImplementationOnce(deferred);
  const root = render(<RecordBotComposer {...props} recordThread={service} />);
  await message();
  fireEvent.click(send());
  root.rerender(<RecordBotComposer {...props} />);
  await act(async () => complete('stale-send'));
  expect(onThread).not.toHaveBeenCalled();
  const late = vi.fn(deferred);
  root.rerender(<RecordBotComposer {...props} recordThread={late} />);
  await waitFor(() => expect(late).toHaveBeenCalled());
  root.unmount();
  await act(async () => complete('stale-read'));
  expect(onThread).not.toHaveBeenCalled();
});
