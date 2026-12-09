// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import { pluginWorkModes } from '../work-mode.js';
import { copyViewLayout } from '../compose-view-layout.js';
import { resolveBasicHome } from '../basic-view-page.js';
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
const desk = () => ({ id: 'records/cases', provider: 'records/cases', name: 'Case desk', home: 'queue', showContext: true,
  destinations: [{ id: 'urgent', visible: false }, { id: 'queue', visible: true }, { id: 'app:inbox', visible: true }] });
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

it('offers the cockpit only to its View and honors saved Basic home and shortcut choices', () => {
  const cockpit = { ...panel, id: 'cockpit', path: 'cockpit', experimental_workMode: undefined, experimental_basicHomeFor: 'engineering' };
  const id = 'panel:records/cockpit';
  const rowsFor = (profile: typeof ENGINEERING, installed = [cockpit]) => profileDestinations(profile, undefined, installed, []);
  const rows = rowsFor(ENGINEERING);
  expect(resolveBasicHome(rows)?.id).toBe(id);
  expect(profileHome(ENGINEERING, rows)).toBe('/agents');
  expect(resolveBasicHome(rowsFor(desk()))).toBeUndefined();
  expect(resolveBasicHome(rowsFor(ENGINEERING, []))).toBeUndefined();
  const saved = { ...ENGINEERING, destinations: [...ENGINEERING.destinations.filter(row => row.id !== 'app:inbox'),
    { id: 'app:inbox', visible: true, basic: true }] };
  expect(resolveBasicHome(rowsFor(saved), 'app:inbox')?.id).toBe('app:inbox');
  expect(resolveBasicHome(rowsFor({ ...saved, destinations: [...saved.destinations, { id, visible: true, basic: false }] }))).toBeUndefined();
  expect(resolveBasicHome(rowsFor({ ...saved, destinations: [...saved.destinations, { id, visible: false }] }))).toBeUndefined();
});

describe('profile persistence and routing', () => {
  it('falls back from paused FDE and retains personal copies based on its provider', () => {
    const fde = { ...ENGINEERING, id: 'salesforce/fde', provider: 'salesforce/fde', name: 'FDE' };
    saveViewProfile(fde, true);
    rememberWindowProfile(fde.id);
    const personal = installViewProfile({ ...fde, name: 'My delivery view' });
    expect(readDefaultProfile()).toBe('engineering');
    expect(currentWindowProfile()).toBe('engineering');
    expect(profileCatalogue().map(row => row.id)).toEqual(['engineering', 'salesforce/sales', 'salesforce/support', personal]);
  });
  it('registers portable profiles and preserves independent personal copies and update provenance', () => {
    expect(profileCatalogue().map(row => row.name)).toEqual(['Engineering','Sales','Support']);
    expect(readDefaultProfile()).toBe('engineering');
    const source = { catalog: 'a'.repeat(2048), templateId: 'triage', version: '1.0.0' };
    const id = installViewProfile({ ...desk(), name: 'Triage' }, 'my-org', source);
    const second = installViewProfile({ ...desk(), name: 'Triage' }, undefined, { ...source, version: '2.0.0' });
    expect(profileCatalogue().find(row => row.id === second)?.name).toBe('Triage (2)');
    expect(getInstalledViewProfileVersions(source.catalog, 'triage').sort()).toEqual(['1.0.0','2.0.0']);
    expect(installedViewProfileSources()).toHaveLength(2);
    const mine = profileCatalogue().find(row => row.id === id)!;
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
    expect(profileCatalogue().find(row => row.id === id)).toMatchObject({ name: 'Team queue', showContext: false });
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
    expect(profileCatalogue()[0]?.destinations.filter(row => row.visible).map(row => row.id)).toEqual(['app:agents']);
    localStorage.setItem('zcc.view-profiles.v1/bad', 'oops');
    const validCatalogue = profileCatalogue();
    localStorage.setItem('zcc.view-profiles.v1/a', 'x'.repeat(61_000));
    localStorage.setItem('zcc.view-profiles.v1/bad key', '{}');
    expect(profileCatalogue()).toEqual(validCatalogue);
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
      'app:plugins','module:docs','panel:records/notes','panel:records/directory','collection:bots','collection:projects'];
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
        const saved = profileCatalogue().find(view => view.id === target.id)!;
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
    expect(profileCatalogue().find(row => row.id === profile.id)).toMatchObject(profile);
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
  it('saves large discovery catalogues without dropping visible order, hidden starter overrides or missing items', () => {
    const rows = profileDestinations(desk(), modes[0], [panel], []);
    const queue = rows.find(row => row.id === 'queue')!;
    const optional = Array.from({ length:150 }, (_, i) => ({ ...queue, id:'extra-' + i, defaultVisible:false, visible:false }));
    const hidden = { ...queue, id:'hidden', visible:false };
    const orphan = { ...hidden, id:'orphan', defaultVisible:undefined, available:false };
    const layout = layoutDestinations([hidden, orphan, optional[0]!, { ...optional[1]!, visible:true }, queue, ...optional.slice(2)], 'queue');
    expect(layout.map(row => row.id)).toEqual(['hidden','orphan','extra-1','queue']);
    expect(() => layoutDestinations(optional.map(row => ({ ...row, visible:true })), 'queue')).toThrow(/128/);
  });
  it('adds the project tree to pre-existing FDE views while respecting an explicit visibility choice', () => {
    const fde = { ...desk(), id: 'local-fde', provider: 'salesforce/fde', name: 'Delivery' };
    const tree = 'collection:projects';
    const older = { ...fde, destinations: fde.destinations.filter(row => row.id !== tree) };
    const preference = (profile: typeof fde) => profileDestinations(profile, undefined, [], []).find(row => row.id === tree);
    expect(preference(older)).toMatchObject({ visible: true, available: true });
    expect(preference(desk())).toMatchObject({ visible: false, available: true });
    saveViewProfile({ ...older, destinations: [...older.destinations, { id: tree, visible: false }] });
    expect(preference(profileCatalogue().find(row => row.id === fde.id)!)?.visible).toBe(false);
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
    expect(profileDestinations({ ...desk(), home: 'overview', destinations: [{ id: 'overview', visible: true }] }, legacy[0], [], []).find(row=>row.id==='overview')?.href).toBe(legacy[0]!.href);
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
  const profile = desk();
  const results = profileDestinations(profile, invalid[0], [], [
    {id:'reports',title:'Reports',panel:()=>null}, {id:'bad',title:'Bad',panel:()=>null,loadError:'broken'},
    {id:'settings',title:'Settings',placement:'settings',panel:()=>null},
  ] as Parameters<typeof profileDestinations>[3]);
  expect(results.find(row=>row.id==='oops')).toMatchObject({available:false,href:'/extensions/plugins?profileDestination=oops'});
  expect(results.find(row=>row.id==='escape')?.available).toBe(false);
  expect(results.find(row=>row.id==='module:reports')?.label).toBe('Reports');
  expect(results.some(row=>row.id==='module:bad')).toBe(false);
});
