import { randomBytes, randomUUID } from 'node:crypto';
import { test, expect } from './fixtures/app.js';

const harness = 'zana-harness';
const model = 'openai/gpt-5.4-mini';
const existing = ['codex', 'claude-code', 'acp-opencode', 'pi'];

test.use({
  initialConfig: { sponsorPromptDismissed: true, composerShowModern: true, composerShowCliAgent: false, composerShowAutonomousTeam: false },
  launchEnv: {
    ZCC_FAKE_PROVIDER: '1',
    // The isolated runtime never opens a login keychain. Use the same ephemeral
    // device-key path as the Bots vault to exercise encrypted account writes.
    ZCC_E2E_PEER_BOOT_KEY_HEX: randomBytes(32).toString('hex'),
    ZCC_OFFICIAL_MARKETPLACE_URL: 'off',
    ZCC_MANAGED_DEV_BUILTIN_PLUGIN_HOT_RELOAD: '0',
    // The catalog is local. Exercise discovery without sending a turn or inheriting a real model key.
    OPENAI_API_KEY: 'synthetic-e2e-catalog-key',
    ANTHROPIC_API_KEY: '',
    GEMINI_API_KEY: '',
    GOOGLE_API_KEY: '',
    ZANA_HARNESS_MODEL: model
  }
});

test('Zana Harness is opt-in, discovers models without a usable machine and preserves existing providers', async ({ app }) => {
  test.setTimeout(120_000);
  const win = app.window;
  const plugin = () => win.evaluate(async id => (await window.cc.pluginApps.list()).find(row => row.id === id), harness);
  const providers = () => win.evaluate(async () => {
    const response = await fetch('/api/v1/threads/providers');
    if (!response.ok) throw new Error(`Provider catalog returned ${response.status}`);
    const body = await response.json() as { providers: Array<{ id: string; available: boolean }> };
    return body.providers.filter(row => row.available).map(row => row.id);
  });
  const toggle = async () => {
    await win.getByTestId('nav-extensions').click();
    await win.getByTestId('extensions-nav-installed').click();
    const group = win.getByRole('button', { name: /^Coding agents/ });
    await expect(group).toBeVisible();
    if (await group.getAttribute('aria-expanded') === 'false') await group.click();
    return win.getByTestId('plugin-row-zana-harness').getByRole('switch');
  };
  // Plugins has a separate sidebar. Return to the app before using Home navigation.
  const leavePlugins = () => win.getByRole('link', { name: 'Back to app', exact: true }).click();
  const openPicker = async () => {
    await win.getByTestId('nav-home').click();
    const composer = win.locator('.home-agent-composer .thread-command-composer').first();
    await composer.getByTestId('model-reasoning-picker-trigger').click();
    const picker = win.getByTestId('model-reasoning-picker-menu');
    await expect(picker).toBeVisible();
    return picker;
  };

  await expect.poll(plugin, { timeout: 60_000 }).toMatchObject({ enabled: false, experimental: true });
  await expect.poll(providers, { timeout: 60_000 }).toEqual(expect.arrayContaining(existing));
  expect(await providers()).not.toContain(harness);
  const before = await openPicker();
  await expect(before.getByTestId('model-reasoning-provider-fake')).toBeVisible();
  await expect(before.getByTestId('model-reasoning-provider-zana-harness')).toHaveCount(0);
  await win.keyboard.press('Escape');

  const enable = await toggle();
  await expect(enable).not.toBeChecked();
  await enable.click();
  await expect.poll(plugin, { timeout: 60_000 }).toMatchObject({ enabled: true, status: 'running' });
  await expect.poll(providers).toEqual(expect.arrayContaining([...existing, harness]));

  // Exercise signed desktop RPC and the real provider child without a network request.
  const accounts = await win.evaluate(async id => {
    const rpc = (method: string, args: unknown = {}) => window.cc.pluginApps.callRpc(id, method, args);
    const list = async () => await rpc('desktop.accountsList') as {
      revision: string; canSave: boolean; accounts: Array<{id: string; label: string}>; models: string[];
    };
    const initial = await list();
    if (!initial.canSave) throw Error('The isolated desktop needs protected device storage');
    const label = 'Harness E2E';
    const key = 'sk-synthetic-e2e-account';
    await rpc('desktop.accountsUpdate', {action: 'add', provider: 'anthropic', label, key, revision: initial.revision});
    const saved = await list();
    const account = saved.accounts.find(row => row.label === label);
    if (!account) throw Error('Saved account is missing');
    const models = saved.models.filter(model => model.startsWith('anthropic/'));
    await rpc('desktop.accountsUpdate', {action: 'remove', id: account.id, revision: saved.revision});
    const after = await list();
    const login = await rpc('desktop.chatgptStart') as {id: string};
    const cancelled = await rpc('desktop.chatgptStatus', {id: login.id, cancel: true});
    return { hidden: !JSON.stringify(saved).includes(key), available: models.length > 0,
      removed: !after.accounts.some(a => a.id === account.id), cancelled };
  }, harness);
  expect(accounts).toEqual({hidden: true, available: true, removed: true, cancelled: {status: 'cancelled'}});

  // A fresh UUID cannot resolve to the fixture's local daemon. Neither single nor streamed
  // discovery may require that daemon or accidentally fall back to its CLI model catalog.
  const discovery = await win.evaluate(async ({ hostId, providerId }) => {
    const query = new URLSearchParams({ hostId, providerId, refresh: '1' });
    const endpoint = '/api/v1/system/execution-options?';
    const direct = await fetch(endpoint + query);
    const stream = await fetch(endpoint + query + '&stream=1');
    const unknownProject = await fetch(endpoint + query + '&projectId=unregistered-fixture-project');
    return {
      status: direct.status,
      direct: await direct.json(),
      streamStatus: stream.status,
      records: (await stream.text()).trim().split('\n').map(line => JSON.parse(line)),
      unknownProject: unknownProject.status
    };
  }, { hostId: randomUUID(), providerId: harness });
  const catalog = {
    providers: expect.arrayContaining([expect.objectContaining({ id: harness, placement: 'server', available: true })]),
    models: expect.arrayContaining([expect.objectContaining({ id: model, isDefault: true })]),
    modelLoadError: null
  };
  expect(discovery).toMatchObject({
    status: 200, direct: catalog, streamStatus: 200,
    records: [{ providerId: harness, options: catalog }], unknownProject: 404
  });
  expect(JSON.stringify(discovery)).not.toContain('synthetic-e2e-catalog-key');

  await leavePlugins();
  const picker = await openPicker();
  const tab = picker.getByTestId('model-reasoning-provider-zana-harness');
  await expect(tab).toHaveAccessibleName('Zana Harness');
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  const choice = picker.getByTestId(`model-reasoning-model-${model}`);
  await expect(choice).toBeVisible({ timeout: 30_000 });
  await choice.click();
  await expect(picker).toBeHidden();

  // Restore the fixture default first. A deliberately selected missing provider has its
  // own recovery tab, which would be different from a normal fresh picker after opt-out.
  const trigger = win.locator('.home-agent-composer .thread-command-composer').first().getByTestId('model-reasoning-picker-trigger');
  await trigger.click();
  await expect(picker.getByTestId('model-reasoning-provider-zana-harness')).toHaveAttribute('aria-selected', 'true');
  await picker.getByTestId('model-reasoning-provider-fake').click();
  await picker.getByTestId('model-reasoning-model-fake-model').click();
  await expect(picker).toBeHidden();

  const disable = await toggle();
  await expect(disable).toBeChecked();
  await disable.click();
  await expect.poll(plugin).toMatchObject({ enabled: false });
  await expect.poll(providers).not.toContain(harness);
  await expect.poll(providers).toEqual(expect.arrayContaining(existing));
  await leavePlugins();
  const after = await openPicker();
  await expect(after.getByTestId('model-reasoning-provider-zana-harness')).toHaveCount(0);
  await expect(after.getByTestId('model-reasoning-provider-fake')).toBeVisible();
});
