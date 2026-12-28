// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_VIEW } from '../../lib/view-profiles.js';
import type { ProfileDestination } from '../../lib/profile-destinations.js';
import type { PluginWorkMode } from '../../lib/work-mode.js';
import { ProfileEditor, type ProfileLayoutDraft } from './ProfileEditor.js';

function provider(title: string, supportsRecordContext: boolean): PluginWorkMode {
  const id = title.toLowerCase();
  return {
    key: 'office/' + id, href: '/plugins/office/' + id, panel: {
      id, pluginId: 'office', generation: 1, placement: 'unlisted', title, component: () => null, icon: 'Home',
      experimental_workMode: { sidebar: () => null, supportsRecordContext },
    },
  };
}

const delivery = provider('Delivery', false);
const sales = provider('Sales', true);
const support = provider('Support', true);
const modes = [delivery, sales, support];
const initial = { ...DEFAULT_VIEW, id: delivery.key, provider: delivery.key, name: 'My delivery', home: 'today' };
const available = (id: string, label: string, owner: PluginWorkMode, visible = false): ProfileDestination => ({
  id, label, owner, group: owner.panel.title, available: true, visible, href: owner.href + '/' + id, icon: 'Home',
});
const rows = [
  available('today', 'Project home', delivery, true),
  available('mode:office/sales/pipeline', 'Pipeline', sales),
  available('mode:office/support/recent', 'Recent', support),
  available('mode:office/sales/recent', 'Recent', sales),
];
const copied: ProfileLayoutDraft = {
  home: rows[1]!.id, rows: rows.map(row => ({ ...row, visible: row.owner === sales })),
  pins: [], context: false, providerSettings: { [sales.key]: { connectionId: 'customer', showContext: true } },
};
const button = (name: string) => screen.getByRole('button', { name, exact: true });
const checkbox = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name, exact: true });
function setup(copyLayout = vi.fn(() => copied), primary = false) {
  const onSave = vi.fn();
  const onCancel = vi.fn();
  render(<ProfileEditor initial={initial} destinations={rows} modes={modes} mode={delivery}
    copyLayout={copyLayout} layoutSources={[{ id: sales.key, name: 'Sales' }]}
    directory={{ bots: primary ? [{ id: 'helper', name: 'Helper', contributorId: 'team', projectId: 'p1', primaryInBasic: true }] : [], providers: [], loading: false, errors: [], refresh() {} }} duplicate={false}
    defaultId="engineering" focusPins={false} onSave={onSave} onDelete={vi.fn()} onCancel={onCancel} />);
  return { onSave, onCancel, copyLayout };
}
function copySales() {
  fireEvent.click(button('Copy layout from'));
  fireEvent.click(screen.getByRole('option', { name: 'Sales' }));
}

beforeEach(() => { localStorage.clear(); });
afterEach(cleanup);

it('moves the Home badge and lock with the selection and updates both sidebar counts', () => {
  setup();
  const current = screen.getByRole('heading', { name: 'Sidebar' });
  const available = screen.getByRole('heading', { name: 'Available to add' });
  expect(within(current).getByText('1')).toBeTruthy();
  expect(within(available).getByText('3')).toBeTruthy();
  const homeRow = () => screen.getByRole('rowheader', { name: /Home$/ });
  expect(homeRow().textContent).toContain('Project home');
  fireEvent.click(button('Home'));
  fireEvent.click(screen.getByRole('option', { name: 'Pipeline' }));
  expect(homeRow().textContent).toContain('Pipeline');
  expect(checkbox('Show Pipeline in sidebar').disabled).toBe(true);
  expect(checkbox('Show Pipeline in sidebar').getAttribute('aria-description')).toContain('Choose another Home');
  expect(within(current).getByText('2')).toBeTruthy();
  expect(within(available).getByText('2')).toBeTruthy();
  fireEvent.click(checkbox('Show Project home in sidebar'));
  expect(within(current).getByText('1')).toBeTruthy();
  expect(within(available).getByText('3')).toBeTruthy();
  expect(document.activeElement).toBe(checkbox('Show Project home in sidebar'));
});

it('searches the available catalogue by source, selects colliding labels, and reorders visible rows', () => {
  const { onSave } = setup();
  const search = screen.getByRole('searchbox', { name: 'Search available items' });
  fireEvent.change(search, { target: { value: 'nonsense' } });
  expect(screen.getByText('No matching items.')).toBeTruthy();
  fireEvent.change(search, { target: { value: 'Support' } });
  const result = checkbox('Show Recent (Support) in sidebar');
  expect(screen.queryByRole('checkbox', { name: 'Show Recent (Sales) in sidebar' })).toBeNull();
  fireEvent.click(result);
  expect(checkbox('Show Recent (Support) in sidebar').checked).toBe(true);
  fireEvent.click(button('Move Recent (Support) up'));
  expect(within(screen.getByRole('table', { name: 'On sidebar' })).getAllByRole('checkbox')[0]!.getAttribute('aria-label')).toBe('Show Recent (Support) in sidebar');
  fireEvent.click(button('Save view'));
  expect(onSave.mock.calls[0]![0].destinations.filter((row: ProfileDestination) => row.visible).map((row: ProfileDestination) => row.id))
    .toEqual([rows[2]!.id, rows[0]!.id]);
});

it('keeps Advanced and Basic changes in one draft and hides the empty add section', () => {
  const { onSave } = setup();
  const table = screen.getByRole('table', { name: 'On sidebar' });
  const catalog = screen.getByRole('region', { name: 'Available to add' });
  for (const name of ['Show Pipeline in sidebar', 'Show Recent (Support) in sidebar']) {
    fireEvent.click(within(catalog).getByRole('checkbox', { name }));
  }
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search available items' }), { target: { value: 'Recent' } });
  fireEvent.click(within(catalog).getByRole('checkbox', { name: 'Show Recent (Sales) in sidebar' }));
  expect(screen.queryByRole('region', { name: 'Available to add' })).toBeNull();
  expect(document.activeElement).toBe(within(table).getByRole('checkbox', { name: 'Show Recent (Sales) in sidebar' }));
  const advanced = screen.getByRole('tab', { name: 'Advanced', selected: true });
  fireEvent.keyDown(advanced, { key: 'ArrowLeft' });
  const basic = screen.getByRole('tab', { name: 'Basic', selected: true });
  expect(document.activeElement).toBe(basic);
  const shortcuts = screen.getByRole('tabpanel', { name: 'Basic' });
  fireEvent.click(within(shortcuts).getByRole('checkbox', { name: 'Show Pipeline in Basic' }));
  expect(within(shortcuts).getByText('Pipeline added to Basic.')).toBeTruthy();
  const basicTable = within(shortcuts).getByRole('table', { name: 'On sidebar' });
  expect(document.activeElement).toBe(within(basicTable).getByRole('checkbox', { name: 'Show Pipeline in Basic' }));
  fireEvent.click(within(basicTable).getByRole('button', { name: 'Move Conversations up' }));
  expect(within(basicTable).getAllByRole('rowheader').map(row => row.textContent)).toEqual(['New chat', 'Needs you', 'Files', 'Conversations', 'Pipeline']);
  fireEvent.click(button('Basic home'));
  fireEvent.click(screen.getByRole('option', { name: 'Pipeline' }));
  fireEvent.keyDown(basic, { key: 'End' });
  expect(document.activeElement).toBe(advanced);
  expect(checkbox('Show Pipeline in sidebar').checked).toBe(true);
  fireEvent.keyDown(advanced, { key: 'Home' });
  expect(document.activeElement).toBe(basic);
  expect(checkbox('Show Pipeline in Basic').checked).toBe(true);
  fireEvent.click(button('Save view'));
  const [saved] = onSave.mock.calls[0]!;
  expect(saved.basicHome).toBe(rows[1]!.id);
  expect(saved.basicSidebarOrder).toEqual(['basic-action:new-chat', 'basic-action:needs-you',
    'basic-action:files', 'basic-section:conversations', rows[1]!.id]);
  expect(saved.destinations.map((row: ProfileDestination) => row.id)).toEqual(rows.map(row => row.id));
});

it('copies a layout and its per-source settings into the draft, keeps the current identity, and saves once', async () => {
  const { onSave, copyLayout } = setup();
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Delivery review' } });
  copySales();
  expect(copyLayout).toHaveBeenCalledWith(sales.key);
  expect(button('Home').textContent).toBe('Pipeline');
  expect(checkbox('Show Pipeline in sidebar').disabled).toBe(true);
  expect(checkbox('Show Sales record context').checked).toBe(true);
  expect(checkbox('Show Project home in sidebar').checked).toBe(false);
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(checkbox('Show Sales record context'));
  await waitFor(() => expect(button('Sales connection').textContent).toBe('customer'));
  fireEvent.click(button('Save view'));
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
    id: initial.id, name: 'Delivery review', provider: initial.provider, home: rows[1]!.id,
    pinnedBots: [], providerSettings: { [sales.key]: { connectionId: 'customer', showContext: false } },
  }), false);
  expect(copied.providerSettings?.[sales.key]?.showContext).toBe(true);
});

it('leaves edits intact on copy failure and can cancel a copy', () => {
  const copyLayout = vi.fn(() => copied).mockImplementationOnce(() => { throw Error('Wait for bots.'); });
  const { onSave, onCancel } = setup(copyLayout);
  copySales();
  expect(screen.getByRole('alert').textContent).toBe('Wait for bots.');
  expect(button('Home').textContent).toBe('Project home');
  copySales();
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(button('Cancel'));
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onSave).not.toHaveBeenCalled();
});

function setupPinEditor({ visible = true, focus = false, offline = false } = {}) {
  const onSave = vi.fn();
  const onCancel = vi.fn();
  const collection: ProfileDestination = {
    id: 'collection:bots', section: 'bots', label: 'Bots', icon: 'Bot', group: 'App', visible, available: true,
  };
  const bots = [
    { id: 'one', name: 'Planner', contributorId: 'crew', projectId: 'project', suggestedProfiles: [initial.provider] },
    { id: 'two', name: 'Assistant', contributorId: 'crew', projectId: 'project' },
  ];
  const pinnedBots = offline ? [{ contributorId: 'crew', botId: 'missing' }] : undefined;
  render(<ProfileEditor initial={{ ...initial, pinnedBots }} destinations={[rows[0]!, collection]}
    directory={{ providers: offline ? [] : [delivery.panel], bots: offline ? [] : bots, loading: false, errors: [], refresh() {} }}
    duplicate={false} basic={focus} defaultId="engineering" focusPins={focus} onSave={onSave} onCancel={onCancel} />);
  return { onSave, onCancel };
}

it('keeps the suggested count on the collapsed Bots row and retains edits across collapsing and moving the row', () => {
  const { onSave, onCancel } = setupPinEditor();
  const toggle = button('Bots 1 pinned');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('region', { name: 'Pinned bots' })).toBeNull();
  fireEvent.click(toggle);
  const panel = screen.getByRole('region', { name: 'Pinned bots' });
  expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.contains(panel)).toBe(true);
  expect(checkbox('Show Bots in sidebar').checked).toBe(true);
  fireEvent.click(button('Pin Assistant'));
  expect(button('Bots 2 pinned').getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(button('Move Assistant up'));
  fireEvent.click(button('Move Bots up'));
  expect(panel.isConnected).toBe(true);
  fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Find bots to pin' }), { key: 'Escape' });
  expect(onCancel).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button('Bots 2 pinned'));
  expect(screen.queryByRole('region', { name: 'Pinned bots' })).toBeNull();
  fireEvent.click(button('Bots 2 pinned'));
  expect(button('Move Assistant up').hasAttribute('disabled')).toBe(true);
  fireEvent.keyDown(button('Bots 2 pinned'), { key: 'Escape' });
  expect(button('Bots 2 pinned').getAttribute('aria-expanded')).toBe('false');
  expect(onCancel).not.toHaveBeenCalled();
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(button('Save view'));
  expect(onSave.mock.calls[0]![0].pinnedBots).toEqual([
    { contributorId: 'crew', botId: 'two' }, { contributorId: 'crew', botId: 'one' },
  ]);
});

it('opens the direct pin shortcut on Advanced and keeps sidebar visibility independent of pin edits', async () => {
  const { onSave } = setupPinEditor({ focus: true, visible: false });
  expect(screen.getByRole('tab', { name: 'Advanced', selected: true })).toBeTruthy();
  const catalog = within(screen.getByRole('region', { name: 'Available to add' }));
  const search = catalog.getByRole('searchbox', { name: 'Find bots to pin' });
  await waitFor(() => expect(document.activeElement).toBe(search));
  fireEvent.click(button('Unpin Planner'));
  expect(catalog.getByRole('button', { name: 'Bots 0 pinned', expanded: true })).toBeTruthy();
  fireEvent.click(button('Restore suggestions'));
  expect(button('Bots 1 pinned')).toBeTruthy();
  fireEvent.click(checkbox('Show Bots in sidebar'));
  expect(button('Bots 1 pinned').getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(checkbox('Show Bots in sidebar'));
  // Moving the last available item unmounts the catalogue, so use the new disclosure.
  fireEvent.click(button('Bots 1 pinned'));
  fireEvent.click(button('Unpin Planner'));
  expect(checkbox('Show Bots in sidebar').checked).toBe(false);
  fireEvent.click(button('Save view'));
  const saved = onSave.mock.calls[0]![0];
  expect(saved.pinnedBots).toEqual([]);
  expect(saved.destinations).toContainEqual(expect.objectContaining({ id: 'collection:bots', visible: false }));
});

it('allows cleaning up unavailable pins without an installed directory', () => {
  const { onSave } = setupPinEditor({ offline: true });
  fireEvent.click(button('Bots 1 pinned'));
  expect(screen.queryByRole('searchbox', { name: 'Find bots to pin' })).toBeNull();
  fireEvent.click(button('Unpin missing'));
  expect(button('Bots 0 pinned')).toBeTruthy();
  fireEvent.click(button('Save view'));
  expect(onSave.mock.calls[0]![0].pinnedBots).toEqual([]);
});

it('moves the primary assistant with the Basic actions and keeps the Advanced defaults', () => {
  const { onSave } = setup(undefined, true);
  fireEvent.click(screen.getByRole('tab', { name: 'Basic' }));
  fireEvent.click(button('Move Helper up'));
  fireEvent.click(button('Move New chat down'));
  fireEvent.click(button('Save view'));
  const [saved] = onSave.mock.calls[0]!;
  expect(saved.basicSidebarOrder).toEqual(['basic-action:needs-you', 'basic-action:new-chat',
    'basic-action:assistant', 'basic-action:files', 'basic-section:conversations']);
  expect(saved.home).toBe(initial.home);
});
