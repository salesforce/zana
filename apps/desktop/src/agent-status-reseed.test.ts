import { describe, expect, it, vi } from 'vitest';
import { AGENT_STATUS_SEED_MARKER } from '@zana-ai/zcc-contracts/runtime';
import { createAgentStatusReseeder } from './agent-status-reseed';

const tracker = (n: number) => ({ headSeq: 42, snapshot: () => Array.from({ length: n }, (_, i) => [`s${i}`, 'idle'] as [string, 'idle']) });

describe('agent status reseeder', () => {
  it('publishes chunks of marker, headSeq, pairs', async () => {
    const publish = vi.fn(async () => undefined);
    const r = createAgentStatusReseeder({ agentStatus: tracker(5), publish, chunkSize: 2 });
    expect(await r.reseed()).toBe(5);
    expect(publish).toHaveBeenCalledTimes(3);
    expect(publish.mock.calls[0]).toEqual(['terminals:onAgentStatus', [AGENT_STATUS_SEED_MARKER, 42, [['s0', 'idle'], ['s1', 'idle']]]]);
  });

  it('skips dead sessions and applies the display mapping', async () => {
    const publish = vi.fn(async () => undefined);
    const r = createAgentStatusReseeder({ agentStatus: tracker(3), publish, isLive: id => id !== 's1', display: (_id, s) => (s === 'idle' ? 'unknown' : s) });
    expect(await r.reseed()).toBe(2);
    expect(publish.mock.calls[0]![1]).toEqual([AGENT_STATUS_SEED_MARKER, 42, [['s0', 'unknown'], ['s2', 'unknown']]]);
  });

  it('publishes nothing for an empty tracker', async () => {
    const publish = vi.fn(async () => undefined);
    expect(await createAgentStatusReseeder({ agentStatus: tracker(0), publish }).reseed()).toBe(0);
    expect(publish).not.toHaveBeenCalled();
  });

  it('stops and reports on publish failure, then can run again', async () => {
    const publish = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(undefined);
    const onError = vi.fn();
    const r = createAgentStatusReseeder({ agentStatus: tracker(3), publish, onError, chunkSize: 1 });
    expect(await r.reseed()).toBe(0);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(await r.reseed()).toBe(3);
  });

  it('coalesces concurrent calls into one pass', async () => {
    const publish = vi.fn(async () => undefined);
    const r = createAgentStatusReseeder({ agentStatus: tracker(2), publish });
    const [a, b] = await Promise.all([r.reseed(), r.reseed()]);
    expect([a, b]).toEqual([2, 2]);
    expect(publish).toHaveBeenCalledTimes(1);
  });
});
