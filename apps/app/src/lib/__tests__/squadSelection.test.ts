import { describe, it, expect } from 'vitest';
import { reconcileSquadSelection } from '@/views/agents/SquadFlowView';

const projects = (...ids: string[]) => ids.map((id) => ({ id }));

describe('reconcileSquadSelection', () => {
  it('uses All projects until the user chooses a project', () => {
    expect(reconcileSquadSelection('', projects('first', 'second'))).toBe('');
  });

  it('keeps a selected project even if it currently has no runs', () => {
    expect(reconcileSquadSelection('b', projects('a', 'b', 'c'))).toBe('b');
  });

  it('returns to All projects if the selected project was removed', () => {
    expect(reconcileSquadSelection('gone', projects('x', 'y'))).toBe('');
    expect(reconcileSquadSelection('a', [])).toBe('');
  });
});
