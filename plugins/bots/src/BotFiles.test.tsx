// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { clickAfterEffects } from '../../../scripts/testing/picklist.js';
import { BotFiles } from './BotFiles.js';

const state = vi.hoisted(() => ({ rpc: { call: vi.fn() }, navigate: { toThread: vi.fn() } }));
vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({ useRpc: () => state.rpc, useZccNavigate: () => state.navigate }));
const sources = [{ threadId: 'home', title: 'Home', kind: 'home' }, { threadId: 'job', title: 'Weekly brief', kind: 'job' }];
const jobPage = { threadId: 'job', sources, files: [{ path: 'reports/weekly.md', name: 'weekly.md' }], truncated: true };
beforeEach(() => {
  state.navigate.toThread.mockReset();
  state.rpc.call.mockReset().mockImplementation(async (method, args) => {
    if (method === 'openFile') return { threadId: args.threadId };
    return args.threadId ? jobPage : { threadId: 'home', sources, files: [], truncated: false };
  });
});
afterEach(cleanup);
it('switches from Home to a job and opens the listed path in the producing thread', async () => {
  render(<BotFiles botId="scout" />);
  await screen.findByText('0 files in Home');
  const summary = screen.getByText('Files', { exact: true });
  expect(summary.closest('details')?.open).toBe(false);
  clickAfterEffects(summary);
  await screen.findByText('No files saved in this conversation.');
  clickAfterEffects(screen.getByRole('button', { name: 'Files from' }));
  clickAfterEffects(await screen.findByRole('option', { name: 'Job · Weekly brief' }));
  clickAfterEffects(await screen.findByRole('button', { name: 'reports/weekly.md' }));
  await waitFor(() => expect(state.navigate.toThread).toHaveBeenCalledWith('job'));
  expect(state.rpc.call).toHaveBeenCalledWith('openFile', { bot: 'scout', threadId: 'job', path: 'reports/weekly.md' });
  expect(screen.getByText('Showing a limited list of saved files.')).toBeTruthy();
  clickAfterEffects(screen.getByRole('button', { name: 'Open conversation' }));
  expect(state.navigate.toThread).toHaveBeenCalledTimes(2);
});
it('recovers after listing and preview errors and clears removed files on refresh', async () => {
  state.rpc.call.mockRejectedValueOnce(new Error('Unavailable'));
  render(<BotFiles botId="scout" />);
  clickAfterEffects(screen.getByText('Files', { exact: true }));
  await screen.findByRole('alert');
  state.rpc.call.mockResolvedValueOnce(jobPage);
  clickAfterEffects(screen.getByRole('button', { name: 'Refresh files' }));
  state.rpc.call.mockRejectedValueOnce(new Error('File removed'));
  clickAfterEffects(await screen.findByRole('button', { name: 'reports/weekly.md' }));
  await screen.findByText('File removed');
  expect(state.navigate.toThread).not.toHaveBeenCalled();
  clickAfterEffects(screen.getByRole('button', { name: 'Refresh files' }));
  await screen.findByText('No files saved in this conversation.');
  expect(screen.queryByText('reports/weekly.md')).toBeNull();
});
it('shows a new bot’s empty state and lets the user switch away from an unavailable source', async () => {
  state.rpc.call.mockResolvedValueOnce({ threadId: null, sources: [], files: [], truncated: false });
  render(<BotFiles botId="new" />);
  clickAfterEffects(screen.getByText('Files', { exact: true }));
  await screen.findByText('No conversations with saved files yet.');
  expect(screen.queryByLabelText('Files from')).toBeNull();
  state.rpc.call.mockResolvedValueOnce({ threadId: 'home', sources, files: [], truncated: false, filesError: 'This conversation has been removed.' });
  clickAfterEffects(screen.getByRole('button', { name: 'Refresh files' }));
  await screen.findByText('This conversation has been removed.');
  clickAfterEffects(screen.getByRole('button', { name: 'Files from' }));
  clickAfterEffects(await screen.findByRole('option', { name: 'Job · Weekly brief' }));
  await screen.findByRole('button', { name: 'reports/weekly.md' });
  expect(screen.queryByRole('alert')).toBeNull();
});
