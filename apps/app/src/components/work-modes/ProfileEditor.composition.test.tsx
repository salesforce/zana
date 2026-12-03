// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ENGINEERING } from '../../lib/view-profiles.js';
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
const initial = { ...ENGINEERING, id: delivery.key, provider: delivery.key, name: 'My delivery', home: 'today' };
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
const editor = () => within(screen.getByRole('region', { name: 'Customize view', exact: true }));
const button = (name: string) => editor().getByRole('button', { name, exact: true });
const checkbox = (name: string) => editor().getByRole<HTMLInputElement>('checkbox', { name, exact: true });
function setup(copyLayout = vi.fn(() => copied), overrides: Partial<React.ComponentProps<typeof ProfileEditor>> = {}) {
  const onSave = vi.fn();
  const onCancel = vi.fn();
  render(<ProfileEditor initial={initial} destinations={rows} modes={modes} mode={delivery}
    copyLayout={copyLayout} layoutSources={[{ id: sales.key, name: 'Sales' }]}
    directory={{ bots: [], providers: [], loading: false, errors: [], refresh() {} }} duplicate={false}
    defaultId="engineering" focusPins={false} onSave={onSave} onDelete={vi.fn()} onCancel={onCancel} {...overrides} />);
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
  expect(within(screen.getByRole('group', { name: 'On sidebar' })).getAllByRole('checkbox')[0]!.getAttribute('aria-label')).toBe('Show Recent (Support) in sidebar');
  fireEvent.click(button('Save view'));
  expect(onSave.mock.calls[0]![0].destinations.filter((row: ProfileDestination) => row.visible).map((row: ProfileDestination) => row.id))
    .toEqual([rows[2]!.id, rows[0]!.id]);
});

it('chooses a Basic home from the catalogue independently of Advanced sidebar visibility', () => {
  const { onSave } = setup();
  expect(checkbox('Show Pipeline in sidebar').checked).toBe(false);
  expect(checkbox('Show Pipeline in Basic').checked).toBe(false);
  fireEvent.click(checkbox('Show Pipeline in Basic'));
  expect(checkbox('Show Pipeline in sidebar').checked).toBe(false);
  expect(checkbox('Show Sales record context').checked).toBe(true);
  fireEvent.click(button('Basic home'));
  fireEvent.click(screen.getByRole('option', { name: 'Pipeline' }));
  fireEvent.click(checkbox('Show Pipeline in sidebar'));
  expect(checkbox('Show Pipeline in Basic').checked).toBe(true);
  fireEvent.click(checkbox('Show Pipeline in sidebar'));
  expect(button('Basic home').textContent).toBe('Pipeline');
  fireEvent.click(checkbox('Show Recent (Support) in sidebar'));
  expect(checkbox('Show Recent (Support) in Basic').checked).toBe(false);
  fireEvent.click(button('Save view'));
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
    home: 'today', basicHome: rows[1]!.id,
    destinations: expect.arrayContaining([
      expect.objectContaining({ id: rows[1]!.id, visible: false, basic: true }),
      expect.objectContaining({ id: rows[2]!.id, visible: true }),
    ]),
  }), false);
});

it('keeps a checked Basic home preference if its plugin becomes unavailable', () => {
  const pipeline = { ...rows[1]!, available: false, basic: true };
  const { onSave } = setup(undefined, { initial: { ...initial, basicHome: pipeline.id }, destinations: [rows[0]!, pipeline] });
  expect(screen.queryByRole('checkbox', { name: 'Show Pipeline in Basic' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Basic home' })).toBeNull();
  fireEvent.click(button('Save view'));
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
    basicHome: pipeline.id, destinations: expect.arrayContaining([expect.objectContaining({ id: pipeline.id, visible: false, basic: true })]),
  }), false);
});

it('clears the saved Basic home when its shortcut is unchecked', () => {
  const pipeline = { ...rows[1]!, basic: true };
  const { onSave } = setup(undefined, { initial: { ...initial, basicHome: pipeline.id }, destinations: [rows[0]!, pipeline] });
  expect(button('Basic home').textContent).toBe('Pipeline');
  fireEvent.click(checkbox('Show Pipeline in Basic'));
  expect(screen.queryByRole('button', { name: 'Basic home' })).toBeNull();
  fireEvent.click(button('Save view'));
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
    basicHome: undefined, destinations: expect.arrayContaining([expect.objectContaining({ id: pipeline.id, visible: false, basic: false })]),
  }), false);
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
