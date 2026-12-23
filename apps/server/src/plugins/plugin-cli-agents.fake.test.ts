import { describe, expect, it } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';

const agent = (id: string, projectId = 'p') => ({ id, projectId, profile: 'claude', status: 'running' as const });

describe('fake host cliAgents', () => {
  it('serves setAgents through list/get with project filter', async () => {
    const { bb: zcc, harness: host } = createFakePluginHost();
    host.cliAgents.setAgents([agent('a'), agent('b', 'q')]);
    expect((await zcc.sdk.cliAgents.list({ projectId: 'q' })).map(a => a.id)).toEqual(['b']);
    expect((await zcc.sdk.cliAgents.get('a'))?.id).toBe('a');
    expect(await zcc.sdk.cliAgents.get('zz')).toBeNull();
  });

  it('subscribe delivers a snapshot then emitted events with monotonic seq, and dispose stops', async () => {
    const { bb: zcc, harness: host } = createFakePluginHost();
    host.cliAgents.setAgents([agent('a')]);
    const got: Array<{ type: string; seq: number }> = [];
    const sub = zcc.sdk.cliAgents.subscribe({ onEvent: e => { got.push(e); }, onError: () => undefined });
    host.cliAgents.emit({ type: 'state', agent: { ...agent('a'), state: 'working' } });
    await new Promise(r => setTimeout(r, 0));
    expect(got.map(e => e.type)).toEqual(['snapshot', 'state']);
    expect(got[1]!.seq).toBeGreaterThan(got[0]!.seq);
    expect((await zcc.sdk.cliAgents.get('a'))?.state).toBe('working');
    expect(host.cliAgents.listenerCount).toBe(1);
    sub.dispose();
    expect(host.cliAgents.listenerCount).toBe(0);
    host.cliAgents.emit({ type: 'updated', agent: agent('a') });
    await new Promise(r => setTimeout(r, 0));
    expect(got).toHaveLength(2);
  });

  it('isolates a throwing onError, sync or async, so later subscribers still get the event', async () => {
    const { bb: zcc, harness: host } = createFakePluginHost();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const got: string[] = [];
      const boom = () => { throw new Error('onError boom'); };
      zcc.sdk.cliAgents.subscribe({ onEvent: () => { throw new Error('sync'); }, onError: boom });
      zcc.sdk.cliAgents.subscribe({ onEvent: async () => { throw new Error('async'); }, onError: boom });
      zcc.sdk.cliAgents.subscribe({ onEvent: e => { got.push(e.type); }, onError: () => undefined });
      expect(() => host.cliAgents.emit({ type: 'created', agent: agent('a') })).not.toThrow();
      await new Promise(r => setTimeout(r, 10));
      expect(got).toEqual(['created']);
      expect(unhandled).toEqual([]);
    } finally { process.off('unhandledRejection', onUnhandled); }
  });

  it('rejects the 33rd listener', () => {
    const { bb: zcc, harness: host } = createFakePluginHost();
    for (let i = 0; i < 32; i++) zcc.sdk.cliAgents.subscribe({ onEvent: () => undefined, onError: () => undefined });
    expect(() => zcc.sdk.cliAgents.subscribe({ onEvent: () => undefined, onError: () => undefined })).toThrow();
  });
});
