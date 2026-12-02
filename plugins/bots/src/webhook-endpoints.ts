import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PluginHttpResponse, PluginSdkConnectWebhookQueueStatus, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { webhookBotInstanceId, type Bot } from './model.js';
import { BotService, BotWebhookError } from './service.js';

const PREFIX = 'webhook:endpoint:';
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SIGNATURE = /^[a-f0-9]{64}$/;
const MAX_ENVELOPE_BYTES = 64 * 1024;
const ENVELOPE_TTL_MS = 60_000;
const ENABLED_SYNC_BATCH = 8;

export type WebhookAction = 'create' | 'rotate' | 'test';

interface Binding {
  botId: string;
  botInstanceId: string;
  projectId: string;
  hostId: string | null;
  url?: string;
  syncedEnabled?: boolean;
}

type Api = Pick<ZccPluginApi, 'storage' | 'sdk'>;

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

const error = (status: number, code: string): PluginHttpResponse => ({ status, json: { error: code } });

/** Authenticated Connect transport for an exact, owner-configured routine. */
export class BotWebhookEndpoints {
  private readonly operations = new Map<string, Promise<unknown>>();
  private syncOffset = 0;

  constructor(
    private readonly zcc: Api,
    private readonly bots: Pick<BotService, 'requireBot' | 'receiveWebhook'>,
    private readonly now = Date.now
  ) {}

  private async serialize<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const next = (this.operations.get(id) ?? Promise.resolve()).then(operation, operation);
    this.operations.set(id, next);
    try { return await next; }
    finally { if (this.operations.get(id) === next) this.operations.delete(id); }
  }

  private async target(botId: string, routineId: string): Promise<{ binding: Binding; enabled: boolean }> {
    const bot = await this.bots.requireBot(botId);
    const routine = bot.routines.find(row => row.id === routineId && row.trigger === 'webhook');
    if (!ID.test(routineId) || !routine) {
      throw new Error('Webhook routine not found.');
    }
    return {
      binding: { botId: bot.id, botInstanceId: webhookBotInstanceId(bot), projectId: bot.projectId, hostId: bot.hostId ?? null },
      enabled: routine.enabled
    };
  }

  private async binding(id: string, target: Binding): Promise<Binding | undefined> {
    const row = await this.zcc.storage.kv.get<Binding>(PREFIX + id);
    if (row && (row.botId !== target.botId || row.botInstanceId !== target.botInstanceId ||
      row.projectId !== target.projectId || row.hostId !== target.hostId)) {
      throw new Error('The bot’s execution target changed. Delete and recreate this webhook routine.');
    }
    return row;
  }

  private async relayKey(id: string): Promise<string> {
    const key = await this.zcc.storage.deviceKey();
    try {
      return createHmac('sha256', key).update(`bot-routine-webhook/v1:${id}`).digest('base64url');
    } finally {
      key.fill(0);
    }
  }

  async status(botId: string, routineId: string): Promise<{ url?: string; queue?: PluginSdkConnectWebhookQueueStatus }> {
    const { binding: target } = await this.target(botId, routineId);
    const binding = await this.binding(routineId, target);
    if (!binding?.url) return {};
    const status = await this.zcc.sdk.experimental_connectWebhooks?.manage({ action: 'status', id: routineId }).catch(() => undefined);
    if (status && 'queued' in status) {
      const { queued, delivered, failed } = status;
      return { url: binding.url, queue: { queued, delivered, failed } };
    }
    return { url: binding.url };
  }

  async manage(botId: string, id: string, action: WebhookAction) {
    return this.serialize(id, async () => {
      const { binding: target, enabled } = await this.target(botId, id);
      const stored = await this.binding(id, target);
      const connect = this.zcc.sdk.experimental_connectWebhooks;
      if (!connect) throw new Error('Update Zana to manage webhook routines.');
      if (action === 'create') {
        if (stored?.url) return { url: stored.url };
        const relayKey = await this.relayKey(id);
        // Store the binding first so retrying a failed setup uses the same registration.
        if (!stored) await this.zcc.storage.kv.set(PREFIX + id, target);
        const result = await connect.manage({ action, id, relayKey, enabled });
        if (!('url' in result)) throw new Error('Zana Connect did not create a webhook.');
        // If an earlier attempt lost its response, reconcile its flag even though the URL is stable.
        await this.zcc.storage.kv.set(PREFIX + id, { ...target, url: result.url, ...(!stored && { syncedEnabled: enabled }) });
        return result;
      }
      if (!stored?.url) throw new Error('Create this webhook first.');
      return connect.manage({ action, id });
    });
  }

  /** Keep Connect's admission flag in sync after the local change commits. */
  async syncEnabled(botId: string, id: string): Promise<void> {
    await this.serialize(id, async () => {
      const connect = this.zcc.sdk.experimental_connectWebhooks;
      if (!connect) return;
      const { binding: target, enabled } = await this.target(botId, id);
      const stored = await this.binding(id, target);
      if (!stored?.url || stored.syncedEnabled === enabled) return;
      const result = await connect.manage({ action: 'set-enabled', id, enabled });
      if (!('enabled' in result) || result.enabled !== enabled) throw new Error('Zana Connect did not update the webhook.');
      await this.zcc.storage.kv.set(PREFIX + id, { ...stored, syncedEnabled: enabled });
    });
  }

  /** Round-robin retries bound the work per tick even when Connect is unreachable. */
  async reconcile(bots: readonly Bot[]): Promise<void> {
    const routines = bots.flatMap(bot => bot.routines.filter(routine => routine.trigger === 'webhook')
      .map(routine => ({ botId: bot.id, routineId: routine.id })));
    if (routines.length === 0) return;
    const count = Math.min(ENABLED_SYNC_BATCH, routines.length);
    const offset = this.syncOffset % routines.length;
    const end = offset + count;
    const batch = [...routines.slice(offset, end), ...routines.slice(0, Math.max(0, end - routines.length))];
    this.syncOffset = end % routines.length;
    await Promise.allSettled(batch.map(({ botId, routineId }) => this.syncEnabled(botId, routineId)));
  }

  /** Local removal takes effect even when the hosted registration is unreachable. */
  async revoke(bot: Pick<Bot, 'id' | 'instanceId' | 'createdAt'>, id: string): Promise<void> {
    if (!ID.test(id)) return;
    await this.serialize(id, async () => {
      const row = await this.zcc.storage.kv.get<Binding>(PREFIX + id);
      if (!row || row.botId !== bot.id || row.botInstanceId !== webhookBotInstanceId(bot)) return;
      await this.zcc.storage.kv.delete(PREFIX + id);
      await this.zcc.sdk.experimental_connectWebhooks?.manage({ action: 'delete', id });
    });
  }

  async receive(raw: unknown): Promise<PluginHttpResponse> {
    const envelope = object(raw);
    if (typeof envelope?.body !== 'string' || Buffer.byteLength(envelope.body) > MAX_ENVELOPE_BYTES ||
      typeof envelope.signature !== 'string' || !SIGNATURE.test(envelope.signature)) {
      return error(401, 'webhook_invalid_signature');
    }
    let input: Record<string, unknown> | undefined;
    try { input = object(JSON.parse(envelope.body)); }
    catch { return error(401, 'webhook_invalid_signature'); }
    if (typeof input?.id !== 'string' || !ID.test(input.id)) return error(401, 'webhook_invalid_signature');
    const key = await this.relayKey(input.id);
    const expected = createHmac('sha256', key).update(envelope.body).digest();
    if (!timingSafeEqual(expected, Buffer.from(envelope.signature, 'hex')) ||
      typeof input.issuedAt !== 'number' || Math.abs(input.issuedAt - this.now()) > ENVELOPE_TTL_MS) {
      return error(401, 'webhook_invalid_signature');
    }
    const payload = object(input.payload);
    if (!payload || typeof input.deliveryId !== 'string' || typeof input.test !== 'boolean') {
      return error(400, 'webhook_invalid_delivery');
    }
    const { id, test, deliveryId } = input;
    const binding = await this.zcc.storage.kv.get<Binding>(PREFIX + id);
    if (!binding) return error(404, 'webhook_not_found');
    try {
      const result = await this.bots.receiveWebhook({
        botId: binding.botId,
        botInstanceId: binding.botInstanceId,
        projectId: binding.projectId,
        hostId: binding.hostId,
        routineId: id,
        deliveryId,
        payload,
        test
      });
      return { status: result.status === 'test' ? 200 : 202, json: { status: result.status } };
    } catch (failure) {
      if (failure instanceof BotWebhookError) return error(failure.status, failure.code);
      return error(503, 'webhook_dispatch_unconfirmed');
    }
  }
}
