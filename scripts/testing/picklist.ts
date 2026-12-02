import { fireEvent } from '@testing-library/react';

/**
 * A trigger captured before an async re-render can be replaced by a new element
 * (a refresh that remounts the field). Clicking the detached node never reaches
 * React's root listener, so the menu silently stays closed. Re-resolve the live
 * trigger by its accessible name when that happens.
 */
function liveTrigger(trigger: HTMLElement): HTMLElement {
  if (trigger.isConnected) return trigger;
  const label = trigger.getAttribute('aria-label');
  if (!label) return trigger;
  const matches = Array.from(
    trigger.ownerDocument.querySelectorAll<HTMLElement>('[aria-haspopup="listbox"]')
  ).filter((el) => el.getAttribute('aria-label') === label);
  if (matches.length !== 1) return trigger;
  // Not silent: a remount can also be a product regression that loses field state.
  console.warn(`picklist helper: trigger "${label}" was replaced after capture; using the live one`);
  return matches[0];
}

/** Resolve this field's listbox, including menus portaled outside the test container. */
export function openPicklist(captured: HTMLElement): HTMLElement {
  const trigger = liveTrigger(captured);
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
  const id = trigger.getAttribute('aria-controls');
  const menu = id && trigger.ownerDocument.getElementById(id);
  if (!menu || menu.getAttribute('role') !== 'listbox') {
    const state = [
      trigger.isConnected ? 'connected' : 'detached',
      trigger.matches(':disabled') ? 'disabled' : 'enabled',
      `aria-expanded=${trigger.getAttribute('aria-expanded')}`
    ].join(', ');
    throw new Error(`Could not open picklist: ${trigger.getAttribute('aria-label')} (${state})`);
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
