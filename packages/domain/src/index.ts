import { z } from 'zod';

/**
 * Serializable identifiers shared across ZCC process boundaries. A caller may
 * carry an id, but only the server can resolve that id into an authorized path
 * or live resource.
 */
export const ProjectIdSchema = z.string().min(1);
export const SessionIdSchema = z.string().min(1);
export const CommandIdSchema = z.string().uuid();

export type ProjectId = z.infer<typeof ProjectIdSchema>;
export type SessionId = z.infer<typeof SessionIdSchema>;
export type CommandId = z.infer<typeof CommandIdSchema>;

export const ProjectRefSchema = z.object({
  id: ProjectIdSchema,
  name: z.string().min(1)
}).strict();

export type ProjectRef = z.infer<typeof ProjectRefSchema>;

export {
  BUILTIN_NAV_SENTINEL,
  derivePluginId,
  isPluginId
} from './plugin-id.js';
export {
  PLUGIN_METADATA_MAX_BYTES,
  deepFreezePluginMetadata,
  exceedsPluginMetadataLimit,
  parsePersistedPluginMetadata,
  pluginMetadataSchema,
  validatePluginMetadata
} from './bb-thread/plugin-metadata.js';
export {
  compareVersions,
  parseVersion,
  satisfiesRange
} from './semver-range.js';
export {
  DEFAULT_PLUGIN_SKILLS_ROOT,
  PLUGIN_EXTRA_MAX_BYTES,
  PLUGIN_EXTRA_MAX_KEYS,
  isExecutableBasename,
  normalizeSkillsRootPaths,
  pluginBrandingSchema,
  pluginExtraSchema,
  pluginMcpServerSchema,
  pluginMcpServersSchema,
  pluginPackageJsonSchema,
  pluginProjectTabSchema,
  pluginSandboxGrantsSchema,
  pluginZccManifestSchema,
  readPluginManifest,
  type PluginExtra,
  type PluginManifest,
  type PluginMcpServerContribution,
  type PluginPackageJson,
  type PluginSandboxEnvFrom,
  type PluginSandboxHostFile,
  type PluginSandboxHostService,
  type PluginSandboxHostServiceAction,
  type PluginSandboxHostServiceParam,
  type PluginSandboxGrants,
  type PluginZccManifest,
  type PluginCliAgentGrant,
  PLUGIN_CLI_AGENT_GRANTS
} from './plugin-manifest.js';
export {
  PLUGIN_REQUIRES_MAX,
  formatPluginRequireCycle,
  parsePluginRequires,
  sortPluginsByRequires,
  type PluginRequireCycle,
  type PluginRequireNode,
  type PluginRequireOrder
} from './plugin-requires.js';
export {
  DEFAULT_GIT_REF,
  isCommitSha,
  parsePluginSource,
  type ParsedGitSelector,
  type ParsedPluginSource
} from './plugin-source.js';
export {
  marketplaceIndexSchema,
  marketplaceEntrySchema,
  marketplaceCatalogRowSchema,
  type MarketplaceIndex,
  type MarketplaceEntry,
  type MarketplaceCatalogRow
} from './plugin-marketplace.js';
export {
  MARKETPLACE_CATALOG_STALE_MS,
  MARKETPLACE_CATALOG_RETRY_BACKOFF_MS,
  marketplaceCatalogFreshness,
  marketplaceCatalogNeedsAutoRefresh,
  type MarketplaceCatalogFreshness
} from './marketplace-freshness.js';
export * from './plugin-pack.js';
export {
  MARKETPLACE_OVERVIEW_MAX_CHARS,
  normalizePluginOverviewText,
  parsePluginOverviewMarkdown
} from './plugin-overview.js';
export {
  PLUGIN_STORE_CATEGORIES,
  PLUGIN_STORE_CATEGORY_NAMES,
  categoryFromMarketplaceFields,
  resolvePluginStoreCategory,
  type PluginStoreCategoryName
} from './plugin-store-category.js';


export type * from './harness.js';
export type * from './contracts.js';
export * from './project.js';
export * from './inbox.js';
export type * from './library.js';
export type * from './agent.js';
export * from './menubar-agent.js';
export type * from './session.js';
export * from './config.js';
export type * from './settings.js';
export type * from './fs.js';
export type * from './schedule.js';
export type * from './llm.js';
export { titleFromObjective, titleFromPrompt } from './prompt-title.js';
export type * from './voice.js';
export * from './persona.js';
export type * from './goal.js';
export * from './follow-up.js';
export type * from './feed.js';
export type * from './skills.js';
export type * from './mcp.js';
export type * from './updates.js';
export * from './about-credits.js';
export * from './crash-report.js';
export * from './parse-cron.js';
export * from './parse-every.js';
export * from './schedule-spec.js';
export * from './path-encoding.js';
export * from './project-colors.js';
export * from './project-icons.js';
export * from './terminal-themes.js';
export * from './workflow-args.js';
export * from './telemetry-events.js';
export * from './harness-adapter.js';
export * from './launch-provider.js';
export * from './launch-sanitize.js';
export * from './git-checkout.js';
export * from './workspace-diff.js';
export * from './environment.js';
export * from './bundled-product-skills.js';
export * from './preview-guidance.js';
export * from './machine-pairing.js';
export * from './remote-start-path.js';
export { videoContentType, FILE_RANGE_MAX_BYTES } from './video-preview.js';
export * from './notification-levels.js';

export * from './view-profile-catalog.js';
export * from './view-profile-preferences.js';
