// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { collectPluginApp } from '@zana-ai/zcc-plugin-sdk/app';
import { afterEach, expect, it, vi } from 'vitest';
import plugin from './builtin-skills/create-cockpit/assets/template/app.js';

afterEach(() => {
  cleanup();
  document.getElementById('root')?.remove();
  vi.restoreAllMocks();
});

it('mounts the same responsive sample as a Zana panel and standalone preview', async () => {
  let width = 1060;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, 800));
  const { navPanels } = collectPluginApp('demo', 1, plugin);
  const Panel = navPanels[0]!.component;
  const mounted = render(<Panel pluginId="demo" />);
  expect(screen.getByRole('heading', { name: 'Delivery cockpit' })).toBeTruthy();
  const work = screen.getByRole('region', { name: 'Work queue' });
  fireEvent.click(within(work).getByRole('button', { name: 'Blocked' }));
  expect(screen.queryByText('Publish the support guide')).toBeNull();
  expect(screen.getByText('Confirm data export sign-off')).toBeTruthy();
  expect(await screen.findByRole('button', { name: /Release handoff/ })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Calendar source' }));
  fireEvent.click(screen.getByRole('option', { name: 'Release calendar' }));
  expect(await screen.findByRole('button', { name: /Release readiness review/ })).toBeTruthy();
  mounted.unmount();

  width = 460;
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  await act(async () => { await import('./builtin-skills/create-cockpit/assets/template/preview.js'); });
  expect(document.title).toBe('Delivery cockpit');
  expect(root.querySelector('[data-block="agenda"]')?.getAttribute('style')).toContain('translate(0px, 164px)');
  expect(await screen.findByRole('region', { name: 'Day agenda list' })).toBeTruthy();
});
