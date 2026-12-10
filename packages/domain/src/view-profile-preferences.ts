import { z } from 'zod';
import { isViewPage } from './view-profile-catalog.js';

const localId = (max: number) => z.string().min(1).max(max).regex(/^[\w:/.-]+$/)
  .refine(value => !['__proto__','constructor','prototype'].includes(value));
const id = localId(200);
const name = z.string().trim().min(1).max(80);
export const MAX_PROFILE_BOT_PINS = 12;
export const profileBotPinsSchema = z.array(z.object({ contributorId: id, botId: id }).strict())
  .max(MAX_PROFILE_BOT_PINS).refine(rows => new Set(rows.map(row => JSON.stringify([row.contributorId, row.botId]))).size === rows.length);
export type ProfileBotRef = z.infer<typeof profileBotPinsSchema>[number];
const destinationId = localId(512);
export const basicSidebarOrderSchema = z.array(destinationId).max(256)
  .refine(ids => new Set(ids).size === ids.length);
const connectionId = z.string().trim().min(1).max(200);
const providerKey = z.string().max(193).regex(/^[a-z0-9][a-z0-9-]*\/[\w-]+$/);
export const viewProviderSettingsSchema = z.record(providerKey, z.object({
  connectionId: connectionId.optional(), showContext: z.boolean().optional(),
}).strict()).refine(entries => Object.keys(entries).length <= 128);
export type ViewProviderSettings = z.infer<typeof viewProviderSettingsSchema>;

const layoutSchema = z.object({
  name, provider: id, home: destinationId, basicHome: destinationId.optional(), showContext: z.boolean(),
  basicSidebarOrder: basicSidebarOrderSchema.optional(),
  destinations: z.array(z.object({ id: destinationId, visible: z.boolean(), label: name.optional(), basic: z.boolean().optional() })).min(1).max(128),
  pinnedBots: profileBotPinsSchema.optional(),
  connectionId: z.string().min(1).max(200).optional(),
  providerSettings: viewProviderSettingsSchema.optional(),
  source: z.object({ catalog: z.string().min(1).max(4096), templateId: id, version: z.string().min(1).max(200) }).optional(),
});

export const savedViewProfileSchema = layoutSchema.refine(row => new Set(row.destinations.map(item => item.id)).size === row.destinations.length
  && (!row.basicHome || (row.basicHome !== 'app:new' && isViewPage(row.basicHome) && row.destinations.some(item => item.id === row.basicHome && item.visible && item.basic)))
  && isViewPage(row.home) && row.destinations.some(item => item.id === row.home && item.visible));

export type SavedViewProfile = z.infer<typeof savedViewProfileSchema>;
export const DEFAULT_VIEW_ID = 'default';
export const MAX_HIDDEN_VIEWS = 256;
export function isPersonalViewId(key: string): boolean {
  return key.startsWith('local-') && !key.includes('/');
}

export interface ViewProfilePreferences {
  /** Delta semantics on config.set. A null removes only this local profile. */
  entries: Record<string, SavedViewProfile | null>;
  /** Switcher visibility delta. False shows the View again. */
  hidden?: Record<string, boolean>;
  defaultId?: string;
  /** Optional compare-and-swap guard on a single saved layout, omitted from snapshots. */
  ifMatch?: { id: string; revision: string };
  /** Unversioned preferences predate the built-in Default View. */
  version?: 2;
}

export function startupViewId(preferences?: ViewProfilePreferences): string {
  return preferences?.version === 2 ? preferences.defaultId ?? DEFAULT_VIEW_ID : DEFAULT_VIEW_ID;
}

export function parseViewProfilePreferences(input: unknown): ViewProfilePreferences | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const value = input as Record<string,unknown>;
  if (!value.entries || typeof value.entries !== 'object' || Array.isArray(value.entries)) return;
  const entries = Object.entries(value.entries);
  const guard = z.object({ id, revision: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional().safeParse(value.ifMatch);
  if (!guard.success) return;
  const hidden = value.hidden;
  if (hidden !== undefined && (!hidden || typeof hidden !== 'object' || Array.isArray(hidden)
    || Object.keys(hidden).length > MAX_HIDDEN_VIEWS)) return;
  const visibility = Object.entries(hidden ?? {});
  if (visibility.some(([key, flag]) => key === DEFAULT_VIEW_ID || !id.safeParse(key).success || typeof flag !== 'boolean')) return;
  if (entries.length > 64 || value.defaultId !== undefined && !id.safeParse(value.defaultId).success
    || value.version !== undefined && value.version !== 2) return;
  const validated = new Map<string, SavedViewProfile | null>();
  for (const [key, entry] of entries) {
    if (!id.safeParse(key).success) return;
    if (entry === null) validated.set(key,null);
    else {
      if (!Array.isArray(entry?.destinations) || entry.destinations.length > 128 ||
        (entry.providerSettings && Object.keys(entry.providerSettings).length > 128) ||
        (entry.basicSidebarOrder !== undefined && (!Array.isArray(entry.basicSidebarOrder) || entry.basicSidebarOrder.length > 256)) ||
        (entry.pinnedBots !== undefined && (!Array.isArray(entry.pinnedBots) || entry.pinnedBots.length > MAX_PROFILE_BOT_PINS))) return;
      const parsed = savedViewProfileSchema.safeParse(entry);
      if (!parsed.success) return;
      validated.set(key, parsed.data);
    }
  }
  return { entries: Object.fromEntries(validated), ...(typeof value.defaultId === 'string' ? { defaultId: value.defaultId } : {}),
    ...(hidden !== undefined ? { hidden: Object.fromEntries(visibility) } : {}),
    ...(guard.data && { ifMatch: guard.data }),
    ...(value.version === 2 ? { version: 2 } : {}) };
}

export function mergeViewProfilePreferences(current: ViewProfilePreferences | undefined, patch: ViewProfilePreferences): ViewProfilePreferences {
  const entries = new Map(Object.entries(current?.entries ?? {}));
  for (const [id,profile] of Object.entries(patch.entries)) {
    if (profile) entries.set(id,profile);
    else entries.delete(id);
  }
  if (entries.size > 64) throw new Error('You can save up to 64 views.');
  const hidden = new Map(Object.entries(current?.hidden ?? {}).filter(([, flag]) => flag));
  for (const [key, flag] of Object.entries(patch.hidden ?? {})) {
    if (flag && key !== DEFAULT_VIEW_ID && (!isPersonalViewId(key) || entries.has(key))) hidden.set(key, true);
    else hidden.delete(key);
  }
  for (const [key, profile] of Object.entries(patch.entries)) {
    if (!profile) hidden.delete(key);
  }
  if (hidden.size > MAX_HIDDEN_VIEWS) throw new Error('You can hide up to 256 views.');
  const selected = patch.defaultId ?? startupViewId(current);
  return { version: 2, entries: Object.fromEntries(entries),
    ...(hidden.size ? { hidden: Object.fromEntries(hidden) } : {}),
    defaultId: isPersonalViewId(selected) && !entries.has(selected) ? DEFAULT_VIEW_ID : selected };
}


export const defaultViewLayout: SavedViewProfile = {
  name: 'Default', provider: 'engineering', home: 'app:agents', showContext: true,
  destinations: ['app:new', 'app:inbox', 'app:agents', 'app:history', 'app:scheduler', 'app:plugins', 'collection:projects']
    .map(id => ({ id, visible: true })),
};

export const viewLayoutPatchSchema = layoutSchema.omit({ provider: true, source: true }).partial().extend({
  basicHome: destinationId.nullish(),
  connectionId: connectionId.nullish(),
}).strict().refine(patch => Object.keys(patch).length > 0, 'Supply at least one layout change');

const viewRevisionSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const viewCommandInputSchema = z.object({
  action: z.enum(['list', 'get', 'update', 'duplicate', 'show', 'hide', 'startup', 'delete']),
  id: id.optional(),
  patch: viewLayoutPatchSchema.optional(),
  name: name.optional(),
  revision: viewRevisionSchema.optional(),
  confirmDelete: z.literal(true).optional(),
}).strict();
export type ViewCommandInput = z.infer<typeof viewCommandInputSchema>;

/** A live editor reports available layouts. The saved config remains authoritative. */
export const viewCatalogueInputSchema = z.object({
  views: z.array(z.object({ id, layout: savedViewProfileSchema }).strict()).max(128),
}).strict();

export interface ViewSummary {
  id: string;
  name: string;
  source: 'built-in' | 'plugin' | 'personal';
  provider: string;
  hidden: boolean;
  startup: boolean;
}
