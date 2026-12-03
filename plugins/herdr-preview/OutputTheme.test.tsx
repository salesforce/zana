// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { PaneOutput } from './PaneOutput';
import { terminalFont } from './terminal-appearance';
import styles from './styles';

afterEach(() => {
  cleanup();
  delete (window as any).cc;
});

it('repaints a pane output in place while keeping its contents selectable', async () => {
  let update!: (next: { fontSize: number; terminalTheme: string }) => void;
  (window as any).cc = { config: {
    get: async () => ({ fontSize: 17, terminalTheme: 'github-light' }),
    onChanged: (listener: typeof update) => { update = listener; return vi.fn(); },
  } };
  const { rerender } = render(<section className="herdr-live"><style>{styles}</style><PaneOutput label="Shell" text="retained output" /></section>);
  const output = screen.getByLabelText('Shell terminal output');
  const colors = output.parentElement!.style;
  await waitFor(() => expect(colors.getPropertyValue('--herdr-output-size')).toBe('17px'));
  expect(colors.getPropertyValue('--herdr-output-background')).toBe('#ffffff');
  expect(colors.getPropertyValue('--herdr-output-foreground')).toBe('#1f2328');
  expect(colors.getPropertyValue('--herdr-output-selection')).toBe('#b6d7ff');
  expect(colors.getPropertyValue('--herdr-output-selection-foreground')).toBe('#1f2328');
  const selection = document.getSelection()!;
  const range = document.createRange();
  range.selectNodeContents(output.firstChild!);
  selection.addRange(range);
  update({ fontSize: 20, terminalTheme: 'dracula' });
  rerender(<section className="herdr-live"><style>{styles}</style><PaneOutput label="Shell" text="retained output" /></section>);
  expect(colors.getPropertyValue('--herdr-output-background')).toBe('#282a36');
  expect(colors.getPropertyValue('--herdr-output-size')).toBe('20px');
  expect(screen.getByLabelText('Shell terminal output')).toBe(output);
  expect(selection.toString()).toBe('retained output');
  expect(styles).toContain('--herdr-mono:' + terminalFont);
});

it.each([
  ['solarized-light', '#fdf6e3', '#586e75', '#eee8d5', '#073642'],
  ['solarized-dark', '#002b36', '#839496', '#073642', '#93a1a1'],
])('keeps Solarized surfaces and uses readable palette inks for %s', async (theme, background, foreground, selection, selectedText) => {
  (window as any).cc = { config: { get: async () => ({terminalTheme: theme}), onChanged: () => vi.fn() } };
  render(<PaneOutput label="Follower" text="Status" />);
  const colors = screen.getByLabelText('Follower terminal output').parentElement!.style;
  await waitFor(() => expect(colors.getPropertyValue('--herdr-output-background')).toBe(background));
  expect(colors.getPropertyValue('--herdr-output-foreground')).toBe(foreground);
  expect(colors.getPropertyValue('--herdr-output-selection')).toBe(selection);
  expect(colors.getPropertyValue('--herdr-output-selection-foreground')).toBe(selectedText);
});
