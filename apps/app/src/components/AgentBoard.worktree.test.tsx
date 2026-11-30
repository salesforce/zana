// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionBoardProjection } from '@zana-ai/zcc-domain/product';

vi.mock('../hooks/useHosts.js', () => ({ useHosts: () => [] }));
vi.mock('../hooks/useCompactLayout.js', () => ({ useCompactLayout: () => false }));
vi.mock('../lib/product-client.js', () => ({ product: { terminals: {}, threads: {} } }));
vi.mock('../lib/gitInfo.js', () => ({ useSessionGit: () => null }));

import { AgentBoardLanes, formatDuration } from './AgentBoard.js';
import { useData, useUi } from '../store.js';

const worktreeAction = vi.fn();

const execution = {
  executionId: 'exec-1',
  projectId: 'p',
  jobTitle: 'Ship it',
  state: 'RUNNING',
  stateVersion: 3,
  createdAt: 1,
  updatedAt: 2,
  retainedWorktree: { path: '/tmp/wt', disposition: 'retained' }
} as unknown as ExecutionBoardProjection;

function openMenu() {
  render(<MemoryRouter><AgentBoardLanes cards={[]} executions={[execution]} onInspect={vi.fn()} /></MemoryRouter>);
  fireEvent.contextMenu(screen.getByText('Ship it').closest('button')!);
}

describe('AgentBoard retained worktree context actions', () => {
  let pushToast: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    worktreeAction.mockReset();
    pushToast = vi.fn();
    useUi.setState({ pushToast } as never);
    (window as unknown as { cc: unknown }).cc = { executionBoard: { worktreeAction } };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.confirm = vi.fn(() => true);
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('Leave worktree sends the action with the current state version', async () => {
    worktreeAction.mockResolvedValue({ ok: true });
    openMenu();
    fireEvent.click(screen.getByText('Leave worktree'));
    await waitFor(() => expect(worktreeAction).toHaveBeenCalledWith('p', 'exec-1', 3, 'leave'));
    expect(pushToast).not.toHaveBeenCalled();
  });

  it('toasts a rejected result', async () => {
    worktreeAction.mockResolvedValue({ ok: false, code: 'STALE', message: 'state changed' });
    openMenu();
    fireEvent.click(screen.getByText('Leave worktree'));
    await waitFor(() => expect(pushToast).toHaveBeenCalledWith('Squad worktree action failed: state changed', 'error'));
  });

  it('toasts an IPC rejection from Leave instead of leaving it unhandled', async () => {
    worktreeAction.mockRejectedValue(new Error('ipc down'));
    openMenu();
    fireEvent.click(screen.getByText('Leave worktree'));
    await waitFor(() => expect(pushToast).toHaveBeenCalledWith('Squad worktree action failed: ipc down', 'error'));
  });

  it('toasts a non-Error IPC rejection from Delete after confirmation', async () => {
    worktreeAction.mockRejectedValue('boom');
    openMenu();
    fireEvent.click(screen.getByText('Delete worktree'));
    await waitFor(() => expect(pushToast).toHaveBeenCalledWith('Squad worktree action failed: boom', 'error'));
    expect(worktreeAction).toHaveBeenCalledWith('p', 'exec-1', 3, 'delete');
  });

  it('does nothing when Delete is not confirmed', () => {
    window.confirm = vi.fn(() => false);
    openMenu();
    fireEvent.click(screen.getByText('Delete worktree'));
    expect(worktreeAction).not.toHaveBeenCalled();
  });

  it('falls back to the error code when a rejected result has no message', async () => {
    worktreeAction.mockResolvedValue({ ok: false, code: 'STALE' });
    openMenu();
    fireEvent.click(screen.getByText('Leave worktree'));
    await waitFor(() => expect(pushToast).toHaveBeenCalledWith('Squad worktree action failed: STALE', 'error'));
  });

  it('keeps the destructive close action off the menu for an active run', () => {
    openMenu();
    expect(screen.getByRole('button', { name: 'Stop Squad run' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close run and agents…' })).toBeNull();
  });

  function finishedRun(dismiss: ReturnType<typeof vi.fn>) {
    (window as unknown as { cc: unknown }).cc = { executionBoard: { worktreeAction, dismiss } };
    const finished = { ...execution, state: 'COMPLETED' as const, retainedWorktree: undefined };
    const onDismissExecution = vi.fn();
    render(<MemoryRouter><AgentBoardLanes cards={[]} executions={[finished]} onInspect={vi.fn()} onDismissExecution={onDismissExecution} /></MemoryRouter>);
    return { onDismissExecution, trigger: screen.getByRole('button', { name: 'Run actions for Ship it' }) };
  }

  it('offers a keyboard-accessible run menu and closes the agents only after confirmation', async () => {
    const dismiss = vi.fn().mockResolvedValue({ ok: true, value: { dismissedSessionIds: ['worker-1'] } });
    const dismissTerminals = vi.spyOn(useData.getState(), 'dismissTerminals').mockImplementation(() => undefined);
    const { onDismissExecution, trigger } = finishedRun(dismiss);
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Inspect details' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    expect(screen.queryByRole('button', { name: 'Leave worktree' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close run and agents…' }));
    const dialog = screen.getByRole('dialog', { name: 'Close run and agents?' });
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancel);
    expect(dialog.textContent).toContain('removes the run from Agents and Squads');
    fireEvent.click(cancel);
    expect(document.activeElement).toBe(trigger);
    expect(dismiss).not.toHaveBeenCalled();
    expect(onDismissExecution).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Close run and agents…' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close run and agents' }));
    await waitFor(() => expect(onDismissExecution).toHaveBeenCalledWith('exec-1'));
    expect(dismiss).toHaveBeenCalledExactlyOnceWith('p', 'exec-1');
    expect(dismissTerminals).toHaveBeenCalledWith(['worker-1']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the run menu open for interaction and closes it from the trigger or outside', () => {
    const { trigger } = finishedRun(vi.fn());
    fireEvent.click(trigger);
    const inspect = screen.getByRole('button', { name: 'Inspect details' });
    fireEvent.keyDown(inspect, { key: 'Tab' });
    fireEvent.mouseDown(inspect);
    fireEvent.mouseDown(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(trigger);
    fireEvent.blur(screen.getByRole('button', { name: 'Inspect details' }), { relatedTarget: document.body });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(trigger);
    fireEvent.mouseDown(document.body);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('preserves right-click access and keeps a failed close available for retry', async () => {
    const dismiss = vi.fn()
      .mockRejectedValueOnce(new Error('IPC unavailable'))
      .mockResolvedValueOnce({ ok: false, code: 'NOT_ALLOWED' })
      .mockRejectedValueOnce('Connection interrupted')
      .mockResolvedValueOnce({ ok: true, value: { dismissedSessionIds: [] } });
    const { onDismissExecution } = finishedRun(dismiss);
    fireEvent.contextMenu(screen.getByText('Ship it').closest('button')!);
    fireEvent.click(screen.getByRole('button', { name: 'Close run and agents…' }));
    const close = within(screen.getByRole('dialog')).getByRole('button', { name: 'Close run and agents' });
    fireEvent.click(close);
    expect(screen.getByRole('button', { name: 'Closing…' }).hasAttribute('disabled')).toBe(true);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('IPC unavailable'));
    expect(onDismissExecution).not.toHaveBeenCalled();
    fireEvent.click(close);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('NOT_ALLOWED'));
    expect(onDismissExecution).not.toHaveBeenCalled();
    fireEvent.click(close);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Connection interrupted'));
    fireEvent.click(close);
    await waitFor(() => expect(onDismissExecution).toHaveBeenCalledWith('exec-1'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('formatDuration', () => {
  it('returns 0s for non-finite input and formats seconds, minutes and hours', () => {
    expect(formatDuration(Number.NaN)).toBe('0s');
    expect(formatDuration(5_000)).toBe('5s');
    expect(formatDuration(125_000)).toBe('2m 5s');
    expect(formatDuration(3_725_000)).toMatch(/^1h/);
  });
});
