import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { chromium, webkit } from '@playwright/test';
import { test, expect } from './fixtures/app.js';
import { startMobileGateway } from '../apps/server/src/mobile/gateway.js';

test.use({
  launchEnv: { ZCC_FAKE_PROVIDER: '1' },
  isolateBundledCatalog: true,
  initialConfig: { sponsorPromptDismissed: true }
});

for (const engine of [chromium, webkit]) {
  test(`a phone composer keeps Send reachable with an unconfirmed policy (${engine.name()})`, async ({ app }) => {
    const directory = join(app.home, 'permission-toolbar');
    mkdirSync(directory);
    const threadId = await app.window.evaluate(async path => {
      const project = await window.cc.projects.add(path);
      if (!project.ok) throw new Error('Project registration failed');
      const response = await fetch('/api/v1/threads', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: project.value.id, providerId: 'fake', input: 'Check the phone toolbar delay:500' })
      });
      if (!response.ok) throw new Error(await response.text());
      return (await response.json()).thread.id as string;
    }, directory);

    const reservation = createServer();
    await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
    const port = (reservation.address() as { port: number }).port;
    await new Promise<void>(resolve => reservation.close(() => resolve()));
    const serverUrl = `http://127.0.0.1:${port}`;
    const gateway = await startMobileGateway({ upstream: new URL(app.window.url()).origin, publicUrl: serverUrl, port });
    const browser = await engine.launch().catch(async error => { await gateway.close(); throw error; });
    try {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const paired = await context.request.post(serverUrl + '/_mobile/pair', {
        data: { code: gateway.pair().code, label: 'Permission toolbar' }
      });
      expect(paired.ok()).toBe(true);
      const credential = await paired.json();
      const session = await context.request.post(serverUrl + '/_mobile/session', {
        headers: { authorization: `Bearer ${credential.credential}` }
      });
      expect(session.ok()).toBe(true);

      const page = await context.newPage();
      page.setDefaultTimeout(15_000);
      const executionOptions = {
        providers: [{ id: 'fake', displayName: 'Fake', available: true,
          composerActions: [], capabilities: { permissionModes: ['full', 'accept-edits'] } }],
        models: [{ id: 'fake-model', model: 'fake-model', displayName: 'Fake Model', isDefault: true,
          supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Medium' }], defaultReasoningEffort: 'medium' }],
        selectedOnlyModels: [], permissionCeiling: 'full', modelLoadError: null
      };
      await page.route('**/api/v1/system/execution-options*', route => {
        const query = new URL(route.request().url()).searchParams;
        if (query.get('stream') !== '1') return route.fulfill({ json: executionOptions });
        return route.fulfill({
          contentType: 'application/x-ndjson',
          body: query.getAll('providerId')
            .map(providerId => JSON.stringify({ providerId, options: executionOptions }) + '\n').join('')
        });
      });
      await page.route(url => url.pathname === '/api/v1/threads/' + threadId, async route => {
        const response = await route.fetch();
        const body = await response.json();
        await route.fulfill({ response, json: { ...body, thread: {
          ...body.thread,
          permissionPolicy: {
            requested: 'accept-edits', applied: null, status: 'applied', reason: null,
            unconfirmed: true, revision: 1, updatedAt: 1
          }
        } } });
      });
      await page.goto(`${serverUrl}/threads/${threadId}`);
      await expect(page.locator('.app-shell')).toHaveAttribute('data-mobile', 'true');
      const composer = page.locator('.thread-command-composer');
      const editor = composer.getByTestId('thread-command-input');
      const permission = composer.getByRole('button', { name: 'Permission mode' });
      const send = composer.getByTestId('thread-command-send');
      const neutral = composer.getByTestId('permission-policy-chip');
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await editor.fill('Send stays in view');
        await expect(neutral).toHaveText('Unconfirmed');
        await expect(neutral).toHaveCSS('clip-path', 'inset(50%)');
        for (const control of [permission, send]) {
          await expect(control).toBeVisible();
          const box = (await control.boundingBox())!;
          expect(box.width).toBeGreaterThanOrEqual(44);
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
        }
      }
    } finally {
      await browser.close();
      await gateway.close();
    }
  });
}
