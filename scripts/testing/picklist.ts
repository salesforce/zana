import { fireEvent } from '@testing-library/react';

/** Resolve this field's listbox, including menus portaled outside the test container. */
export function openPicklist(trigger: HTMLElement): HTMLElement {
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
  const id = trigger.getAttribute('aria-controls');
  const menu = id && trigger.ownerDocument.getElementById(id);
  if (!menu || menu.getAttribute('role') !== 'listbox') {
    throw new Error(`Could not open picklist: ${trigger.getAttribute('aria-label')}`);
  }
  return menu;
}

export function choosePicklistValue(trigger: HTMLElement, value: string): void {
  const menu = openPicklist(trigger);
  const option = menu.ownerDocument.getElementById(`${menu.id}-${value}`);
  if (!option || !menu.contains(option) || option.matches(':disabled')) {
    throw new Error(`Picklist option unavailable: ${value}`);
  }
  fireEvent.click(option);
}
