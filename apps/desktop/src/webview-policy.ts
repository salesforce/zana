import type { WebPreferences } from 'electron';

/** Sources a renderer-attached <webview> may load. Local files are never allowed. */
export function isAllowedWebviewSource(src: string | undefined): boolean {
  const value = src ?? '';
  return value === 'about:blank' || value.startsWith('http://') || value.startsWith('https://');
}

/** Rewrites guest preferences to safe defaults; returns false when the attach must be blocked. */
export function hardenWebviewAttach(
  webPreferences: WebPreferences,
  params: { src?: string }
): boolean {
  webPreferences.contextIsolation = true;
  webPreferences.nodeIntegration = false;
  webPreferences.sandbox = true;
  delete (webPreferences as { preload?: string }).preload;
  return isAllowedWebviewSource(params.src);
}
