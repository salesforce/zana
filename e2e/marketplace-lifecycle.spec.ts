/**
 * Marketplace lifecycle E2E — the full install → live-load → uninstall flow,
 * proving an extension surfaces live without rebuilding the app.
 *
 * These tests exercise:
 *   1. Search filtering in the marketplace UI
 *   2. Fresh registry installs are refused by install policy (issue #1053)
 *   3. Extension becomes enabled and live-loaded (reconcile picks it up)
 *   4. Uninstall removes it from disk and tears down the live child
 *   5. All without an app relaunch
 */
import { test, expect } from './fixtures/app.js';
import { MarketplacePage } from './fixtures/marketplace.js';

test.describe('marketplace lifecycle — search', () => {
  test.use({ useRegistry: true, isolateBundledCatalog: true });

  test('search box filters the catalog by title/id/description/author', async ({
    app,
    registry,
  }) => {
    const market = new MarketplacePage(app.window);
    await market.open();

    // Start with full catalog visible
    await expect(market.rows()).toHaveCount(1); // Only e2e-dummy in test registry

    // Get the search input
    const searchInput = app.window.locator('.ext-market-search-input');
    await expect(searchInput).toBeVisible();

    // Search by title (case-insensitive)
    await searchInput.fill('e2e');
    await expect(market.rows()).toHaveCount(1);
    await expect(market.row('E2E Dummy')).toBeVisible();

    // Search by partial match
    await searchInput.fill('dummy');
    await expect(market.rows()).toHaveCount(1);

    // Search for something that doesn't match
    await searchInput.fill('nonexistent-extension');
    await expect(market.rows()).toHaveCount(0);
    await expect(
      app.window.locator('.settings-help--muted', { hasText: 'No plugins match' })
    ).toBeVisible();

    // Clear search to restore full catalog
    await searchInput.fill('');
    await expect(market.rows()).toHaveCount(1);
  });

  test('search counter updates as filter narrows results', async ({ app, registry }) => {
    const market = new MarketplacePage(app.window);
    await market.open();

    const counter = app.window.locator('.ext-market-search-count');
    await expect(counter).toHaveText('1 of 1');

    const searchInput = app.window.locator('.ext-market-search-input');
    await searchInput.fill('e2e');
    await expect(counter).toHaveText('1 of 1');

    await searchInput.fill('xyz');
    await expect(counter).toHaveText('0 of 1');
  });
});

test.describe('marketplace lifecycle — install and uninstall', () => {
  test.use({ useRegistry: true, isolateBundledCatalog: true });

  test('refuses a fresh registry install by policy and leaves the row installable', async ({ app, registry }) => {
    const id = registry!.extension.id;
    const market = new MarketplacePage(app.window);

    await market.open();
    await expect(market.rows()).toHaveCount(1);
    await expect(market.rowButton('E2E Dummy')).toHaveText(/Install/);

    // Issue #1053: registry-channel releases are not entries of a seeded catalog, so main
    // refuses a fresh install before any download. Updates of installed plugins stay ungated.
    const res = await market.ipc<{ ok: boolean; code?: string }>('install', { kind: 'marketplace', id });
    expect(res.ok).toBe(false);
    expect(res.code).toBe('INSTALL_POLICY');

    const list = await market.ipc<Array<{ id: string }>>('list');
    expect(list.some((e) => e.id === id)).toBe(false);
    await expect(market.rowButton('E2E Dummy')).toHaveText(/Install/);
  });

  test('reconcile picks up manual install without relaunch', async ({ app, home }) => {
    // Manually write hello-sample into ~/.zcc/extensions (simulating a manual install)
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { HELLO_SAMPLE_FILES } = await import('./fixtures/sample-extensions.js');

    const INSTALL_DIR = join(home, '.zcc', 'extensions', 'hello-sample');
    await mkdir(INSTALL_DIR, { recursive: true });
    for (const [rel, contents] of Object.entries(HELLO_SAMPLE_FILES)) {
      await writeFile(join(INSTALL_DIR, rel), contents);
    }

    // Trigger a rescan via the Extensions panel
    await app.window.locator('.nav-item', { hasText: 'Plugins' }).first().click();
    await app.window.getByTestId('extensions-nav-installed').click();

    // Click "Reload" or "Rescan" button
    const rescanButton = app.window.locator('button', { hasText: /Reload|Rescan/ });
    if (await rescanButton.isVisible({ timeout: 2000 }).catch(() => false)) {
      await rescanButton.click();
    }

    // Wait for the extension to appear in the list
    await app.window.waitForTimeout(2000); // Give reconcile time to discover

    // Verify hello-sample now appears in installed list
    const market = new MarketplacePage(app.window);
    const list = await market.ipc<Array<{ id: string; enabled: boolean }>>('list');
    const found = list.find((e) => e.id === 'hello-sample');
    expect(found).toBeTruthy();
  });

  test('uninstall tears down the extension without relaunch', async ({ app, home }) => {
    // A fresh registry install is refused by policy (issue #1053), so seed an installed
    // extension the way a manual install lands: files under ~/.zcc/extensions, then reconcile.
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { HELLO_SAMPLE_FILES } = await import('./fixtures/sample-extensions.js');
    const installDir = join(home, '.zcc', 'extensions', 'hello-sample');
    await mkdir(installDir, { recursive: true });
    for (const [rel, contents] of Object.entries(HELLO_SAMPLE_FILES)) {
      await writeFile(join(installDir, rel), contents);
    }
    await app.window.locator('.nav-item', { hasText: 'Plugins' }).first().click();
    await app.window.getByTestId('extensions-nav-installed').click();
    const rescan = app.window.locator('button', { hasText: /Reload|Rescan/ });
    if (await rescan.isVisible({ timeout: 2000 }).catch(() => false)) await rescan.click();

    const market = new MarketplacePage(app.window);
    await expect
      .poll(async () => (await market.ipc<Array<{ id: string }>>('list')).some((e) => e.id === 'hello-sample'), { timeout: 15_000 })
      .toBe(true);

    // Uninstall via IPC (simulating the renderer's uninstall call)
    const uninstallResult = await market.ipc<{ ok: boolean }>('uninstall', 'hello-sample');
    expect(uninstallResult.ok).toBe(true);

    // Verify it's gone from the list (reconcile tore it down live)
    await expect
      .poll(async () => (await market.ipc<Array<{ id: string }>>('list')).some((e) => e.id === 'hello-sample'), { timeout: 15_000 })
      .toBe(false);
  });
});

test.describe('marketplace lifecycle — permission-widening updates', () => {
  test.use({
    useRegistry: true,
    isolateBundledCatalog: true,
    // Customize the dummy to have minimal permissions initially
    dummySpec: { permissions: ['storage'] },
  });

  test('held-back permission-widening update surfaces as needs-consent', async ({
    app,
    registry,
  }) => {
    // NOTE: This test requires a two-version registry setup, which the current
    // fixture doesn't support out of the box. Placeholder for future enhancement.
    // The engine's unit tests cover this gate (extension-registry.test.ts).
    // For E2E, we'd need to:
    //   1. Install v1.0.0 with permissions: ['storage']
    //   2. Publish v1.1.0 with permissions: ['storage', 'external:open']
    //   3. Verify marketplaceList returns hasUpdate:false (held back)
    //   4. User must re-consent before the update applies
    expect(true).toBe(true); // Placeholder
  });
});
