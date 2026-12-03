import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:https';
import { join } from 'node:path';
import { openConnectDatabase } from '../website/connect/database.mjs';
import { createRegistry } from '../website/connect/registry.mjs';
import { createHostedConnect } from '../website/connect/runtime.mjs';
import { closeApp, expect, launchApp, test } from './fixtures/app.js';
import { phonePortEnv } from './fixtures/phone-port.js';

test('Connect queues a signed event while Zana is offline and the Bot runs it after reconnect', async ({ home }) => {
  test.setTimeout(150_000);
  const cert = join(home, 'connect-cert.pem');
  const key = join(home, 'connect-key.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:*.connect.zana.localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  const tls = { cert: readFileSync(cert), key: readFileSync(key) };
  const database = `file:${join(home, 'connect.sqlite')}`;
  let hosted: Awaited<ReturnType<typeof createHostedConnect>>;
  function connectEdge() {
    const server = createServer(tls, (req, res) => {
      req.headers['x-forwarded-proto'] = 'https';
      void hosted!.handleHttp(req, res);
    });
    server.on('upgrade', (req, socket, head) => {
      req.headers['x-forwarded-proto'] = 'https';
      void hosted!.handleUpgrade(req, socket, head);
    });
    return server;
  }
  const edge = connectEdge();
  const edge6 = connectEdge();
  edge.listen(0, '127.0.0.1');
  await once(edge, 'listening');
  const port = (edge.address() as { port: number }).port;
  edge6.listen(port, '::1');
  await once(edge6, 'listening');
  const origin = `https://127.0.0.1:${port}`;
  const domain = `connect.zana.localhost:${port}`;
  let app: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    const db = await openConnectDatabase(database, { production: false });
    try {
      await db.migrate();
      await db.query('CREATE TABLE users(id TEXT PRIMARY KEY,github_login TEXT)');
      await db.query("INSERT INTO users VALUES('webhook-owner','webhook-owner')");
      const registry = createRegistry(db, { domain, accountUrl: origin });
      const pending = await registry.startEnrollment('Webhook computer');
      await registry.approveEnrollment('webhook-owner', pending.userCode);
      const enrolled = await registry.pollEnrollment(pending.deviceCode);
      mkdirSync(join(home, '.zcc', 'mobile'), { recursive: true });
      writeFileSync(join(home, '.zcc', 'mobile', 'connection.json'), JSON.stringify({
        mode: 'connect', accountUrl: origin, serverId: enrolled.serverId, publicUrl: enrolled.serverUrl, relayToken: enrolled.credential
      }), { mode: 0o600 });
    } finally {
      await db.close();
    }
    hosted = await createHostedConnect({ CONNECT_DOMAIN: domain, PUBLIC_BASE_URL: origin, DATABASE_URL: database,
      SESSION_SECRET: 'webhook-test-only', NODE_ENV: 'test' }, { relayEnabledForTests: true });
    app = await launchApp(home, {
      caCertPath: cert,
      env: { ...await phonePortEnv(), ZCC_FAKE_PROVIDER: '1', ZCC_E2E_PEER_BOOT_KEY_HEX: randomBytes(32).toString('hex') },
      initialConfig: { mobileGatewayEnabled: true, sponsorPromptDismissed: true, defaultThreadProviderId: 'fake' }
    });
    const page = app.window;
    await expect.poll(() => page.evaluate(() => window.cc.mobile.status()), { timeout: 30_000 })
      .toMatchObject({ running: true, relayState: 'connected' });
    // Session startup loads all plugin contributions before the provider turn.
    expect((await page.request.get(new URL('/api/v1/plugin-apps', page.url()).href, { timeout: 35_000 })).ok()).toBe(true);
    const rpc = new URL('/api/v1/plugin-apps/bots/rpc', page.url()).href;
    await expect.poll(async () => (await page.request.post(rpc, { data: { method: 'list' } })).ok()).toBe(true);
    const created = await page.request.post(rpc, {
      data: { method: 'create', args: { name: 'Deploy Scout', providerId: 'fake' } }
    });
    expect(await created.json()).toMatchObject({ value: { name: 'Deploy Scout', providerId: 'fake' } });
    const sidebar = page.locator('.sidebar--global').getByRole('region', { name: 'Bots', exact: true });
    await sidebar.getByRole('button', { name: 'Organize bots' }).click();
    await sidebar.getByRole('link', { name: 'Open Bots panel' }).click();
    const panel = page.locator('.bt-root');
    await panel.getByRole('button', { name: 'Add routine' }).click();
    await panel.getByRole('textbox', { name: 'Name' }).fill('Deployment report');
    await panel.getByRole('button', { name: 'When', exact: true }).click();
    await page.getByRole('option', { name: 'Webhook', exact: true }).click();
    await panel.getByRole('textbox', { name: 'What should it do?' }).fill('Summarize the deployment event.');
    await panel.getByRole('button', { name: 'Add routine' }).click();
    const routine = panel.getByRole('group', { name: 'Deployment report', exact: true });
    await routine.getByRole('button', { name: 'Webhook settings' }).click();
    await routine.getByRole('button', { name: 'Create webhook' }).click();
    const urlField = routine.getByRole('textbox', { name: 'Webhook URL' });
    const result = await urlField.or(routine.getByRole('alert')).first().evaluate(element =>
      element instanceof HTMLInputElement ? element.value : element.textContent);
    expect(result).toMatch(/\/api\/connect\/bot-webhooks\//);
    const url = await urlField.inputValue();
    // Intercept this private renderer only. Avoid changing the developer's system clipboard.
    await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async (value: string) => { document.body.dataset.fixtureClipboard = value; }
    }));
    await routine.getByRole('button', { name: 'Copy webhook secret' }).click();
    const secret = await page.locator('body').getAttribute('data-fixture-clipboard');
    expect(secret).toBeTruthy();
    const send = (credential?: string) => new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      const req = request(url, { ca: tls.cert, method: 'POST', headers: {
        'content-type': 'application/json',
        'idempotency-key': 'build-42',
        ...(credential ? { authorization: `Bearer ${credential}` } : {})
      } }, res => {
        let body = '';
        res.setEncoding('utf8').on('data', chunk => { body += chunk; }).on('end', () => {
          try { resolve({ status: res.statusCode!, body: JSON.parse(body) }); }
          catch (error) { reject(error); }
        });
      });
      req.on('error', reject);
      req.end(JSON.stringify({ deployment: '42', status: 'failed' }));
    });

    await routine.getByRole('button', { name: 'Test connection' }).click();
    await expect(routine.getByText('Test connection succeeded. No bot run was started.')).toBeVisible();
    await expect(routine.getByText('Recent runs')).toHaveCount(0);
    expect(await send()).toMatchObject({ status: 401 });
    expect(await send(secret!)).toMatchObject({ status: 409, body: { error: 'webhook_paused' } });
    const trigger = routine.getByRole('switch', { name: 'Enable Deployment report' });
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-checked', 'true');
    await expect(trigger).toBeEnabled();
    await page.evaluate(() => window.cc.config.set({ mobileGatewayEnabled: false }));
    await expect.poll(() => page.evaluate(() => window.cc.mobile.status())).toMatchObject({ running: false });

    await expect.poll(() => send(secret!), { timeout: 15_000 }).toMatchObject({ status: 202, body: { status: 'queued' } });
    expect(await send(secret!)).toMatchObject({ status: 202, body: { status: 'duplicate' } });
    const deliveries = routine.getByRole('group', { name: 'Webhook deliveries' });
    await expect(deliveries.getByText('1 waiting', { exact: true })).toBeVisible({ timeout: 25_000 });
    await expect(routine.getByText('Recent runs')).toHaveCount(0);

    await page.evaluate(() => window.cc.config.set({ mobileGatewayEnabled: true }));
    await expect.poll(() => page.evaluate(() => window.cc.mobile.status()), { timeout: 30_000 })
      .toMatchObject({ running: true, relayState: 'connected' });
    await routine.getByText('Recent runs').click();
    await expect(routine.locator('details')).toContainText('Posted to main chat', { timeout: 30_000 });
    await expect(routine.locator('details > div')).toHaveCount(1);
    await expect(deliveries.getByText('1 delivered', { exact: true })).toBeVisible({ timeout: 25_000 });
    const snapshot = await page.request.post(rpc, { data: { method: 'get', args: { bot: 'deploy-scout' } } });
    const threadId = (await snapshot.json()).value.bot.mainThreadId;
    expect(threadId).toBeTruthy();
    const transcript = await page.request.get(new URL(`/api/v1/threads/${threadId}/events`, page.url()).href);
    expect((await transcript.json()).events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'system/plugin/message',
        payload: expect.objectContaining({ text: expect.stringContaining('Deployment report') })
      })
    ]));
  } finally {
    if (app) await closeApp(app.electron);
    await hosted?.close();
    await Promise.all([edge, edge6].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  }
});
