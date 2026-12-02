import type { Locator, Page } from '@playwright/test';

export function moreControls(page: Page) {
  return page.getByRole('button', { name: 'More controls', exact: true });
}

export async function openTitlebarControls(page: Page) {
  const more = moreControls(page);
  if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
  return page.getByRole('group', { name: 'Title bar controls' });
}

export async function selectTitlebarControl(page: Page, control: Locator) {
  if (!await control.isVisible()) await openTitlebarControls(page);
  await control.click();
}

export async function openNotifications(page: Page) {
  const bell = page.locator('.titlebar-bell');
  if (await bell.isVisible()) await bell.click();
  else await (await openTitlebarControls(page)).getByRole('button', { name: /^Notifications/ }).click();
}
