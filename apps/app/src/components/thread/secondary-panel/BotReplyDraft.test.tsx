// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BotReplyDraft } from './BotReplyDraft.js';

const props = {
  source: { sourceSeq: 31, text: 'The build passed.', question: 'Did CI pass?' },
  text: '', onChange: vi.fn(), onSend: vi.fn<() => Promise<string>>(), onCreated: vi.fn(), onSource: vi.fn()
};
const send = props.onSend;

beforeEach(() => {
  vi.clearAllMocks();
  send.mockResolvedValue('topic');
});
afterEach(cleanup);

it('shows source context, focuses the field, and leaves an empty draft local', () => {
  render(<BotReplyDraft {...props} />);
  const input = screen.getByRole('textbox', { name: 'Reply in thread' });
  expect(document.activeElement).toBe(input);
  expect(screen.getByText('You asked “Did CI pass?”')).toBeTruthy();
  expect(screen.getByText('The build passed.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Jump to source message' }));
  expect(props.onSource).toHaveBeenCalledOnce();
  fireEvent.submit(input.closest('form')!);
  fireEvent.change(input, { target: { value: 'Thanks' } });
  expect(props.onChange).toHaveBeenCalledWith('Thanks');
  expect(send).not.toHaveBeenCalled();
});

it('sends the trimmed reply to the prepared topic and ignores a second submission in flight', async () => {
  const view = render(<BotReplyDraft {...props} text="  What next?  " />);
  const input = screen.getByRole('textbox', { name: 'Reply in thread' });
  let finish!: (value: string) => void;
  send.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  expect(send).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.submit(input.closest('form')!);
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith('What next?');
  await act(async () => finish('topic'));
  expect(props.onCreated).toHaveBeenCalledWith('topic');
  view.unmount();
});

it('preserves the message after a failure and allows a retry', async () => {
  send.mockRejectedValueOnce(new Error('Offline'));
  render(<BotReplyDraft {...props} text="What next?" />);
  const submit = screen.getByRole('button', { name: 'Send to thread' });
  fireEvent.click(submit);
  expect((await screen.findByRole('alert')).textContent).toBe('Offline');
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('What next?');
  expect(props.onCreated).not.toHaveBeenCalled();
  fireEvent.click(submit);
  await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith('topic'));
});
