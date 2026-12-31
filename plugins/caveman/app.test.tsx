// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
const state = vi.hoisted(() => ({ rpc: { call: vi.fn() }, approval: vi.fn() }));
vi.mock('@zana-ai/zcc-plugin-sdk/app', () => ({
  definePluginApp: (setup: Function) => setup({ slots: { navPanel: vi.fn(), settingsSection: vi.fn() } }),
  useRpc: () => state.rpc,
  useZccContext: () => ({ projectId: 'p' }),
  requestApproval: state.approval,
}));
import { CavemanPanel } from './app.tsx';
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const data = {
  mode: 'off',
  groups: [],
  compression: { calls: 0, compacted: 0, inputBytes: 0, outputBytes: 0, recoveredBytes: 0 },
  measured: 0,
  incomplete: 0,
  fresh: null,
  output: null,
  cached: null,
  reasoning: null,
  bytes: null,
  tools: 0,
  sized: 0,
};
const projects = [
  { id: 'p', name: 'Alpha' },
  { id: 'q', name: 'Beta' },
];
it('selects Project and mode through shared picklists and clears only with approval', async () => {
  const stats = { ...data, measured: 2, fresh: 500, output: 85, cached: 400 };
  state.rpc.call.mockImplementation(async (method, args) =>
    method === 'projects' ? projects : args.op === 'purge' ? data : { ...stats, mode: args.mode ?? 'off' },
  );
  render(<CavemanPanel />);
  await screen.findByText('500');
  for (const [picker, option] of [
    ['Project', 'Beta'],
    ['Caveman mode', 'Compact'],
  ]) {
    fireEvent.click(screen.getByRole('button', { name: picker }));
    fireEvent.click(await screen.findByRole('option', { name: option }));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: picker }) as HTMLButtonElement).disabled).toBe(false),
    );
  }
  expect(state.rpc.call).toHaveBeenCalledWith(
    'project',
    expect.objectContaining({ projectId: 'q', op: 'mode', mode: 'compact' }),
  );
  fireEvent.click(screen.getByText('Measurement details'));
  state.approval
    .mockResolvedValueOnce({ approved: false, reason: 'unavailable' })
    .mockResolvedValueOnce({ approved: true, token: 'one' });
  fireEvent.click(screen.getByText('Clear history'));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByText('Clear history'));
  await screen.findByText(/No complete samples/);
  expect(state.rpc.call).toHaveBeenLastCalledWith(
    'project',
    expect.objectContaining({ op: 'purge', projectId: 'q', token: 'one' }),
  );
});
it('recovers from failure and shows an empty Project list', async () => {
  state.rpc.call.mockRejectedValueOnce(new Error()).mockResolvedValueOnce([]);
  render(<CavemanPanel />);
  await screen.findByRole('alert');
  fireEvent.click(screen.getByText('Refresh'));
  await screen.findByText(/Add a Project/);
});
it('distinguishes unknown sizes, zero bytes and older records in keyboard-accessible details', async () => {
  const group = { tools: 1, durationMs: 80, sized: 1, failed: 0, cancelled: 0 };
  state.rpc.call.mockResolvedValueOnce(projects).mockResolvedValueOnce({
    ...data,
    tools: 3,
    sized: 2,
    bytes: 120,
    groups: [
      { ...group, category: 'commands', bytes: 120 },
      { ...group, category: 'changes', bytes: null, sized: 0, cancelled: 1 },
      { ...group, category: 'legacy', bytes: 0, failed: 1 },
    ],
  });
  render(<CavemanPanel />);
  await screen.findByText('Commands · 120 bytes');
  fireEvent.click(screen.getByText('File changes · Size unknown'));
  expect(screen.getByText('0 failed · 1 cancelled').closest('details')?.open).toBe(true);
  expect(screen.getByText('Earlier observations · 0 bytes')).toBeTruthy();
  expect(screen.getByText('1 failed or cancelled')).toBeTruthy();
});

it('previews every reducer locally, shows exact source and never sends pasted output to RPC', async () => {
  const calls = state.rpc.call;
  calls
    .mockResolvedValueOnce(projects)
    .mockResolvedValueOnce({
      ...data,
      mode: 'compact',
      compression: { calls: 2, compacted: 1, inputBytes: 8000, outputBytes: 450, recoveredBytes: 600 },
    });
  render(<CavemanPanel />);
  const preview = await screen.findByLabelText('Output preview');
  expect(screen.getByText(/1 of 2 piped/)).toBeTruthy();
  expect(preview.textContent).toContain('FAIL session');
  expect(preview.textContent).not.toContain('parser-54');
  fireEvent.click(screen.getByText('Original'));
  expect(preview.textContent).toContain('parser-54');
  fireEvent.click(screen.getByText('Summary'));
  for (const [name, signal] of [
    ['Logs', 'worker.ts'],
    ['Search', 'src/app.ts'],
    ['Diff', 'return true'],
  ]) {
    fireEvent.click(screen.getByRole('button', { name: 'Output format' }));
    fireEvent.click(await screen.findByRole('option', { name }));
    expect(preview.textContent).toContain(signal);
  }
  fireEvent.click(screen.getByText('Paste text'));
  const input = screen.getByLabelText('Text to preview');
  fireEvent.change(input, { target: { value: 'private output' } });
  expect(screen.getByLabelText('Output preview').textContent).toBe('private output');
  fireEvent.change(input, { target: { value: 'a\0b' } });
  expect(screen.getByRole('alert')).toBeTruthy();
  fireEvent.click(screen.getByText('Use sample'));
  expect(screen.getByLabelText('Output preview').textContent).toContain('return true');
  expect(calls).toHaveBeenCalledTimes(2);
});
