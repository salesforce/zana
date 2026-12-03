import { createHmac } from 'node:crypto';
import type { PluginSdkConnectWebhooks } from '@zana-ai/zcc-plugin-sdk/server';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { describe, expect, it, vi } from 'vitest';
import plugin from '../server.js';
import { channelTestDatabase } from './channel-test-db.js';
import { newBot } from './model.js';
import { BotWebhookError } from './service.js';
import { BotWebhookEndpoints } from './webhook-endpoints.js';

const id = '00000000-0000-4000-8000-000000000001';
const url = `https://fixture.test/api/connect/bot-webhooks/${id}`;
const timestamp = 1_790_000_000_000;
const secret = 's'.repeat(43);

function fixture() {
  const host = createFakePluginHost({ pluginId: 'bots' });
  const key = async () => createHmac('sha256', await host.zcc.storage.deviceKey())
    .update(`bot-routine-webhook/v1:${id}`).digest('base64url');
  const manage = vi.fn<PluginSdkConnectWebhooks['manage']>(async input => {
    if (input.action === 'test') return { status: 'test' };
    if (input.action === 'delete') return { deleted: true };
    if (input.action === 'status') return { queued: 1, delivered: 2, failed: 3 };
    if (input.action === 'set-enabled') return { enabled: input.enabled };
    return { url, secret };
  });
  host.zcc.sdk.experimental_connectWebhooks = { manage };
  const bot = {
    ...newBot({ name: 'Scout', projectId: 'project' }, 'scout', 42),
    routines: [{ id, name: 'Deploy', enabled: true, cron: '', trigger: 'webhook' as const, prompt: 'Summarize deployments.' }]
  };
  const requireBot = vi.fn(async () => bot);
  const receiveWebhook = vi.fn(async (): Promise<{status: 'accepted' | 'test'}> => ({ status: 'accepted' }));
  const endpoints = new BotWebhookEndpoints(host.zcc, { requireBot, receiveWebhook }, () => timestamp);
  async function envelope(fields: Record<string, unknown> = {}) {
    const body = JSON.stringify({ id, deliveryId: 'deployment-42', issuedAt: timestamp, payload: { state: 'failed' }, test: false, ...fields });
    return { body, signature: createHmac('sha256', await key()).update(body).digest('hex') };
  }
  return { host, manage, requireBot, receiveWebhook, endpoints, envelope, bot, key };
}

describe('Bot webhook Connect transport', () => {
  it('scopes management to a saved routine, hides the secret after setup, and revokes its binding', async () => {
    const f = fixture();
    await expect(f.endpoints.status('scout', id)).resolves.toEqual({});
    await expect(f.endpoints.manage('scout', id, 'test')).rejects.toThrow('Create this webhook first');
    await expect(f.endpoints.manage('scout', id, 'create')).resolves.toEqual({ url, secret });
    expect(f.manage).toHaveBeenCalledWith({ action: 'create', id, relayKey: await f.key(), enabled: true });
    await expect(f.endpoints.status('scout', id)).resolves.toEqual({ url, queue: { queued: 1, delivered: 2, failed: 3 } });
    await expect(f.endpoints.manage('scout', id, 'create')).resolves.toEqual({ url });
    expect(f.manage.mock.calls.filter(([request]) => request.action === 'create')).toHaveLength(1);
    await expect(f.endpoints.manage('scout', id, 'test')).resolves.toEqual({ status: 'test' });
    await expect(f.endpoints.manage('scout', id, 'rotate')).resolves.toEqual({ url, secret });
    await f.endpoints.revoke({ ...f.bot, createdAt: 43 }, id);
    expect(f.manage).not.toHaveBeenCalledWith({ action: 'delete', id });
    await f.endpoints.revoke(f.bot, id);
    expect(f.manage).toHaveBeenCalledWith({ action: 'delete', id });
    await expect(f.endpoints.status('scout', id)).resolves.toEqual({});
  });

  it('rejects malformed, stale, or unbound envelopes before dispatch and scopes a verified delivery', async () => {
    const f = fixture();
    const signed = await f.envelope();
    const stale = await f.envelope({ issuedAt: timestamp - 60_001 });
    const invalidId = await f.envelope({ id: 'different' });
    for (const rejected of [null, { body: ' '.repeat(65_537), signature: signed.signature }, { ...signed, body: 'invalid' },
      { ...signed, signature: 'a'.repeat(64) }, stale, invalidId]) {
      await expect(f.endpoints.receive(rejected)).resolves.toMatchObject({ status: 401 });
    }
    await expect(f.endpoints.receive(await f.envelope({ payload: [] }))).resolves.toMatchObject({ status: 400 });
    await expect(f.endpoints.receive(signed)).resolves.toMatchObject({ status: 404 });
    expect(f.receiveWebhook).not.toHaveBeenCalled();

    await f.endpoints.manage('scout', id, 'create');
    await expect(f.endpoints.receive(signed)).resolves.toEqual({ status: 202, json: { status: 'accepted' } });
    expect(f.receiveWebhook).toHaveBeenCalledWith({
      botId: 'scout', botInstanceId: 'legacy-42', projectId: 'project', hostId: null,
      routineId: id, deliveryId: 'deployment-42', test: false, payload: { state: 'failed' }
    });
    f.receiveWebhook.mockResolvedValueOnce({ status: 'test' });
    await expect(f.endpoints.receive(await f.envelope({ test: true }))).resolves.toEqual({ status: 200, json: { status: 'test' } });
    f.receiveWebhook.mockRejectedValueOnce(new BotWebhookError(409, 'webhook_busy', 'busy'));
    await expect(f.endpoints.receive(signed)).resolves.toEqual({ status: 409, json: { error: 'webhook_busy' } });
    f.receiveWebhook.mockRejectedValueOnce(new Error('private details'));
    await expect(f.endpoints.receive(signed)).resolves.toEqual({ status: 503, json: { error: 'webhook_dispatch_unconfirmed' } });
  });

  it('uses the same registration after a lost response and detects a changed target', async () => {
    const f = fixture();
    f.manage.mockRejectedValueOnce(new Error('Offline'));
    await expect(f.endpoints.manage('scout', id, 'create')).rejects.toThrow('Offline');
    await expect(f.endpoints.manage('scout', id, 'create')).resolves.toEqual({ url, secret });
    expect(f.manage.mock.calls[0]).toEqual(f.manage.mock.calls[1]);
    f.requireBot.mockResolvedValueOnce({ ...f.bot, projectId: 'different' });
    await expect(f.endpoints.status('scout', id)).rejects.toThrow('execution target changed');
    await expect(f.endpoints.status('scout', 'scheduled')).rejects.toThrow('Webhook routine not found');
  });

  it('keeps showing a saved URL when Connect status is unavailable', async () => {
    const f = fixture();
    await f.endpoints.manage('scout', id, 'create');
    f.manage.mockRejectedValueOnce(new Error('Offline'));
    await expect(f.endpoints.status('scout', id)).resolves.toEqual({ url });
    delete f.host.zcc.sdk.experimental_connectWebhooks;
    await expect(f.endpoints.status('scout', id)).resolves.toEqual({ url });
  });

  it('reconciles legacy bindings and retries a paused flag after a failed update', async () => {
    const f = fixture();
    const kvKey = `webhook:endpoint:${id}`;
    await f.endpoints.syncEnabled('scout', id);
    expect(f.manage).not.toHaveBeenCalled();
    await f.endpoints.manage('scout', id, 'create');
    await f.endpoints.syncEnabled('scout', id);
    expect(f.manage).toHaveBeenCalledOnce();

    const saved = await f.host.zcc.storage.kv.get<Record<string, unknown>>(kvKey);
    const { syncedEnabled: _flag, ...legacy } = saved!;
    await f.host.zcc.storage.kv.set(kvKey, legacy);
    await f.endpoints.reconcile([f.bot]);
    expect(f.manage).toHaveBeenLastCalledWith({ action: 'set-enabled', id, enabled: true });
    expect(await f.host.zcc.storage.kv.get(kvKey)).toMatchObject({ syncedEnabled: true });

    f.bot.routines[0].enabled = false;
    f.manage.mockResolvedValueOnce({ enabled: true });
    await expect(f.endpoints.syncEnabled('scout', id)).rejects.toThrow('did not update');
    expect(await f.host.zcc.storage.kv.get(kvKey)).toMatchObject({ syncedEnabled: true });
    f.manage.mockRejectedValueOnce(new Error('Connect is down'));
    await expect(f.endpoints.reconcile([f.bot])).resolves.toBeUndefined();
    expect(await f.host.zcc.storage.kv.get(kvKey)).toMatchObject({ syncedEnabled: true });
    await f.endpoints.reconcile([f.bot]);
    expect(f.manage).toHaveBeenLastCalledWith({ action: 'set-enabled', id, enabled: false });
    expect(await f.host.zcc.storage.kv.get(kvKey)).toMatchObject({ syncedEnabled: false });
  });

  it('reads the latest enabled flag for queued updates to the same routine', async () => {
    const f = fixture();
    await f.endpoints.manage('scout', id, 'create');
    const { promise: started, resolve: begin } = Promise.withResolvers<void>();
    const { promise: update, resolve: finish } = Promise.withResolvers<{ enabled: boolean }>();
    f.manage.mockImplementationOnce(async () => {
      begin();
      return update;
    });
    f.bot.routines[0].enabled = false;
    const paused = f.endpoints.syncEnabled('scout', id);
    await started;
    const changed = f.endpoints.syncEnabled('scout', id);
    f.bot.routines[0].enabled = true;
    finish({ enabled: false });
    await Promise.all([paused, changed]);
    expect(f.manage.mock.calls.slice(1).map(([request]) => request)).toEqual([
      { action: 'set-enabled', id, enabled: false },
      { action: 'set-enabled', id, enabled: true }
    ]);
  });

  it('limits the number of reconciled routines per tick without starving later bindings', async () => {
    const f = fixture();
    const base = f.bot.routines[0];
    const ids = Array.from({ length: 10 }, (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);
    f.bot.routines = ids.map(routineId => ({ ...base, id: routineId }));
    const kv = f.host.zcc.storage.kv;
    for (const routineId of ids) {
      await kv.set(`webhook:endpoint:${routineId}`, { botId: f.bot.id, botInstanceId: 'legacy-42', projectId: 'project', hostId: null, url });
    }
    await f.endpoints.reconcile([]);
    await f.endpoints.reconcile([f.bot]);
    expect(f.manage).toHaveBeenCalledTimes(8);
    await f.endpoints.reconcile([f.bot]);
    expect(f.manage.mock.calls.map(([request]) => request.id)).toEqual(ids);
  });

  it('commits a local pause without waiting for Connect and retries it on the routine tick', async () => {
    const { zcc, harness } = createFakePluginHost({ pluginId: 'bots', database: channelTestDatabase(),
      listProjects: async () => [{ id: 'project', name: 'Project' }] });
    const { promise: sync, reject } = Promise.withResolvers<never>();
    const manage = vi.fn<PluginSdkConnectWebhooks['manage']>().mockResolvedValueOnce({ url, secret })
      .mockImplementationOnce(() => sync).mockResolvedValueOnce({ enabled: false });
    zcc.sdk.experimental_connectWebhooks = { manage };
    await plugin(zcc);
    await harness.callRpc('create', { name: 'Scout', projectId: 'project' });
    const created = await harness.callRpc('addRoutine', { bot: 'scout', routine: {
      name: 'Deploy', trigger: 'webhook', enabled: true, prompt: 'Summarize deployments.'
    } }) as { routines: { id: string }[] };
    const target = { bot: 'scout', routineId: created.routines[0].id };
    await harness.callRpc('desktop.webhookManage', { ...target, action: 'create' });

    await expect(harness.callRpc('updateRoutine', { ...target, patch: { enabled: false } }))
      .resolves.toMatchObject({ routines: [{ enabled: false }] });
    await vi.waitFor(() => expect(manage).toHaveBeenCalledWith({ action: 'set-enabled', id: target.routineId, enabled: false }));
    reject(new Error('Connect is offline'));
    await harness.schedules[0].job();
    expect(manage.mock.calls.slice(1).map(([request]) => request)).toEqual([
      { action: 'set-enabled', id: target.routineId, enabled: false },
      { action: 'set-enabled', id: target.routineId, enabled: false }
    ]);
    await expect(harness.callRpc('get', { bot: 'scout' })).resolves.toMatchObject({ bot: { routines: [{ enabled: false }] } });
  });
});
