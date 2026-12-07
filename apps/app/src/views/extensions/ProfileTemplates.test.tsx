// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MarketplaceCatalogRow, ViewProfileListing } from '@zana-ai/zcc-domain';
import type { MarketplaceEntry } from '@zana-ai/zcc-domain/product';
import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
const registry = vi.hoisted(() => ({ panels: [] as PluginNavPanelRegistration[] }));
vi.mock('../../plugins/plugin-slots.js', () => ({ listNavPanels: () => registry.panels, subscribePluginSlots: () => () => {} }));
import { ProfileBinding } from '../../components/work-modes/profile-binding.js';
import { ProfileTemplates } from './ProfileTemplates.js';
import { ENGINEERING, OPEN_PROFILE_EVENT, installViewProfile, profileCatalogue } from '../../lib/view-profiles.js';

const base: ViewProfileListing = { id: 'team', version: '2.0.0', name: 'Team Review', description: 'Review pending conversations.',
  provider: 'tools/desk', home: 'queue', destinations: [{ id: 'queue', label: 'Queue', visible: true }, { id: 'extra', visible: false }],
  showContext: true, requires: [{ pluginId: 'tools', name: 'Tools' }] };
const catalog = (source: string, listing = base, extra: Partial<MarketplaceCatalogRow> = {}): MarketplaceCatalogRow => ({
  source, sourceKind: 'https', displayName: 'Team catalog', name: 'team', official: false, addedAt: 0, entryCount: 0, lastRefreshAt: null,
  lastAttemptAt: null, lastError: null, viewProfiles: { schemaVersion: 1, profiles: [listing] }, ...extra
});
const actions = { onOpenPlugin: vi.fn(), onBack: vi.fn(), onManageSources: vi.fn() };
const provider = (listConnections: () => Promise<{ id: string; label: string }[]>) => ({
  pluginId: 'tools', id: 'desk', title: 'Desk', experimental_workMode: { listConnections }
} as unknown as PluginNavPanelRegistration);
const view = (catalogs: MarketplaceCatalogRow[] = [], entries: MarketplaceEntry[] = []) =>
  <ProfileTemplates {...actions} catalogs={catalogs} entries={entries} />;
const preview = (name: string) => { fireEvent.click(screen.getByRole('button', { name: 'Preview ' + name })); return screen.getByRole('dialog', { name }); };
beforeEach(() => { localStorage.clear(); registry.panels = []; vi.clearAllMocks(); });
afterEach(cleanup);

it('filters offline listings, previews the sidebar, and installs an editable Engineering copy', () => {
  render(view());
  const search = screen.getByRole('textbox', { name: 'Search views' });
  fireEvent.change(search, { target: { value: 'missing' } });
  expect(screen.getByRole('status').textContent).toContain('No matching');
  fireEvent.change(search, { target: { value: 'release' } });
  const review = preview('Engineering · Release Desk');
  expect(review.textContent).toContain('Built-in destinations');
  expect(within(review).queryByRole('button', { name: 'Connection' })).toBeNull();
  const open = vi.fn(); window.addEventListener(OPEN_PROFILE_EVENT, open, { once: true });
  fireEvent.click(within(review).getByRole('button', { name: 'Install and open' }));
  const id = open.mock.calls[0]![0].detail.id;
  expect(profileCatalogue().find(row => row.id === id)).toMatchObject({ home: 'app:agents', provider: 'engineering', source: { version: '1.0.0' } });
  expect(screen.getByText(/· Installed$/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Catalog sources' })); expect(actions.onManageSources).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Back to Browse' })); expect(actions.onBack).toHaveBeenCalledOnce();
});

it('installs with a locally chosen connection and preserves the original on an upgrade', async () => {
  const connections = vi.fn(async () => [{ id: 'local-connection-id', label: 'Test connection' }]);
  registry.panels = [provider(connections)];
  const source = 'https://team.example/catalog';
  const initial = { ...base, version: '1.10.0' };
  const root = render(view([catalog(source, initial)]));
  const review = preview('Team Review');
  expect(review.textContent).toContain('Tools · Installed');
  fireEvent.click(within(review).getByRole('button', { name: 'Connection' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Test connection' }));
  fireEvent.click(within(review).getByRole('button', { name: 'Install and open' }));
  expect(connections).toHaveBeenCalledWith('tools');
  root.rerender(view([catalog(source, { ...base, version: '1.11.0' })]));
  expect(screen.getByText(/Update available/)).toBeTruthy();
  const update = preview('Team Review');
  fireEvent.click(within(update).getByRole('button', { name: 'Install update as new copy' }));
  const copies = profileCatalogue().filter(p => p.source?.templateId === base.id);
  expect(copies.map(p => p.name).sort()).toEqual(['Team Review', 'Team Review (2)']);
  expect(copies.find(p => p.source?.version === '1.10.0')?.connectionId).toBe('local-connection-id');
  expect(copies.find(p => p.source?.version === '1.11.0')?.connectionId).toBeUndefined();
  expect(screen.queryByText(/Update available/)).toBeNull();
  expect(within(preview('Team Review')).getByRole('button', { name: 'Install another copy' })).toBeTruthy();
});

it('keeps source identity distinct and dependency installation in its normal plugin flow', () => {
  const listing = { ...base, name: 'Second' };
  const known = { id: 'tools', installed: false } as MarketplaceEntry;
  render(view([catalog('https://one.test/c', base), catalog('https://two.test/c', listing, { viewProfilesError: 'Unable to refresh' })], [known]));
  expect(screen.getByRole('status').textContent).toContain('Unable to refresh');
  let review = preview('Team Review');
  expect(review.textContent).toContain('Setup needed');
  fireEvent.click(within(review).getByRole('button', { name: 'View plugin' }));
  expect(actions.onOpenPlugin).toHaveBeenCalledWith('tools', false);
  fireEvent.click(within(review).getByRole('button', { name: 'Install and open' }));
  review = preview('Second');
  expect(within(review).getByRole('button', { name: 'Install and open' })).toBeTruthy();
  fireEvent.click(within(review).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});
it('checks the actual page and sidebar registrations of mixed layouts in marketplace preview', () => {
  registry.panels = [provider(async () => [])];
  const template = { ...base, provider: 'engineering', home:'mode:tools/desk/overview',
    destinations:[{id:'mode:tools/desk/overview',visible:true},{id:'section:tools/desk',visible:true}] };
  const root = render(view([catalog('https://one.test/c', template)]));
  expect(preview('Team Review').textContent).toContain('Tools · Installed');
  fireEvent.click(screen.getByRole('button', {name:'Cancel'}));
  for (const id of ['mode:tools/desk/missing','section:tools/missing']) {
    root.rerender(view([catalog('https://one.test/c', { ...template, destinations:[...template.destinations,{id,visible:true}] })]));
    expect(preview('Team Review').textContent).toContain('Tools · Update or enable provider');
    fireEvent.click(screen.getByRole('button', {name:'Cancel'}));
  }
});

it('shows refresh and storage errors and allows connections to be configured later', async () => {
  for (let i = 0; i < 64; i++) installViewProfile(base);
  registry.panels = [provider(async () => { throw new Error('connection offline'); })];
  const root = render(view([catalog('https://test.example/c', base, { name: 'official', official: true })]));
  expect(screen.queryByRole('button', { name: /Preview Sales/ })).toBeNull();
  const review = preview('Team Review');
  expect(await within(review).findByRole('status')).toBeTruthy();
  fireEvent.click(within(review).getByRole('button', { name: 'Install and open' }));
  expect(within(review).getByRole('alert').textContent).toContain('64');
  root.rerender(view([]));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('ignores a connection list that arrives after the preview closes', async () => {
  let complete!: (value: { id: string; label: string }[]) => void;
  registry.panels = [provider(() => new Promise(resolve => { complete = resolve; }))];
  render(view([catalog('https://test.example/c')]));
  const review = preview('Team Review');
  await act(async () => {});
  fireEvent.click(within(review).getByRole('button', { name: 'Cancel' }));
  await act(async () => complete([{ id: 'late', label: 'Stale connection' }]));
  expect(screen.queryByText('Stale connection')).toBeNull();
});

it('routes incomplete installed providers to management and missing plugins to catalog sources', () => {
  const rows = [catalog('https://team.example/c')];
  const root = render(view(rows, [{ id: 'tools', installed: true } as MarketplaceEntry]));
  let review = preview('Team Review');
  expect(review.textContent).toContain('Tools · Update or enable provider');
  fireEvent.click(within(review).getByRole('button', { name: 'Manage plugin' }));
  expect(actions.onOpenPlugin).toHaveBeenCalledWith('tools', true);
  fireEvent.click(within(review).getByRole('button', { name: 'Cancel' }));
  root.rerender(view(rows));
  review = preview('Team Review');
  expect(review.textContent).toContain('Not in this catalog');
  fireEvent.click(within(review).getByRole('button', { name: 'Find a catalog' }));
  expect(actions.onManageSources).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog')).toBeNull();
});
it('identifies missing sidebar contributions in an installed provider', () => {
  registry.panels = [provider(async () => [])];
  render(view([catalog('https://team.example/c', { ...base, destinations: [...base.destinations, { id: 'panel:tools/charts', visible: true }] })]));
  const review = preview('Team Review');
  expect(review.textContent).toContain('Tools · Update or enable provider');
  fireEvent.click(within(review).getByRole('button', { name: 'Manage plugin' }));
  expect(actions.onOpenPlugin).toHaveBeenCalledWith('tools', true);
});

const suggested = (templateKey: string) => ({ contributorId: 'helpers', templateKey, label: templateKey });
function catalogWithSuggestions(keys: string[], version = base.version) {
  return catalog('https://example.test/team.json', base, { profileBotSuggestions: {
    schemaVersion: 1, profiles: [{ id: base.id, version, bots: keys.map(suggested) }]
  } });
}
function botPanel(bots: { id: string; name: string; templateKey?: string }[]) {
  const open = vi.fn();
  const panel = { id: 'list', pluginId: 'helpers', title: 'Helpers', generation: 1,
    experimental_profileBots: { list: vi.fn(async () => bots.map(bot => ({ ...bot, projectId: 'project' }))), open }
  } as unknown as PluginNavPanelRegistration;
  registry.panels = [panel];
  return open;
}
it('installs only opted-in identities with the matching contributor and template key', async () => {
  const open = botPanel([
    { id: 'a', templateKey: 'triage', name: 'Renamed for my device' },
    { id: 'b', templateKey: 'follow-up', name: 'triage' }
  ]);
  render(view([catalogWithSuggestions(['triage', 'follow-up', 'missing'])]));
  const review = within(preview(base.name));
  expect((await review.findByRole('checkbox', { name: 'Pin triage' }) as HTMLInputElement).checked).toBe(false);
  expect(review.getByText('No installed match')).toBeTruthy();
  fireEvent.click(review.getByRole('checkbox', { name: 'Pin triage' }));
  fireEvent.click(review.getByRole('button', { name: 'Install and open' }));
  expect(profileCatalogue().find(p => p.source?.templateId === base.id)?.pinnedBots).toEqual([{ contributorId: 'helpers', botId: 'a' }]);
  expect(open).not.toHaveBeenCalled();
});

it('requires explicit local resolution for duplicates and for bots without template provenance', async () => {
  botPanel([{ id: 'a', templateKey: 'triage', name: 'My triage' }, { id: 'b', templateKey: 'triage', name: 'My triage' },
    { id: 'manual', name: 'Legacy local bot' }]);
  render(view([catalogWithSuggestions(['triage', 'follow-up', 'reminders'])]));
  const review = within(preview(base.name));
  const duplicate = await review.findByRole('button', { name: 'Choose local bot for triage' });
  expect(duplicate.textContent).toBe('Skip');
  fireEvent.click(duplicate);
  expect(screen.getByRole('option', { name: 'Skip', selected: true })).toBeTruthy();
  fireEvent.click(screen.getByRole('option', { name: 'My triage · b' }));
  for (const key of ['follow-up', 'reminders']) {
    fireEvent.click(review.getByRole('button', { name: 'Choose local bot for ' + key }));
    fireEvent.click(screen.getByRole('option', { name: 'Legacy local bot' }));
  }
  fireEvent.click(review.getByRole('button', { name: 'Install and open' }));
  expect(profileCatalogue().find(p => p.source?.templateId === base.id)?.pinnedBots).toEqual([
    { contributorId: 'helpers', botId: 'b' }, { contributorId: 'helpers', botId: 'manual' }
  ]);
});

it('ignores suggestions targeting another version and permits zero pins', () => {
  render(view([catalogWithSuggestions(['triage'], '1.0.0')]));
  const review = within(preview(base.name));
  expect(review.queryByRole('group', { name: 'Suggested bots' })).toBeNull();
  fireEvent.click(review.getByRole('button', { name: 'Install and open' }));
  expect(profileCatalogue().find(p => p.source?.templateId === base.id)?.pinnedBots).toEqual([]);
});

it('exports the selected shell profile when the window storage still holds a previous selection', () => {
  const activeId = installViewProfile({ ...ENGINEERING, name: 'My active profile' });
  render(<ProfileBinding.Provider value={{ provider: 'engineering', binding: { id: activeId, showContext: true, setConnection: () => {} } }}>
    {view()}
  </ProfileBinding.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Export a view' }));
  expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'View' }).textContent).toBe('My active profile');
});

it('opens export with the window profile outside the view shell', () => {
  render(view());
  fireEvent.click(screen.getByRole('button', {name: 'Export a view'}));
  expect(within(screen.getByRole('dialog')).getByRole('button', {name: 'View'}).textContent).toBe('Engineering');
});
