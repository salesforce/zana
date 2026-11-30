import { expect, type launchApp } from './app.js';
import type { Page } from '@playwright/test';

export async function visitComputerMenu(window: Page) {
  await window.getByRole('link', { name: 'Settings', exact: true }).click();
  await window.getByTestId('settings-nav-remote-access').click();
  return window.getByLabel('Zana switcher: This computer', { exact: true });
}

/** Electron reports both the native chrome view and its owning window as pages. */
export async function sharedInstancePage(app: Awaited<ReturnType<typeof launchApp>>, origin: string) {
  await expect.poll(() => app.electron.windows().some(page => page.url().startsWith(origin))).toBe(true);
  return app.electron.windows().find(page => page.url().startsWith(origin))!;
}

export async function sharedChromePage(app: Awaited<ReturnType<typeof launchApp>>) {
  const isChrome = (url: string) => url.startsWith('data:text/html') && decodeURIComponent(url).includes('<title>Zana switcher</title>');
  await expect.poll(() => app.electron.windows().some(page => isChrome(page.url()))).toBe(true);
  // The destroyed window's view can remain in Playwright's page list until
  // its CDP close event arrives. Direct handoffs can finish before that event.
  return app.electron.windows().filter(page => isChrome(page.url())).at(-1)!;
}
