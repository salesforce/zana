// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { TerminalThemePicker } from './TerminalThemePicker';

const save = vi.fn<(patch: {terminalTheme: string}) => Promise<{terminalTheme: string}>>();
let update: (config: {terminalTheme: string}) => void;
const off = vi.fn();
const trigger = () => screen.getByRole('button', {name: 'Terminal theme'});
function select(label: string) {
  fireEvent.click(trigger());
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', {name: label}));
}
beforeEach(() => {
  vi.clearAllMocks();
  save.mockReset().mockImplementation(async patch => patch);
  (window as any).cc = {config: {
    get: async () => ({terminalTheme: 'auto'}),
    set: save,
    onChanged: (cb: typeof update) => { update = cb; return off; },
  }};
});
afterEach(() => { cleanup(); delete (window as any).cc; });

it('opens a searchable list of Zana palettes, follows external settings, and returns focus to the live terminal on selection', async () => {
  const {container} = render(<><input aria-label="Terminal" /><TerminalThemePicker onChoose={() => screen.getByRole('textbox', {name:'Terminal'}).focus()} /></>);
  await act(async () => {});
  expect(save).not.toHaveBeenCalled();
  expect(trigger().title).toContain('Auto (match app theme)');
  act(() => update({terminalTheme:'github-light'}));
  trigger().focus();
  fireEvent.keyDown(trigger(), {key:'ArrowDown'});
  const menu = screen.getByRole('listbox', {name:'Terminal theme'});
  expect(container.contains(menu)).toBe(false);
  expect(within(menu).getByText('All Zana terminals')).toBeTruthy();
  expect(within(menu).getAllByRole('option')).toHaveLength(11);
  expect(within(menu).getByRole('option', {name:'GitHub Light'}).getAttribute('aria-selected')).toBe('true');
  const search = within(menu).getByRole('textbox', {name:'Search themes…'});
  fireEvent.change(search, {target:{value:'nord'}});
  expect(within(menu).getAllByRole('option')).toHaveLength(1);
  fireEvent.keyDown(search, {key:'Enter'});
  await waitFor(() => expect(trigger().title).toContain('Nord'));
  expect(save).toHaveBeenCalledExactlyOnceWith({terminalTheme:'nord'});
  expect(document.activeElement).toBe(screen.getByRole('textbox', {name:'Terminal'}));
});

it('shows a failed save, preserves the accepted palette and lets the user dismiss or retry', async () => {
  render(<TerminalThemePicker />);
  save.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
  select('Dracula');
  expect((await screen.findByRole('alert')).textContent).toContain('Choose it again');
  expect(trigger().title).toContain('Auto');
  fireEvent.click(screen.getByRole('button', {name:'Dismiss'}));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.activeElement).toBe(trigger());
  select('Dracula');
  await screen.findByRole('alert');
  select('Dracula');
  await waitFor(() => expect(trigger().title).toContain('Dracula'));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('ignores a failed earlier choice while the next choice waits for the host and releases the watcher on unmount', async () => {
  let reject!: (error: Error) => void;
  save.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  const {unmount} = render(<TerminalThemePicker />);
  select('Nord');
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  select('Monokai');
  await act(async () => { reject(new Error('old request')); });
  await waitFor(() => expect(trigger().title).toContain('Monokai'));
  expect(screen.queryByRole('alert')).toBeNull();
  unmount();
  expect(off).toHaveBeenCalledOnce();
});
