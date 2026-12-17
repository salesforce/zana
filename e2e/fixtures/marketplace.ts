/**
 * Page object for Sidebar → Extensions → Browse extensions (Marketplace), plus
 * a thin IPC helper.
 *
 * Two layers, used deliberately:
 *   - UI methods (open, rows, install) drive the real renderer the way a user
 *     would — they prove the wiring from a click through IPC to disk and back.
 *   - `ipc()` calls a `window.cc.extensions.*` method directly in the renderer
 *     context — for asserting engine behavior (e.g. a tampered release is
 *     rejected) without depending on transient UI states.
 */
import { expect, type Page } from '@playwright/test';

export class MarketplacePage {
  constructor(private readonly window: Page) {}

  /** Navigate Sidebar → Extensions → Browse extensions. */
  async open(): Promise<void> {
    await this.window.locator('.nav-item', { hasText: 'Plugins' }).first().click();
    await this.window.getByTestId('extensions-nav-marketplace').click();
    await this.window.waitForSelector('.ext-market', { timeout: 15_000 });
  }

  /** The marketplace empty hint (shown when bundled + remote catalogs are both empty). */
  emptyHint() {
    return this.window.locator('.settings-help--muted', {
      hasText: 'No plugins to show',
    });
  }

  /** All catalog cards. */
  rows() {
    return this.window.locator('.ext-market-item');
  }

  /** A catalog card by its visible title. */
  row(title: string) {
    return this.window
      .locator('.ext-market-item')
      .filter({ has: this.window.locator('.ext-market-item-title', { hasText: title }) });
  }

  /** The action button inside a card (Install / Update / Installed / Incompatible). */
  rowButton(title: string) {
    return this.row(title).locator('.ext-market-item-action button');
  }

  /**
   * Issue #1053: the Manage marketplaces dialog has no add-catalog control, and the
   * product API still refuses a custom catalog. Asserts both against the open dialog.
   */
  async expectCustomCatalogRefused(source: string): Promise<void> {
    const dialog = this.window.getByRole('dialog', { name: 'Manage marketplaces', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Marketplace catalog source')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Add catalog', exact: true })).toHaveCount(0);
    // The renderer reaches marketplaces.add over product HTTP (the preload stub throws).
    const outcome = await this.window.evaluate(async (src) => {
      const response = await fetch('/api/v1/marketplaces', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: src })
      });
      return { status: response.status, text: await response.text() };
    }, source);
    expect(outcome.status).toBe(403);
    expect(outcome.text).toContain('disabled by policy');
  }

  /** Confirm the full-trust dialog that follows an Install / Update click. */
  async confirmInstall(): Promise<void> {
    await this.window.getByRole('button', { name: 'Install with full trust' }).click();
  }

  /** After a successful catalog install, Browse navigates to Installed detail. */
  async waitForInstalledDetail(title: string): Promise<void> {
    await this.window.waitForURL(/view=installed/, { timeout: 30_000 });
    await this.window.locator('.ext-hub-about-titles h3', { hasText: title }).waitFor();
  }

  /** Call a `window.cc.extensions.<method>(...args)` in the renderer. */
  async ipc<T = unknown>(method: string, ...args: unknown[]): Promise<T> {
    return this.window.evaluate(
      ([m, a]) => {
        const api = (window as unknown as { cc: { extensions: Record<string, (...x: unknown[]) => Promise<unknown>> } })
          .cc.extensions;
        return api[m as string](...(a as unknown[]));
      },
      [method, args] as const
    ) as Promise<T>;
  }

  /** Expand Catalog sources and return the visible catalog name chips. */
  async openCatalogSources() {
    await this.window.getByRole('button', { name: 'More', exact: true }).click();
    await this.window.getByRole('menuitem', { name: 'Catalog sources', exact: true }).click();
    const panel = this.window.getByTestId('marketplace-catalogs');
    return panel;
  }

  catalogNames() {
    return this.window.locator('.ext-market-catalog-name');
  }
}
