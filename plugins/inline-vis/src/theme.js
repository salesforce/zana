// Adapted from get-bb/bb 12ebafd436, plugins/inline-vis. See LICENSE.bb.
const aliases = {
  "--background": "--bg-panel",
  "--foreground": "--text-primary",
  "--muted": "--bg-elevated",
  "--muted-foreground": "--text-muted",
  "--subtle-foreground": "--text-dim",
  "--card": "--bg-elevated",
  "--popover": "--bg-elevated",
  "--popover-foreground": "--text-primary",
  "--primary": "--accent",
  "--primary-foreground": "--text-bright",
  "--ring": "--focus-ring",
  "--input": "--bg-input",
  "--timeline-accent": "--accent",
  "--surface-raised-solid": "--bg-elevated",
  "--surface-recessed-solid": "--bg-base",
  "--destructive": "--danger",
  "--warning": "--accent-gold"
};
import { frameTheme, frameThemesEqual } from "./frame.js";
let current = null;
let stopWatching = null;
const listeners = /* @__PURE__ */ new Set();
function readTheme() {
  const root = document.documentElement;
  const style = window.getComputedStyle(root);
  const next = frameTheme(
    root.dataset.theme === "light" ? "light" : "dark",
    (token) => style.getPropertyValue(aliases[token] ?? token) || style.getPropertyValue(token)
  );
  if (current === null || !frameThemesEqual(current, next)) current = next;
  return current;
}
function watch() {
  let frame = 0;
  const refresh = () => {
    window.cancelAnimationFrame(frame);
    frame = window.requestAnimationFrame(() => {
      const before = current;
      if (readTheme() !== before) for (const listener of listeners) listener();
    });
  };
  const observer = new MutationObserver(refresh);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme"]
  });
  observer.observe(document.head, {
    childList: true,
    subtree: true,
    characterData: true
  });
  return () => {
    window.cancelAnimationFrame(frame);
    observer.disconnect();
  };
}
function subscribe(listener) {
  listeners.add(listener);
  stopWatching ??= watch();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopWatching?.();
    stopWatching = null;
    current = null;
  };
}
export function useFrameTheme() {
  return globalThis.__ZCC_HOST_REACT__.useSyncExternalStore(subscribe, () => current ?? readTheme(), () => current ?? readTheme());
}
