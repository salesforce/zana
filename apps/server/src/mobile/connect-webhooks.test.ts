import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MobileConnectionStore, type MobileConnectionInput } from './connection.js';
import { manageConnectWebhook } from './connect-webhooks.js';

const accountUrl = 'https://account.example.test';
const id = '299e21ad-88c3-4c5f-a9bf-1af39760a686';
const relayKey = 'k'.repeat(43);
const secret = 's'.repeat(43);
const manageUrl = `${accountUrl}/api/connect/bot-webhooks/manage`;
const webhookUrl = `${accountUrl}/api/connect/bot-webhooks/${id}`;
const enrollment: MobileConnectionInput = {
  mode: 'connect',
  accountUrl,
  publicUrl: 'https://desktop.connect.example.test',
  serverId: 'test-computer',
  relayToken: 'd'.repeat(43)
};
type WebhookInput = Parameters<typeof manageConnectWebhook>[2];
const create: WebhookInput = { action: 'create', id, relayKey };
let dataDir: string;
let connections: MobileConnectionStore;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'zana-connect-webhooks-'));
  connections = new MobileConnectionStore(join(dataDir, 'mobile', 'connection.json'));
});
afterEach(async () => { await rm(dataDir, { recursive: true, force: true }); });

it('calls the enrolled account over the fixed route with the host-owned plugin identity', async () => {
  await connections.write(enrollment);
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ url: webhookUrl, secret, extra: 'ignored' }, { status: 201 }));
  const callerInput = { ...create, pluginId: 'spoofed-plugin', url: 'https://other.example.test' };
  await expect(manageConnectWebhook(dataDir, 'bots', callerInput, fetcher)).resolves.toEqual({ url: webhookUrl, secret });
  expect(fetcher).toHaveBeenCalledOnce();
  const [url, request] = fetcher.mock.calls[0];
  expect(url).toBe(manageUrl);
  expect(request).toMatchObject({
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${enrollment.relayToken}`, 'content-type': 'application/json' }
  });
  expect(JSON.parse(String(request?.body))).toEqual({ action: 'create', id, relayKey, pluginId: 'bots' });
});

it('projects responses by action and sends the relay key only when creating', async () => {
  await connections.write(enrollment);
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ url: webhookUrl, secret }))
    .mockResolvedValueOnce(Response.json({ status: 'test', deliveryId: 'hidden-delivery' }))
    .mockResolvedValueOnce(Response.json({ deleted: true, ignored: true }));
  await expect(manageConnectWebhook(dataDir, 'bots', { ...create, action: 'rotate' }, fetcher)).resolves.toEqual({ url: webhookUrl, secret });
  await expect(manageConnectWebhook(dataDir, 'bots', { ...create, action: 'test' }, fetcher)).resolves.toEqual({ status: 'test' });
  await expect(manageConnectWebhook(dataDir, 'bots', { ...create, action: 'delete' }, fetcher)).resolves.toEqual({ deleted: true });
  expect(fetcher.mock.calls.map(([url, request]) => [url, JSON.parse(String(request?.body))])).toEqual(
    ['rotate', 'test', 'delete'].map(action => [manageUrl, { action, id, pluginId: 'bots' }])
  );
});

it('sends enabled state for creation and updates, and projects hosted delivery counts', async () => {
  await connections.write(enrollment);
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ url: webhookUrl, secret }))
    .mockResolvedValueOnce(Response.json({ enabled: true, relayKey: 'ignored' }))
    .mockResolvedValueOnce(Response.json({ queued: 2, delivered: 3, failed: 1, secret: 'ignored' }));
  await expect(manageConnectWebhook(dataDir, 'bots', { ...create, enabled: false }, fetcher)).resolves.toEqual({ url: webhookUrl, secret });
  await expect(manageConnectWebhook(dataDir, 'bots', { action: 'set-enabled', id, enabled: true }, fetcher)).resolves.toEqual({ enabled: true });
  await expect(manageConnectWebhook(dataDir, 'bots', { action: 'status', id }, fetcher)).resolves.toEqual({ queued: 2, delivered: 3, failed: 1 });
  expect(fetcher.mock.calls.map(([url, request]) => [url, JSON.parse(String(request?.body))])).toEqual([
    [manageUrl, { action: 'create', id, relayKey, pluginId: 'bots', enabled: false }],
    [manageUrl, { action: 'set-enabled', id, pluginId: 'bots', enabled: true }],
    [manageUrl, { action: 'status', id, pluginId: 'bots' }]
  ]);
});

it('rejects invalid inputs and missing enrollment before reaching Connect', async () => {
  const fetcher = vi.fn<typeof fetch>();
  await expect(manageConnectWebhook(dataDir, 'bots', create, fetcher)).rejects.toThrow('Sign in to Zana Connect');
  await connections.write(enrollment);
  for (const input of [
    undefined, { ...create, id: 44 }, { ...create, id: '../manage' },
    { ...create, action: 'list' }, { ...create, relayKey: null }, { ...create, relayKey: 'short' },
    { ...create, enabled: 'false' }, { action: 'set-enabled', id }, { action: 'set-enabled', id, enabled: 1 }
  ]) {
    await expect(manageConnectWebhook(dataDir, 'bots', input as WebhookInput, fetcher)).rejects.toThrow('Invalid webhook management request');
  }
  expect(fetcher).not.toHaveBeenCalled();
});

it('requires the exact public URL, a valid secret, and success for the requested action', async () => {
  await connections.write(enrollment);
  for (const result of [
    { url: 'https://evil.example.test/api/connect/bot-webhooks/' + id, secret },
    { url: webhookUrl + '?secret=unexpected', secret },
    { url: webhookUrl.replace(id, 'e7fe0fef-4516-43f7-97ac-bd0ef7c270fb'), secret },
    { url: webhookUrl, secret: 'x'.repeat(42) },
    { url: webhookUrl, secret: undefined }
  ]) {
    await expect(manageConnectWebhook(dataDir, 'bots', create, async () => Response.json(result))).rejects.toThrow('invalid webhook response');
  }
  await expect(manageConnectWebhook(dataDir, 'bots', { action: 'test', id }, async () => Response.json({ status: 'accepted' }))).rejects.toThrow('invalid webhook response');
  await expect(manageConnectWebhook(dataDir, 'bots', { action: 'delete', id }, async () => Response.json({ deleted: false }))).rejects.toThrow('invalid webhook response');
  const redirect = Response.json({ url: webhookUrl, secret });
  Object.defineProperty(redirect, 'url', { value: 'https://evil.example.test/' });
  await expect(manageConnectWebhook(dataDir, 'bots', create, async () => redirect)).rejects.toThrow('redirected to another service');
});

it('rejects a mismatched enabled acknowledgment or malformed queue counts', async () => {
  await connections.write(enrollment);
  await expect(manageConnectWebhook(dataDir, 'bots', { action: 'set-enabled', id, enabled: false },
    async () => Response.json({ enabled: true }))).rejects.toThrow('invalid webhook response');
  const counts = { queued: 0, delivered: 1, failed: 0 };
  for (const result of [{ ...counts, queued: -1 }, { ...counts, delivered: '1' }, { ...counts, failed: 0.5 }]) {
    await expect(manageConnectWebhook(dataDir, 'bots', { action: 'status', id },
      async () => Response.json(result))).rejects.toThrow('invalid webhook response');
  }
});

it.each([
  [404, 'webhook_not_found', 'Delete and recreate'],
  [404, 'not_found', 'needs an update'],
  [503, 'computer_offline', 'check that the bot’s machine is online'],
  [503, 'webhook_offline', 'check that the bot’s machine is online'],
  [503, 'webhook_dispatch_unconfirmed', 'Connect returned 503']
] as const)('reports a safe recovery message for Connect %s %s', async (status, code, message) => {
  await connections.write(enrollment);
  await expect(manageConnectWebhook(dataDir, 'bots', { action: 'test', id },
    async () => Response.json({ error: code }, { status }))).rejects.toThrow(message);
});

it.each<MobileConnectionInput>([
  { mode: 'unconfigured' },
  { ...enrollment, accountUrl: 'https://other.example.test' },
  { ...enrollment, relayToken: 'n'.repeat(43) }
])('discards a successful response if enrollment changed in flight %#', async changed => {
  await connections.write(enrollment);
  const fetcher = vi.fn<typeof fetch>(async () => {
    await connections.write(changed);
    return Response.json({ url: webhookUrl, secret });
  });
  await expect(manageConnectWebhook(dataDir, 'bots', create, fetcher)).rejects.toThrow('Zana Connect changed during webhook setup');
  expect(fetcher).toHaveBeenCalledOnce();
});
