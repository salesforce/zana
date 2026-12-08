import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import { test, expect, launchApp, closeApp } from './fixtures/app.js';
import { MarketplacePage } from './fixtures/marketplace.js';

test('a seeded catalog refreshes in flight, cannot be removed or replaced by a custom catalog, and persists the result through Electron IPC', async ({ home }) => {
  const key = join(home, 'catalog.key');
  const cert = join(home, 'catalog.crt');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert,
    '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'
  ], { stdio: 'ignore' });
  const original = { schemaVersion: 1, name: 'race-catalog', displayName: 'Original catalog', plugins: [] };
  let hold = false;
  let pending: ServerResponse | undefined;
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    if (req.url !== '/catalog.json') { res.writeHead(404).end(); return; }
    if (hold) { pending = res; return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(original));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const source = `https://127.0.0.1:${(server.address() as { port: number }).port}/catalog.json`;
  let app: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    // Issue #1053: custom catalogs cannot be added, so the fixture feed is the seeded community catalog.
    app = await launchApp(home, { caCertPath: cert, env: { ZCC_OFFICIAL_MARKETPLACE_URL: 'off', ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off', ZCC_COMMUNITY_MARKETPLACE_SOURCE: source } });
    const page = app.window;
    const market = new MarketplacePage(page);
    await market.open();
    const panel = await market.openCatalogSources();
    await expect(market.catalogNames()).toHaveText(['Original catalog']);
    hold = true;
    const refresh = panel.getByRole('button', { name: 'Refresh', exact: true });
    await refresh.click();
    await expect.poll(() => Boolean(pending)).toBe(true);
    await expect(refresh).toBeDisabled();
    // Seeded catalogs cannot be removed (the remove-vs-refresh race itself is covered by the
    // 'invalidates refresh commits inside the write queue' marketplace-store unit test).
    await expect(panel.getByRole('button', { name: 'Remove', exact: true })).toBeDisabled();
    hold = false;
    pending!.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...original, displayName: 'Refreshed catalog' }));
    await expect(refresh).toBeEnabled();
    await expect(market.catalogNames()).toHaveText(['Refreshed catalog']);
    // A custom catalog cannot be added (a different source is refused); nothing is registered.
    await market.expectCustomCatalogRefused(`${source.replace('/catalog.json', '/other.json')}`);
    await expect(market.catalogNames()).toHaveText(['Refreshed catalog']);
    const persisted = JSON.parse(readFileSync(join(home, '.zcc', 'plugins', 'marketplaces.json'), 'utf8'));
    expect(persisted.catalogs).toEqual([expect.objectContaining({ displayName: 'Refreshed catalog', lastError: null })]);
    await page.reload();
    await expect(page.locator('.ext-market')).toBeVisible();
    await market.openCatalogSources();
    await expect(market.catalogNames()).toHaveText(['Refreshed catalog']);
  } finally {
    pending?.destroy();
    if (app) await closeApp(app.electron);
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
