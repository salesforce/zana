import { describe, expect, it } from 'vitest';
import { PtyManager } from '../pty.js';

type Seed = { session: { id: string; status: string; remoteTmuxId?: string }; localTmuxBacked?: boolean };

function managerWith(seeds: Seed[]): PtyManager {
  const manager = new PtyManager();
  const live = (manager as unknown as { live: Map<string, Seed> }).live;
  for (const seed of seeds) live.set(seed.session.id, seed);
  return manager;
}

describe('PtyManager.listEndingAtShutdown', () => {
  it('lists only live sessions that cannot reattach after the app quits', () => {
    const manager = managerWith([
      { session: { id: 'plain', status: 'running' } },
      { session: { id: 'local-tmux', status: 'running' }, localTmuxBacked: true },
      { session: { id: 'remote-tmux', status: 'running', remoteTmuxId: 'r1' } },
      { session: { id: 'done', status: 'exited' } }
    ]);
    expect(manager.listEndingAtShutdown().map((s) => s.id)).toEqual(['plain']);
  });

  it('is empty when nothing is live', () => {
    expect(managerWith([]).listEndingAtShutdown()).toEqual([]);
  });
});
