import { isViewPage, profileBotPinsSchema, viewProviderSettingsSchema, type ProfileBotRef, type ViewProfilePreferences, type ViewProviderSettings } from '@zana-ai/zcc-domain';
import { applicationTabId, readApplicationTabs } from './application-tabs.js';
import { listNavPanels } from '../plugins/plugin-slots.js';
import { pluginWorkModes, type PluginWorkMode } from './work-mode.js';
import { STARTER_VIEW_PROFILES } from './starter-view-profiles.js';
import { PROFILE_PROJECTS_ID } from '../components/sidebarNavOrder.js';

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
  connectionId?: string;
  providerSettings?: ViewProviderSettings;
  source?: Source;
}

const prefix = 'zcc.view-profiles.v1/';
const defaultKey = 'zcc.default-view-profile.v1';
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
const engineeringHome = 'app:agents';
const engineeringIds = ['app:new', 'app:inbox', engineeringHome, 'app:history', 'app:scheduler', 'app:plugins', PROFILE_PROJECTS_ID];

export const ENGINEERING: ViewProfile = {
  id: 'engineering', provider: 'engineering', name: 'Engineering', home: engineeringHome,
  destinations: engineeringIds.map(id => ({ id, visible: true })), showContext: true
};

function normalize(template: ViewProfileTemplate): ViewProfileTemplate {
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
  const pins = template.pinnedBots === undefined ? undefined : profileBotPinsSchema.parse(template.pinnedBots);
  return { ...(basicHome && { basicHome }), ...(pins !== undefined ? { pinnedBots: pins } : {}), name: template.name.trim(), provider: template.provider, home: template.home, destinations, showContext: template.showContext };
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

export function localProfilePreferences(): ViewProfilePreferences {
  return { entries: Object.fromEntries(persistedProfiles().map(({id, ...layout}) => [id, layout])), defaultId: readDefaultProfile() };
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
  const selection = snapshot.defaultId ?? ENGINEERING.id;
  if (readDefaultProfile() !== selection) { localStorage.setItem(defaultKey, selection); changed = true; }
  if (changed) window.dispatchEvent(new Event(changeEvent));
}

export function profileCatalogue(modes: readonly PluginWorkMode[], saved = persistedProfiles()): ViewProfile[] {
  const starters = STARTER_VIEW_PROFILES.map(template => ({ ...normalize(template), id: template.provider }));
  const profiles = new Map([ENGINEERING, ...starters].map(profile => [profile.id, profile]));
  for (const mode of modes) {
    if (profiles.has(mode.key)) continue;
    const declared = mode.panel.experimental_workMode?.destinations;
    const rows = declared?.map(row => ({ id: row.id, visible: row.visible !== false })) ?? [{ id: 'overview', visible: true }];
    profiles.set(mode.key, { id: mode.key, provider: mode.key, name: mode.panel.title, showContext: mode.panel.experimental_workMode?.supportsRecordContext !== false,
      home: rows.find(row => row.visible)?.id ?? 'app:inbox', destinations: [...rows, { id: 'app:inbox', visible: true }] });
  }
  for (const row of saved) profiles.set(row.id, row);
  return [...profiles.values()];
}

export function readDefaultProfile(): string {
  try { return localStorage.getItem(defaultKey) || ENGINEERING.id; } catch { return ENGINEERING.id; }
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
  const patch: ViewProfilePreferences = { entries: { [profile.id]: entry }, ...(makeDefault ? {defaultId: profile.id} : {}) };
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
    if (event.key === null || event.key === defaultKey || event.key.startsWith(prefix)) listener();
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
          if (profile.id === ENGINEERING.id) continue;
          const tabs = readApplicationTabs(sessionStorage, null, profile.id);
          for (const tab of [...tabs.open, ...tabs.closed]) {
            if ('projectId' in tab) byTab.set(JSON.stringify([tab.projectId, applicationTabId(tab)]), profile.id);
          }
        }
      }
      owner = byId.get(byTab.get(key) ?? '');
    }
    return owner ?? byId.get(ENGINEERING.id);
  };
}

export function profileForAttention(tabId: string, projectId: string) {
  return createAttentionProfileLookup()(tabId, projectId);
}

export function installedViewProfileSources(): Source[] {
  return persistedProfiles().flatMap(profile => profile.source ? [profile.source] : []);
}

export function deleteViewProfile(id: string) {
  if (!isId(id) || !id.startsWith('local-')) throw new Error('Only personal views can be deleted.');
  localStorage.removeItem(prefix + id);
  if (readDefaultProfile() === id) localStorage.removeItem(defaultKey);
  window.dispatchEvent(new CustomEvent(PROFILE_WRITE_EVENT, { detail: { entries: { [id]: null } } }));
  try {
    sessionStorage.removeItem('zcc.view-location.v1/' + id);
    sessionStorage.removeItem('zcc.application-tabs.v1:main:profile:' + id);
  } catch { /* private session */ }
  window.dispatchEvent(new Event(changeEvent));
}

const currentKey = 'zcc.current-view-profile.v1';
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
  try { return sessionStorage.getItem(currentKey) || readDefaultProfile(); } catch { return ENGINEERING.id; }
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
