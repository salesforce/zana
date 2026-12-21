/**
 * @vitest-environment happy-dom
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionBoardSnapshot } from '@zana-ai/zcc-domain/product';
import { buildJobDetailsText, chosenRouteText, ExecutionJobDetails } from './ExecutionJobDetails.js';
import { useUi } from '../store';
import { choosePicklistValue } from '../../../../scripts/testing/picklist.js';

const baseSnapshot: ExecutionBoardSnapshot = {
  execution: {
    executionId: 'execution-1', projectId: 'project-1', teamId: 'team-1', jobTitle: 'Ship', state: 'BLOCKED', attempt: 1,
    stateVersion: 2, createdAt: 1, updatedAt: 2, sources: [], blockers: [{ id: 'blocker-1', resolved: false, deliveryState: 'DELIVERED' }], recoveryAttention: false,
    coordinator: { status: 'live', sessionId: 'session-1' },
    work: { total: 1, completed: 1, counts: { PENDING: 0, READY: 0, CLAIMED: 0, BLOCKED: 0, COMPLETED: 1, FAILED: 0, SKIPPED: 0 }, assignments: [{ workUnitId: 'unit-1', title: 'Unit', state: 'COMPLETED', slotId: 'slot-1', claimedAt: 10, progressAt: 20, leaseExpiresAt: 30 }], rosterSlotIds: [] },
    usage: { version: 1, completeness: 'partial', observationCount: 2, gapCount: 1, byRole: [{ role: 'worker' }] },
    assembledResult: { version: 1, outcome: 'success', summary: 'assembled', units: [{ id: 'unit-1', title: 'Unit', state: 'COMPLETED', result: 'visible result' }], failures: [], artifacts: [], verification: [], usage: { version: 1, completeness: 'complete', observationCount: 1, gapCount: 0, byRole: [] }, digest: `sha256:${'1'.repeat(64)}` },
    routeFitProposal: { version: 1, evaluatorVersion: 'route-fit-v1', active: false, outcome: 'success', fit: 'appropriate', reason: 'legal route', evaluatedAt: 2, samples: 2, selected: [] },
    finalSummary: 'final result', resourceBlock: { version: 1, kind: 'usage-budget', reason: 'budget exhausted', blockedAt: 2 }
  },
  events: [], nextAfter: 0, truncated: false, artifacts: [], artifactsTruncated: false
};

let clipboardWriteText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  clipboardWriteText = vi.fn(async () => ({ ok: true as const }));
  Object.defineProperty(window, 'cc', { configurable: true, value: { executionBoard: {
    snapshot: vi.fn(async () => structuredClone(baseSnapshot)), stop: vi.fn(), retry: vi.fn(), retryWork: vi.fn(),
    releaseWork: vi.fn(), reassignWork: vi.fn(), respond: vi.fn(), retryDelivery: vi.fn(), recoverTimedOut: vi.fn(), recoverRetainedSquad: vi.fn(), readArtifact: vi.fn(), relaunchMonitor: vi.fn()
  }, clipboard: { writeText: clipboardWriteText } } });
});
afterEach(() => {
  cleanup();
  useUi.setState({ toasts: [] });
});

const blockerQuestion = 'Which label should we use?';

it.each([
  ['READY', 'Reassign work', 'reassignWork'],
  ['FAILED', 'Retry work', 'retryWork']
] as const)('sends the picked worker when managing a %s assignment', async (state, action, method) => {
  const snapshot = structuredClone(baseSnapshot);
  const work = snapshot.execution.work!;
  work.assignments = [{ workUnitId: 'unit-1', title: 'Unit', state, slotId: 'writer' }];
  work.rosterSlotIds = ['writer', 'reviewer'];
  vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValue(snapshot);
  mountJob();
  fireEvent.click(await screen.findByText('Work steps', { selector: 'summary' }));
  fireEvent.click(await screen.findByText('Assignment actions'));
  const picker = screen.getByRole('button', {name: 'Assignment for Unit'});
  choosePicklistValue(picker, 'reviewer');
  fireEvent.click(screen.getByRole('button', {name: action}));
  await waitFor(() => expect(window.cc.executionBoard[method]).toHaveBeenCalledWith('project-1', 'execution-1', 2, 'unit-1', 'reviewer'));
});
type Blocker = NonNullable<ExecutionBoardSnapshot['execution']['currentBlocker']>;
type Delivery = NonNullable<Blocker['delivery']>;
const delivery = (state: Delivery['state'], retryEligible = false): Delivery => ({
  id: 'delivery-1', state, attempt: 1, maxAttempts: 8, retryEligible
});

function questionSnapshot(over: Partial<Blocker> = {}): ExecutionBoardSnapshot {
  const snapshot = structuredClone(baseSnapshot);
  snapshot.execution.currentBlocker = {
    id: 'blocker-1', workUnitId: 'unit-1', slotId: 'slot-1', question: blockerQuestion,
    options: ['About', 'About Atlas'], notice: { status: 'ACKNOWLEDGED', attempts: 1 }, ...over
  };
  return snapshot;
}

function mountJob() {
  return render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
}

describe('Squad blocker answer card', () => {
  it('resumes a collapsed reply and sends only on the modified Enter shortcut', async () => {
    vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValue(questionSnapshot());
    vi.mocked(window.cc.executionBoard.respond).mockResolvedValue({ ok: true, value: questionSnapshot({ delivery: delivery('PENDING') }).execution });
    mountJob();
    fireEvent.click(await screen.findByRole('button', { name: 'Answer' }));
    const input = screen.getByRole('textbox', { name: 'Your answer' });
    expect(input.closest('.ui-command-composer')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'Choose Atlas' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(window.cc.executionBoard.respond).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Resume answer' }));
    const restored = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(restored.value).toBe('Choose Atlas');
    fireEvent.keyDown(restored, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(window.cc.executionBoard.respond).toHaveBeenCalledExactlyOnceWith(
      'project-1', 'execution-1', 2, 'blocker-1', expect.any(String), 'Choose Atlas'));
  });

  it('accepts free text and moves through queued to delivered with the same answer', async () => {
    const awaiting = questionSnapshot();
    const queued = questionSnapshot({ delivery: delivery('PENDING') });
    queued.execution.stateVersion = 3;
    const delivered = structuredClone(queued);
    delivered.execution.stateVersion = 4;
    delivered.execution.state = 'COMPLETED';
    delete delivered.execution.currentBlocker;
    delivered.execution.blockers = [{ id: 'blocker-1', resolved: true, deliveryState: 'DELIVERED' }];
    delivered.execution.deliveries = [{
      id: 'delivery-1', blockerId: 'blocker-1', workUnitId: 'unit-1', slotId: 'slot-1',
      state: 'DELIVERED', attempt: 2, maxAttempts: 8, updatedAt: 4
    }];
    const read = vi.mocked(window.cc.executionBoard.snapshot);
    const respond = vi.mocked(window.cc.executionBoard.respond);
    const retry = vi.mocked(window.cc.executionBoard.retryDelivery);
    read.mockResolvedValue(awaiting);
    // The accepted response may return before the next board snapshot catches up.
    respond.mockResolvedValue({ ok: true, value: queued.execution });
    retry.mockImplementation(async () => {
      read.mockResolvedValue(delivered);
      return { ok: true, value: delivered.execution };
    });
    mountJob();

    const card = await screen.findByRole('region', { name: blockerQuestion });
    expect(within(card).queryByRole('textbox')).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Answer' }));
    const input = within(card).getByRole('textbox', { name: 'Your answer' });
    const send = within(card).getByRole('button', { name: 'Send answer' }) as HTMLButtonElement;
    expect(within(card).getByRole('heading').textContent).toBe(blockerQuestion);
    expect(within(card).getByText('About · About Atlas')).toBeTruthy();
    expect(within(card).queryByRole('radio')).toBeNull();
    expect(send.disabled).toBe(true);
    fireEvent.change(input, { target: { value: '🧪'.repeat(4097) } });
    expect(within(card).getByText('Your answer exceeds 16 KB.')).toBeTruthy();
    expect(send.disabled).toBe(true);
    fireEvent.change(input, { target: { value: '  Use the launch label.  ' } });
    fireEvent.click(send);

    const queuedBadge = await within(card).findByText('Answer queued');
    expect(document.activeElement).toBe(queuedBadge);
    expect(respond).toHaveBeenCalledWith('project-1', 'execution-1', 2, 'blocker-1', expect.any(String), 'Use the launch label.');
    expect(within(card).getByText('Use the launch label.')).toBeTruthy();
    expect(within(card).queryByRole('textbox')).toBeNull();
    expect(within(card).queryByText('Needs your response')).toBeNull();

    const failed = questionSnapshot({ delivery: delivery('FAILED', true) });
    failed.execution.stateVersion = 4;
    delivered.execution.stateVersion = 5;
    read.mockResolvedValue(failed);
    fireEvent.click(await within(card).findByRole('button', { name: 'Retry delivery' }, { timeout: 4500 }));
    await within(card).findByText('Answer delivered');
    expect(retry).toHaveBeenCalledWith('project-1', 'execution-1', 4, 'blocker-1', 'delivery-1');
    expect(within(card).getByText('Use the launch label.')).toBeTruthy();
    expect(within(screen.getByRole('complementary', { name: 'Run activity and diagnostics' })).getByText('2 of 8')).toBeTruthy();
  });

  it('does not attribute an answer delivered from another surface to this panel', async () => {
    const open = questionSnapshot();
    const accepted = questionSnapshot({ delivery: delivery('PENDING') });
    accepted.execution.stateVersion = 3;
    const resolved = structuredClone(accepted);
    resolved.execution.stateVersion = 4;
    delete resolved.execution.currentBlocker;
    resolved.execution.blockers = [{ id: 'blocker-1', resolved: true, deliveryState: 'DELIVERED' }];
    resolved.execution.deliveries = [{
      id: 'someone-elses-delivery', blockerId: 'blocker-1', workUnitId: 'unit-1', slotId: 'slot-1',
      state: 'DELIVERED', attempt: 1, maxAttempts: 8, updatedAt: 4
    }];
    const read = vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValue(open);
    vi.mocked(window.cc.executionBoard.respond).mockImplementation(async () => {
      read.mockResolvedValue(resolved);
      return { ok: true, value: accepted.execution };
    });
    mountJob();
    const card = await screen.findByRole('region', { name: blockerQuestion });
    fireEvent.click(within(card).getByRole('button', { name: 'Answer' }));
    fireEvent.change(within(card).getByRole('textbox'), { target: { value: 'My answer' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Send answer' }));
    await within(card).findByText('Answer delivered');
    expect(within(card).queryByText('My answer')).toBeNull();
  });

  it('shows delivery status alone for a queued answer from another surface', async () => {
    vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValue(questionSnapshot({ delivery: delivery('LEASED') }));
    mountJob();
    const card = await screen.findByRole('region', { name: blockerQuestion });
    expect(within(card).getByText('Answer queued')).toBeTruthy();
    expect(within(card).queryByText('Your answer')).toBeNull();
    expect(within(card).queryByRole('textbox')).toBeNull();
    expect(within(screen.getByRole('complementary', { name: 'Run activity and diagnostics' })).getByText('Awaiting worker acknowledgement')).toBeTruthy();
  });

  it('allows a fresh free-text answer after an exhausted retry', async () => {
    vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValue(questionSnapshot({ delivery: { ...delivery('FAILED'), error: 'Worker stopped' } }));
    mountJob();
    const card = await screen.findByRole('region', { name: blockerQuestion });
    expect(within(card).getByRole('alert').textContent).toBe('Delivery failed');
    expect(within(card).queryByRole('button', { name: 'Retry delivery' })).toBeNull();
    expect(within(screen.getByRole('complementary', { name: 'Run activity and diagnostics' })).getByText('Worker stopped')).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Write a new answer' }));
    const input = within(card).getByRole('textbox', { name: 'Your answer' });
    expect(document.activeElement).toBe(input);
    expect(within(card).getByRole('button', { name: 'Send answer' })).toBeTruthy();
  });

  it('retries a confirmed stale run revision once for the same blocker and request', async () => {
    vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValue(questionSnapshot());
    const queued = questionSnapshot({ delivery: delivery('PENDING') });
    queued.execution.stateVersion = 4;
    const respond = vi.mocked(window.cc.executionBoard.respond)
      .mockResolvedValueOnce({ ok: false, code: 'CONFLICT', message: 'stale execution state' })
      .mockResolvedValueOnce({ ok: true, value: queued.execution });
    mountJob();
    const card = await screen.findByRole('region', { name: blockerQuestion });
    fireEvent.click(within(card).getByRole('button', { name: 'Answer' }));
    fireEvent.change(within(card).getByRole('textbox'), { target: { value: 'About Atlas' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Send answer' }));
    await within(card).findByText('Answer queued');
    expect(respond).toHaveBeenCalledTimes(2);
    const requestId = respond.mock.calls[0][4];
    expect(respond).toHaveBeenNthCalledWith(2, 'project-1', 'execution-1', -1, 'blocker-1', requestId, 'About Atlas', true);
  });

  it('keeps the draft and request identity when delivery acceptance is uncertain', async () => {
    vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValue(questionSnapshot({ options: undefined, notice: undefined }));
    const respond = vi.mocked(window.cc.executionBoard.respond).mockRejectedValue(new Error('connection closed'));
    mountJob();
    const card = await screen.findByRole('region', { name: blockerQuestion });
    expect(within(card).queryByText('Suggested answers')).toBeNull();
    expect(screen.queryByText('Delivery details')).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Answer' }));
    const input = within(card).getByRole('textbox', { name: 'Your answer' }) as HTMLTextAreaElement;
    const send = within(card).getByRole('button', { name: 'Send answer' }) as HTMLButtonElement;
    fireEvent.change(input, { target: { value: 'About Atlas' } });
    fireEvent.click(send);
    await waitFor(() => expect(send.disabled).toBe(false));
    expect(input.value).toBe('About Atlas');
    fireEvent.click(send);
    await waitFor(() => expect(respond).toHaveBeenCalledTimes(2));
    expect(respond.mock.calls[0][4]).toBe(respond.mock.calls[1][4]);
  });

  it('shows an answer recorded when a decision resolves without worker delivery', async () => {
    const open = questionSnapshot();
    const resolved = structuredClone(open);
    delete resolved.execution.currentBlocker;
    resolved.execution.stateVersion = 3;
    resolved.execution.blockers = [{ id: 'blocker-1', resolved: true }];
    const read = vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValue(open);
    vi.mocked(window.cc.executionBoard.respond).mockImplementation(async () => {
      read.mockResolvedValue(resolved);
      return { ok: true, value: resolved.execution };
    });
    mountJob();

    const card = await screen.findByRole('region', { name: blockerQuestion });
    fireEvent.click(within(card).getByRole('button', { name: 'Answer' }));
    fireEvent.change(within(card).getByRole('textbox'), { target: { value: 'Proceed' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Send answer' }));
    await within(card).findByText('Answer recorded');
    expect(within(card).getByText('Proceed')).toBeTruthy();
    expect(within(card).queryByText('Answer delivered')).toBeNull();
  });

  it('keeps questions handled by the coordinator out of the human reply field', async () => {
    vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValue(questionSnapshot({ audience: 'coordinator' }));
    mountJob();
    const card = await screen.findByRole('region', { name: blockerQuestion });
    expect(within(card).getByText('Coordinator deciding')).toBeTruthy();
    expect(within(card).queryByRole('textbox')).toBeNull();
  });
});

describe('ExecutionJobDetails phase 5 projection', () => {
  it('renders usage, assembled result, route fit, and final summary from projection', async () => {
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    expect(await screen.findByText(/Attribution: partial · Observations 2 · Gaps 1/)).toBeTruthy();
    expect(screen.getByText(/worker: input unknown · output unknown.*provider-reported cost unknown/)).toBeTruthy();
    expect(screen.getByText('visible result')).toBeTruthy();
    expect(screen.getByText(/appropriate · legal route · inactive proposal/)).toBeTruthy();
    expect(screen.getByText('final result')).toBeTruthy();
  });

  it('identifies available cost as provider-reported', async () => {
    const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    snapshot.execution.usage!.byRole[0].providerCostUsd = 0.0123;
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(snapshot);

    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);

    expect(await screen.findByText(/worker: input unknown · output unknown.*provider-reported cost \$0\.0123/)).toBeTruthy();
  });

  it('offers recovery only for blocker timeouts and keeps terminal response disabled', async () => {
    const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    snapshot.execution.state = 'STOPPED';
    snapshot.execution.timeoutReason = 'unresolved-blocker';
    snapshot.execution.currentBlocker = {
      id: 'blocker-1', workUnitId: 'unit-1', slotId: 'slot-1', question: 'Need a decision',
      notice: { status: 'ACKNOWLEDGED', attempts: 2, inboxItemId: 'inbox-1' }
    };
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(snapshot);
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    const recover = await screen.findByRole('button', { name: 'Recover timed-out run' });
    expect(screen.getByText(/Timed out while waiting for this blocker/)).toBeTruthy();
    expect(screen.getByText('Delivery details').closest('details')?.open).toBe(false);
    expect(screen.getByText('Inbox notice')).toBeTruthy();
    expect(screen.getByText('inbox-1')).toBeTruthy();
    fireEvent.click(recover);
    await waitFor(() => expect(window.cc.executionBoard.recoverTimedOut).toHaveBeenCalledWith('project-1', 'execution-1', 2, expect.any(String)));
    expect(screen.queryByRole('button', { name: 'Send answer' })).toBeNull();
  });

  it('scrolls an open blocker into view once, and never for a closed run', async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
    const open: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    open.execution.currentBlocker = { id: 'blocker-open', workUnitId: 'unit-1', slotId: 'slot-1', question: 'Which color?', waitingSince: Date.now() - 360_000 };
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(open);
    const { unmount } = render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    await screen.findByText('Which color?');
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('execution-blocker-wait').textContent).toMatch(/^Waiting 6m/);
    unmount();

    scrollIntoView.mockClear();
    const closed: ExecutionBoardSnapshot = structuredClone(open);
    closed.execution.state = 'STOPPED';
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(closed);
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    await screen.findByText('Which color?');
    expect(scrollIntoView).not.toHaveBeenCalled();
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  const timedOut = (timeoutRecovery?: { available: boolean; reason?: string }): ExecutionBoardSnapshot => {
    const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    snapshot.execution.state = 'STOPPED';
    snapshot.execution.timeoutReason = 'unresolved-blocker';
    if (timeoutRecovery) snapshot.execution.timeoutRecovery = timeoutRecovery;
    return snapshot;
  };

  it('enables timeout recovery for read-only and no-work-unit runs', async () => {
    for (const recovery of [{ available: true }, undefined]) {
      (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(timedOut(recovery));
      const view = render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
      const button = await screen.findByRole('button', { name: 'Recover timed-out run' }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
      expect(screen.queryByText(/Cannot recover/)).toBeNull();
      view.unmount();
    }
  });

  it('disables timeout recovery with a visible reason for mutating work', async () => {
    const reason = 'recovery requires durable provenance for unfinished mutating work';
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(timedOut({ available: false, reason }));
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    const button = await screen.findByRole('button', { name: 'Recover timed-out run' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toBe(reason);
    const text = screen.getByText(`Cannot recover: ${reason}`);
    expect(button.getAttribute('aria-describedby')).toBe(text.id);
    fireEvent.click(button);
    expect(window.cc.executionBoard.recoverTimedOut).not.toHaveBeenCalled();
  });

  it('falls back to a generic reason when the blocked projection has none', async () => {
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(timedOut({ available: false }));
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    expect(await screen.findByText('Cannot recover: recovery is not allowed for this run')).toBeTruthy();
  });

  it('shows the backend RECOVERY_NOT_ALLOWED message when recovery is still attempted', async () => {
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(timedOut({ available: true }));
    (window.cc.executionBoard.recoverTimedOut as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false, code: 'RECOVERY_NOT_ALLOWED', message: 'recovery requires durable provenance for completed mutating work'
    });
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Recover timed-out run' }));
    await waitFor(() => expect(useUi.getState().toasts.some((t) =>
      t.message === 'Squad control failed: recovery requires durable provenance for completed mutating work' && t.kind === 'error')).toBe(true));
  });

  it('shows linked successor instead of offering duplicate timeout recovery', async () => {
    const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    snapshot.execution.state = 'STOPPED';
    snapshot.execution.timeoutReason = 'unresolved-blocker';
    snapshot.execution.successorExecutionId = 'execution-successor';
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(snapshot);
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);

    expect(await screen.findByText('Recovered successor: execution-successor')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Recover timed-out run' })).toBeNull();
  });

  it('relaunches retained plans only when the main projection allows it', async () => {
    const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    snapshot.execution.state = 'FAILED';
    snapshot.execution.currentBlocker = undefined;
    snapshot.execution.recovery = { status: 'terminal', actions: {
      freshPlan: { available: true },
      exactNative: { available: false, restorableSlots: 0, reason: 'NO_RESTORABLE_SLOTS' }
    } };
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(snapshot);
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Relaunch Squad from retained plan' }));
    await waitFor(() => expect(window.cc.executionBoard.recoverRetainedSquad).toHaveBeenCalledWith('project-1', 'execution-1', 2, 'fresh-plan'));
    expect(screen.queryByRole('button', { name: 'Resume existing Squad' })).toBeNull();
  });

  it('renders exact-native recovery from main capability, including unavailable explanation', async () => {
    const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    snapshot.execution.state = 'FAILED';
    snapshot.execution.recovery = { status: 'terminal', actions: {
      freshPlan: { available: true },
      exactNative: { available: true, restorableSlots: 2 }
    } };
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(snapshot);
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Resume existing Squad' }));
    await waitFor(() => expect(window.cc.executionBoard.recoverRetainedSquad).toHaveBeenCalledWith('project-1', 'execution-1', 2, 'exact-native'));

    snapshot.execution.recovery.actions.exactNative = { available: false, restorableSlots: 2, reason: 'NATIVE_RESTORE_UNAVAILABLE' };
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(snapshot);
    cleanup();
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    const unavailable = await screen.findByRole('button', { name: 'Resume existing Squad' });
    expect((unavailable as HTMLButtonElement).disabled).toBe(true);
    expect(unavailable.getAttribute('title')).toBe('Existing Squad sessions cannot be restored on this device.');
  });

  it('explains partial restore with N of M copy and disables Resume', async () => {
    const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    snapshot.execution.state = 'FAILED';
    snapshot.execution.recovery = { status: 'terminal', actions: {
      freshPlan: { available: true },
      exactNative: { available: false, restorableSlots: 1, totalSlots: 3, reason: 'PARTIAL_RESTORE' }
    } };
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(snapshot);
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    const blocked = await screen.findByRole('button', { name: 'Resume existing Squad' });
    expect((blocked as HTMLButtonElement).disabled).toBe(true);
    expect(blocked.getAttribute('title')).toBe('Only 1 of 3 agents can be resumed. Use Relaunch Squad from retained plan.');
  });

  it('offers native recovery after a failed replacement when main retains a usable snapshot', async () => {
    const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    snapshot.execution.state = 'FAILED';
    snapshot.execution.attempt = 2;
    snapshot.execution.recovery = { status: 'terminal', actions: {
      freshPlan: { available: true },
      exactNative: { available: true, restorableSlots: 1 }
    } };
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(snapshot);
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Resume existing Squad' }));
    await waitFor(() => expect(window.cc.executionBoard.recoverRetainedSquad).toHaveBeenCalledWith('project-1', 'execution-1', 2, 'exact-native'));
  });

  it('explains why plan-correction cancellation cannot resume and offers no enabled recovery', async () => {
    const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    snapshot.execution.state = 'STOPPED';
    snapshot.execution.timeoutReason = 'plan-correction-cancelled';
    snapshot.execution.currentBlocker = undefined;
    snapshot.execution.recovery = { status: 'terminal', actions: {
      freshPlan: { available: false, reason: 'RECOVERY_NOT_ALLOWED' },
      exactNative: { available: false, restorableSlots: 0, reason: 'RECOVERY_NOT_ALLOWED' }
    } };
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(snapshot);
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);

    await screen.findByText('final result');
    expect(screen.queryByRole('button', { name: 'Relaunch Squad from retained plan' })).toBeNull();
    const resume = screen.getAllByRole('button', { name: 'Resume existing Squad' });
    expect(resume).toHaveLength(1);
    expect((resume[0] as HTMLButtonElement).disabled).toBe(true);
    expect(resume[0].getAttribute('title')).toBe('Cancelled at plan correction. Start a new Squad to try again.');
    expect(resume[0].classList.contains('primary')).toBe(true);
    const reason = screen.getByText('Cancelled at plan correction. Start a new Squad to try again.');
    expect(resume[0].getAttribute('aria-describedby')).toBe(reason.id);
  });

  it('links each mounted instance to its own recovery reason', async () => {
    const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    snapshot.execution.state = 'STOPPED';
    snapshot.execution.timeoutReason = 'plan-correction-cancelled';
    snapshot.execution.currentBlocker = undefined;
    snapshot.execution.recovery = { status: 'terminal', actions: {
      freshPlan: { available: false, reason: 'RECOVERY_NOT_ALLOWED' },
      exactNative: { available: false, restorableSlots: 0, reason: 'RECOVERY_NOT_ALLOWED' }
    } };
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(snapshot);
    render(<>
      <ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />
      <ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />
    </>);

    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Resume existing Squad' })).toHaveLength(2));
    const buttons = screen.getAllByRole('button', { name: 'Resume existing Squad' });
    const reasons = screen.getAllByText('Cancelled at plan correction. Start a new Squad to try again.');
    expect(reasons).toHaveLength(2);
    expect(reasons[0].id).not.toBe(reasons[1].id);
    expect(buttons.map((button) => button.getAttribute('aria-describedby'))).toEqual(reasons.map((reason) => reason.id));
  });

  it('does not show the cancelled-correction explanation once a successor exists', async () => {
    const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    snapshot.execution.state = 'STOPPED';
    snapshot.execution.timeoutReason = 'plan-correction-cancelled';
    snapshot.execution.successorExecutionId = 'execution-successor';
    snapshot.execution.currentBlocker = undefined;
    snapshot.execution.recovery = { status: 'terminal', actions: {
      freshPlan: { available: false, reason: 'RECOVERY_NOT_ALLOWED' },
      exactNative: { available: false, restorableSlots: 0, reason: 'RECOVERY_NOT_ALLOWED' }
    } };
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(snapshot);
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);

    await screen.findByText('final result');
    expect(screen.queryByRole('button', { name: 'Resume existing Squad' })).toBeNull();
  });

  it.each([
    [true, false, 'Working'], [true, true, 'Needs you'], [false, false, 'Assigned']
  ] as const)('shows activity for the claimed Modern seat (active %s, pending %s)', async (active, hasPendingInteraction, label) => {
    const snap = structuredClone(baseSnapshot);
    snap.execution.state = 'RUNNING';
    snap.execution.work!.assignments[0]!.state = 'CLAIMED';
    snap.execution.modernMembers = [{
      threadId: 'hidden', personaId: 'writer', slotId: 'slot-1', role: 'worker', live: true, active, hasPendingInteraction
    }];
    vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValue(snap);
    mountJob();
    const progress = within(await screen.findByRole('region', { name: 'Run progress' }));
    expect(progress.getByText(label)).toBeTruthy();
    expect(screen.queryByText('Coordinator disconnected')).toBeNull();
  });

  it('summarizes active work, scopes acknowledgement to the worker and confirms release', async () => {
    const snap = structuredClone(baseSnapshot);
    const work = snap.execution.work!;
    Object.assign(snap.execution, { state: 'RUNNING', resourceBlock: undefined, recoveryAttention: true, recovery: { status: 'available' },
      deliveries: [{ workUnitId: 'u0', slotId: 'writer', state: 'DELIVERED', updatedAt: 100 },
        { workUnitId: 'u1', slotId: 'other', state: 'DELIVERED', updatedAt: 200 }] });
    work.assignments = Array.from({ length: 4 }, (_, i) => ({
      workUnitId: 'u' + i, title: 'Task ' + i, state: 'CLAIMED', slotId: 'writer', dependencies: []
    }));
    work.total = 4;
    work.completed = 0;
    vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValue(snap);
    vi.mocked(window.cc.executionBoard.releaseWork).mockResolvedValue({ ok: true, value: snap.execution });
    mountJob();
    const progress = within(await screen.findByRole('region', { name: 'Run progress' }));
    expect(progress.getByText('Current steps')).toBeTruthy();
    expect(progress.getAllByText(/acknowledged the answer/)).toHaveLength(1);
    expect(progress.queryByText('Task 3')).toBeNull();
    expect(progress.getByText('1 more in Work steps.')).toBeTruthy();
    expect(screen.getByText('Coordinator disconnected')).toBeTruthy();
    expect(screen.getByText(/replacement credential/).closest('details')?.open).toBe(false);
    fireEvent.click(screen.getByText('Work steps', { selector: 'summary' }));
    fireEvent.click(screen.getAllByText('Assignment actions')[3]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Release work…' }).at(-1)!);
    const dialog = within(screen.getByRole('dialog', { name: 'Release this assignment?' }));
    expect(dialog.getByText(/Task 3/)).toBeTruthy();
    expect(window.cc.executionBoard.releaseWork).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Release work' }));
    await waitFor(() => expect(window.cc.executionBoard.releaseWork).toHaveBeenCalledExactlyOnceWith('project-1', 'execution-1', 2, 'u3'));
  });

  it('keeps stop outside the header, confirms it and hides generic retry for resource blocks', async () => {
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    const stop = await screen.findByRole('button', { name: 'Stop run…', exact: true });
    expect(stop.closest('aside')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close details' }).closest('header')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('budget exhausted');
    fireEvent.click(stop);
    expect(window.cc.executionBoard.stop).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(stop);
    fireEvent.click(screen.getByRole('button', { name: 'Stop run' }));
    expect(window.cc.executionBoard.stop).toHaveBeenCalledExactlyOnceWith('project-1', 'execution-1', 2);
    expect(screen.queryByRole('button', { name: 'Retry Squad run' })).toBeNull();
  });

  it('offers Force stop only after Stop cannot verify the sessions closed, and confirms first (#1180)', async () => {
    const stop = vi.mocked(window.cc.executionBoard.stop);
    stop.mockResolvedValueOnce({ ok: false, code: 'CANCEL_INCOMPLETE', message: 'CANCEL_INCOMPLETE: Team sessions are still closing: worker-1' });
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    expect(screen.queryByTestId('execution-stop-incomplete')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Stop run…', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop run', exact: true }));
    const alert = await screen.findByTestId('execution-stop-incomplete');
    expect(alert.textContent).toContain('worker-1');
    expect(stop).toHaveBeenLastCalledWith('project-1', 'execution-1', 2);

    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal('confirm', confirm);
    window.confirm = confirm;
    stop.mockResolvedValueOnce({ ok: true, value: {} as never });
    fireEvent.click(screen.getByRole('button', { name: 'Force stop' }));
    expect(stop).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Force stop' }));
    await waitFor(() => expect(stop).toHaveBeenLastCalledWith('project-1', 'execution-1', 2, true));
    await waitFor(() => expect(screen.queryByTestId('execution-stop-incomplete')).toBeNull());
    expect(confirm).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it('clears the stop-incomplete banner when the details switch to another run (#1180)', async () => {
    vi.mocked(window.cc.executionBoard.stop).mockResolvedValueOnce({ ok: false, code: 'CANCEL_INCOMPLETE', message: 'Team sessions are still closing: worker-1' });
    const view = render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop run…', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop run', exact: true }));
    await screen.findByTestId('execution-stop-incomplete');
    view.rerender(<ExecutionJobDetails projectId="project-1" executionId="execution-2" onClose={() => {}} />);
    await waitFor(() => expect(screen.queryByTestId('execution-stop-incomplete')).toBeNull());
  });

  it('lets a STOPPED or FAILED run re-run teardown and force stop, but not a COMPLETED one (#1180)', async () => {
    const stop = vi.mocked(window.cc.executionBoard.stop);
    for (const state of ['COMPLETED', 'STOPPED', 'FAILED'] as const) {
      cleanup();
      stop.mockReset();
      const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
      snapshot.execution.state = state;
      snapshot.execution.currentBlocker = undefined;
      (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(snapshot);
      render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
      await screen.findByTestId('execution-run-state');
      if (state === 'COMPLETED') {
        expect(screen.queryByRole('button', { name: 'Close leftover sessions' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Stop run…' })).toBeNull();
        continue;
      }
      stop.mockResolvedValueOnce({ ok: false, code: 'CANCEL_INCOMPLETE', message: 'Team sessions are still closing: worker-1' });
      fireEvent.click(screen.getByRole('button', { name: 'Close leftover sessions' }));
      await screen.findByTestId('execution-stop-incomplete');
      expect(stop).toHaveBeenLastCalledWith('project-1', 'execution-1', snapshot.execution.stateVersion ?? 0);
      window.confirm = vi.fn().mockReturnValue(true);
      stop.mockResolvedValueOnce({ ok: true, value: {} as never });
      fireEvent.click(screen.getByRole('button', { name: 'Force stop' }));
      await waitFor(() => expect(stop).toHaveBeenLastCalledWith('project-1', 'execution-1', snapshot.execution.stateVersion ?? 0, true));
    }
  });

  it('keeps the stop-incomplete panel on a CONFLICT from Force stop and retries once on the refreshed version (#1180)', async () => {
    const stop = vi.mocked(window.cc.executionBoard.stop);
    stop.mockResolvedValueOnce({ ok: false, code: 'CANCEL_INCOMPLETE', message: 'Team sessions are still closing: worker-1' });
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop run…', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop run', exact: true }));
    await screen.findByTestId('execution-stop-incomplete');
    window.confirm = vi.fn().mockReturnValue(true);

    const advanced: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    advanced.execution.stateVersion = 9;
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(advanced);
    stop.mockResolvedValueOnce({ ok: false, code: 'CONFLICT', message: 'stale execution state' });
    stop.mockResolvedValueOnce({ ok: false, code: 'CONFLICT', message: 'stale execution state' });
    fireEvent.click(screen.getByRole('button', { name: 'Force stop' }));
    await waitFor(() => expect(stop).toHaveBeenLastCalledWith('project-1', 'execution-1', 9, true));
    // One retry only: the first attempt on the stale version, one on the refreshed version.
    expect(stop.mock.calls.filter((call) => call[3] === true).map((call) => call[2])).toEqual([2, 9]);
    // A second CONFLICT is still not an answer about the sessions: the panel and its Force stop stay.
    await waitFor(() => expect(useUi.getState().toasts.some((toast) => toast.message.includes('stale execution state'))).toBe(true));
    expect(screen.getByTestId('execution-stop-incomplete')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Force stop' })).toBeTruthy();

    // The retry that lands closes the panel.
    stop.mockResolvedValueOnce({ ok: false, code: 'CONFLICT', message: 'stale execution state' });
    stop.mockResolvedValueOnce({ ok: true, value: {} as never });
    fireEvent.click(screen.getByRole('button', { name: 'Force stop' }));
    await waitFor(() => expect(screen.queryByTestId('execution-stop-incomplete')).toBeNull());
  });

  it('says so when Close leftover sessions finds nothing to close (TERMINAL or ok) (#1180)', async () => {
    const stop = vi.mocked(window.cc.executionBoard.stop);
    const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    snapshot.execution.state = 'STOPPED';
    snapshot.execution.currentBlocker = undefined;
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(snapshot);
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    await screen.findByTestId('execution-run-state');
    for (const result of [{ ok: false, code: 'TERMINAL', message: 'already stopped' }, { ok: true, value: {} }] as const) {
      useUi.setState({ toasts: [] });
      stop.mockResolvedValueOnce(result as never);
      fireEvent.click(screen.getByRole('button', { name: 'Close leftover sessions' }));
      await waitFor(() => expect(useUi.getState().toasts.filter((toast) => toast.message === 'No leftover sessions remain.')).toHaveLength(1));
      // TERMINAL on a finished run is not an error.
      expect(useUi.getState().toasts.some((toast) => toast.message.startsWith('Squad control failed'))).toBe(false);
    }
    // An incomplete teardown is not "nothing left".
    useUi.setState({ toasts: [] });
    stop.mockResolvedValueOnce({ ok: false, code: 'CANCEL_INCOMPLETE', message: 'Team sessions are still closing: worker-1' });
    fireEvent.click(screen.getByRole('button', { name: 'Close leftover sessions' }));
    await screen.findByTestId('execution-stop-incomplete');
    expect(useUi.getState().toasts.some((toast) => toast.message === 'No leftover sessions remain.')).toBe(false);
  });

  it.each(['same', 'reassigned', 'unknown'])('retries Release only for the same claim (%s)', async claim => {
    const snap = structuredClone(baseSnapshot);
    const assignment = snap.execution.work!.assignments[0]!;
    Object.assign(assignment, { state: 'CLAIMED', claimId: 'c1', claimGeneration: 1 });
    const fresh = structuredClone(snap);
    fresh.execution.stateVersion = 4;
    if (claim === 'reassigned') fresh.execution.work!.assignments[0]!.claimId = 'c2';
    if (claim === 'unknown') {
      delete assignment.claimId;
      delete fresh.execution.work!.assignments[0]!.claimId;
    }
    vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValueOnce(snap).mockResolvedValue(fresh);
    const release = vi.mocked(window.cc.executionBoard.releaseWork);
    release.mockResolvedValueOnce({ ok: false, code: 'CONFLICT', message: 'Stale claim' })
      .mockResolvedValue({ ok: true, value: fresh.execution });
    mountJob();
    fireEvent.click(await screen.findByText('Work steps', { selector: 'summary' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Release work…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Release work' }));
    await waitFor(() => expect(vi.mocked(window.cc.executionBoard.snapshot).mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(release).toHaveBeenCalledTimes(claim === 'same' ? 2 : 1);
    if (claim === 'same') expect(release).toHaveBeenLastCalledWith('project-1', 'execution-1', 4, 'unit-1');
  });

  it('retries a stale Stop once on the refreshed version without offering Force stop', async () => {
    const fresh = structuredClone(baseSnapshot);
    fresh.execution.stateVersion = 8;
    vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValueOnce(baseSnapshot).mockResolvedValue(fresh);
    vi.mocked(window.cc.executionBoard.stop).mockResolvedValue({ ok: false, code: 'CONFLICT', message: 'Version changed' });
    vi.mocked(window.cc.executionBoard.stop).mockResolvedValueOnce({ ok: false, code: 'CONFLICT', message: 'Version changed' });
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop run…', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop run', exact: true }));
    await waitFor(() => expect(window.cc.executionBoard.stop).toHaveBeenCalledTimes(2));
    expect(window.cc.executionBoard.stop).toHaveBeenLastCalledWith('project-1', 'execution-1', 8);
    expect(screen.queryByTestId('execution-stop-incomplete')).toBeNull();
  });
});

describe('ExecutionJobDetails copy diagnostics', () => {
  async function findCopyButton() {
    fireEvent.click(await screen.findByText('Diagnostics', { selector: 'summary' }));
    return screen.getByRole('button', { name: 'Copy diagnostics' });
  }

  it('places the copy action inside Diagnostics, apart from Stop Squad run', async () => {
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    const copyButton = await findCopyButton();
    const stopButton = await screen.findByRole('button', { name: 'Stop run…', exact: true });
    expect(copyButton.className).not.toContain('danger');
    expect(copyButton.closest('details')?.querySelector('summary')?.textContent).toBe('Diagnostics');
    expect(copyButton.closest('details')?.contains(stopButton)).toBe(false);
  });

  it('copies the expected job details text and shows a transient toast (no modal)', async () => {
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    const copyButton = await findCopyButton();
    fireEvent.click(copyButton);

    const expectedText = buildJobDetailsText('project-1', baseSnapshot);
    expect(expectedText).toContain('Job: Ship');
    expect(expectedText).toContain('Execution ID: execution-1');
    expect(expectedText).toContain('Team ID: team-1');
    expect(expectedText).toContain('State: BLOCKED (attempt 1)');
    expect(expectedText).toContain('assignedSlotId: slot-1');
    expect(expectedText).toContain('Telemetry gap count: 1');
    expect(expectedText).toContain('blocker-1');

    await waitFor(() => expect(clipboardWriteText).toHaveBeenCalledWith(expectedText));
    await waitFor(() => expect(useUi.getState().toasts.some((toast) => toast.message === 'Diagnostics copied')).toBe(true));
    expect(screen.queryByRole('dialog', { name: 'Diagnostics copied' })).toBeNull();
  });

  it('dumps full diagnostic parity — per-unit heartbeat and per-role usage', () => {
    const text = buildJobDetailsText('project-1', baseSnapshot);
    expect(text).toContain('heartbeatAt:');
    expect(text).toMatch(/heartbeatAt: [^·]*· progressAt:/);
    expect(text).toContain('worker: input —');
    expect(text).toContain('provider-reported cost —');
    expect(text).toContain('Assembled result:');
    expect(text).toContain('Final summary: final result');
    expect(text).toMatch(/Events \(last 0 of 0\)/);
    expect(text).toContain('Artifacts (0)');
  });

  it('dumps the claim-churn line and empty delivery/coordinator-wake sections by default', () => {
    const text = buildJobDetailsText('project-1', baseSnapshot);
    // Every assignment gets a churn line even when the fence fields are absent.
    expect(text).toMatch(/attempt: [^·]*· turnCount: [^·]*· claimGeneration: [^·]*· claimId:/);
    expect(text).toContain('Deliveries (0):');
    expect(text).toContain('Coordinator wakes (0):');
  });

  it('includes durable blocker-notice receipt in copied diagnostics', () => {
    const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    snapshot.execution.currentBlocker = {
      id: 'blocker-1', workUnitId: 'unit-1', slotId: 'slot-1', question: 'Need approval',
      notice: { status: 'ACKNOWLEDGED', attempts: 2, inboxItemId: 'inbox-1' }
    };
    expect(buildJobDetailsText('project-1', snapshot)).toContain('inbox notice: ACKNOWLEDGED · attempts 2 · item inbox-1');
  });

  it('surfaces a failure toast when the clipboard write fails', async () => {
    // Force BOTH copyText paths to fail: desktop write returns not-ok, web write rejects.
    clipboardWriteText.mockResolvedValue({ ok: false });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => { throw new Error('clipboard denied'); }) }
    });
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    const copyButton = await findCopyButton();
    fireEvent.click(copyButton);
    await waitFor(() => expect(useUi.getState().toasts.some((toast) => toast.message === 'Failed to copy diagnostics')).toBe(true));
  });

  it('renders the unavailable state with NO Copy button when the snapshot never loads (null guard)', async () => {
    Object.defineProperty(window, 'cc', { configurable: true, value: { executionBoard: {
      snapshot: vi.fn(async () => { throw new Error('boom'); }), stop: vi.fn(), retry: vi.fn(), retryWork: vi.fn(),
      releaseWork: vi.fn(), reassignWork: vi.fn(), respond: vi.fn(), retryDelivery: vi.fn(), readArtifact: vi.fn(), relaunchMonitor: vi.fn()
    }, clipboard: { writeText: clipboardWriteText } } });
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    expect(await screen.findByText('Squad details unavailable.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy diagnostics' })).toBeNull();
  });

  it('dumps delivery strands and coordinator wakes as metadata only — never payload text or wake message', () => {
    const snapshot: ExecutionBoardSnapshot = structuredClone(baseSnapshot);
    snapshot.execution.work!.assignments[0] = {
      ...snapshot.execution.work!.assignments[0],
      attempt: 3, turnCount: 5, claimGeneration: 2, claimId: 'claim-abc'
    };
    snapshot.execution.deliveries = [{
      id: 'delivery-1', blockerId: 'blocker-1', workUnitId: 'unit-1', slotId: 'slot-1',
      state: 'FAILED', attempt: 8, maxAttempts: 8, manualRetryCount: 1, updatedAt: 99, error: 'apply failed'
    }];
    snapshot.execution.coordinatorWakes = {
      total: 4,
      recent: [{ id: 'wake-1', cause: 'HUMAN_BLOCKER', workUnitId: 'unit-1', stateOrClaimGeneration: 'gen-2', createdAt: 50 }]
    };
    const text = buildJobDetailsText('project-1', snapshot);
    expect(text).toContain('attempt: 3 · turnCount: 5 · claimGeneration: 2 · claimId: claim-abc');
    expect(text).toContain('Deliveries (1):');
    expect(text).toContain('delivery-1 · FAILED · attempt 8/8 · manualRetries 1');
    expect(text).toContain('blocker blocker-1 · unit unit-1 · slot slot-1');
    expect(text).toContain('error: apply failed');
    expect(text).toContain('Coordinator wakes (4):');
    expect(text).toContain('HUMAN_BLOCKER · unit unit-1 · stateOrClaimGeneration gen-2');
  });
});

describe('ExecutionJobDetails request lifecycle', () => {
  it('drops a late response after switching jobs or unmounting', async () => {
    let resolveOld!: (snapshot: ExecutionBoardSnapshot) => void;
    const read = vi.mocked(window.cc.executionBoard.snapshot);
    read.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    const view = render(<ExecutionJobDetails projectId="project-1" executionId="old" onClose={() => {}} />);
    view.rerender(<ExecutionJobDetails projectId="project-1" executionId="new" onClose={() => {}} />);
    expect(await screen.findByText('Ship')).toBeTruthy();
    resolveOld({ ...structuredClone(baseSnapshot), execution: { ...baseSnapshot.execution, jobTitle: 'Stale job' } });
    await Promise.resolve(); expect(screen.queryByText('Stale job')).toBeNull(); view.unmount();
  });
});

describe('execution polling and artifact lifetimes', () => {
  it('deduplicates pending refreshes and cancels polling on unmount', async () => {
    vi.useFakeTimers();
    const read = vi.mocked(window.cc.executionBoard.snapshot), pending = Promise.withResolvers<ExecutionBoardSnapshot>();
    read.mockReturnValueOnce(pending.promise);
    const view = render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' })); expect(read).toHaveBeenCalledOnce();
      await act(async () => pending.resolve(structuredClone(baseSnapshot)));
      await act(async () => vi.advanceTimersByTimeAsync(2000)); expect(read).toHaveBeenCalledTimes(2);
      const late = Promise.withResolvers<ExecutionBoardSnapshot>(); read.mockReturnValueOnce(late.promise);
      await act(async () => vi.advanceTimersByTimeAsync(2000)); view.unmount();
      await act(async () => late.reject(Error('late failure')));
      await act(async () => vi.advanceTimersByTimeAsync(10_000)); expect(read).toHaveBeenCalledTimes(3);
    } finally { view.unmount(); vi.useRealTimers(); }
  });

  it.each(['small', 'large', 'denied', 'rejected'] as const)('renders artifact %s without unbounded preview work', async kind => {
    const snap = structuredClone(baseSnapshot);
    snap.artifacts = [{ id: 'artifact', name: 'Result artifact', mediaType: 'text/plain', contentDigest: 'digest' } as never];
    vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValue(snap);
    const content = kind === 'large' ? 'x'.repeat(100_000) : 'complete result';
    const read = vi.mocked(window.cc.executionBoard.readArtifact);
    if (kind === 'rejected') read.mockRejectedValue(Error('offline'));
    else read.mockResolvedValue((kind === 'denied' ? { ok: false, message: 'denied' } : { ok: true, value: { content } }) as never);
    const view = render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    const summary = await screen.findByText(/Result artifact/, { selector: 'summary' }), details = summary.closest('details')!;
    await act(async () => { details.open = true; });
    await waitFor(() => expect(details.querySelector('pre')?.textContent).not.toBe('Loading…'));
    expect(read).toHaveBeenCalledWith('project-1', 'execution-1', 'artifact');
    expect(details.querySelector('pre')!.textContent!.length).toBeLessThanOrEqual(64_000);
    await act(async () => { details.open = false; }); await act(async () => { details.open = true; });
    expect(read).toHaveBeenCalledOnce(); view.unmount();
  });

  it.each([false, true])('drops a late artifact settlement after scope disposal (rejected=%s)', async rejected => {
    const snap = structuredClone(baseSnapshot);
    snap.artifacts = [{ id: 'artifact', name: 'Old artifact', mediaType: 'text/plain', contentDigest: 'digest' } as never];
    vi.mocked(window.cc.executionBoard.snapshot).mockResolvedValue(snap);
    const pending = Promise.withResolvers<any>(); vi.mocked(window.cc.executionBoard.readArtifact).mockReturnValue(pending.promise);
    const view = render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    const details = (await screen.findByText(/Old artifact/, { selector: 'summary' })).closest('details')!;
    details.open = true; fireEvent(details, new Event('toggle')); view.unmount();
    await act(async () => { if (rejected) pending.reject(Error('late')); else pending.resolve({ ok: true, value: { content: 'stale' } }); });
    expect(useUi.getState().toasts).toEqual([]);
  });
});

describe('chosen route display', () => {
  it('formats slot and reason, slot only, and nothing', () => {
    expect(chosenRouteText({ chosenSlotId: 'eng-1', chosenReason: 'matches role reviewer; cheapest' })).toBe('Chosen worker: eng-1 (matches role reviewer; cheapest)');
    expect(chosenRouteText({ chosenSlotId: 'eng-1' })).toBe('Chosen worker: eng-1');
    expect(chosenRouteText({ chosenSlotId: '  ' })).toBeUndefined();
    expect(chosenRouteText({})).toBeUndefined();
  });

  it('shows the chosen route in Squad details', async () => {
    const snapshot = structuredClone(baseSnapshot) as ExecutionBoardSnapshot;
    Object.assign(snapshot.execution.work!.assignments[0]!, { chosenSlotId: 'eng-2', chosenReason: 'most preferred roles' });
    (window.cc.executionBoard.snapshot as ReturnType<typeof vi.fn>).mockResolvedValue(snapshot);
    render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
    const route = await screen.findByText(/Chosen worker: eng-2/);
    expect(route.closest('details')?.open).toBe(false);
    expect(route.closest('details')?.querySelector('summary')?.textContent).toBe('Diagnostics');
    expect(route.textContent).toContain('most preferred roles');
  });
});
