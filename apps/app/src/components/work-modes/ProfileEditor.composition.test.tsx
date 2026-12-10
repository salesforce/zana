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
function setup(copyLayout = vi.fn(() => copied)) {
  const onSave = vi.fn();
  const onCancel = vi.fn();
  render(<ProfileEditor initial={initial} destinations={rows} modes={modes} mode={delivery}
    copyLayout={copyLayout} layoutSources={[{ id: sales.key, name: 'Sales' }]}
    directory={{ bots: [], providers: [], loading: false, errors: [], refresh() {} }} duplicate={false}
    defaultId="engineering" focusPins={false} onSave={onSave} onDelete={vi.fn()} onCancel={onCancel} />);
  return { onSave, onCancel, copyLayout };
}
function copySales() {
  fireEvent.click(button('Copy layout from'));
  fireEvent.click(screen.getByRole('option', { name: 'Sales' }));
}

beforeEach(() => { localStorage.clear(); });
afterEach(cleanup);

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
  const basicTable = within(shortcuts).getByRole('table', { name: 'On sidebar' });
  expect(document.activeElement).toBe(within(basicTable).getByRole('checkbox', { name: 'Show Pipeline in Basic' }));
  fireEvent.click(within(basicTable).getByRole('button', { name: 'Move Conversations up' }));
  expect(within(basicTable).getAllByRole('rowheader').map(row => row.textContent)).toEqual(['Conversations', 'Pipeline']);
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
  expect(saved.basicSidebarOrder).toEqual(['basic-section:conversations', rows[1]!.id]);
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
