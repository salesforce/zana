import { basicSidebarOrderSchema, DEFAULT_VIEW_ID, MAX_HIDDEN_VIEWS, defaultViewLayout, isPersonalViewId, isViewPage, profileBotPinsSchema, startupViewId, viewProviderSettingsSchema, type ProfileBotRef, type ViewProfilePreferences, type ViewProviderSettings } from '@zana-ai/zcc-domain';
import { applicationTabId, readApplicationTabs } from './application-tabs.js';
import { listNavPanels } from '../plugins/plugin-slots.js';
import { pluginWorkModes, type PluginWorkMode } from './work-mode.js';
import { RETIRED_STARTER_VIEW_IDS, STARTER_VIEW_PROFILES } from './starter-view-profiles.js';

export interface ViewProfileTemplate {
  name: string;
  provider: string;
  home: string;
  basicHome?: string;
  destinations: { id: string; visible: boolean; label?: string; basic?: boolean }[];
  showContext: boolean;
  pinnedBots?: ProfileBotRef[];
}

type Source = { catalog: string; templateId: string; version: string };
export interface ViewProfile extends ViewProfileTemplate {
  id: string;
  basicSidebarOrder?: string[];
  connectionId?: string;
  providerSettings?: ViewProviderSettings;
  source?: Source;
}

const prefix = 'zcc.view-profiles.v1/';
const hiddenKey = 'zcc.hidden-view-profiles.v1';
const defaultKey = 'zcc.default-view-profile.v2';
const changeEvent = 'zcc:view-profiles-changed';
export const PROFILE_WRITE_EVENT = 'zcc:view-profile-preference-write';
export const OPEN_PROFILE_EVENT = 'zcc:open-view-profile';
export const PROFILE_SETUP = '/extensions/plugins?profileSetup=1';
export const PROFILE_MARKETPLACE = '/extensions/plugins/browse?collection=views';
export function isViewCollection(params: URLSearchParams): boolean {
  const collection = params.get('collection');
  return collection === 'views' || collection === 'profiles';
}
const maxProfiles = 64;
const maxSavedLayoutSize = 160_000;
const isText = (value: unknown, max = 200): value is string => typeof value === 'string' && !!value.trim() && value.length <= max;
const isId = (value: unknown, max = 200): value is string => isText(value, max) && /^[\w:/.-]+$/.test(value);
export const DEFAULT_VIEW: ViewProfile = { ...defaultViewLayout, id: DEFAULT_VIEW_ID };

function normalize(template: ViewProfileTemplate & Pick<ViewProfile, 'basicSidebarOrder'>) {
  if (!isId(template.provider) || !isText(template.name, 80) || !isId(template.home, 512) || !isViewPage(template.home)
    || !Array.isArray(template.destinations) || template.destinations.length > 128
    || typeof template.showContext !== 'boolean') throw new Error('Invalid view.');
  const seen = new Set<string>();
  const destinations = template.destinations.map(row => {
    if (!row || !isId(row.id, 512) || typeof row.visible !== 'boolean' || seen.has(row.id)) throw new Error('Invalid view destinations.');
    seen.add(row.id);
    if (row.basic !== undefined && typeof row.basic !== 'boolean') throw new Error('Invalid Basic shortcut.');
    return { id: row.id, visible: row.visible || row.id === template.home, ...(isText(row.label, 80) ? { label: row.label } : {}),
      ...(row.basic !== undefined ? { basic: row.basic } : {}) };
  });
  if (!seen.has(template.home)) throw new Error('Choose a home from the view destinations.');
  const basicHome = destinations.find(item => item.id === template.basicHome && item.id !== 'app:new' && isViewPage(item.id) && item.visible && item.basic)?.id;
  const basicSidebarOrder = basicSidebarOrderSchema.optional().parse(template.basicSidebarOrder);
  const pins = template.pinnedBots === undefined ? undefined : profileBotPinsSchema.parse(template.pinnedBots);
  return { ...(basicHome && { basicHome }), ...(basicSidebarOrder && { basicSidebarOrder }), ...(pins !== undefined ? { pinnedBots: pins } : {}), name: template.name.trim(), provider: template.provider, home: template.home, destinations, showContext: template.showContext };
}

function persistedProfiles(): ViewProfile[] {
  const rows: ViewProfile[] = [];
  if (typeof window === 'undefined') return rows;
  try {
    const storage = window.localStorage;
    for (let i = 0; i < storage.length && rows.length < maxProfiles; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      const value = storage.getItem(key);
      if (!isId(id) || !value || value.length > maxSavedLayoutSize) continue;
      try {
        const row = JSON.parse(value) as ViewProfile;
        const source = row.source;
        rows.push({ ...normalize(row), id,
          ...(isText(row.connectionId) ? { connectionId: row.connectionId } : {}),
          ...(row.providerSettings ? { providerSettings: viewProviderSettingsSchema.parse(row.providerSettings) } : {}),
          ...(source && isText(source.catalog, 4096) && isText(source.templateId) && isText(source.version) ? { source } : {}) });
      } catch { /* A broken copy must not hide another profile. */ }
    }
  } catch { /* Read-only browsers can still use the starting profiles. */ }
  return rows;
}

export function hiddenViewIds(): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(hiddenKey) ?? '[]');
    if (Array.isArray(ids) && ids.length <= MAX_HIDDEN_VIEWS) {
      return new Set(ids.filter(id => isId(id) && id !== DEFAULT_VIEW_ID));
    }
  } catch { /* Storage is unavailable. */ }
  return new Set();
}

export function setViewHidden(id: string, hidden: boolean) {
  if (!isId(id) || id === DEFAULT_VIEW_ID) throw new Error('This View cannot be hidden.');
  const ids = hiddenViewIds();
  if (hidden) ids.add(id);
  else ids.delete(id);
  if (ids.size > MAX_HIDDEN_VIEWS) throw new Error('You can hide up to 256 Views.');
  localStorage.setItem(hiddenKey, JSON.stringify([...ids]));
  const patch: ViewProfilePreferences = { entries: {}, hidden: { [id]: hidden } };
  window.dispatchEvent(new CustomEvent(PROFILE_WRITE_EVENT, { detail: patch }));
  window.dispatchEvent(new Event(changeEvent));
}

export function localProfilePreferences(): ViewProfilePreferences {
  const hidden = hiddenViewIds();
  return { version: 2, entries: Object.fromEntries(persistedProfiles().map(({id, ...layout}) => [id, layout])), defaultId: readDefaultProfile(),
    ...(hidden.size ? { hidden: Object.fromEntries([...hidden].map(id => [id, true])) } : {}) };
}

export function replaceLocalProfilePreferences(snapshot: ViewProfilePreferences) {
  let changed = false;
  for (const { id } of persistedProfiles()) {
    if (!snapshot.entries[id]) { localStorage.removeItem(prefix + id); changed = true; }
  }
  for (const [id, entry] of Object.entries(snapshot.entries)) {
    if (!entry) continue;
    const value = JSON.stringify({ ...normalize(entry), connectionId: entry.connectionId, providerSettings: entry.providerSettings, source: entry.source });
    if (localStorage.getItem(prefix + id) !== value) { localStorage.setItem(prefix + id, value); changed = true; }
  }
  const hidden = JSON.stringify(Object.entries(snapshot.hidden ?? {}).filter(([, flag]) => flag).map(([id]) => id));
  if (hidden !== JSON.stringify([...hiddenViewIds()])) { localStorage.setItem(hiddenKey, hidden); changed = true; }
  const selection = startupViewId(snapshot);
  if (readDefaultProfile() !== selection) { localStorage.setItem(defaultKey, selection); changed = true; }
  if (changed) window.dispatchEvent(new Event(changeEvent));
}

export function profileCatalogue(modes: readonly PluginWorkMode[] = pluginWorkModes(listNavPanels()), saved = persistedProfiles(),
  panels = listNavPanels()): ViewProfile[] {
  const providers = new Set(modes.map(mode => mode.key));
  const starters = STARTER_VIEW_PROFILES.filter(template => providers.has(template.provider) && !RETIRED_STARTER_VIEW_IDS.has(template.provider))
    .map(template => ({ ...normalize(template), id: template.provider }));
  const profiles = new Map([DEFAULT_VIEW, ...starters].map(profile => [profile.id, profile]));
  // Older cockpit providers opt into Engineering through the Basic Home registration.
  const engineeringId = DEFAULT_VIEW.provider;
  const engineeringHome = panels.find(panel => panel.experimental_basicHomeFor === engineeringId);
  if (engineeringHome) {
    const home = `panel:${engineeringHome.pluginId}/${engineeringHome.id}`;
    profiles.set(engineeringId, { ...DEFAULT_VIEW, id: engineeringId, name: 'Engineering', home, basicHome: home,
      destinations: [DEFAULT_VIEW.destinations[0]!, { id: home, visible: true, basic: true }, ...DEFAULT_VIEW.destinations.slice(1)] });
  }
  const savedProviders = new Set(saved.map(row => row.provider));
  for (const mode of modes) {
    if (profiles.has(mode.key) || savedProviders.has(mode.key) || RETIRED_STARTER_VIEW_IDS.has(mode.key)) continue;
    const registration = mode.panel.experimental_workMode;
    const destinations = registration?.destinations?.map(row => ({ id: row.id, visible: row.visible !== false }))
      ?? [{ id: 'overview', visible: true }];
    const home = destinations.find(row => row.visible)?.id ?? 'app:inbox';
    if (!destinations.some(row => row.id === 'app:inbox')) destinations.push({ id: 'app:inbox', visible: true });
    profiles.set(mode.key, { id: mode.key, provider: mode.key, name: mode.panel.title, home, destinations,
      showContext: registration?.supportsRecordContext !== false });
  }
  for (const row of saved) {
    if (!isSelectableProfile(row.id, [row])) continue;
    profiles.set(row.id, row.id === DEFAULT_VIEW_ID ? { ...row, name: DEFAULT_VIEW.name, provider: DEFAULT_VIEW.provider } : row);
  }
  return [...profiles.values()];
}

function isSelectableProfile(id: string, saved?: readonly ViewProfile[]): boolean {
  return !RETIRED_STARTER_VIEW_IDS.has(id) || (saved ?? persistedProfiles()).some(row => row.id === id && row.home.includes(':'));
}

export function readDefaultProfile(): string {
  try {
    const id = localStorage.getItem(defaultKey);
    return id && isSelectableProfile(id) ? id : DEFAULT_VIEW_ID;
  } catch { return DEFAULT_VIEW_ID; }
}

export function hasSavedProfile(id: string): boolean {
  try { return Boolean(localStorage.getItem(prefix + id)); } catch { return false; }
}

export function profileRevision(id: string): string | null {
  try { return localStorage.getItem(prefix + id); } catch { return null; }
}

export function uniqueProfileName(name: string, profiles: readonly Pick<ViewProfile, 'name'>[]): string {
  const used = new Set(profiles.map(row => row.name.toLowerCase()));
  let candidate = name.trim();
  for (let number = 2; used.has(candidate.toLowerCase()); number++) candidate = name.slice(0, 74).trim() + ' (' + number + ')';
  return candidate;
}

export function saveViewProfile(profile: ViewProfile, makeDefault = false): void {
  if (!isId(profile.id)) throw new Error('Invalid view identifier.');
  const entry = { ...normalize(profile), connectionId: profile.connectionId || undefined,
    providerSettings: profile.providerSettings && viewProviderSettingsSchema.parse(profile.providerSettings), source: profile.source };
  if (entry.connectionId !== undefined && !isText(entry.connectionId)) throw new Error('Invalid connection.');
  if (!hasSavedProfile(profile.id) && persistedProfiles().length >= maxProfiles) throw new Error('You can save up to 64 views.');
  const serialized = JSON.stringify(entry);
  if (serialized.length > maxSavedLayoutSize) throw new Error('This view is too large to save.');
  localStorage.setItem(prefix + profile.id, serialized);
  if (makeDefault) localStorage.setItem(defaultKey, profile.id);
  const patch: ViewProfilePreferences = { version: 2, entries: { [profile.id]: entry }, ...(makeDefault ? {defaultId: profile.id} : {}) };
  window.dispatchEvent(new CustomEvent(PROFILE_WRITE_EVENT, { detail: patch }));
  window.dispatchEvent(new Event(changeEvent));
}

export function installViewProfile(template: ViewProfileTemplate, connectionId?: string, source?: Source): string {
  const id = 'local-' + crypto.randomUUID();
  const name = uniqueProfileName(template.name, profileCatalogue(pluginWorkModes(listNavPanels())));
  saveViewProfile({ ...normalize(template), name, id, connectionId, source });
  return id;
}

export function getInstalledViewProfileVersions(catalog: string, templateId: string): string[] {
  return persistedProfiles().flatMap(profile => profile.source?.catalog === catalog && profile.source.templateId === templateId ? [profile.source.version] : []);
}

export function subscribeViewProfiles(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === defaultKey || event.key === hiddenKey || event.key.startsWith(prefix)) listener();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(changeEvent, listener);
  return () => { window.removeEventListener('storage', onStorage); window.removeEventListener(changeEvent, listener); };
}

export function openProfileLocation(id: string, href?: string): boolean {
  return typeof window !== 'undefined' && typeof window.dispatchEvent === 'function'
    && !window.dispatchEvent(new CustomEvent(OPEN_PROFILE_EVENT, { cancelable: true, detail: { id, href } }));
}

/** Collect one bounded index per drawer render; building the tab index is lazy. */
export function createAttentionProfileLookup(): (tabId: string, projectId: string) => {id: string; name: string} | undefined {
  if (typeof window === 'undefined') return () => undefined;
  const profiles = profileCatalogue(pluginWorkModes(listNavPanels()));
  const byId = new Map(profiles.map(profile => [profile.id, profile]));
  const explicit = new Map(attentionOwners().map(owner => [JSON.stringify([owner.projectId, owner.tabId]), owner.profileId]));
  let byTab: Map<string, string> | undefined;
  return (tabId, projectId) => {
    const key = JSON.stringify([projectId, tabId]);
    let owner = byId.get(explicit.get(key) ?? '');
    if (!owner && tabId && projectId) {
      if (!byTab) {
        byTab = new Map();
        for (const profile of profiles) {
          if (profile.id === DEFAULT_VIEW_ID) continue;
          const tabs = readApplicationTabs(sessionStorage, null, profile.id);
          for (const tab of [...tabs.open, ...tabs.closed]) {
            if ('projectId' in tab) byTab.set(JSON.stringify([tab.projectId, applicationTabId(tab)]), profile.id);
          }
        }
      }
      owner = byId.get(byTab.get(key) ?? '');
    }
    return owner ?? byId.get(DEFAULT_VIEW_ID);
  };
}

export function profileForAttention(tabId: string, projectId: string) {
  return createAttentionProfileLookup()(tabId, projectId);
}

export function installedViewProfileSources(): Source[] {
  return persistedProfiles().flatMap(profile => profile.source ? [profile.source] : []);
}

export function deleteViewProfile(id: string) {
  if (!isId(id) || !isPersonalViewId(id)) throw new Error('Only personal views can be deleted.');
  localStorage.removeItem(prefix + id);
  const hidden = hiddenViewIds();
  if (hidden.delete(id)) localStorage.setItem(hiddenKey, JSON.stringify([...hidden]));
  if (readDefaultProfile() === id) localStorage.removeItem(defaultKey);
  window.dispatchEvent(new CustomEvent(PROFILE_WRITE_EVENT, { detail: { entries: { [id]: null } } }));
  try {
    sessionStorage.removeItem('zcc.view-location.v1/' + id);
    sessionStorage.removeItem('zcc.application-tabs.v1:main:profile:' + id);
  } catch { /* private session */ }
  window.dispatchEvent(new Event(changeEvent));
}

const currentKey = 'zcc.current-view-profile.v2';
const legacyCurrentKey = 'zcc.current-view-profile.v1';
const attentionKey = 'zcc.view-profile-attention.v1';
type AttentionOwner = { tabId: string; projectId: string; profileId: string };

function attentionOwners(): AttentionOwner[] {
  try {
    const raw = localStorage.getItem(attentionKey);
    if (!raw || raw.length > 200_000) return [];
    const rows = JSON.parse(raw);
    return Array.isArray(rows) ? rows.slice(-200).filter(row => row && isText(row.tabId, 512) && isText(row.projectId, 512) && isId(row.profileId)) : [];
  } catch { return []; }
}

export function rememberProfileAttention(tabId: string, projectId: string, profileId: string): void {
  if (!isText(tabId, 512) || !isText(projectId, 512) || !isId(profileId)) return;
  try {
    const rows = attentionOwners().filter(row => row.tabId !== tabId || row.projectId !== projectId);
    localStorage.setItem(attentionKey, JSON.stringify([...rows.slice(-199), { tabId, projectId, profileId }]));
  } catch { /* Ownership is advisory for notification routing. */ }
}

export function currentWindowProfile(): string {
  try {
    const id = sessionStorage.getItem(currentKey);
    return id && isSelectableProfile(id) ? id : readDefaultProfile();
  } catch { return DEFAULT_VIEW_ID; }
}
export function hasLegacyWindowProfile(): boolean {
  try { return !sessionStorage.getItem(currentKey) && Boolean(sessionStorage.getItem(legacyCurrentKey)); }
  catch { return false; }
}
export function rememberWindowProfile(id: string) {
  try { sessionStorage.setItem(currentKey, id); } catch { /* private session */ }
}

export function profileLocation(id: string): string | undefined {
  try {
    const value = sessionStorage.getItem('zcc.view-location.v1/' + id);
    return isLocalProfilePath(value) ? value : undefined;
  } catch { return undefined; }
}
export function isLocalProfilePath(value: unknown): value is string {
  return isText(value, 4096) && value.startsWith('/') && !value.startsWith('//') && !value.includes('\\') && !/[\r\n]/.test(value);
}
export function rememberProfileLocation(id: string, href: string): void {
  if (!isLocalProfilePath(href)) return;
  try { sessionStorage.setItem('zcc.view-location.v1/' + id, href); } catch { /* private session */ }
}

export function setDefaultView(id: string) {
  if (!isId(id)) throw new Error('Invalid view identifier.');
  localStorage.setItem(defaultKey, id);
  const patch: ViewProfilePreferences = { version: 2, entries: {}, defaultId: id };
  window.dispatchEvent(new CustomEvent(PROFILE_WRITE_EVENT, { detail: patch }));
  window.dispatchEvent(new Event(changeEvent));
}
