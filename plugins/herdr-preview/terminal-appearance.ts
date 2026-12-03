import type { ITheme } from '@xterm/xterm';
import { isTerminalThemeId, TERMINAL_THEME_OPTIONS } from '@zana-ai/zcc-domain/terminal-themes';
import { resolveTerminalTheme } from '@zana-ai/zcc-ui/terminal-palettes';

export const terminalThemeOptions = TERMINAL_THEME_OPTIONS.map(({ id, label }) => ({ value: id, label }));

type Preferences = { fontSize?: number; terminalTheme?: string; theme?: string };
type ConfigBridge = {
  get(): Promise<Preferences>;
  set?(patch: { terminalTheme: string }): Promise<Preferences>;
  onChanged(listener: (settings: Preferences) => void): () => void;
};
type AppearanceListener = (size: number, theme: ITheme) => void;

export const terminalFont = '"MesloLGS NF", "JetBrainsMono Nerd Font", "FiraCode Nerd Font", "Hack Nerd Font", "Source Code Pro for Powerline", "Menlo for Powerline", "JetBrains Mono", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

function observeDocument(doc: Document) {
  const root = doc.documentElement;
  const win = doc.defaultView as (Window & { cc?: { config?: ConfigBridge } }) | null;
  const config = win?.cc?.config;
  const web = !config && win && ['http:', 'https:'].includes(win.location.protocol);
  const controller = new AbortController();
  const listeners = new Set<AppearanceListener>();
  const themes = new Set<(id: string) => void>();
  let preferences: Preferences = {};
  let themeId = 'auto';
  let revision = 0;
  let themeRevision = 0;
  let writes = Promise.resolve();
  let activeWrites = 0;
  let reading = false;
  let fontSize = 13;
  let palette = resolveTerminalTheme(undefined, root.dataset.theme === 'light' ? 'light' : 'dark');
  function apply() {
    const isLight = (root.dataset.theme || preferences.theme) === 'light';
    const nextSize = Number.isInteger(preferences.fontSize) ? Math.max(10, Math.min(20, preferences.fontSize!)) : 13;
    // Auto and an explicit palette can render identically and remain distinct choices.
    const nextTheme = isTerminalThemeId(preferences.terminalTheme) ? preferences.terminalTheme : 'auto';
    const nextPalette = resolveTerminalTheme(nextTheme, isLight ? 'light' : 'dark');
    if (themeId !== nextTheme) {
      themeId = nextTheme;
      themeRevision++;
      for (const listener of themes) listener(themeId);
    }
    if (nextSize === fontSize && nextPalette === palette) return;
    fontSize = nextSize;
    palette = nextPalette;
    for (const listener of listeners) listener(fontSize, palette);
  }
  async function refresh() {
    if (reading || (web && doc.hidden) || controller.signal.aborted) return;
    reading = true;
    const started = revision;
    try {
      let next: Preferences | undefined;
      if (config) next = await config.get();
      else if (web) {
        const response = await win.fetch('/api/v1/config', {
          mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        });
        if (response.ok) next = (await response.json()).config;
      }
      if (next && !controller.signal.aborted && started === revision) { preferences = next; apply(); }
    } catch { /* Continue using the last known appearance until the next update. */ }
    finally { reading = false; }
  }
  const observer = new MutationObserver(apply);
  observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  function receive(next: Preferences) {
    revision++;
    preferences = next;
    apply();
  }
  const off = config?.onChanged(receive);
  if (web) {
    win.addEventListener('focus', refresh);
    doc.addEventListener('visibilitychange', refresh);
  }
  void refresh();
  return {
    listeners, themes,
    notify(listener: AppearanceListener) { listener(fontSize, palette); },
    currentTheme: () => themeId,
    unused: () => listeners.size === 0 && themes.size === 0 && activeWrites === 0,
    save(id: string) {
      activeWrites++;
      // All controls attached to this document issue their writes in selection order.
      const task = writes.then(async () => {
        const started = revision;
        const previousThemeRevision = themeRevision;
        const next = await writeTheme(config, web ? win : null, id);
        if (next?.terminalTheme !== id) throw new Error('Zana did not confirm the selected terminal theme.');
        // A newer authoritative host event can arrive before the IPC reply.
        if (started === revision) receive(next);
        else if (themeRevision === previousThemeRevision) receive({ ...preferences, terminalTheme: id });
      });
      writes = task.catch(() => {});
      return task.finally(() => { activeWrites--; });
    },
    close() {
      controller.abort();
      off?.();
      observer.disconnect();
      if (web) {
        win.removeEventListener('focus', refresh);
        doc.removeEventListener('visibilitychange', refresh);
      }
    },
  };
}

// A follower can share a document with a live terminal or another plugin pane.
const appearances = new WeakMap<Document, ReturnType<typeof observeDocument>>();

function sourceFor(doc: Document) {
  const source = appearances.get(doc) ?? observeDocument(doc);
  appearances.set(doc, source);
  return source;
}

function releaseIfUnused(doc: Document, source: ReturnType<typeof observeDocument>) {
  if (source.unused() && appearances.get(doc) === source) {
    source.close();
    appearances.delete(doc);
  }
}

export function watchTerminalAppearance(doc: Document, change: AppearanceListener) {
  const source = sourceFor(doc);
  const listener: AppearanceListener = (size, theme) => change(size, theme);
  source.listeners.add(listener);
  source.notify(listener);
  return () => {
    source.listeners.delete(listener);
    releaseIfUnused(doc, source);
  };
}

export function watchTerminalTheme(doc: Document, change: (id: string) => void) {
  const source = sourceFor(doc);
  const listener = (id: string) => change(id);
  source.themes.add(listener);
  listener(source.currentTheme());
  return () => {
    source.themes.delete(listener);
    releaseIfUnused(doc, source);
  };
}

async function writeTheme(config: ConfigBridge | undefined, win: Window | null, id: string): Promise<Preferences> {
  const patch = { terminalTheme: id };
  if (config?.set) {
    // IPC has no abort hook. A late config change will still be picked up by onChanged.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Zana took too long to confirm the terminal theme.')), 5000);
    });
    try { return await Promise.race([config.set(patch), deadline]); }
    finally { clearTimeout(timer); }
  }
  if (!win) throw new Error('Terminal theme changes are unavailable in this window.');
  const response = await win.fetch('/api/v1/config', {
    method: 'PATCH', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch), signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Zana could not save the terminal theme.');
  return (await response.json()).config;
}

export async function saveTerminalTheme(doc: Document, id: string): Promise<void> {
  if (!isTerminalThemeId(id)) throw new Error('Choose a terminal theme from the list.');
  const source = sourceFor(doc);
  try { await source.save(id); }
  finally { releaseIfUnused(doc, source); }
}

function luminance(hex: string) {
  const rgb = [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const linear = rgb.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

// Plain text uses the same 4.5:1 minimum as the xterm surface. Try the palette's
// own cursor ink first when its normal or selected text falls below that ratio.
function readableInk(background: string, candidates: string[]) {
  const surface = luminance(background);
  for (const candidate of candidates) {
    const ink = luminance(candidate);
    if ((Math.max(ink, surface) + 0.05) / (Math.min(ink, surface) + 0.05) >= 4.5) return candidate;
  }
  return '#ffffff';
}

export function styleTerminalOutput(element: HTMLElement, size: number, theme: ITheme) {
  const background = theme.background ?? '#1e1e1e';
  const foreground = theme.foreground ?? '#e6edf3';
  const selection = theme.selectionBackground ?? '#264f78';
  const cursor = theme.cursor ?? foreground;
  const alternatives = [cursor, theme.black ?? '#000000', theme.white ?? '#ffffff', '#000000'];
  element.style.setProperty('--herdr-output-size', size + 'px');
  element.style.setProperty('--herdr-output-background', background);
  element.style.setProperty('--herdr-output-foreground', readableInk(background, [foreground, ...alternatives]));
  element.style.setProperty('--herdr-output-selection', selection);
  element.style.setProperty('--herdr-output-selection-foreground', readableInk(selection, [theme.selectionForeground ?? foreground, ...alternatives]));
}
