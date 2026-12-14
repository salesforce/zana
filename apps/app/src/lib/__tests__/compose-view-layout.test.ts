// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import { parseViewProfilePreferences } from '@zana-ai/zcc-domain';
import { copyViewLayout, includesViewProvider, settingsForViewProvider } from '../compose-view-layout.js';
import type { ProfileBotDirectory } from '../profile-bots.js';
import { layoutDestinations, profileDestinations } from '../profile-destinations.js';
import { DEFAULT_VIEW, localProfilePreferences, profileCatalogue, saveViewProfile, type ViewProfile } from '../view-profiles.js';
import { pluginWorkModes } from '../work-mode.js';

const panels: PluginNavPanelRegistration[] = ['sales', 'support'].map(id => ({
  pluginId: 'records', id, title: id, generation: 1, icon: 'Inbox', component: () => null,
  experimental_workMode: { sidebar: () => null, destinations: [{ id: 'queue', label: 'Queue' }],
    destinationPath: (page, connection) => [page, connection].filter(Boolean).join('~') },
}));
const modes = pluginWorkModes(panels);
const directory: ProfileBotDirectory = { providers: [], bots: [], errors: [], loading: false, refresh() {} };
const rowsFor = (profile: ViewProfile) => profileDestinations(profile, modes.find(mode => mode.key === profile.provider), panels, []);
const starter = (id: string): ViewProfile => ({ id: 'records/' + id, provider: 'records/' + id, name: id,
  home: 'queue', destinations: [{ id: 'queue', visible: true }, { id: 'app:inbox', visible: true }], showContext: true });
function saveCopy(source: ViewProfile, target: ViewProfile) {
  const draft = copyViewLayout(source, target, rowsFor, directory);
  const copy = { ...target, id: 'local-copy', home: draft.home, destinations: layoutDestinations(draft.rows, draft.home),
    pinnedBots: draft.pins, connectionId: draft.connectionId, providerSettings: draft.providerSettings, showContext: draft.context };
  saveViewProfile(copy);
  expect(parseViewProfilePreferences(localProfilePreferences())?.entries[copy.id]).toBeDefined();
  return profileCatalogue().find(view => view.id === copy.id)!;
}

beforeEach(() => localStorage.clear());

describe('copy a layout across providers', () => {
  it('preserves page identity, order, pins and each provider binding when local page ids collide', () => {
    const sales = { ...starter('sales'), connectionId: 'west', showContext: false,
      pinnedBots: [{ contributorId: 'bots', botId: 'sales-bot' }],
      providerSettings: { 'records/support': { connectionId: 'east', showContext: true } },
      home: 'mode:records/support/queue',
      destinations: [
        { id: 'mode:records/support/queue', visible: true },
        { id: 'section:records/sales', visible: true }, { id: 'queue', visible: true },
        { id: 'section:records/support', visible: false },
      ] };
    const copy = saveCopy(sales, starter('support'));
    expect(copy.home).toBe('queue');
    expect(copy.pinnedBots).toEqual(sales.pinnedBots);
    expect(copy.destinations.slice(0, 5).map(row => [row.id, row.visible])).toEqual([
      ['app:new', true], ['queue', true], ['section:records/sales', true], ['mode:records/sales/queue', true], ['section:records/support', false],
    ]);
    expect(settingsForViewProvider(copy, 'records/support')).toEqual({ connectionId: 'east', showContext: true });
    expect(settingsForViewProvider(copy, 'records/sales')).toEqual({ connectionId: 'west', showContext: false });
    expect(rowsFor(copy).find(row => row.id === 'mode:records/sales/queue')?.href).toBe('/plugins/records/sales/queue~west');
    expect(includesViewProvider(copy, 'records/sales')).toBe(true);
    expect(includesViewProvider(copy, 'records/sale')).toBe(false);
    expect(includesViewProvider({ ...copy, destinations: [{ id: 'section:records/sales', visible: true }] }, 'records/sales')).toBe(true);
    expect(includesViewProvider({ ...copy, destinations: [{ id: 'section:records/sales', visible: false }] }, 'records/sales')).toBe(false);
    expect(settingsForViewProvider(copy, 'third/mode')).toEqual({});
  });
  it('copies the Basic sidebar order across providers without losing built-in sections', () => {
    const source = { ...starter('sales'), basicSidebarOrder: ['queue', 'basic-section:conversations', 'mode:records/support/queue'] };
    expect(copyViewLayout(source, starter('support'), rowsFor, directory).basicSidebarOrder)
      .toEqual(['mode:records/sales/queue', 'basic-section:conversations', 'queue']);
  });

  it('adopts implicit context from a source section when the target previously hid it', () => {
    const sales = starter('sales');
    const source = { ...sales, destinations: [...sales.destinations, { id: 'section:records/support', visible: true }] };
    expect(saveCopy(source, { ...starter('support'), showContext: false }).showContext).toBe(true);
  });
  it('persists copies to and from Engineering without manufacturing a plugin connection for the host', () => {
    const nativeCopy = saveCopy(DEFAULT_VIEW, starter('sales'));
    expect(nativeCopy.providerSettings).toEqual({});
    expect(nativeCopy.home).toBe(DEFAULT_VIEW.home);
    const sales = { ...starter('sales'), connectionId: 'source', showContext: false };
    const borrowed = saveCopy(sales, DEFAULT_VIEW);
    expect(borrowed.home).toBe('mode:records/sales/queue');
    expect(borrowed.providerSettings?.['records/sales']?.connectionId).toBe('source');
    expect(borrowed.destinations.find(row => row.id === 'collection:projects')?.visible).toBe(false);
  });
  it('resolves suggested pins once, and preserves explicit pins while the directory is unavailable', () => {
    const source = starter('sales');
    expect(copyViewLayout(source, DEFAULT_VIEW, rowsFor, { ...directory, bots: [
      { id: 'prep', contributorId: 'helpers', name: 'Prep', projectId: 'p', suggestedProfiles: [source.provider] },
    ] }).pins).toEqual([{ contributorId: 'helpers', botId: 'prep' }]);
    for (const status of [{ loading: true }, { errors: ['helpers'] }]) {
      expect(() => copyViewLayout(source, DEFAULT_VIEW, rowsFor, { ...directory, ...status })).toThrow(/bot list/);
      expect(copyViewLayout({ ...source, pinnedBots: [] }, DEFAULT_VIEW, rowsFor, { ...directory, ...status }).pins).toEqual([]);
    }
  });
});
