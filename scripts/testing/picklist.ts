import { act, fireEvent } from '@testing-library/react';
import { createRoot } from 'react-dom/client';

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

/**
 * Records the trigger's aria-expanded history around one click, so a failed open
 * says whether the menu never opened ("false") or opened and closed again
 * ("false -> true -> false"), plus whether the trigger was remounted. Disposable:
 * always call `stop()` (idempotent), including when the click throws.
 */
function traceExpanded(trigger: HTMLElement): { report: () => string; stop: () => void } {
  const doc = trigger.ownerDocument;
  const label = trigger.getAttribute('aria-label');
  // MutationRecords carry only the previous value, so keep the old values in order
  // and append the current one when reporting.
  const oldValues: Array<string | null> = [];
  const collect = (records: MutationRecord[]) => {
    for (const r of records) oldValues.push(r.oldValue);
  };
  const observer = new MutationObserver(collect);
  observer.observe(trigger, { attributes: true, attributeFilter: ['aria-expanded'], attributeOldValue: true });
  return {
    stop: () => observer.disconnect(),
    report: () => {
      collect(observer.takeRecords());
      const live = Array.from(doc.querySelectorAll('[aria-haspopup="listbox"]'))
        .filter((el) => el.getAttribute('aria-label') === label).length;
      return [
        `ariaExpandedHistory=[${[...oldValues, trigger.getAttribute('aria-expanded')].join(' -> ')}]`,
        `sameTriggerStillMounted=${trigger.isConnected}`,
        `liveTriggersWithLabel=${live}`,
        `listboxesInDocument=${doc.querySelectorAll('[role="listbox"]').length}`
      ].join(' ');
    }
  };
}

/**
 * A picklist that mounted outside act() (for example when a poll lands while
 * findBy* is waiting) subscribes to the exclusive-popover store in a passive
 * effect that may not have run yet. A click in that window flips the store but
 * reaches no listener, so aria-expanded stays false until the effect catches up.
 * Flush pending effects first so the click lands on a subscribed component.
 */
function flushPendingEffects(doc: Document): void {
  // React flushes every root's pending passive effects before it commits any root,
  // and flushSync/act(() => {}) alone do nothing when no render is queued. So commit
  // a throwaway empty root inside act().
  const host = doc.createElement('div');
  const root = createRoot(host);
  act(() => root.render(null));
  act(() => root.unmount());
}

/** Resolve this field's listbox, including menus portaled outside the test container. */
export function openPicklist(captured: HTMLElement): HTMLElement {
  const trigger = liveTrigger(captured);
  const needsClick = trigger.getAttribute('aria-expanded') !== 'true';
  const trace = needsClick ? traceExpanded(trigger) : undefined;
  try {
    if (needsClick) {
      flushPendingEffects(trigger.ownerDocument);
      fireEvent.click(trigger);
    }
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
    return menu;
  } finally {
    trace?.stop();
  }
}

export function choosePicklistValue(trigger: HTMLElement, value: string): void {
  const menu = openPicklist(trigger);
  const option = menu.ownerDocument.getElementById(`${menu.id}-${value}`);
  if (!option || !menu.contains(option) || option.matches(':disabled')) {
    throw new Error(`Picklist option unavailable: ${value}`);
  }
  fireEvent.click(option);
}

/**
 * Click an element that opens an exclusive popover (picklist, row action menu) after
 * flushing pending passive effects, so the click lands on a component that has
 * already subscribed to the popover store. Use for any test that opens such a menu
 * on a component a poll or refresh may have mounted outside act().
 */
export function clickAfterEffects(element: HTMLElement): void {
  flushPendingEffects(element.ownerDocument);
  fireEvent.click(element);
}
