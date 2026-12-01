import { expect, type Locator } from '@playwright/test';

async function openPicklist(field: Locator) {
  const trigger = field.and(field.page().getByRole('button'));
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  const id = await trigger.getAttribute('aria-controls');
  if (!id) throw new Error('The picklist did not open');
  return trigger.page().getByRole('listbox').and(trigger.page().locator(`[id=${JSON.stringify(id)}]`));
}

export async function choosePicklistValue(trigger: Locator, value: string) {
  const menu = await openPicklist(trigger);
  const id = await menu.getAttribute('id');
  await menu.getByRole('option').and(trigger.page().locator(`[id=${JSON.stringify(`${id}-${value}`)}]`)).click();
  await expect(menu).toBeHidden();
}

export async function expectPicklistValue(trigger: Locator, value: string) {
  const menu = await openPicklist(trigger);
  const id = await menu.getAttribute('id');
  await expect(menu.getByRole('option', { selected: true })).toHaveAttribute('id', `${id}-${value}`);
  await menu.press('Escape');
  await expect(menu).toBeHidden();
}
