// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const h = vi.hoisted(() => ({
  friendly: true,
  restartTerminal: vi.fn(),
  pushToast: vi.fn(),
  inspectAgentSession: vi.fn()
}));

vi.mock('../store.js', () => {
  const state = () => ({
    cliFriendlyModeEnabled: h.friendly,
    restartTerminal: h.restartTerminal,
    pushToast: h.pushToast,
    projects: [{ id: 'p1' }],
    idleAttentionSensitivity: 'balanced',
    closingFollowupIds: new Set<string>(),
    closeWrapUpEnabled: false,
    closeTerminal: vi.fn(),
    terminals: {}
  });
  const useData = Object.assign((sel: (s: ReturnType<typeof state>) => unknown) => sel(state()), { getState: state });
  const useUi = Object.assign((sel: (s: ReturnType<typeof state>) => unknown) => sel(state()), { getState: state });
  return { useData, useUi, useIdleTriage: () => undefined };
});
vi.mock('../lib/inspect-session.js', () => ({ inspectAgentSession: h.inspectAgentSession }));

import { AgentCardMenu } from './agentCardActions.js';

function renderMenu() {
  const card = {
    projectId: 'p1',
    state: 'idle',
    session: { id: 's1', title: 'Done', status: 'exited', profile: 'claude-code' }
  } as never;
  return render(
    <MemoryRouter>
      <AgentCardMenu menu={{ card, x: 0, y: 0 }} setMenu={() => {}} actions={{} as never} />
    </MemoryRouter>
  );
}

describe('AgentCardMenu finished card with CLI-friendly mode', () => {
  beforeEach(() => {
    h.friendly = true;
    h.restartTerminal.mockReset();
    h.pushToast.mockReset();
    h.inspectAgentSession.mockReset();
  });
  afterEach(cleanup);

  it('shows Open without Restart and Open resumes into the new session', async () => {
    h.restartTerminal.mockResolvedValue({ id: 's2' });
    renderMenu();
    expect(screen.queryByText('View')).toBeNull();
    expect(screen.queryByText('Restart')).toBeNull();
    fireEvent.click(screen.getByText('Open'));
    await waitFor(() => expect(h.inspectAgentSession).toHaveBeenCalled());
    expect(h.restartTerminal).toHaveBeenCalledWith('s1', 'p1');
    expect(h.inspectAgentSession.mock.calls[0]?.[0]).toBe('s2');
    expect(h.inspectAgentSession.mock.calls[0]?.[1]).toBe('p1');
  });

  it('toasts when the resume throws', async () => {
    h.restartTerminal.mockRejectedValue(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderMenu();
    fireEvent.click(screen.getByText('Open'));
    await waitFor(() => expect(h.pushToast).toHaveBeenCalledWith('Could not resume the agent', 'error'));
    expect(h.inspectAgentSession).not.toHaveBeenCalled();
  });

  it('keeps View and Restart with the setting off', () => {
    h.friendly = false;
    renderMenu();
    expect(screen.getByText('View')).toBeTruthy();
    expect(screen.getByText('Restart')).toBeTruthy();
  });
});
