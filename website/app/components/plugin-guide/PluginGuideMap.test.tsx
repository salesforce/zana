// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginGuideMap } from './PluginGuideMap';

afterEach(() => {
  cleanup();
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

function options(name: string) {
  return within(screen.getByRole('group', { name }));
}

describe('Plugin Guide explorer', () => {
  it('keeps the named selection, preview highlight, and SDK reference in sync', () => {
    const { container } = render(<PluginGuideMap />);
    fireEvent.click(screen.getByRole('button', { name: 'Thread', exact: true }));
    expect(window.location.hash).toBe('#thread');
    const result = options('Thread surfaces');
    fireEvent.click(result.getByRole('button', { name: 'Timeline renderer' }));
    expect(screen.getByRole('heading', { name: 'Timeline renderer' })).toBeTruthy();
    expect(container.querySelector('[data-guide-region="experimental_timelineRenderer"]')?.classList.contains('is-outlined')).toBe(true);
    expect(screen.getByText('20 tests · 18 passed · 2 flaky')).toBeTruthy();

    const chart = screen.getByRole('link', { name: /Message directive — jump to details/ });
    fireEvent.mouseEnter(chart);
    expect(chart.classList.contains('is-outlined')).toBe(true);
    fireEvent.mouseLeave(chart);
    expect(chart.classList.contains('is-outlined')).toBe(false);
    const marker = chart.querySelector('[data-guide-badge="messageDirective"]')!;
    expect(marker.textContent).toBe('6');
    fireEvent.click(marker);
    expect(result.getByRole('button', { name: 'Message directive' }).getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('.guide-surface-title .plugin-guide-chip')?.textContent).toBe('6');
    expect(screen.getByRole('link', { name: /SDK reference/ }).getAttribute('href')).toMatch(/\/docs\/extensions-sdk-reference\/?#thread$/);

    fireEvent.click(result.getByRole('button', { name: 'Agents list' }));
    const implementation = container.querySelector('details')!;
    implementation.open = true;
    fireEvent.click(screen.getByRole('button', { name: /Go to Agents view on Project shell/ }));
    expect(window.location.hash).toBe('#project-shell');
    expect(screen.getByRole('heading', { name: 'Agents view' })).toBeTruthy();
  });

  it('opens a group from its link, searches across groups, and handles no results', () => {
    history.replaceState(null, '', '/extensions/#thread');
    render(<PluginGuideMap />);
    expect(screen.getByRole('button', { name: 'Thread', exact: true }).getAttribute('aria-pressed')).toBe('true');
    const search = screen.getByRole('searchbox', { name: 'Find a plugin surface' });
    fireEvent.change(search, { target: { value: 'zzz-missing' } });
    expect(screen.getByRole('status').textContent).toContain('No surfaces match');
    fireEvent.change(search, { target: { value: 'PluginAppSlots.navPanel' } });
    fireEvent.click(options('Search results').getByRole('button', { name: 'Sidebar panel App shell' }));
    expect(window.location.hash).toBe('#app-shell');
    expect(screen.getByText('Checkout launch')).toBeTruthy();
    expect((search as HTMLInputElement).value).toBe('');
  });

  it('keeps seven Project shell markers available after selecting Library or the statusbar', () => {
    const { container } = render(<PluginGuideMap />);
    fireEvent.click(screen.getByRole('button', { name: 'Project shell', exact: true }));
    const markerNumbers = () => [...new Set(
      [...container.querySelectorAll('.guide-live-map [data-guide-badge]')].map(marker => marker.textContent)
    )].sort();
    expect(markerNumbers()).toEqual(['1', '2', '3', '4', '5', '6', '7']);

    const terminal = screen.getByRole('link', { name: 'CLI Agent terminal — jump to details' });
    expect(terminal.querySelector('[data-guide-badge="experimental_cliAgentTerminal"]')?.textContent).toBe('2');
    fireEvent.click(terminal);
    expect(screen.getByRole('heading', { name: 'CLI Agent terminal' })).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: 'Project tab — jump to details' }));
    expect(screen.getByRole('heading', { name: 'Project tab' })).toBeTruthy();
    fireEvent.click(options('Project shell surfaces').getByRole('button', { name: 'Project statusbar' }));
    expect(markerNumbers()).toEqual(['1', '2', '3', '4', '5', '6', '7']);

    fireEvent.click(container.querySelector('[data-guide-badge="experimental_threadCardAction"]')!);
    expect(screen.getByRole('heading', { name: 'Modern agent card action' })).toBeTruthy();
  });

  it('shows the Thread message action by default and keeps the palette marker available', () => {
    const { container } = render(<PluginGuideMap />);
    fireEvent.click(screen.getByRole('button', { name: 'Thread', exact: true }));
    const messageAction = container.querySelector('[data-guide-region="messageAction"]');
    expect(messageAction?.classList.contains('is-visible')).toBe(true);
    expect(messageAction?.querySelector('[data-guide-badge]')?.textContent).toBe('7');

    fireEvent.click(screen.getByRole('button', { name: 'Command palette', exact: true }));
    fireEvent.click(container.querySelector('[data-guide-badge="commandPaletteAction"]')!);
    expect(container.querySelector('[data-guide-state="palette-open"]')).toBeTruthy();
    expect(container.querySelector('[data-guide-badge="commandPaletteAction"]')?.textContent).toBe('1');

    fireEvent.click(screen.getByRole('button', { name: 'Configure', exact: true }));
    fireEvent.click(container.querySelector('[data-guide-badge="notificationSoundProvider"]')!);
    expect(screen.getByRole('heading', { name: 'Notification sound provider' })).toBeTruthy();
    expect(container.querySelector('[data-guide-badge="settingsSection"]')?.textContent).toBe('2');
  });

  it('copies the selected implementation and supports retry after a clipboard error', async () => {
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('Clipboard unavailable')).mockResolvedValue(undefined);
    render(<PluginGuideMap />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy for agent' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy failed. Retry' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
    expect(copy).toHaveBeenLastCalledWith(expect.stringContaining('PluginAppSlots.navPanel'));
    fireEvent.click(screen.getByRole('button', { name: 'Project menu', exact: true }));
    expect(screen.getByRole('button', { name: 'Copy for agent' })).toBeTruthy();
  });
});
