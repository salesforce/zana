// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SidebarAccountButton } from './SidebarAccountButton.js';

const { client, desktop } = vi.hoisted(() => ({
  client: { account: vi.fn(), openAccount: vi.fn(), signIn: vi.fn(), signOut: vi.fn(), cancelSignIn: vi.fn() },
  desktop: vi.fn()
}));
vi.mock('../../lib/app-surface.js', () => ({ hasDesktopBridge: desktop }));
vi.mock('../../lib/product-client.js', () => ({ product: { sharedClient: client } }));

const trigger = () => screen.getByRole('button', { name: 'Zana account' });
const signIn = () => screen.findByRole('button', { name: 'Sign in to Zana' });
beforeEach(() => {
  vi.resetAllMocks();
  desktop.mockReturnValue(true);
  client.account.mockResolvedValue(null);
});
afterEach(cleanup);

it('keeps the desktop account control out of the web sidebar', () => {
  desktop.mockReturnValue(false);
  render(<SidebarAccountButton />);
  expect(screen.queryByRole('button', { name: 'Zana account' })).toBeNull();
  expect(client.account).not.toHaveBeenCalled();
});

it('shows verified linked providers, opens account management and signs out', async () => {
  const profile = { name: 'Alex Morgan', providers: ['google', 'github'] };
  client.account.mockResolvedValue(profile);
  client.signOut.mockImplementation(async () => { client.account.mockResolvedValue(null); });
  render(<SidebarAccountButton />);
  await waitFor(() => expect(trigger().title).toBe('Alex Morgan'));
  fireEvent.click(trigger());
  const dialog = screen.getByRole('dialog', { name: 'Alex Morgan' });
  expect(within(dialog).getByText('Google')).toBeTruthy();
  expect(within(dialog).getByText('GitHub')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Manage account' }));
  await waitFor(() => expect(client.openAccount).toHaveBeenCalledOnce());
  await waitFor(() => expect((within(dialog).getByRole('button', { name: 'Sign out' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));
  await signIn();
  expect(client.signOut).toHaveBeenCalledOnce();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger());
});

it('starts sign-in only on request and lets the user cancel browser approval', async () => {
  let decline!: (error: Error) => void;
  client.signIn.mockImplementation(() => new Promise((_resolve, reject) => { decline = reject; }));
  client.cancelSignIn.mockImplementation(async () => { decline(new Error('Canceled')); });
  render(<SidebarAccountButton />);
  expect(client.signIn).not.toHaveBeenCalled();
  fireEvent.click(trigger());
  fireEvent.click(await signIn());
  expect(screen.getByRole('status').textContent).toContain('your browser');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel sign-in' }));
  await signIn();
  expect(client.cancelSignIn).toHaveBeenCalledOnce();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('lets the user retry unavailable account status and a rejected sign-in', async () => {
  client.account.mockRejectedValue(new Error('Account unavailable'));
  client.signIn.mockRejectedValue(new Error('Sign-in was declined.'));
  render(<SidebarAccountButton />);
  fireEvent.click(trigger());
  expect((await screen.findByRole('alert')).textContent).toContain('Account unavailable');
  client.account.mockResolvedValue(null);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  fireEvent.click(await signIn());
  expect((await screen.findByRole('alert')).textContent).toContain('Sign-in was declined');
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('dialog')).toBeNull();
});
