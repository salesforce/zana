// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clickAfterEffects } from '../../../scripts/testing/picklist.js';
import { Subscription } from './Subscription.js';
import { ModelAccounts } from './ModelAccounts.js';
import type { AccountsView } from './account-types.js';

const rpc = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({ useRpc: () => rpc }));
const empty: AccountsView = {
  revision: 'new',
  accounts: [],
  defaultModel: null,
  models: [],
  catalogAvailable: true,
  canSave: true,
};
const withAccount: AccountsView = {
  ...empty,
  revision: 'updated',
  accounts: [
    { id: 'one', provider: 'openai', label: 'Work', selected: true },
    { id: 'two', provider: 'openai', label: 'Other', selected: false },
  ],
  models: ['openai/gpt-5.4-mini', 'openai/gpt-4o', 'google/gemini-3.5-flash'],
};

beforeEach(() => {
  rpc.call.mockReset();
});
afterEach(cleanup);

it('uses the verified desktop endpoint and clears the key field after saving', async () => {
  rpc.call
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce(withAccount);
  render(<ModelAccounts />);
  expect(await screen.findByText(/Add an API key to make models/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Add OpenAI API key' }));
  const input = screen.getByLabelText('API key') as HTMLInputElement;
  expect(input.type).toBe('password');
  fireEvent.change(screen.getByLabelText('Account label'), { target: { value: 'Work' } });
  fireEvent.change(input, { target: { value: 'sk-test-only-never-render' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
  expect(await screen.findByText('Work')).toBeTruthy();
  expect(rpc.call).toHaveBeenCalledWith('desktop.accountsUpdate', {
    revision: 'new',
    action: 'add',
    label: 'Work',
    provider: 'openai',
    key: 'sk-test-only-never-render',
  });
  expect(document.body.innerHTML).not.toContain('sk-test-only-never-render');
  expect(screen.queryByLabelText('API key')).toBeNull();
  expect(
    within(screen.getByRole('region', { name: 'Google' })).getByText(/Server environment/),
  ).toBeTruthy();
});

it('selects and removes accounts only after confirmation, and cancels blank forms', async () => {
  rpc.call.mockImplementation(async (method: string) =>
    method.endsWith('List') ? withAccount : { ok: true },
  );
  render(<ModelAccounts />);
  fireEvent.click(await screen.findByRole('button', { name: 'Add Google API key' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByLabelText('API key')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Remove Work' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(rpc.call).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Use Other' }));
  await waitFor(() => expect(rpc.call).toHaveBeenCalledTimes(3));
  expect(rpc.call).toHaveBeenCalledWith('desktop.accountsUpdate', {
    revision: 'updated',
    action: 'select',
    id: 'two',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Remove Work' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }));
  await waitFor(() =>
    expect(rpc.call).toHaveBeenCalledWith('desktop.accountsUpdate', {
      revision: 'updated',
      action: 'remove',
      id: 'one',
    }),
  );
});

it('chooses a model in the shared searchable picklist', async () => {
  rpc.call.mockImplementation(async (method: string) =>
    method.endsWith('List') ? withAccount : { ok: true },
  );
  render(<ModelAccounts />);
  clickAfterEffects(await screen.findByRole('button', { name: 'Default model' }));
  fireEvent.change(await screen.findByPlaceholderText('Search models'), { target: { value: 'gemini' } });
  clickAfterEffects(screen.getByRole('option', { name: 'google/gemini-3.5-flash' }));
  await waitFor(() =>
    expect(rpc.call).toHaveBeenCalledWith('desktop.accountsUpdate', {
      revision: 'updated',
      action: 'model',
      model: 'google/gemini-3.5-flash',
    }),
  );
});

it('reports unavailable storage and refresh failures without reflecting sensitive transport errors', async () => {
  rpc.call
    .mockRejectedValueOnce(Error('private transport value'))
    .mockResolvedValueOnce({ ...empty, canSave: false, catalogAvailable: false });
  render(<ModelAccounts />);
  expect((await screen.findByRole('alert')).textContent).toContain('unlock');
  expect(screen.queryByText(/private transport/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh models' }));
  expect(await screen.findByText(/Protected storage is unavailable/)).toBeTruthy();
  expect(await screen.findByText(/model list is unavailable/)).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Add Google API key' }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

it('keeps a failed update secret and re-reads account metadata', async () => {
  rpc.call
    .mockResolvedValueOnce(withAccount)
    .mockRejectedValueOnce(new Error('private failure'))
    .mockResolvedValueOnce(withAccount);
  render(<ModelAccounts />);
  fireEvent.click(await screen.findByRole('button', { name: 'Use Other' }));
  expect((await screen.findByRole('alert')).textContent).toContain('confirm');
  expect(document.body.textContent).not.toContain('private failure');
  expect(rpc.call).toHaveBeenLastCalledWith('desktop.accountsList');
});

it('uses the official authorization page and cancels on dismissal', async () => {
  rpc.call
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce({
      id: 'demo',
      url: 'https://auth.openai.com/api/accounts/authorize?state=sample',
    })
    .mockResolvedValue({ status: 'cancelled' });
  render(<ModelAccounts />);
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }));
  const link = await screen.findByRole('link', { name: 'Continue with ChatGPT' });
  expect(link.getAttribute('rel')).toContain('noreferrer');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel sign-in' }));
  await waitFor(() =>
    expect(rpc.call).toHaveBeenCalledWith('desktop.chatgptStatus', { id: 'demo', cancel: true }),
  );
});
it('refuses a foreign authorization page', async () => {
  rpc.call
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce({ id: 'bad', url: 'https://example.invalid/authorize' });
  render(<ModelAccounts />);
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Continue with ChatGPT' })).toBeNull();
});

it('finishes browser sign-in through status polling without returning credential material', async () => {
  rpc.call.mockImplementation(async (method: string) =>
    method === 'desktop.chatgptStart'
      ? { id: 'demo', url: 'https://auth.openai.com/api/accounts/authorize' }
      : method === 'desktop.chatgptStatus'
        ? { status: 'complete' }
        : empty,
  );
  render(<ModelAccounts />);
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }));
  await screen.findByRole('link', { name: 'Continue with ChatGPT' });
  await waitFor(
    () => expect(rpc.call.mock.calls.filter(([name]) => name === 'desktop.accountsList')).toHaveLength(2),
    { timeout: 3500 },
  );
});

it('presents an explicit fallback choice only for another OpenAI key', async () => {
  rpc.call
    .mockResolvedValueOnce(withAccount)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce(withAccount);
  render(<ModelAccounts />);
  clickAfterEffects(await screen.findByRole('button', { name: 'Quota fallback account' }));
  clickAfterEffects(await screen.findByRole('option', { name: 'Other' }));
  await waitFor(() =>
    expect(rpc.call).toHaveBeenCalledWith('desktop.accountsUpdate', {
      revision: 'updated',
      action: 'fallback',
      id: 'one',
      to: 'two',
    }),
  );
});

it.each([
  'https://auth.openai.com/other',
  'https://user@auth.openai.com/api/accounts/authorize',
  'https://:password@auth.openai.com/api/accounts/authorize',
])('refuses a malformed authorization link on the trusted host (%s)', async url => {
  rpc.call.mockResolvedValueOnce(empty).mockResolvedValueOnce({ id: 'invalid', url });
  render(<ModelAccounts />);
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Continue with ChatGPT' })).toBeNull();
});

it('keeps a pending reconnect open and returns to retry after a failed status check', async () => {
  const onComplete = vi.fn();
  rpc.call
    .mockResolvedValueOnce({ id: 'retry', url: 'https://auth.openai.com/api/accounts/authorize' })
    .mockResolvedValueOnce({ status: 'pending' })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ status: 'cancelled' });
  vi.useFakeTimers();
  try {
    render(<Subscription account="one" disabled={false} onComplete={onComplete} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reconnect ChatGPT' })); });
    expect(rpc.call).toHaveBeenCalledWith('desktop.chatgptStart', { id: 'one' });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(screen.getByRole('link', { name: 'Continue with ChatGPT' })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(screen.getByRole('alert').textContent).toContain('Sign-in unavailable');
    expect(screen.getByRole('button', { name: 'Reconnect ChatGPT' })).toBeTruthy();
    expect(onComplete).not.toHaveBeenCalled();
    expect(rpc.call).toHaveBeenLastCalledWith('desktop.chatgptStatus', { id: 'retry', cancel: true });
  } finally {
    vi.useRealTimers();
  }
});
