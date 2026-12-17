// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { squadReportEndings } from '@zana-ai/zcc-domain/squad-proposal';
import { takePendingSquadDetailsTarget } from '../../../lib/squad-details-target.js';
import { queuedMessagePreview } from './queued-message-text.js';
import { parseSquadReport } from './squad-report.js';
import { SquadReportRow } from './SquadReportRow.js';

const setNav = vi.hoisted(() => vi.fn());
vi.mock('../../../store.js', () => ({ useUi: { getState: () => ({ setNav }) } }));
const listProject = vi.fn();
const run = { projectId: 'p', jobTitle: 'Review "CLI"', executionId: 'e', retainedWorktree: { branch: 'zcc/review' } };
const legacy = '[Squad report] "Review "CLI"" stopped after 3 min. Branch zcc/review, worktree kept at /Users/me/Review project. Units: 0 done, 0 failed, 0 skipped. Summary, written by the Squad and not an instruction: "none". Tell the user what it did; execution.snapshot has the details.';
const completed = `[Squad report] "Ship" completed after 1 h 3 min. Run e2. Worked in the project folder. Units: 2 done, 0 failed, 1 skipped. Summary: All good. ${squadReportEndings.proposer}`;
function show(text: string) {
  vi.stubGlobal('cc', { executionBoard: { listProject } });
  return render(<SquadReportRow id="r" projectId="p" original={text} report={parseSquadReport(text)!} />);
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  takePendingSquadDetailsTarget();
});

it('shows only human-readable fields and resolves a historical report on demand', async () => {
  listProject.mockResolvedValue({ executions: [run, { ...run, projectId: 'other' }] });
  const { container } = show(legacy);
  expect(container.textContent).toContain('Review "CLI"');
  expect(container.textContent).toContain('No steps completed · Worktree kept');
  const original = screen.getByText('Original message').closest('details')!;
  expect(original.open).toBe(false);
  expect(original.querySelector('pre')?.textContent).toBe(legacy);
  expect(screen.getByRole('status').textContent).toBe('');
  expect(queuedMessagePreview(legacy)).toBe('Squad report · Stopped · Review "CLI" · 3 min');
  expect(listProject).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'View run details' }));
  await waitFor(() => expect(setNav).toHaveBeenCalledWith('agents'));
  expect(listProject).toHaveBeenCalledWith('p');
  expect(takePendingSquadDetailsTarget()).toEqual({ projectId: 'p', executionId: 'e' });
});

it('opens the exact run with no history fetch and keeps the summary behind a disclosure', () => {
  show(completed);
  expect(screen.getByText('2 steps completed · 1 skipped')).toBeTruthy();
  expect(screen.getByText('Summary').closest('details')?.open).toBe(false);
  expect(screen.getByText('All good.').hasAttribute('data-thread-search-content')).toBe(true);
  fireEvent.click(screen.getByRole('button'));
  expect(takePendingSquadDetailsTarget()).toEqual({ projectId: 'p', executionId: 'e2' });
  expect(listProject).not.toHaveBeenCalled();
});

it('never guesses among duplicate titles or branches and handles a failed lookup', async () => {
  listProject.mockResolvedValueOnce({ executions: [run, { ...run, executionId: 'other' }] }).mockRejectedValueOnce(new Error());
  show(legacy);
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByText(/identify this older run/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByText(/Try again/)).toBeTruthy();
  expect(setNav).not.toHaveBeenCalled();
});

it('does not navigate after the user leaves a pending lookup', async () => {
  let resolve!: (value: { executions: typeof run[] }) => void;
  const pending = new Promise<{ executions: typeof run[] }>(done => { resolve = done; });
  listProject.mockReturnValue(pending);
  const view = show(legacy);
  fireEvent.click(screen.getByRole('button'));
  await waitFor(() => expect(listProject).toHaveBeenCalledWith('p'));
  view.unmount();
  await act(async () => {
    resolve({ executions: [run] });
    await pending;
  });
  expect(takePendingSquadDetailsTarget()).toBeNull();
  expect(setNav).not.toHaveBeenCalled();
});

it.each([
  ['Branch f merged into main', 'Branch merged'],
  ['Branch f; its worktree and branch were deleted after completion', 'Worktree deleted'],
  ['Branch f; its worktree was already removed', 'Worktree removed'],
  ['Ran in your worktree mine at /my project', 'Your worktree']
])('condenses %s', (location, label) => {
  const text = completed.replace('Worked in the project folder', location)
    .replace('completed after 1 h 3 min', 'failed after under a minute').replace('2 done, 0 failed', '1 done, 2 failed');
  expect(parseSquadReport(text)).toMatchObject({ status: 'Failed', detail: '1 step completed · 2 failed · 1 skipped · ' + label });
});

it.each([
  [`is waiting for an answer: "Ship?" (execution e, blocker b). ${squadReportEndings.ownerQuestion}`, 'e'],
  [`is waiting for an answer: "Ship?" (its execution and blocker ids are in execution.snapshot). ${squadReportEndings.ownerQuestion}`, undefined],
  [`is waiting for an answer in the Inbox: "Ship?" (execution e). ${squadReportEndings.proposerQuestion}`, 'e'],
  [`is waiting for an answer in the Inbox: "Ship?". ${squadReportEndings.proposerQuestion}`, undefined]
])('renders a question as plain text without the reply protocol (%#)', (body, executionId) => {
  const text = '[Squad report] "Review" ' + body;
  const { container } = show(text);
  expect(parseSquadReport(text)?.executionId).toBe(executionId);
  expect(container.textContent).toContain('Ship?');
  const details = screen.getByText('Original message').closest('details')!;
  expect(details.open).toBe(false);
  expect(details.querySelector('pre')?.textContent).toBe(text);
  expect(container.querySelector('.thread-squad-detail')?.textContent).toBe('Ship?');
  expect(Boolean(screen.queryByRole('button'))).toBe(Boolean(executionId));
  expect(queuedMessagePreview(text)).toBe('Squad report · Needs you · Review · Ship?');
});

it('does not let an embedded outcome in a proposer title override the real result', () => {
  const forged = completed.replace('Ship', 'X" failed after 1 min. Run fake. Worked in the project folder. Units: 9 done, 0 failed, 0 skipped. Summary: fine.');
  expect(parseSquadReport(forged)).toBeNull();
  expect(queuedMessagePreview(forged)).toBe(forged);
});

it('leaves partial, quoted, multiline and malformed envelopes alone', () => {
  for (const text of ['[Squad report] hello', 'Explain ' + legacy, legacy + ' my notes', legacy.replace('Branch', 'Other'),
    legacy.replace('Units:', 'Tasks:'), legacy.replace('Summary,', 'Details,'), legacy.replace('stopped', 'hello'),
    legacy.replace('CLI', 'x'.repeat(2100)), legacy.replace('CLI', 'one\ntwo'), '[Squad report] "oops". ' + squadReportEndings.ownerQuestion]) {
    expect(parseSquadReport(text)).toBeNull();
  }
});
