import { join } from 'node:path';
import type { PluginSdkConnectWebhooks } from '@zana-ai/zcc-plugin-sdk/server';
import { ConnectRequestError, connectRequest, type ConnectFetch } from './connect-account.js';
import { MobileConnectionStore } from './connection.js';

const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;
const PATH = '/bot-webhooks';

function isDeliveryCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The server owns the Connect credential and the endpoint namespace. */
export async function manageConnectWebhook(
  dataDir: string,
  pluginId: string,
  input: Parameters<PluginSdkConnectWebhooks['manage']>[0],
  fetcher?: ConnectFetch
): ReturnType<PluginSdkConnectWebhooks['manage']> {
  if (!input || typeof input.id !== 'string' || !ID.test(input.id) ||
    !['create', 'rotate', 'delete', 'test', 'set-enabled', 'status'].includes(input.action) ||
    (input.action === 'create' && (typeof input.relayKey !== 'string' || !KEY.test(input.relayKey) ||
      (input.enabled !== undefined && typeof input.enabled !== 'boolean'))) ||
    (input.action === 'set-enabled' && typeof input.enabled !== 'boolean')) {
    throw new Error('Invalid webhook management request.');
  }
  const store = new MobileConnectionStore(join(dataDir, 'mobile', 'connection.json'));
  const connection = store.read();
  if (connection.mode !== 'connect' || !connection.accountUrl || !connection.relayToken) {
    throw new Error('Sign in to Zana Connect in Settings → Remote access to create or test webhooks.');
  }
  const { action, id } = input;
  let result;
  try {
    result = await connectRequest(connection.accountUrl, `${PATH}/manage`, connection.relayToken, {
      action,
      id,
      pluginId,
      ...(action === 'create' ? { relayKey: input.relayKey, enabled: input.enabled } : {}),
      ...(action === 'set-enabled' ? { enabled: input.enabled } : {})
    }, fetcher);
  } catch (error) {
    if (error instanceof ConnectRequestError) {
      if (error.code === 'webhook_not_found') {
        throw new Error('This webhook’s Zana Connect enrollment or target changed. Delete and recreate the webhook routine.');
      }
      if (error.code === 'computer_offline' || error.code === 'webhook_offline') {
        throw new Error('Keep Zana running with Remote access on and check that the bot’s machine is online.');
      }
      if (error.status === 404) throw new Error('This Zana Connect service needs an update to support Bot webhooks.');
    }
    throw error;
  }
  const current = new MobileConnectionStore(join(dataDir, 'mobile', 'connection.json')).read();
  if (current.relayToken !== connection.relayToken || current.accountUrl !== connection.accountUrl) {
    throw new Error('Zana Connect changed during webhook setup. Try again.');
  }
  if (action === 'delete' && result.deleted === true) return { deleted: true };
  if (action === 'test' && result.status === 'test') return { status: 'test' };
  if (action === 'set-enabled' && result.enabled === input.enabled) return { enabled: input.enabled };
  if (action === 'status' && isDeliveryCount(result.queued) && isDeliveryCount(result.delivered) && isDeliveryCount(result.failed)) {
    return { queued: result.queued, delivered: result.delivered, failed: result.failed };
  }
  if (action === 'create' || action === 'rotate') {
    const url = `${connection.accountUrl}/api/connect${PATH}/${id}`;
    if (result.url === url && typeof result.secret === 'string' && KEY.test(result.secret)) {
      return { url, secret: result.secret };
    }
  }
  throw new Error('Zana Connect returned an invalid webhook response.');
}
