// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginThemesHost, PLUGIN_THEME_STORAGE_KEY, writeActivePluginTheme } from './PluginThemesHost.js';

const api = vi.hoisted(() => vi.fn());
vi.mock('../lib/fetch-with-app-surface.js', () => ({ apiJson: api }));

afterEach(() => { cleanup(); localStorage.clear(); api.mockReset(); });
it('skips unpinned startup, reacts to pin changes, and prevents stale links from returning', async () => {
  const pending = Promise.withResolvers<unknown>();
  api.mockReturnValueOnce(pending.promise).mockResolvedValue({ themes: [{ pluginId: 'p', id: 'theme', cssUrl: '/theme.css' }] });
  const view = render(<PluginThemesHost />, { container: document.createElement('div') });
  expect(api).not.toHaveBeenCalled();
  const notify = () => window.dispatchEvent(new StorageEvent('storage', { key: PLUGIN_THEME_STORAGE_KEY }));
  await act(async () => { writeActivePluginTheme('p/theme'); notify(); });
  expect(api).toHaveBeenCalledOnce();
  await act(async () => { writeActivePluginTheme(null); notify(); });
  await act(async () => pending.resolve({ themes: [{ pluginId: 'p', id: 'theme', cssUrl: '/stale.css' }] }));
  expect(view.container.querySelector('link')).toBeNull();
  await act(async () => { writeActivePluginTheme('p/theme'); window.dispatchEvent(new Event('zcc:plugin-theme-changed')); });
  expect(view.container.querySelector('link')?.getAttribute('href')).toBe('/theme.css');
  await act(async () => { writeActivePluginTheme(null); notify(); });
  expect(view.container.querySelector('link')).toBeNull();
  expect(api).toHaveBeenCalledTimes(2);
  view.unmount();
  notify();
  expect(api).toHaveBeenCalledTimes(2);
});

it('clears stale or failed pins and ignores unrelated storage changes', async () => {
  api.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({});
  writeActivePluginTheme('p/theme');
  const view = render(<PluginThemesHost />, { container: document.createElement('div') });
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' })); });
  expect(api).toHaveBeenCalledOnce();
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: PLUGIN_THEME_STORAGE_KEY })); });
  expect(view.container.querySelector('link')).toBeNull();
  expect(api).toHaveBeenCalledTimes(2);
});
