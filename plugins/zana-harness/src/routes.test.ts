import { randomUUID } from 'node:crypto';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { it, expect } from 'vitest';
import { createAccounts } from './accounts.js';
import { createAgentModels } from './models.js';
import { accountModel, qualify, selectRoutes } from './routes.js';

const model = 'openai/gpt-5.4-mini';
const thread = { kind: 'thread' as const, threadId: 'test-a', projectId: 'demo', model };
it('persists independent routes across a default change, restart, explicit switch and removal', async () => {
  const { harness, zcc } = createFakePluginHost({ pluginId: 'zana-harness' });
  try {
    const a = createAccounts(zcc);
    for (const label of ['Work', 'Home'])
      await a.update({
        action: 'add',
        provider: 'openai',
        label,
        key: 'sk-fixture-' + label,
        revision: (await a.list()).revision,
      });
    const {
      accounts: [work, home],
      revision,
    } = await a.list();
    const b = { ...thread, threadId: 'test-b' };
    expect((await a.serverEnvironment(thread)).OPENAI_API_KEY).toBe('sk-fixture-Work');
    await a.update({ action: 'select', id: home!.id, revision });
    const restored = createAccounts(zcc);
    const [one, two] = await Promise.all([
      restored.serverEnvironment(thread),
      restored.serverEnvironment(b),
    ]);
    expect(one.OPENAI_API_KEY).toBe('sk-fixture-Work');
    expect(two.OPENAI_API_KEY).toBe('sk-fixture-Home');
    expect(JSON.stringify(await zcc.storage.kv.get('thread-account.test-a'))).not.toContain('sk-fixture');
    const pick = accountModel(model, work!.id);
    const listed = createAgentModels(await restored.serverEnvironment({ kind: 'catalog' })).listCatalog()
      .models;
    expect(listed.find((r) => r.id === pick)?.displayName).toContain('Work');
    expect(JSON.stringify(listed)).not.toContain('sk-fixture');
    expect(() => createAgentModels(two).settingsFor({ model: pick })).toThrow();
    const switched = await restored.serverEnvironment({ ...b, model: pick });
    expect(switched.OPENAI_API_KEY).toBe(one.OPENAI_API_KEY);
    expect(createAgentModels(switched).settingsFor({ model: pick }).model).toEqual({
      provider: 'openai',
      modelId: 'gpt-5.4-mini',
    });
    await expect(restored.serverEnvironment({ ...thread, projectId: 'foreign' })).rejects.toThrow();
    await restored.update({ action: 'remove', id: work!.id, revision: (await restored.list()).revision });
    await expect(restored.serverEnvironment(thread)).rejects.toThrow();
    await expect(restored.serverEnvironment({ ...b, model: pick })).rejects.toThrow();
    expect(
      (await restored.serverEnvironment({ ...thread, model: accountModel(model, home!.id) }))
        .OPENAI_API_KEY,
    ).toBe('sk-fixture-Home');
  } finally {
    await harness.dispose();
  }
});
it('denies unsupported providers and plans and keeps explicit environment sources', () => {
  const id = randomUUID();
  const offers = [{ id, provider: 'openai' as const, label: 'Fixture', selected: true, models: ['other'] }];
  const pins = selectRoutes(undefined, thread, []);
  expect(selectRoutes(pins, thread, offers).accounts.openai).toBe('environment');
  expect(qualify('default')).toBeUndefined();
  for (const name of [
    'wrong/model',
    'openai/../../file',
    model + '@bad',
    model + '@' + id,
    model + '@' + randomUUID(),
    'anthropic/demo@' + id,
  ]) {
    expect(() => selectRoutes(pins, { ...thread, model: name }, offers)).toThrow();
  }
  expect(selectRoutes(pins, { ...thread, model: 'openai/other@' + id }, offers).accounts.openai).toBe(id);
});
