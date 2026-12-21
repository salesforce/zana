// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionBoardProjection } from '@zana-ai/zcc-domain/product';

vi.mock('../hooks/useHosts.js', () => ({ useHosts: () => [] }));
vi.mock('../hooks/useCompactLayout.js', () => ({ useCompactLayout: () => false }));
vi.mock('../lib/product-client.js', () => ({ product: { terminals: {}, threads: {} } }));
vi.mock('../lib/gitInfo.js', () => ({ useSessionGit: () => null }));

import { AgentBoardLanes } from './AgentBoard.js';
import { useUi } from '../store.js';

const stop = vi.fn();
const execution = {
  executionId: 'exec-1', projectId: 'p', jobTitle: 'Ship it', state: 'RUNNING', stateVersion: 3, createdAt: 1, updatedAt: 2
} as unknown as ExecutionBoardProjection;

function clickStop() {
  render(<MemoryRouter><AgentBoardLanes cards={[]} executions={[execution]} onInspect={vi.fn()} /></MemoryRouter>);
  fireEvent.contextMenu(screen.getByText('Ship it').closest('button')!);
  fireEvent.click(screen.getByRole('button', { name: 'Stop Squad run' }));
}

describe('AgentBoard context-menu Stop Squad run', () => {
  let pushToast: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    stop.mockReset();
    pushToast = vi.fn();
    useUi.setState({ pushToast } as never);
    (window as unknown as { cc: unknown }).cc = { executionBoard: { stop } };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.confirm = vi.fn(() => true);
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('does not toast or confirm after a clean stop', async () => {
    stop.mockResolvedValue({ ok: true });
    clickStop();
    await waitFor(() => expect(stop).toHaveBeenCalledWith('p', 'exec-1', 3));
    expect(window.confirm).not.toHaveBeenCalled();
    expect(pushToast).not.toHaveBeenCalled();
  });

  it('force-stops after CANCEL_INCOMPLETE when the user confirms', async () => {
    stop.mockResolvedValueOnce({ ok: false, code: 'CANCEL_INCOMPLETE', message: 'Team sessions are still closing' })
      .mockResolvedValueOnce({ ok: true });
    clickStop();
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
    expect(stop).toHaveBeenLastCalledWith('p', 'exec-1', 3, true);
    expect((window.confirm as ReturnType<typeof vi.fn>).mock.calls[0][0]).toContain('Team sessions are still closing');
    expect(pushToast).not.toHaveBeenCalled();
  });

  it('falls back to a default confirm message when none is supplied', async () => {
    stop.mockResolvedValueOnce({ ok: false, code: 'CANCEL_INCOMPLETE' }).mockResolvedValueOnce({ ok: true });
    clickStop();
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
    expect((window.confirm as ReturnType<typeof vi.fn>).mock.calls[0][0]).toContain('Team sessions are still closing.');
  });

  it('does not force-stop when the confirmation is declined', async () => {
    window.confirm = vi.fn(() => false);
    stop.mockResolvedValue({ ok: false, code: 'CANCEL_INCOMPLETE', message: 'closing' });
    clickStop();
    await waitFor(() => expect(window.confirm).toHaveBeenCalled());
    expect(stop).toHaveBeenCalledTimes(1);
    expect(pushToast).not.toHaveBeenCalled();
  });

  it('toasts when the forced stop fails', async () => {
    stop.mockResolvedValueOnce({ ok: false, code: 'CANCEL_INCOMPLETE' })
      .mockResolvedValueOnce({ ok: false, code: 'STALE', message: 'state changed' });
    clickStop();
    await waitFor(() => expect(pushToast).toHaveBeenCalledWith('Squad control failed: state changed', 'error'));
  });

  it('falls back to the code when the forced stop has no message', async () => {
    stop.mockResolvedValueOnce({ ok: false, code: 'CANCEL_INCOMPLETE' }).mockResolvedValueOnce({ ok: false, code: 'STALE' });
    clickStop();
    await waitFor(() => expect(pushToast).toHaveBeenCalledWith('Squad control failed: STALE', 'error'));
  });

  it('toasts other failure codes without offering force-stop', async () => {
    stop.mockResolvedValue({ ok: false, code: 'NOT_ALLOWED', message: 'nope' });
    clickStop();
    await waitFor(() => expect(pushToast).toHaveBeenCalledWith('Squad control failed: nope', 'error'));
    expect(window.confirm).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('toasts a thrown Error and a non-Error rejection', async () => {
    stop.mockRejectedValueOnce(new Error('ipc down'));
    clickStop();
    await waitFor(() => expect(pushToast).toHaveBeenCalledWith('Squad control failed: ipc down', 'error'));
    cleanup();
    stop.mockRejectedValueOnce('Connection interrupted');
    clickStop();
    await waitFor(() => expect(pushToast).toHaveBeenCalledWith('Squad control failed: Connection interrupted', 'error'));
  });
});
