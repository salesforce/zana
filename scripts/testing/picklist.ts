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
/**
 * What happened around the click, for failures that were seen only on CI: a
 * connected, enabled trigger that ends up with aria-expanded=false. Distinguishes
 * "never opened" (no aria-expanded transition) from "opened then closed" (a
 * transition to true followed by false, and which document events preceded it).
 */
function traceClick(trigger: HTMLElement): { click: () => void; report: () => string } {
  const doc = trigger.ownerDocument;
  const label = trigger.getAttribute('aria-label');
  const events: string[] = [];
  const names = ['mousedown', 'pointerdown', 'keydown', 'click'] as const;
  const record = (event: Event) => {
    const target = event.target instanceof Element ? event.target.tagName.toLowerCase() : 'non-element';
    events.push(`${event.type}@${target}${event.defaultPrevented ? '(prevented)' : ''}`);
  };
  // MutationRecords carry only the previous value, so keep the old values in order
  // and append the current one when reporting: "false -> true -> false".
  const expandedOld: Array<string | null> = [];
  const observer = new MutationObserver((records) => {
    for (const r of records) if (r.attributeName === 'aria-expanded') expandedOld.push(r.oldValue);
  });
  for (const name of names) doc.addEventListener(name, record, true);
  observer.observe(trigger, { attributes: true, attributeFilter: ['aria-expanded', 'aria-controls'], attributeOldValue: true });
  let stop = () => {
    observer.disconnect();
    for (const name of names) doc.removeEventListener(name, record, true);
  };
  return {
    click: () => fireEvent.click(trigger),
    report: () => {
      for (const r of observer.takeRecords()) if (r.attributeName === 'aria-expanded') expandedOld.push(r.oldValue);
      stop();
      stop = () => {};
      const live = Array.from(doc.querySelectorAll('[aria-haspopup="listbox"]'))
        .filter((el) => el.getAttribute('aria-label') === label).length;
      return [
        `events=[${events.join(' ')}]`,
        `ariaExpandedHistory=[${[...expandedOld, trigger.getAttribute('aria-expanded')].join(' -> ')}]`,
        `sameTriggerStillMounted=${trigger.isConnected}`,
        `liveTriggersWithLabel=${live}`,
        `listboxesInDocument=${doc.querySelectorAll('[role="listbox"]').length}`
      ].join(' ');
    }
  };
}

export function openPicklist(captured: HTMLElement): HTMLElement {
  const trigger = liveTrigger(captured);
  const trace = trigger.getAttribute('aria-expanded') !== 'true' ? traceClick(trigger) : undefined;
  trace?.click();
  const id = trigger.getAttribute('aria-controls');
  const menu = id && trigger.ownerDocument.getElementById(id);
  if (!menu || menu.getAttribute('role') !== 'listbox') {
    const state = [
      trigger.isConnected ? 'connected' : 'detached',
      trigger.matches(':disabled') ? 'disabled' : 'enabled',
      `aria-expanded=${trigger.getAttribute('aria-expanded')}`
    ].join(', ');
    const detail = trace ? ` ${trace.report()}` : '';
    throw new Error(`Could not open picklist: ${trigger.getAttribute('aria-label')} (${state})${detail}`);
  }
  trace?.report();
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
