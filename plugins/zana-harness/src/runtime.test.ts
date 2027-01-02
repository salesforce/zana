import { it, expect, vi } from 'vitest';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxToolCall, fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { createProviderRuntime, type RuntimeHostV1 } from './runtime.js';
it('isolates consumers and guards execution, quiet delivery, reload and revocation', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'zh-consumer-'));
  const model = { provider: 'fixture', modelId: 'fixture' };
  const ai = fauxProvider({
    provider: model.provider,
    api: 'test',
    models: [{ id: 'fixture', contextWindow: 128000 }],
  });
  const models = createModels();
  models.setProvider(ai.provider);
  const deliver = vi.fn();
  let granted = true,
    toolAllowed = true;
  const host: RuntimeHostV1 = {
    version: 1,
    dataDir,
    pluginId: 'one',
    providerId: 'one',
    authorized: async (_, name) => granted && (!name || toolAllowed),
    deliver,
  };
  const first = createProviderRuntime(host),
    second = createProviderRuntime({ ...host, pluginId: 'two', providerId: 'two' });
  const execute = vi.fn(async () => ({ count: 3 }));
  const profile = {
    model,
    models,
    progress: true,
    quietResponse: 'NO_UPDATE',
    tools: [{ name: 'count', inputSchema: { type: 'object' }, description: 'Count', execute }],
  };
  try {
    expect(() => createProviderRuntime({ ...host, version: 2 as 1 })).toThrow();
    await expect(first.open('../other', 'p', profile)).rejects.toThrow();
    const one = await first.open('thread', 'p', profile);
    await expect(first.open('thread', 'p', profile)).rejects.toThrow();
    ai.setResponses([
      () => fauxAssistantMessage([fauxToolCall('count', {}, { id: 'call' })], { stopReason: 'toolUse' }),
      () => fauxAssistantMessage('three'),
    ]);
    expect((await one.send('r1', 'Count')).text).toBe('three');
    expect(execute).toHaveBeenCalledOnce();
    expect(deliver.mock.calls.filter((c) => c[1].type === 'final')).toHaveLength(1);
    expect(deliver.mock.calls.some((c) => c[1].type === 'text')).toBe(false);
    await one.close();
    const consumer = await first.open('thread', 'p', profile);
    expect(await consumer.resume()).toBeUndefined();
    toolAllowed = false;
    ai.setResponses([
      () => fauxAssistantMessage([fauxToolCall('count', {}, { id: 'next' })], { stopReason: 'toolUse' }),
      () => fauxAssistantMessage('NO_UPDATE'),
    ]);
    await consumer.send('r2', 'Repeat');
    expect(execute).toHaveBeenCalledOnce();
    expect(deliver.mock.calls.filter((c) => c[1].type === 'final')).toHaveLength(1);
    const other = await second.open('thread', 'p', { ...profile, delivery: 'stream' });
    ai.setResponses([
      (c) => {
        expect(JSON.stringify(c.messages)).not.toContain('three');
        return fauxAssistantMessage('other');
      },
    ]);
    await other.send('r1', 'Hello');
    expect(deliver.mock.calls.some((c) => c[1].type === 'text')).toBe(true);
    expect(await readdir(dataDir)).toHaveLength(2);
    granted = false;
    await expect(other.send('r3', 'revoked')).rejects.toThrow();
    await first.dispose();
    await expect(consumer.send('r4', 'closed')).rejects.toThrow();
  } finally {
    await Promise.all([first.dispose(), second.dispose()]);
    await rm(dataDir, { recursive: true, force: true });
  }
});
