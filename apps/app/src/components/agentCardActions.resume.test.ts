import { describe, expect, it } from 'vitest';
import { opensByResuming } from './agentCardActions';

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
