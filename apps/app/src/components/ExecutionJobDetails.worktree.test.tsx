/**
 * @vitest-environment happy-dom
 */
import { choosePicklistValue } from '../../../../scripts/testing/picklist.js';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionBoardSnapshot } from '@zana-ai/zcc-domain/product';
import { ExecutionWorktree } from './ExecutionWorktree.js';
import { ExecutionJobDetails } from './ExecutionJobDetails.js';
import { useUi } from '../store';
import { usePersonas, useTeams } from '../stores/live.js';
import { FS_ENTRY_DRAG_MIME, serializeFsEntryDrag } from '../lib/fs-entry-drag.js';

/**
 * MT-3 steps 2, 5, 6, 7 at the renderer seam: retained-worktree controls on a
 * terminal Squad run, the destructive confirmation copy, and rejection toasts
 * for stale / active-follow-up refusals produced by main.
 */
const WORKTREE = { path: '/project/.worktrees/squad-1', branch: 'zcc/squad-1' };

function snapshot(patch: Partial<ExecutionBoardSnapshot['execution']> = {}): ExecutionBoardSnapshot {
  return {
    execution: {
      executionId: 'execution-1', projectId: 'project-1', teamId: 'team-1', jobTitle: 'Ship', state: 'COMPLETED', attempt: 1,
      stateVersion: 7, createdAt: 1, updatedAt: 2, sources: [], blockers: [], recoveryAttention: false,
      work: { total: 0, completed: 0, counts: { PENDING: 0, READY: 0, CLAIMED: 0, BLOCKED: 0, COMPLETED: 0, FAILED: 0, SKIPPED: 0 }, assignments: [], rosterSlotIds: [] },
      retainedWorktree: { ...WORKTREE },
      ...patch
    },
    events: [], nextAfter: 0, truncated: false, artifacts: [], artifactsTruncated: false
  } as ExecutionBoardSnapshot;
}

let worktreeAction: ReturnType<typeof vi.fn>;
const pickFiles = vi.fn<() => Promise<string[]>>();

function mount(snap: ExecutionBoardSnapshot = snapshot()) {
  worktreeAction = vi.fn(async () => ({ ok: true as const }));
  pickFiles.mockReset().mockResolvedValue([]);
  Object.defineProperty(window, 'cc', {
    configurable: true,
    value: {
      fs: { pickFiles }, files: { pathForFile: (file: File) => `/tmp/${file.name}` },
      executionBoard: { snapshot: vi.fn(async () => structuredClone(snap)), readArtifact: vi.fn(async () => ({ ok: true, value: { content: 'checkpoint data' } })), worktreeAction },
      clipboard: { writeText: vi.fn() }
    }
  });
  return render(<ExecutionJobDetails projectId="project-1" executionId="execution-1" onClose={() => {}} />);
}

afterEach(() => {
  cleanup();
  useUi.setState({ toasts: [] });
  useTeams.setState({ teams: [] });
  usePersonas.setState({ personas: [] });
});

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const click = (name: string) => fireEvent.click(button(name));
const draft = () => screen.getByLabelText('Follow-up agent instruction') as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(draft(), { target: { value } });
async function open(name = 'Follow up') {
  fireEvent.click(await screen.findByRole('button', { name }));
}
async function requestDelete() {
  await open('Manage');
  click('Delete worktree…');
  click('Delete worktree');
}

describe('on-demand follow-up', () => {
  it('handles rejected callbacks for both launch and cleanup without losing the draft', async () => {
    const action = vi.fn().mockRejectedValue(new Error('disconnected'));
    render(<ExecutionWorktree tree={snapshot().execution.retainedWorktree!} roster={[]} busy={false} onAction={action} />);
    await open();
    type('Keep me');
    click('Start agent');
    await screen.findByText(/Action status unknown/);
    expect(draft().value).toBe('Keep me');
    await requestDelete();
    await screen.findByText(/Action status unknown/);
    expect(screen.getByRole('dialog', { name: 'Worktree details' })).toBeTruthy();
    expect(action).toHaveBeenCalledTimes(2);
  });
  it('starts collapsed, keeps a draft through Escape and clears only on success', async () => {
    mount();
    const section = await screen.findByLabelText('Retained Squad worktree');
    expect(section.textContent).toContain(WORKTREE.branch);
    expect(section.textContent).not.toContain(WORKTREE.path);
    expect(within(section).getAllByRole('button').map(b => b.textContent?.trim())).toEqual(['Follow up', 'Manage']);
    expect(screen.queryByRole('textbox')).toBeNull();
    click('Follow up');
    expect(draft().closest('.ui-command-composer')).toBeTruthy();
    expect(document.activeElement).toBe(draft());
    expect(button('Start agent').disabled).toBe(true);
    type('  ');
    fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true });
    expect(worktreeAction).not.toHaveBeenCalled();
    type('  Check the branch  ');
    fireEvent.keyDown(draft(), { key: 'Enter' });
    fireEvent.keyDown(draft(), { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
    click('Resume draft');
    expect(draft().value).toBe('  Check the branch  ');
    expect(worktreeAction).not.toHaveBeenCalled();
    fireEvent.keyDown(draft(), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(button('Follow up').disabled).toBe(false));
    expect(worktreeAction).toHaveBeenCalledExactlyOnceWith('project-1', 'execution-1', 7, 'instruct', 'Check the branch', undefined);
    click('Follow up');
    expect(draft().value).toBe('');
  });

  it('merges desktop and Explorer drops and only sends the remaining files after a failed attempt', async () => {
    mount();
    await open();
    const composer = draft().closest('.ui-command-composer')!;
    const dataTransfer = { types: ['Files'], files: [new File([], 'review notes.md'), new File([], 'extra.txt')] };
    fireEvent.dragOver(draft(), { dataTransfer });
    expect(composer.classList.contains('is-drop-over')).toBe(true);
    fireEvent.dragLeave(composer);
    expect(composer.classList.contains('is-drop-over')).toBe(false);
    fireEvent.drop(draft(), { dataTransfer });
    fireEvent.drop(composer, { dataTransfer });
    expect(button('Start agent').disabled).toBe(true);
    click('Collapse composer');
    click('Resume draft');
    expect(button('Remove review notes.md')).toBeTruthy();
    click('Remove extra.txt');
    fireEvent.drop(draft(), { dataTransfer: {
      types: [FS_ENTRY_DRAG_MIME], files: [],
      getData: () => serializeFsEntryDrag({ path: '/project/src/file.ts', kind: 'file' })
    } });
    type('  Review  ');
    worktreeAction.mockResolvedValueOnce({ ok: false, message: 'Try again' });
    click('Start agent');
    await waitFor(() => expect(button('Start agent').disabled).toBe(false));
    expect(button('Remove file.ts')).toBeTruthy();
    click('Start agent');
    await open();
    expect(worktreeAction).toHaveBeenCalledTimes(2);
    expect(worktreeAction).toHaveBeenLastCalledWith('project-1', 'execution-1', 7, 'instruct',
      'Review\n\nAttached files:\n- /tmp/review notes.md\n- /project/src/file.ts', undefined);
    expect(screen.queryByLabelText('Attached files')).toBeNull();
  });

  it('keeps the draft on picker cancel or error, then accepts a file and restores focus', async () => {
    mount();
    await open();
    type('Check the file');
    click('Attach files');
    await waitFor(() => expect(button('Attach files').disabled).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
    pickFiles.mockRejectedValueOnce(new Error('Unavailable'));
    click('Attach files');
    await screen.findByRole('alert');
    pickFiles.mockResolvedValueOnce(['/tmp/notes.md']);
    click('Attach files');
    await screen.findByRole('button', { name: 'Remove notes.md' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(draft());
    expect(draft().value).toBe('Check the file');
    expect(worktreeAction).not.toHaveBeenCalled();
  });

  it('ignores plain text drags and warns on unusable file drops', async () => {
    mount();
    await open();
    const dataTransfer = { types: ['text/plain'], files: [], getData: () => '/tmp/paste.txt' };
    fireEvent.dragOver(draft(), { dataTransfer });
    fireEvent.drop(draft(), { dataTransfer });
    expect(screen.queryByLabelText('Attached files')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.drop(draft(), { dataTransfer: { types: ['Files'], files: [new File([], 'bad\nname.md')] } });
    expect(screen.getByRole('alert').textContent).toContain('could not be attached');
    expect(screen.queryByLabelText('Attached files')).toBeNull();
  });

  it('only offers this Squad’s personas and passes the chosen identity', async () => {
    useTeams.setState({ teams: [{ id: 'team-1', orchestratorPersonaId: 'lead', slots: [{ personaId: 'dev' }] }] as never });
    usePersonas.setState({ personas: [{ id: 'lead', name: 'Lead' }, { id: 'dev', name: 'Dev' }, { id: 'outside', name: 'Other' }] as never });
    mount();
    await open();
    const picker = button('Follow-up persona');
    expect(picker.textContent).toBe('Squad coordinator');
    fireEvent.click(picker);
    expect((await screen.findAllByRole('option')).map(o => o.textContent)).toEqual(['Squad coordinator', 'Lead', 'Dev']);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    choosePicklistValue(picker, 'dev');
    type('Inspect');
    click('Start agent');
    await screen.findByRole('button', { name: 'Follow up' });
    expect(worktreeAction).toHaveBeenCalledExactlyOnceWith('project-1', 'execution-1', 7, 'instruct', 'Inspect', 'dev');
  });

  it.each([false, true])('preserves failed drafts and allows retry (IPC rejection %s)', async rejected => {
    mount();
    await open();
    expect(screen.queryByLabelText('Follow-up persona')).toBeNull();
    if (rejected) worktreeAction.mockRejectedValueOnce(new Error('IPC down'));
    else worktreeAction.mockResolvedValueOnce({ ok: false, message: 'Launch denied' });
    type('Retry me');
    fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(useUi.getState().toasts.some(t => t.message.includes(rejected ? 'status unknown' : 'Launch denied'))).toBe(true));
    expect(draft().value).toBe('Retry me');
    expect(button('Start agent').disabled).toBe(false);
    click('Start agent');
    await screen.findByRole('button', { name: 'Follow up' });
    expect(worktreeAction).toHaveBeenCalledTimes(2);
  });

  it('hides follow-up and cleanup while the worktree is in use', async () => {
    const snap = snapshot();
    mount(snap);
    await open();
    type('Inspect');
    snap.execution.retainedWorktree!.followUpActive = true;
    click('Start agent');
    await screen.findByText('Worktree in use');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Manage' })).toBeNull();
    click('Details');
    expect(screen.queryByText('Delete worktree…')).toBeNull();
    click('Done');
  });

  it('does not carry an instruction to another execution', async () => {
    const view = mount();
    await open();
    type('Secret draft');
    click('Collapse composer');
    view.rerender(<ExecutionJobDetails projectId="project-1" executionId="another" onClose={() => {}} />);
    await open();
    expect(draft().value).toBe('');
  });
});

describe('worktree management', () => {
  it('confirms the path, allows cancel, and uses the displayed state version', async () => {
    mount();
    await open('Manage');
    expect(screen.getByText(WORKTREE.path)).toBeTruthy();
    expect(screen.queryByText('Force delete…')).toBeNull();
    click('Delete worktree…');
    expect(screen.getByText(/cannot be undone/)).toBeTruthy();
    click('Cancel');
    expect(worktreeAction).not.toHaveBeenCalled();
    await requestDelete();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(worktreeAction).toHaveBeenCalledExactlyOnceWith('project-1', 'execution-1', 7, 'delete', undefined, undefined);
  });

  it('requires a specific refusal and an explicit loss acknowledgement before force deletion', async () => {
    mount();
    worktreeAction.mockResolvedValueOnce({ ok: false, code: 'WORKTREE_HAS_WORK', message: 'Unmerged commits' });
    await requestDelete();
    await open('Force delete…');
    expect(screen.getByText(/Uncommitted changes and unmerged commits will be lost/)).toBeTruthy();
    expect(button('Force delete worktree').disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    click('Force delete worktree');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(worktreeAction).toHaveBeenLastCalledWith('project-1', 'execution-1', 7, 'force-delete', undefined, undefined);
  });

  it.each(['Worktree in use', 'Stale action', 'Worktree has unmerged commits'])('never offers force for generic errors, including %s', async message => {
    mount();
    worktreeAction.mockResolvedValueOnce({ ok: false, code: 'CONFLICT', message });
    await requestDelete();
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(screen.queryByText('Force delete…')).toBeNull();
    expect(button('Delete worktree…').disabled).toBe(false);
    expect(useUi.getState().toasts.some(t => t.message.includes(message))).toBe(true);
  });

  it('does not offer force deletion if the run changes during the safety check', async () => {
    const snap = snapshot();
    mount(snap);
    worktreeAction.mockImplementationOnce(async () => {
      snap.execution.stateVersion = 8;
      return { ok: false, code: 'WORKTREE_HAS_WORK', message: 'Unmerged commits' };
    });
    await requestDelete();
    expect((await screen.findByRole('alert')).textContent).toContain('run changed');
    expect(screen.queryByText('Force delete…')).toBeNull();
  });

  it('confirms ending follow-up, warns about the draft and never offers deletion for a user checkout', async () => {
    mount(snapshot({ retainedWorktree: { ...WORKTREE, ownership: 'user', targetKind: 'project-root' } }));
    await open();
    type('Draft');
    click('Manage');
    expect(screen.queryByText('Delete worktree…')).toBeNull();
    click('Keep and finish…');
    expect(screen.getByText(/discard your unsent follow-up/)).toBeTruthy();
    expect(worktreeAction).not.toHaveBeenCalled();
    click('Keep and finish');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(worktreeAction).toHaveBeenCalledExactlyOnceWith('project-1', 'execution-1', 7, 'leave', undefined, undefined);
  });

  it('shows read-only details after leaving, and no controls without a checkout', async () => {
    mount(snapshot({ retainedWorktree: { ...WORKTREE, disposition: 'left' } }));
    expect(await screen.findByText(/Files kept on disk/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Follow up' })).toBeNull();
    click('Details');
    expect(screen.queryByText('Keep and finish…')).toBeNull();
    cleanup();
    mount(snapshot({ retainedWorktree: undefined }));
    await screen.findByLabelText('Run outcome');
    expect(screen.queryByLabelText('Retained Squad worktree')).toBeNull();
  });
});

describe('terminal outcome', () => {
  it.each(['FAILED', 'STOPPED'] as const)('prioritizes the %s reason and keeps the report available only once', async state => {
    mount(snapshot({ state, failureReason: 'No route', finalSummary: 'No route' }));
    const outcome = await screen.findByLabelText('Run outcome');
    expect(within(outcome).getAllByText('No route')).toHaveLength(1);
    expect(outcome.parentElement?.firstElementChild).toBe(outcome);
    expect(screen.getByText('Work steps', { selector: 'summary' }).closest('details')?.open).toBe(state === 'FAILED');
  });

  it('shows saved worker output before final assembly', async () => {
    const snap = snapshot({ state: 'STOPPED' });
    Object.assign(snap.execution.work!, { total: 1, completed: 1, assignments: [
      { workUnitId: 'a', title: 'Review', state: 'COMPLETED', result: 'Saved findings' }
    ] });
    mount(snap);
    expect((await screen.findByLabelText('Run outcome')).textContent).toContain('Saved findings');
  });

  it('shows the worker result and opens a single checkpoint from the outcome', async () => {
    const summary = '# Execution completed\n\nWork units: 1 completed, 0 failed, 0 skipped.';
    const snap = snapshot({ finalSummary: summary });
    Object.assign(snap.execution.work!, { total: 1, completed: 1, assignments: [{ workUnitId: 'a', title: 'Review', state: 'COMPLETED' }] });
    snap.execution.assembledResult = { summary, units: [{ id: 'a', title: 'Review', state: 'COMPLETED', result: 'One finding' }] } as never;
    snap.artifacts = [{ id: 'art', name: 'checkpoint/review/1', mediaType: 'application/json', contentDigest: 'sha256:123' } as never];
    mount(snap);
    const outcome = await screen.findByLabelText('Run outcome');
    expect(outcome.textContent).toContain('One finding');
    expect(outcome.textContent).not.toContain('Work units');
    expect(outcome.textContent).not.toContain('sha256');
    click('View checkpoint');
    expect(screen.getByText('Artifacts', { selector: 'summary' }).closest('details')?.open).toBe(true);
    await screen.findByText('checkpoint data');
    expect(window.cc.executionBoard.readArtifact).toHaveBeenCalledWith('project-1', 'execution-1', 'art');
  });
});
