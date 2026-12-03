// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import { pluginWorkModes } from '../work-mode.js';
import { copyViewLayout } from '../compose-view-layout.js';
import { layoutDestinations, profileDestinations, profileHome } from '../profile-destinations.js';
import { saveApplicationTabs, useApplicationTabs } from '../application-tabs.js';
import {
  ENGINEERING, PROFILE_SETUP, createAttentionProfileLookup, currentWindowProfile, deleteViewProfile,
  getInstalledViewProfileVersions, hasSavedProfile, installedViewProfileSources, installViewProfile,
  isLocalProfilePath, openProfileLocation, profileCatalogue, profileForAttention, profileLocation,
  profileRevision, readDefaultProfile, rememberProfileAttention, rememberProfileLocation, rememberWindowProfile,
  localProfilePreferences, replaceLocalProfilePreferences, saveViewProfile, subscribeViewProfiles, uniqueProfileName
} from '../view-profiles.js';

const panel: PluginNavPanelRegistration = { pluginId: 'records', generation: 1, id: 'cases', path: 'desk', title: 'Case desk', icon: 'Inbox',
  component: () => null, placement: 'unlisted', experimental_workMode: { sidebar: () => null,
    destinations: [{ id: 'urgent', label: 'Urgent', visible: false }, { id: 'queue', label: 'My queue' }], destinationPath: (id, org) => [id,org].filter(Boolean).join('~') } };
const modes = pluginWorkModes([panel]);
const desk = () => profileCatalogue(modes).find(row => row.provider === 'records/cases')!;
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

describe('profile persistence and routing', () => {
  it('persists Basic-only home and shortcuts alongside an independent Advanced layout', () => {
    const destinations = [
      { id: ENGINEERING.home, visible: true },
      { id: 'app:inbox', visible: false, basic: true },
      { id: 'app:scheduler', visible: true, basic: false },
    ];
    saveViewProfile({ ...ENGINEERING, destinations, basicHome: 'app:inbox' });
    const stored = localProfilePreferences();
    expect(stored.entries.engineering).toMatchObject({ destinations, basicHome: 'app:inbox' });
    localStorage.clear();
    replaceLocalProfilePreferences(stored);
    expect(profileCatalogue([])[0]).toMatchObject({ destinations, basicHome: 'app:inbox' });
  });

  it('registers portable profiles and preserves independent personal copies and update provenance', () => {
    expect(profileCatalogue([]).map(row => row.name)).toEqual(['Engineering','Sales','Support','Salesforce FDE']);
    expect(readDefaultProfile()).toBe('engineering');
    const source = { catalog: 'a'.repeat(2048), templateId: 'triage', version: '1.0.0' };
    const id = installViewProfile({ ...desk(), name: 'Triage' }, 'my-org', source);
    const second = installViewProfile({ ...desk(), name: 'Triage' }, undefined, { ...source, version: '2.0.0' });
    expect(profileCatalogue(modes).find(row => row.id === second)?.name).toBe('Triage (2)');
    expect(getInstalledViewProfileVersions(source.catalog, 'triage').sort()).toEqual(['1.0.0','2.0.0']);
    expect(installedViewProfileSources()).toHaveLength(2);
    const mine = profileCatalogue(modes).find(row => row.id === id)!;
    expect(mine.home).toBe('queue');
    expect(mine.connectionId).toBe('my-org');
    expect(hasSavedProfile(id)).toBe(true);
    saveViewProfile({ ...mine, name: '  Team queue ', showContext: false }, true);
    expect(profileRevision(id)).toContain('Team queue');
    expect(readDefaultProfile()).toBe(id);
    expect(currentWindowProfile()).toBe(id);
    rememberWindowProfile('records/cases');
    expect(currentWindowProfile()).toBe('records/cases');
    expect(desk().showContext).toBe(true);
    expect(profileCatalogue([]).find(row => row.id === id)).toMatchObject({ name: 'Team queue', showContext: false });
    rememberProfileLocation(id, '/inbox?thread=t');
    expect(profileLocation(id)).toBe('/inbox?thread=t');
    deleteViewProfile(id);
    expect(profileLocation(id)).toBeUndefined();
    expect(readDefaultProfile()).toBe('engineering');
    expect(hasSavedProfile(id)).toBe(false);
    expect(() => deleteViewProfile('engineering')).toThrow(/personal/);
    expect(uniqueProfileName('Triage', [{name:'Triage'},{name:'Triage (2)'}])).toBe('Triage (3)');
  });

  it('rejects malformed profiles, bounds storage, forces the home visible, and skips corrupt rows', () => {
    expect(() => saveViewProfile({ ...ENGINEERING, id: 'bad key' })).toThrow(/identifier/);
    for (const patch of [{ name: ' ' }, { provider: '.. bad' }, { destinations: [] }, { connectionId: '\t' },
      { destinations: [ENGINEERING.destinations[0]!, ENGINEERING.destinations[0]!] }, { destinations: [{ id: 'bad id', visible: true }] }]) {
      expect(() => saveViewProfile({ ...ENGINEERING, ...patch })).toThrow();
    }
    saveViewProfile({ ...ENGINEERING, destinations: ENGINEERING.destinations.map(row => ({ ...row, visible: false })) });
    expect(profileCatalogue([])[0]?.destinations.filter(row => row.visible).map(row => row.id)).toEqual(['app:agents']);
    localStorage.setItem('zcc.view-profiles.v1/bad', 'oops');
    const validCatalogue = profileCatalogue([]);
    localStorage.setItem('zcc.view-profiles.v1/a', 'x'.repeat(61_000));
    localStorage.setItem('zcc.view-profiles.v1/bad key', '{}');
    expect(profileCatalogue([])).toEqual(validCatalogue);
    for (let i = 0; i < 63; i++) saveViewProfile({ ...ENGINEERING, id: 'local-' + i });
    expect(() => installViewProfile(ENGINEERING)).toThrow(/64/);
    expect(() => saveViewProfile({ ...ENGINEERING, name: 'Old profile' })).not.toThrow();
  });

  it('publishes changes across windows, admits local routes, and routes attention by scoped ownership', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeViewProfiles(listener);
    saveViewProfile({ ...ENGINEERING, name: 'Dev' });
    window.dispatchEvent(new StorageEvent('storage', {key:'irrelevant'}));
    window.dispatchEvent(new StorageEvent('storage', {key:'zcc.default-view-profile.v1'}));
    unsubscribe();
    window.dispatchEvent(new StorageEvent('storage', {key:null}));
    expect(listener).toHaveBeenCalledTimes(2);
    for (const bad of ['https://example.com', '//bad', '/x\\y', '/a\nb', null]) expect(isLocalProfilePath(bad)).toBe(false);
    rememberProfileLocation('engineering', '//bad');
    expect(profileLocation('engineering')).toBeUndefined();
    const id = installViewProfile({ ...desk(), name: 'My desk' });
    saveApplicationTabs(sessionStorage, { open: [], closed: [{ kind: 'thread', threadId: 'three', projectId: 'p', projectScoped: false }] }, id);
    rememberProfileAttention('thread:two','p', id);
    const lookup = createAttentionProfileLookup();
    expect(lookup('thread:two','p')?.id).toBe(id);
    expect(lookup('thread:three','p')?.id).toBe(id);
    expect(lookup('thread:three','q')?.name).toBe('Dev');
    expect(profileForAttention('','')?.name).toBe('Dev');
    expect(openProfileLocation(id)).toBe(false);
    const handled = (event: Event) => event.preventDefault();
    window.addEventListener('zcc:open-view-profile', handled);
    expect(openProfileLocation(id, '/inbox')).toBe(true);
    window.removeEventListener('zcc:open-view-profile', handled);
  });

  it('keeps setup drafts local, resumable across profiles, and removable while their owner is in the background', () => {
    useApplicationTabs.setState({ open: [], closed: [], initializedScope: undefined, initializedProfile: undefined });
    const tabs = useApplicationTabs.getState();
    tabs.initialize(sessionStorage, null);
    tabs.openTab({kind:'setup', setupId:'clone'});
    tabs.initialize(sessionStorage, null, 'sales-copy');
    expect(useApplicationTabs.getState().open).toEqual([]);
    tabs.initialize(sessionStorage, null);
    expect(useApplicationTabs.getState().open).toEqual([{kind:'setup',setupId:'clone'}]);
    tabs.initialize(sessionStorage, null, 'sales-copy');
    tabs.closeTab('setup:clone');
    tabs.initialize(sessionStorage, null);
    expect(useApplicationTabs.getState().open).toEqual([]);
  });
});

describe('profile destinations', () => {
  it('preserves the native Engineering rail order when first saved or copied, including partial preferences', () => {
    const bots = { list:async () => [], open:async () => 'thread' };
    const sectionPanel: PluginNavPanelRegistration = { ...panel, placement:'sidebar', id:'directory', path:'directory',
      experimental_workMode:undefined, experimental_profileBots:bots, experimental_sidebarSection:() => null };
    const plainPanel = { ...sectionPanel, id:'notes', path:'notes', experimental_sidebarSection:undefined, experimental_profileBots:undefined };
    const installed = [sectionPanel, plainPanel, panel];
    const legacy = [{id:'docs',title:'Docs',panel:() => null}] as Parameters<typeof profileDestinations>[3];
    const baseOrder = ['app:new','app:inbox','app:history','app:followups','app:suggestions','app:agents','app:scheduler',
      'app:plugins','module:docs','panel:records/notes','panel:records/directory','collection:projects','collection:bots'];
    const expectedFromPartialOrder = [...baseOrder.slice(0,2),'app:followups','app:suggestions','app:agents','app:history',
      ...baseOrder.slice(6).filter(id => id !== 'panel:records/notes')];
    for (const [nativeOrder, nativeHidden, expected] of [
      [null, [], baseOrder],
      [['agents','conversation-history'], ['records/notes'], expectedFromPartialOrder],
    ] as const) {
      const rowsFor = (view: typeof ENGINEERING) => profileDestinations(view, modes.find(mode => mode.key === view.provider), installed, legacy,
        { followUps:true, suggestions:true, nativeOrder, nativeHidden: view === ENGINEERING ? nativeHidden : undefined });
      const initial = rowsFor(ENGINEERING);
      expect(initial.filter(item => item.visible).map(item => item.id)).toEqual(expected);
      for (const target of [ENGINEERING, desk()]) {
        const copied = target === ENGINEERING ? initial : copyViewLayout(ENGINEERING, target, rowsFor,
          {providers:[],bots:[],loading:false,errors:[],refresh() {}}).rows;
        const layout = { ...target, home:ENGINEERING.home, destinations:layoutDestinations(copied,ENGINEERING.home) };
        saveViewProfile(layout);
        const saved = profileCatalogue(modes).find(view => view.id === target.id)!;
        expect(rowsFor(saved).filter(item => item.visible).map(item => item.id)).toEqual(expected);
      }
    }
  });
  const borrowed: PluginNavPanelRegistration = { ...panel, id: 'reports', path: 'reports', title: 'Reports',
    experimental_workMode: { ...panel.experimental_workMode!, supportsRecordContext: false, sidebarLabel: 'Monthly reports' } };
  const foreign = 'mode:records/reports/queue';
  const section = 'section:records/reports';
  const providerSettings = { 'records/reports': { connectionId: 'reports-org', showContext: false } };
  it('resolves same-named pages and opt-in sidebar collections from every view using their own connections', () => {
    const profile = { ...desk(), connectionId: 'desk-org', providerSettings, home: foreign,
      destinations: [{ id: foreign, visible: true }, { id: section, visible: true }, { id: 'queue', visible: true }] };
    const rows = profileDestinations(profile, modes[0], [panel, borrowed], []);
    expect(rows.slice(0, 3).map(row => row.id)).toEqual([foreign, section, 'queue']);
    expect(profileHome(profile, rows)).toBe('/plugins/records/reports/queue~reports-org');
    expect(rows.find(row => row.id === 'queue')?.href).toBe('/plugins/records/desk/queue~desk-org');
    expect(rows.find(row => row.id === section)).toMatchObject({ label:'Monthly reports', group:'Reports', section:'provider',
      visible:true, owner:{ key:'records/reports' } });
    expect(rows.find(row => row.id === 'section:records/cases')).toMatchObject({ visible:true, label:'Case desk sidebar' });
    expect(rows.find(row => row.id === 'mode:records/reports/urgent')).toMatchObject({ visible:false });
    const gone = profileDestinations(profile, modes[0], [panel], []);
    expect(gone.find(row => row.id === foreign)).toMatchObject({ available:false, visible:true, href:'/extensions/plugins/records' });
    expect(gone.find(row => row.id === section)?.available).toBe(false);
    saveViewProfile(profile);
    const prefs = localProfilePreferences();
    localStorage.clear();
    replaceLocalProfilePreferences(prefs);
    expect(profileCatalogue(modes).find(row => row.id === profile.id)).toMatchObject(profile);
  });
  it('makes hub and unlisted pages, bots and provider sections optional in the native catalogue', () => {
    const hub = { ...panel, id:'notes', experimental_workMode: undefined, placement:'extensions' as const };
    const hidden = { ...hub, id:'lookup', path:'lookup', placement:'unlisted' as const };
    const modeOnly = { ...borrowed, id:'tools', experimental_workMode: { ...borrowed.experimental_workMode!, sidebarLabel: undefined } };
    const listedMode = { ...borrowed, id:'analysis', path:'analysis', placement:'sidebar' as const };
    const profile = { ...ENGINEERING, pinnedBots:[{ contributorId:'missing', botId:'old' }] };
    const rows = profileDestinations(profile, undefined, [hub, hidden, borrowed, modeOnly, listedMode], [
      {id:'records',title:'Records Studio',panel:()=>null},
    ] as Parameters<typeof profileDestinations>[3],
      { followUps:false, suggestions:false, nativeHidden:[] });
    expect(rows.find(row => row.id === foreign)).toMatchObject({ visible:false, available:true });
    expect(rows.find(row => row.id === section)).toMatchObject({ visible:false, available:true });
    expect(rows.some(row => row.id === 'section:records/tools')).toBe(false);
    expect(rows.find(row => row.id === 'panel:records/notes')).toMatchObject({ visible:false, group:'Records Studio', href:'/extensions/pages/records/desk' });
    expect(rows.find(row => row.id === 'panel:records/analysis')).toMatchObject({ visible:true, nativeId:'records/analysis', owner:{key:'records/analysis'} });
    expect(rows.find(row => row.id === 'panel:records/lookup')).toMatchObject({ visible:false, href:'/plugins/records/lookup' });
    expect(rows.find(row => row.id === 'collection:bots')).toMatchObject({ visible:true, section:'bots' });
    const saved = { ...profile, destinations:[...profile.destinations, { id:'collection:bots', visible:false }] };
    expect(profileDestinations(saved, undefined, [], []).find(row => row.id === 'collection:bots')?.visible).toBe(false);
    expect(profileDestinations(ENGINEERING, undefined, [], []).some(row => row.id === 'collection:bots')).toBe(false);
  });
  const inlineBotPanel: PluginNavPanelRegistration = {
    pluginId: 'helpers', id: 'directory', path: 'all', title: 'Helpers', icon: 'Bot',
    generation: 1, component: () => null, experimental_sidebarSection: () => null,
    experimental_profileBots: { inlineSidebarPins: true, list: async () => [], open: async () => 'thread' }
  };
  const inlineBotId = 'panel:helpers/directory';
  it('merges legacy bot shortcuts into the tree and preserves an explicitly hidden tree on save', () => {
    const profile = { ...desk(), destinations: [
      { id: inlineBotId, visible: false }, { id: 'queue', visible: true },
      { id: 'collection:bots', visible: true }, { id: 'urgent', visible: true }
    ] };
    const rowsFor = (view: typeof profile) => profileDestinations(view, modes[0], [panel, inlineBotPanel], []);
    const migrated = rowsFor(profile);
    expect(migrated.slice(0, 3).map(row => row.id)).toEqual(['queue', inlineBotId, 'urgent']);
    expect(migrated[1]).toMatchObject({ visible: true, href: '/plugins/helpers/all' });
    expect(migrated.some(row => row.id === 'collection:bots')).toBe(false);
    expect(profileHome(profile, migrated)).toBe('/plugins/records/desk/queue');
    const destinations = layoutDestinations(migrated.map(row => row.id === inlineBotId ? { ...row, visible: false } : row), profile.home);
    expect(rowsFor({ ...profile, destinations }).find(row => row.id === inlineBotId)?.visible).toBe(false);
    const basicOnly = profile.destinations.map(row => row.id === inlineBotId ? { ...row, basic: true } : row);
    expect(rowsFor({ ...profile, destinations: basicOnly }).find(row => row.id === inlineBotId)).toMatchObject({ visible: false, basic: true });
    expect(rowsFor({ ...desk(), home: inlineBotId, destinations: [{ id: inlineBotId, visible: true }, { id: 'collection:bots', visible: true }] })[0]).toMatchObject({ id: inlineBotId, visible: true });
  });
  it('retains directory-only shortcuts without resurfacing a hidden integrated tree', () => {
    const legacyDirectory = { ...inlineBotPanel, pluginId: 'older', experimental_sidebarSection: undefined };
    const profile = { ...desk(), destinations: [{ id: 'queue', visible: true }, { id: 'collection:bots', visible: true }],
      pinnedBots: [{ contributorId: 'older', botId: 'policy' }] };
    const rowsFor = (view: typeof profile) => profileDestinations(view, modes[0], [panel, inlineBotPanel, legacyDirectory], []);
    const migrated = rowsFor(profile);
    expect(migrated.filter(row => row.section === 'bots')).toMatchObject([{ id: 'collection:bot-shortcuts', visible: true }]);
    expect(migrated.find(row => row.id === inlineBotId)?.visible).toBe(true);
    const destinations = layoutDestinations(migrated.map(row => row.id === inlineBotId ? { ...row, visible: false } : row), profile.home);
    expect(rowsFor({ ...profile, destinations }).find(row => row.id === inlineBotId)?.visible).toBe(false);
    const unavailable = profileDestinations({ ...profile, destinations }, modes[0], [panel], []);
    expect(unavailable.find(row => row.id === 'collection:bot-shortcuts')).toMatchObject({ visible: true, section: 'bots' });
    expect(unavailable.find(row => row.id === inlineBotId)).toMatchObject({ visible: false, available: false });
  });
  it('saves large discovery catalogues without dropping Basic shortcuts, Advanced order, hidden defaults or missing items', () => {
    const rows = profileDestinations(desk(), modes[0], [panel], []);
    const queue = rows.find(row => row.id === 'queue')!;
    const optional = Array.from({ length:150 }, (_, i) => ({ ...queue, id:'extra-' + i, defaultVisible:false, visible:false }));
    const hidden = { ...queue, id:'hidden', visible:false };
    const orphan = { ...hidden, id:'orphan', defaultVisible:undefined, available:false };
    const layout = layoutDestinations([hidden, orphan, { ...optional[0]!, basic: true }, { ...optional[1]!, visible:true }, queue, ...optional.slice(2)], 'queue');
    expect(layout.map(row => row.id)).toEqual(['hidden','orphan','extra-0','extra-1','queue']);
    expect(layout.find(row => row.id === 'extra-0')).toMatchObject({ basic: true, visible: false });
    expect(() => layoutDestinations(optional.map(row => ({ ...row, visible:true })), 'queue')).toThrow(/128/);
  });
  it('adds the project tree to pre-existing FDE views while respecting an explicit visibility choice', () => {
    const fde = profileCatalogue([]).find(row => row.name === 'Salesforce FDE')!;
    const tree = 'collection:projects';
    const older = { ...fde, destinations: fde.destinations.filter(row => row.id !== tree) };
    const preference = (profile: typeof fde) => profileDestinations(profile, undefined, [], []).find(row => row.id === tree);
    expect(preference(older)).toMatchObject({ visible: true, available: true });
    expect(preference(desk())).toMatchObject({ visible: false, available: true });
    saveViewProfile({ ...older, destinations: [...older.destinations, { id: tree, visible: false }] });
    expect(preference(profileCatalogue([]).find(row => row.id === fde.id)!)?.visible).toBe(false);
  });
  it('binds registered page routes locally, resolves missing dependencies and honors template visibility', () => {
    const profile = { ...desk(), connectionId:'org', destinations: [...desk().destinations,
      { id: 'panel:missing/info', label: 'Missing plugin', visible: true }] };
    const rows = profileDestinations(profile, modes[0], [panel, { ...panel, experimental_workMode:undefined, placement:'sidebar', id:'news', path:'new', title:'News' }], []);
    expect(profileHome(profile, rows)).toBe('/plugins/records/desk/queue~org');
    expect(rows.find(row => row.id === 'panel:missing/info')).toMatchObject({href:'/extensions/plugins/missing', available:false, label:'Missing plugin'});
    expect(rows.find(row => row.id === 'panel:records/news')).toMatchObject({visible:false, href:'/plugins/records/new'});
    expect(rows.find(row => row.id === 'urgent')?.visible).toBe(false);
    expect(profileHome(profile, [])).toBe(PROFILE_SETUP);
    const legacy = pluginWorkModes([{...panel, experimental_workMode:{ sidebar:() => null }}]);
    expect(profileDestinations(profileCatalogue(legacy).at(-1)!, legacy[0], [], []).find(row=>row.id==='overview')?.href).toBe(legacy[0]!.href);
    const native = profileDestinations(ENGINEERING,undefined,[],[], {followUps:true,suggestions:true,nativeOrder:['scheduler','agents'],nativeHidden:['extensions']});
    expect(native.slice(0,2).map(row=>row.nativeId)).toEqual(['home','inbox']);
    expect(native.find(row=>row.id==='app:plugins')?.visible).toBe(false);
    expect(native.some(row=>row.id==='app:followups')).toBe(true);
    expect(profileDestinations({...ENGINEERING,id:'local-1',destinations:[{id:'app:agents',visible:true}]},undefined,[],[]).find(row=>row.id==='app:plugins')?.visible).toBe(false);
  });
});

it('isolates failing contribution callbacks and retains third-party dependency metadata', () => {
  const invalid = pluginWorkModes([{ ...panel, experimental_workMode: {
    sidebar:()=>null, destinations:[{id:'oops',label:'Oops'}, {id:'escape',label:'Escape'}],
    destinationPath(id) { if (id==='oops') throw new Error(); return '../outside'; }
  } }]);
  const profile = profileCatalogue(invalid).at(-1)!;
  const results = profileDestinations(profile, invalid[0], [], [
    {id:'reports',title:'Reports',panel:()=>null}, {id:'bad',title:'Bad',panel:()=>null,loadError:'broken'},
    {id:'settings',title:'Settings',placement:'settings',panel:()=>null},
  ] as Parameters<typeof profileDestinations>[3]);
  expect(results.find(row=>row.id==='oops')).toMatchObject({available:false,href:'/extensions/plugins?profileDestination=oops'});
  expect(results.find(row=>row.id==='escape')?.available).toBe(false);
  expect(results.find(row=>row.id==='module:reports')?.label).toBe('Reports');
  expect(results.some(row=>row.id==='module:bad')).toBe(false);
});
