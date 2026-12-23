// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { setBasicUiMode } from '../lib/basic-ui.js';
import { HelpProvider } from './help/HelpProvider.js';
import { TitlebarControls } from './TitlebarControls.js';
import { useUi } from '../store.js';

const count = vi.hoisted(() => vi.fn(() => 2));
vi.mock('../hooks/useAgentCards.js', () => ({ useFavoriteCount: count }));
const props = { basic: false, discoveryEnabled: false, unread: 0, notificationsOpen: false };
function view(overrides: Partial<typeof props> = {}) {
  return <MemoryRouter><HelpProvider><TitlebarControls {...props} {...overrides} /><button>Workspace</button></HelpProvider></MemoryRouter>;
}
const more = () => screen.getByRole('button', { name: 'More controls' });
const controls = () => within(screen.getByRole('group', { name: 'Title bar controls' }));
afterEach(() => { cleanup(); setBasicUiMode('advanced'); vi.restoreAllMocks(); });

it('only reads live favorites while the advanced menu is open', () => {
  count.mockClear();
  render(view());
  expect(count).not.toHaveBeenCalled();
  count.mockReturnValueOnce(0);
  fireEvent.click(more());
  expect(controls().getByRole('button', { name: 'Followed agents' })).toBeTruthy();
  fireEvent.click(more());
  const reads = count.mock.calls.length;
  act(() => useUi.setState({ notificationsDrawerOpen: false }));
  expect(count).toHaveBeenCalledTimes(reads);
  fireEvent.click(more());
  expect(controls().getByRole('button', { name: 'Followed agents 2' })).toBeTruthy();
});

it('switches views directly and dismisses the overflow when a view is selected', () => {
  render(view());
  const switcher = within(screen.getByRole('group', { name: 'Interface view' }));
  const basic = switcher.getByRole('button', { name: 'Basic view' });
  const advanced = switcher.getByRole('button', { name: 'Advanced view' });
  expect(more().getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(basic);
  expect(basic.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(more());
  expect(controls().queryByRole('group', { name: 'Interface view' })).toBeNull();
  fireEvent.click(advanced);
  expect(advanced.getAttribute('aria-pressed')).toBe('true');
  expect(more().getAttribute('aria-expanded')).toBe('false');
});

it('shows the unread count on arrival and keeps the empty bell until the drawer closes', () => {
  const toggle = vi.spyOn(useUi.getState(), 'toggleNotificationsDrawer');
  const { rerender } = render(view());
  expect(screen.queryByRole('button', { name: /Notifications/ })).toBeNull();
  rerender(view({ unread: 4 }));
  const bell = screen.getByRole('button', { name: 'Notifications — 4 unread' });
  expect(bell.textContent).toBe('4');
  rerender(view({ unread: 143 }));
  expect(bell.textContent).toBe('99+');
  fireEvent.click(bell); expect(toggle).toHaveBeenCalledOnce();
  rerender(view({ notificationsOpen: true }));
  expect(bell.getAttribute('aria-expanded')).toBe('true');
  expect(bell.textContent).toBe('');
  rerender(view());
  expect(bell.isConnected).toBe(false);
});

it('opens both drawers from the menu and keeps keyboard access in the quiet state', () => {
  const notifications = vi.spyOn(useUi.getState(), 'setNotificationsDrawerOpen');
  const favorites = vi.spyOn(useUi.getState(), 'setFavoritesDrawerOpen');
  render(view());
  fireEvent.click(more());
  const first = controls().getByRole('button', { name: 'Notifications' });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(controls().getByRole('button', { name: 'Followed agents 2' }));
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(controls().getByRole('button', { name: 'Help' }));
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
  expect(document.activeElement).toBe(first);
  fireEvent.click(first);
  expect(notifications).toHaveBeenCalledWith(true);
  expect(more().getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(more());
  fireEvent.click(controls().getByRole('button', { name: 'Followed agents 2' }));
  expect(favorites).toHaveBeenCalledWith(true);
  fireEvent.click(more());
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(document.activeElement).toBe(more());
  expect(more().getAttribute('aria-expanded')).toBe('false');
});

it('dismisses on outside click or tabbing away, and shows the supported Basic actions', () => {
  render(view({ basic: true, unread: 2 }));
  fireEvent.click(more());
  expect(controls().queryByRole('button', { name: /^Followed agents|Help$/ })).toBeNull();
  // The visible bell is the only Notifications entry; the menu does not repeat it.
  expect(screen.getAllByRole('button', { name: /Notifications/ })).toHaveLength(1);
  expect(controls().queryByRole('button', { name: /Notifications/ })).toBeNull();
  expect(controls().getByRole('button', { name: /^Switch to .* mode/ })).toBeTruthy();
  fireEvent.pointerDown(more());
  expect(more().getAttribute('aria-expanded')).toBe('true');
  fireEvent.pointerDown(document.body);
  expect(more().getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(more());
  act(() => screen.getByRole('button', { name: 'Basic view' }).focus());
  expect(more().getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(more());
  act(() => screen.getByRole('button', { name: 'Workspace' }).focus());
  expect(more().getAttribute('aria-expanded')).toBe('false');
});

it('hands off from More to Help and returns focus to the visible launcher', () => {
  render(view());
  fireEvent.click(more());
  fireEvent.click(controls().getByRole('button', { name: 'Help' }));
  expect(more().getAttribute('aria-expanded')).toBe('false');
  const hints = within(screen.getByRole('dialog', { name: 'Help' })).getByRole('switch');
  expect(document.activeElement).toBe(hints);
  fireEvent.keyDown(hints, { key: 'Escape' });
  expect(document.activeElement).toBe(more());
});
