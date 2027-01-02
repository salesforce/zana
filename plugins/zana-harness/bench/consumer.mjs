// Frozen V1 consumer. This intentionally resolves the package's built export.
import { createProviderRuntime } from '@zcc-ext/zana-harness/runtime';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxToolCall, fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
const dataDir = await mkdtemp(join(tmpdir(), 'consumer-v1-'));
const ai = fauxProvider({ provider: 'test', api: 'test', models: [{ id: 'demo', contextWindow: 128000 }] });
const models = createModels();
models.setProvider(ai.provider);
const events = [];
const host = {
  version: 1,
  dataDir,
  pluginId: 'consumer',
  providerId: 'consumer',
  authorized: async (s) => s.projectId === 'fixture',
  deliver: (_, event) => events.push(event),
};
const runtime = createProviderRuntime(host);
const other = createProviderRuntime({
  ...host,
  pluginId: 'second',
  providerId: 'independent',
  deliver: () => {},
});
let calls = 0;
const profile = { models, model: { provider: 'test', modelId: 'demo' } };
try {
  assert.throws(() => createProviderRuntime({ ...host, version: 2 }), /version/);
  const peer = await other.open('shared', 'fixture', profile);
  for (let i = 0; i < 2; i++) {
    const session = await runtime.open('shared', 'fixture', {
      ...profile,
      tools: [
        {
          name: 'count',
          inputSchema: { type: 'object' },
          description: 'Count fixture rows',
          execute: async () => {
            calls++;
            return { count: 3 };
          },
        },
      ],
    });
    ai.setResponses([
      ...(i
        ? []
        : [
            () =>
              fauxAssistantMessage([fauxToolCall('count', {}, { id: 'one' })], { stopReason: 'toolUse' }),
          ]),
      () => fauxAssistantMessage('answer ' + i),
    ]);
    assert.equal((await session.send('req' + i, 'Hello')).text, 'answer ' + i);
    await session.close();
  }
  assert.equal(events.filter((e) => e.type === 'final').length, 2);
  assert.equal(calls, 1);
  await runtime.dispose();
  await assert.rejects(runtime.open('shared', 'fixture', profile));
  ai.setResponses([() => fauxAssistantMessage('independent')]);
  assert.equal((await peer.send('req0', 'Hello')).text, 'independent');
  await peer.close();
  console.log(
    'V1 consumer passed with one tool call, reopen, incompatible version, isolated second consumer and disposal',
  );
} finally {
  await other.dispose();
  await runtime.dispose();
  await rm(dataDir, { recursive: true, force: true });
}
