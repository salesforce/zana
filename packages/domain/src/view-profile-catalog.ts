import { z } from 'zod';

const pluginId = z.string().max(96).regex(/^[a-z0-9][a-z0-9-]*$/);
const destinationId = z.string().max(512).regex(/^(?:(?!(?:panel|section|mode):)[\w-][\w.:-]*|(?:panel|section):[a-z0-9][a-z0-9-]*\/[\w-]+|mode:[a-z0-9][a-z0-9-]*\/[\w-]+\/[\w-]+)$/);
const version = z.string().regex(/^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/);
const label = z.string().trim().min(1).max(80);

export function viewDestinationPluginId(id: string): string | undefined {
  const [kind, path] = id.split(':', 2);
  if (kind === 'module') return id.slice('module:'.length);
  if (kind === 'panel' || kind === 'mode' || kind === 'section') return path?.split('/')[0];
}

export function isViewPage(id: string): boolean {
  return id !== 'app:history' && !id.startsWith('collection:') && !id.startsWith('section:');
}

/** Portable layout only. Connections, routes, prompts and record IDs belong to the local host. */
export const viewProfileListingSchema = z.object({
  id: pluginId,
  version,
  name: label,
  description: z.string().trim().min(1).max(500),
  provider: z.string().max(193).regex(/^(engineering|[a-z0-9][a-z0-9-]*\/[\w-]+)$/),
  home: destinationId,
  basicHome: destinationId.optional(),
  destinations: z.array(z.object({ id: destinationId, label: label.optional(), visible: z.boolean(), basic: z.boolean().optional() }).strict()).min(1).max(128),
  showContext: z.boolean(),
  requires: z.array(z.object({ pluginId, name: label }).strict()).max(128)
}).strict().superRefine((value, ctx) => {
  if (new Set(value.destinations.map(item => item.id)).size !== value.destinations.length)
    ctx.addIssue({ code: 'custom', path: ['destinations'], message: 'Duplicate destinations' });
  if (!isViewPage(value.home) || !value.destinations.some(item => item.id === value.home && item.visible))
    ctx.addIssue({ code: 'custom', path: ['home'], message: 'Home must be a visible page' });
  if (value.basicHome && (value.basicHome === 'app:new' || !isViewPage(value.basicHome) || !value.destinations.some(item => item.id === value.basicHome && item.visible && item.basic)))
    ctx.addIssue({ code: 'custom', path: ['basicHome'], message: 'Basic home must be a Basic shortcut' });
  const dependencies = new Set(value.requires.map(item => item.pluginId));
  const referencedPlugins = value.destinations.filter(item => item.visible).flatMap(item => {
    const owner = viewDestinationPluginId(item.id);
    return owner ? [owner] : [];
  });
  if (value.provider !== 'engineering') referencedPlugins.push(value.provider.split('/')[0]!);
  if (dependencies.size !== value.requires.length || referencedPlugins.some(id => !dependencies.has(id)))
    ctx.addIssue({ code: 'custom', path: ['requires'], message: 'Declare the provider and each required plugin once' });
});

export const viewProfileCatalogSchema = z.object({
  schemaVersion: z.literal(1),
  profiles: z.array(viewProfileListingSchema).max(32)
    .refine(items => new Set(items.map(item => item.id)).size === items.length, 'Duplicate view IDs')
}).strict();

export type ViewProfileListing = z.infer<typeof viewProfileListingSchema>;
export type ViewProfileCatalog = z.infer<typeof viewProfileCatalogSchema>;

/** Optional portable companion to the v1 layout. Local bot IDs never travel with a template. */
const botSuggestionSchema = z.object({
  contributorId: pluginId,
  templateKey: pluginId,
  label
}).strict();

export const profileBotSuggestionsSchema = z.object({
  schemaVersion: z.literal(1),
  profiles: z.array(z.object({
    id: pluginId, version,
    bots: z.array(botSuggestionSchema).max(12)
      .refine(items => new Set(items.map(item => item.contributorId + ':' + item.templateKey)).size === items.length, 'Duplicate bot suggestions')
  }).strict()).max(32)
    .refine(items => new Set(items.map(item => item.id + ':' + item.version)).size === items.length, 'Duplicate view versions')
}).strict();

export type ProfileBotSuggestion = z.infer<typeof botSuggestionSchema>;
export type ProfileBotSuggestions = z.infer<typeof profileBotSuggestionsSchema>;
