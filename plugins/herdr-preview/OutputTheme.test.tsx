// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PaneOutput } from './PaneOutput';
import { terminalFont } from './terminal-appearance';
import styles from './styles';

beforeEach(() => {
  (window as any).cc = { config: { get: async () => ({}), onChanged: () => vi.fn() } };
});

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

it('reports selections inside the output and clears selections that extend outside it', () => {
  const onSelect = vi.fn();
  render(<><PaneOutput label="Shell" text="Deploy complete" onSelect={onSelect} /><span>Outside</span></>);
  const output = screen.getByLabelText('Shell terminal output');
  const text = screen.getByText('Deploy complete').firstChild!;
  const outside = screen.getByText('Outside').firstChild!;
  const selection = document.getSelection()!;
  selection.removeAllRanges();

  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, 6);
  selection.addRange(range);
  fireEvent.pointerUp(output);
  expect(onSelect).toHaveBeenLastCalledWith('Deploy');

  selection.removeAllRanges();
  const crossing = document.createRange();
  crossing.setStart(text, 0);
  crossing.setEnd(outside, 2);
  selection.addRange(crossing);
  fireEvent.keyUp(output, { key: 'ArrowRight', shiftKey: true });
  expect(onSelect).toHaveBeenLastCalledWith('');

  selection.removeAllRanges();
  fireEvent.pointerUp(output);
  expect(onSelect).toHaveBeenLastCalledWith('');
});

it('keeps the scroll position while reading history and follows new output at the bottom', () => {
  const { rerender } = render(<PaneOutput label="Shell" text="First" />);
  const output = screen.getByLabelText('Shell terminal output');
  let height = 300;
  Object.defineProperties(output, {
    clientHeight: { value: 100 },
    scrollHeight: { get: () => height },
  });
  output.scrollTop = 75;
  fireEvent.scroll(output);
  height = 400;
  rerender(<PaneOutput label="Shell" text={'First\nSecond'} />);
  expect(output.scrollTop).toBe(75);

  output.scrollTop = 300;
  fireEvent.scroll(output);
  height = 500;
  rerender(<PaneOutput label="Shell" text={'First\nSecond\nThird'} />);
  expect(output.scrollTop).toBeGreaterThanOrEqual(height - output.clientHeight);
});

it('shows loading, empty and error states and preserves blank lines in recovered output', () => {
  const { rerender } = render(<PaneOutput label="Shell" />);
  const output = () => screen.getByLabelText('Shell terminal output');
  expect(output().textContent).toBe('Reading pane…');
  rerender(<PaneOutput label="Shell" text={' \n'} />);
  expect(output().textContent).toBe('This pane has no output yet.');
  rerender(<PaneOutput label="Shell" error="Pane disconnected" />);
  expect(screen.getByRole('alert').textContent).toBe('Pane disconnected');
  rerender(<PaneOutput label="Shell" text={'First\n\nLast\n'} />);
  expect(Array.from(output().children, line => line.textContent)).toEqual(['First', '\u00a0', 'Last']);
});
