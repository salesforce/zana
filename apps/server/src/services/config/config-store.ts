import { viewProfileRevision } from './view-profile-revision.js';
import { parseViewProfilePreferences, mergeViewProfilePreferences } from '@zana-ai/zcc-domain';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { COMPOSER_LAUNCH_SURFACES_REV, type AppConfig, type PluginHarnessOverrideV1 } from '@zana-ai/zcc-domain/product';
import { DEFAULT_TERMINAL_THEME } from '@zana-ai/zcc-domain/terminal-themes';
import { defaultShellSetting, type DefaultShellSettingOptions } from '@zana-ai/zcc-process-utils';
import { threadProviderIdForHarnessFamily } from '@zana-ai/zcc-domain/launch-provider';
import { atomicDurableWrite, DurableWriteConflictError } from '../../durable-store.js';
import { PLUGIN_HARNESS_ROUTING_KEY, pluginHarnessRoutingOf, type PluginHarnessRoutingMap } from './plugin-harness-routing-map.js';

export { DurableWriteConflictError };

/** Migrate once; later CLI-default changes must not change the thread default. */
export function ensureThreadProviderDefault(config: AppConfig): AppConfig {
  return config.defaultThreadProviderId !== undefined ? config : {
    ...config,
    defaultThreadProviderId: threadProviderIdForHarnessFamily(config.defaultHarness ?? 'claude')
  };
}

export interface ConfigSnapshot {
  config: AppConfig;
  hash: string | null;
}

export interface ConfigStoreDependencies {
  normalizeConfig(input: Partial<AppConfig>): Partial<AppConfig>;
  projectConfigCompatibility(config: AppConfig): AppConfig;
  canonicalConfigForWrite(config: AppConfig): AppConfig;
  harnessEnabled(config: AppConfig, id: NonNullable<AppConfig['defaultHarness']>): boolean;
  /** Test seam for the default-shell lookup (platform, env, login shell, executable check). */
  shellProbe?: Omit<DefaultShellSettingOptions, 'windows'>;
}

export interface ConfigStoreOptions {
  homeDir: string;
  configFile: string;
}

/** Never persist or serve a pair that hides both Modern and CLI Agent.
 *  Rev {@link COMPOSER_LAUNCH_SURFACES_REV} also resets leftover CLI-only
 *  (Modern+Team off from the old healer) to all-on once. */
export function ensureComposerLaunchSurfaces<T extends Partial<AppConfig>>(config: T): T {
  let next = config;
  if (next.composerShowCliAgent === false && next.composerShowModern === false) {
    next = {
      ...next,
      composerShowCliAgent: true,
      composerShowModern: true,
      composerShowAutonomousTeam: true,
      teamJobLaunchEnabled: true
    };
  }
  if (
    next.composerLaunchSurfacesRev !== COMPOSER_LAUNCH_SURFACES_REV
    && next.composerShowModern === false
    && next.composerShowAutonomousTeam === false
    && next.teamJobLaunchEnabled === false
  ) {
    next = {
      ...next,
      composerShowCliAgent: true,
      composerShowModern: true,
      composerShowAutonomousTeam: true,
      teamJobLaunchEnabled: true
    };
  }
  if (next.composerLaunchSurfacesRev !== COMPOSER_LAUNCH_SURFACES_REV) {
    next = { ...next, composerLaunchSurfacesRev: COMPOSER_LAUNCH_SURFACES_REV };
  }
  return next;
}

/**
 * Plugin-keyed Global AI-harness overrides, stored beside Core's
 * `harnessRouting` but never part of {@link AppConfig}. The injected
 * normalizers drop unknown keys, so every write here carries this key over
 * from disk; only {@link createConfigStore}'s plugin accessors change it.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function withPluginHarnessRouting<T extends object>(config: T, map: PluginHarnessRoutingMap): T {
  const next = { ...config } as Record<string, unknown>;
  if (Object.keys(map).length) next[PLUGIN_HARNESS_ROUTING_KEY] = map;
  else delete next[PLUGIN_HARNESS_ROUTING_KEY];
  return next as T;
}

function composerLaunchSurfacesDiffer(before: Partial<AppConfig>, after: Partial<AppConfig>): boolean {
  return before.composerShowCliAgent !== after.composerShowCliAgent
    || before.composerShowModern !== after.composerShowModern
    || before.composerShowAutonomousTeam !== after.composerShowAutonomousTeam
    || before.teamJobLaunchEnabled !== after.teamJobLaunchEnabled
    || before.composerLaunchSurfacesRev !== after.composerLaunchSurfacesRev;
}

/**
 * Electron-free owner for the app-config JSON file. Compatibility normalization
 * remains injectable while the legacy store facade continues to expose its
 * established getConfig/setConfig API during the runtime migration.
 */
export function createConfigStore(
  { homeDir: _homeDir, configFile }: ConfigStoreOptions,
  deps: ConfigStoreDependencies
) {
  const readJsonRaw = <T>(fallback: T): { value: T; hash: string | null } => {
    try {
      if (!existsSync(configFile)) return { value: fallback, hash: null };
      const bytes = readFileSync(configFile);
      return { value: JSON.parse(bytes.toString('utf8')) as T, hash: createHash('sha256').update(bytes).digest('hex') };
    } catch {
      return { value: fallback, hash: null };
    }
  };

  const writeRaw = (value: object, expectedHash: string | null): void => {
    const directory = dirname(configFile);
    if (!existsSync(directory)) mkdirSync(directory, { recursive: true });
    atomicDurableWrite(configFile, Buffer.from(JSON.stringify(value, null, 2)), { expectedHash });
  };

  /** Write `config`, carrying the plugin overrides already on `disk`. */
  const writeConfig = (config: AppConfig, disk: { value: unknown; hash: string | null }): void => {
    writeRaw(withPluginHarnessRouting(config, pluginHarnessRoutingOf(disk.value)), disk.hash);
  };

  // Looked up only when config.json saves no shell, then once per store:
  // the lookup stats files and logs when no shell exists.
  let defaultShell: string | undefined;
  const fallbackShell = (): string =>
    (defaultShell ??= defaultShellSetting({ windows: process.env.SHELL || '/bin/zsh', ...deps.shellProbe }));

  const fallback = (): Omit<AppConfig, 'shell'> => ({
    version: 1,
    theme: 'dark',
    terminalTheme: DEFAULT_TERMINAL_THEME,
    claudeBinary: 'claude',
    fontSize: 13,
    lastProjectId: null,
    projectViews: {},
    agentsBoardView: 'board',
    inboxGrouping: 'project',
    autoModeEnabled: true,
    tmuxScope: 'all',
    menubarPopoverEnabled: true,
    customViewsEnabled: true,
    threadCommunicationEnabled: true,
    threadCommunicationGeneration: 0,
    localExtensionHotReloadEnabled: true,
    trustZccToolsEnabled: true,
    injectProductGuidance: true,
    injectRemoteInstructions: true,
    injectBundledSkills: true,
    remoteDefaultPath: '',
    composerShowCliAgent: true,
    composerShowModern: true,
    composerShowAutonomousTeam: true,
    teamJobLaunchEnabled: true,
    nativeAgentDiscoveryEnabled: true,
    executionClaimRecoveryObserveEnabled: true,
    executionClaimRecoveryEnforceEnabled: true,
    executionPlanStartupGraceMs: 300_000,
    executionBlockerReminderMs: 1_800_000,
    squadUnitCheckpointsEnabled: true
  });

  /** Defaults under `stored`; the default shell is resolved only when none is stored. */
  const withFallback = (stored: Partial<AppConfig>): AppConfig => ({
    ...fallback(),
    ...stored,
    customViewsEnabled: true,
    shell: stored.shell ?? fallbackShell(),
    version: 1
  });

  // A cleared (undefined) claudeBinary must resolve to the default, not to nothing.
  const withDefaultBinary = (config: AppConfig): AppConfig =>
    config.claudeBinary ? config : { ...config, claudeBinary: fallback().claudeBinary };

  const hydrate = (raw: Partial<AppConfig>): AppConfig =>
    ensureThreadProviderDefault(ensureComposerLaunchSurfaces(
      withDefaultBinary(deps.projectConfigCompatibility(withFallback(deps.normalizeConfig(raw))))
    ));

  const applyOptionalResets = (next: AppConfig, patch: Partial<AppConfig>, normalizedPatch: Partial<AppConfig>): AppConfig => {
    const optionalHarnessKeys = [
      'defaultHarness', 'harnessRouting', 'claudeAppendSystemPrompt',
      'claudeExtraArgs', 'claudeAddDirs', 'claudeAllowedTools',
      'claudeDeniedTools', 'defaultCodexSandbox', 'defaultCodexApproval',
      'defaultExecutionState', 'piProvider', 'piModel', 'piThinking', 'customModels',
      'closeWrapUpInstructions'
    ] as const;
    for (const key of optionalHarnessKeys) {
      if (Object.prototype.hasOwnProperty.call(patch, key) && patch[key] === undefined) {
        delete next[key];
      }
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'publicAppUrl') && !patch.publicAppUrl) {
      delete next.publicAppUrl;
    }
    if (Object.prototype.hasOwnProperty.call(normalizedPatch, 'publicAppUrl') && !normalizedPatch.publicAppUrl) {
      delete next.publicAppUrl;
    }
    if (next.defaultHarness && !deps.harnessEnabled(next, next.defaultHarness)) {
      delete next.defaultHarness;
    }
    return next;
  };

  return {
    getConfig(): AppConfig {
      const disk = readJsonRaw<Partial<AppConfig>>({});
      const stored = deps.normalizeConfig(disk.value);
      const merged = withDefaultBinary(deps.projectConfigCompatibility(withFallback(stored)));
      const healed = ensureThreadProviderDefault(ensureComposerLaunchSurfaces(merged));
      if (disk.hash !== null && (composerLaunchSurfacesDiffer(merged, healed)
        || merged.defaultThreadProviderId !== healed.defaultThreadProviderId)) {
        try {
          writeConfig(deps.canonicalConfigForWrite(healed), disk);
        } catch {
          /* still serve the healed view if another writer won the file */
        }
      }
      return healed;
    },
    snapshot(): ConfigSnapshot {
      const disk = readJsonRaw<Partial<AppConfig>>({});
      return { config: hydrate(disk.value), hash: disk.hash };
    },
    replaceConfig(next: AppConfig, expectedHash: string | null): AppConfig {
      const normalized = ensureComposerLaunchSurfaces(withDefaultBinary({
        // Pass the shell through so a supplied shell skips the default lookup.
        ...hydrate({ shell: next.shell }),
        ...deps.normalizeConfig(next),
        version: 1 as const
      }));
      // A changed file fails the expected-hash check, so carrying the current
      // disk's plugin overrides never resurrects a stale copy.
      const disk = readJsonRaw<Partial<AppConfig>>({});
      const current = hydrate(disk.value);
      normalized.threadCommunicationGeneration = (current.threadCommunicationGeneration ?? 0)
        + (current.threadCommunicationEnabled !== normalized.threadCommunicationEnabled ? 1 : 0);
      writeConfig(deps.canonicalConfigForWrite(normalized), { value: disk.value, hash: expectedHash });
      return normalized;
    },
    setConfig(patch: Partial<AppConfig>): AppConfig {
      const disk = readJsonRaw<Partial<AppConfig>>({});
      const current = hydrate(disk.value);
      // Project only the patch: canonical entries win inside it, while a
      // flat compatibility update must not be overwritten by the old snapshot.
      const normalizedPatch = deps.projectConfigCompatibility(deps.normalizeConfig(patch) as AppConfig);
      const next = applyOptionalResets(
        ensureComposerLaunchSurfaces({ ...current, ...normalizedPatch, version: 1 as const }),
        patch,
        normalizedPatch
      );
      if (patch.viewProfilePreferences !== undefined) {
        const preferences = parseViewProfilePreferences(patch.viewProfilePreferences);
        if (!preferences) throw new Error('Invalid view settings.');
        if (preferences.ifMatch && viewProfileRevision(current.viewProfilePreferences?.entries[preferences.ifMatch.id]) !== preferences.ifMatch.revision) {
          throw new Error('This View changed. Read it again before saving.');
        }
        next.viewProfilePreferences = mergeViewProfilePreferences(current.viewProfilePreferences, preferences);
      }
      const committed = deps.canonicalConfigForWrite(next);
      committed.threadCommunicationGeneration = (current.threadCommunicationGeneration ?? 0)
        + (current.threadCommunicationEnabled !== next.threadCommunicationEnabled ? 1 : 0);
      writeConfig(committed, disk);
      return hydrate(committed);
    },
    /** This plugin's Global AI-harness override, or `null`. */
    getPluginHarnessRouting(pluginId: string): PluginHarnessOverrideV1 | null {
      return pluginHarnessRoutingOf(readJsonRaw<unknown>({}).value)[pluginId] ?? null;
    },
    /**
     * Set or clear (`null`) one plugin's Global override. Callers validate the
     * value first. Compare-and-swap on the file hash; a concurrent writer in
     * another process is retried against its result, never overwritten.
     */
    setPluginHarnessRouting(pluginId: string, value: PluginHarnessOverrideV1 | null): void {
      for (let attempt = 0; ; attempt += 1) {
        const disk = readJsonRaw<unknown>({});
        if (disk.hash !== null && !isRecord(disk.value)) {
          throw new Error('config file is not a JSON object');
        }
        const map = pluginHarnessRoutingOf(disk.value);
        if (value) map[pluginId] = value;
        else delete map[pluginId];
        // A missing or unreadable file reads as `{}`; any other value was checked above.
        try {
          writeRaw(withPluginHarnessRouting(disk.value as Record<string, unknown>, map), disk.hash);
          return;
        } catch (error) {
          if (!(error instanceof DurableWriteConflictError) || attempt >= 2) throw error;
        }
      }
    }
  };
}
