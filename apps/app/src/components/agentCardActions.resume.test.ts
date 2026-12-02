import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { opensByResuming, resumeFinishedAgent } from './agentCardActions';

const base = { status: 'exited', profile: 'claude' } as const;

describe('opensByResuming', () => {
  it('resumes a finished CLI agent only with CLI-friendly mode on', () => {
    expect(opensByResuming(base, true)).toBe(true);
    expect(opensByResuming(base, false)).toBe(false);
  });
  it('never resumes live agents, shells, scheduled runs or Squad members', () => {
    expect(opensByResuming({ ...base, status: 'running' }, true)).toBe(false);
    expect(opensByResuming({ ...base, profile: 'shell' }, true)).toBe(false);
    expect(opensByResuming({ ...base, scheduled: true } as never, true)).toBe(false);
    expect(opensByResuming({ ...base, cohort: { role: 'worker' } } as never, true)).toBe(false);
  });
});

describe('resumeFinishedAgent', () => {
  const mk = (restartTerminal: () => Promise<{ id: string } | null>) => ({ restartTerminal: vi.fn(restartTerminal), open: vi.fn(), toast: vi.fn() });
  it('opens the relaunched session', async () => {
    const d = mk(async () => ({ id: 'new' }));
    await resumeFinishedAgent('old', 'p', d);
    expect(d.restartTerminal).toHaveBeenCalledWith('old', 'p');
    expect(d.toast).toHaveBeenCalledWith('Resuming agent…', 'info');
    expect(d.open).toHaveBeenCalledWith('new');
  });
  it('stays put when the relaunch returns nothing', async () => {
    const d = mk(async () => null);
    await resumeFinishedAgent('old', 'p', d);
    expect(d.open).not.toHaveBeenCalled();
    expect(d.toast).toHaveBeenCalledTimes(1);
  });
  it('toasts an error when the relaunch throws', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const d = mk(async () => { throw new Error('boom'); });
    await resumeFinishedAgent('old', 'p', d);
    expect(d.open).not.toHaveBeenCalled();
    expect(d.toast).toHaveBeenLastCalledWith('Could not resume the agent', 'error');
    spy.mockRestore();
  });
  it('ignores a second Open while the first resume is pending', async () => {
    let release!: (v: { id: string }) => void;
    const d = mk(() => new Promise<{ id: string }>((resolve) => { release = resolve; }));
    const first = resumeFinishedAgent('old', 'p', d);
    await resumeFinishedAgent('old', 'p', d);
    expect(d.restartTerminal).toHaveBeenCalledTimes(1);
    release({ id: 'new' });
    await first;
    expect(d.open).toHaveBeenCalledTimes(1);
    // Free again afterwards.
    const again = mk(async () => ({ id: 'n2' }));
    await resumeFinishedAgent('old', 'p', again);
    expect(again.restartTerminal).toHaveBeenCalledTimes(1);
  });
});
