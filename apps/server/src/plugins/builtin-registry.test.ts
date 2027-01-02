import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { derivePluginId, normalizeSkillsRootPaths, readPluginManifest } from '@zana-ai/zcc-domain';
import { HOST_ZCC_VERSION, HOST_PLUGIN_SDK_VERSION } from './plugin-api.js';
import { satisfiesRange } from '@zana-ai/zcc-domain';
import {
  BUNDLED_PLUGINS,
  BUILTIN_PLUGINS,
  OFFICIAL_PLUGINS,
  PLUGIN_CATALOG_CATEGORIES,
  RECLAIM_UNINSTALLED_AUTOINSTALL_IDS,
  RETIRED_FIRST_PARTY_PLUGIN_IDS,
  isRetiredFirstPartyPluginId
} from './builtin-registry.js';

const pluginsRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../../plugins');

it('accepts the engine requirements of every automatically installed bundled plugin', () => {
  for (const plugin of BUILTIN_PLUGINS.filter(plugin => plugin.autoInstall)) {
    const pkg = JSON.parse(readFileSync(join(pluginsRoot, plugin.name, 'package.json'), 'utf8'));
    if (pkg.engines?.zcc) expect(satisfiesRange(HOST_ZCC_VERSION, pkg.engines.zcc), plugin.pluginId).toBe(true);
    if (pkg.engines?.zccPluginSdk) expect(satisfiesRange(HOST_PLUGIN_SDK_VERSION, pkg.engines.zccPluginSdk), plugin.pluginId).toBe(true);
  }
});

/** Definition completeness only. Official plugins stay installable; feature depth is per plugin. */

const EXPECTED_CATEGORIES: Record<string, (typeof PLUGIN_CATALOG_CATEGORIES)[number]> = {
  'provider-usage': 'Agent interaction',
  'herdr-preview': 'Interface',
  bots: 'Agent interaction',
  'slack-bridge-2ff2': 'Agent interaction',
  'ask-user-question': 'Agent interaction',
  'agent-city': 'Interface',
  automations: 'Workflow management',
  connect: 'Host access',
  'browser-automation': 'Host access',
  'custom-instructions': 'Context & knowledge',
  'design-docs': 'Context & knowledge',
  docs: 'Context & knowledge',
  github: 'Developer tools',
  'harness-claude': 'Agent interaction',
  'harness-codex': 'Agent interaction',
  'harness-cursor': 'Agent interaction',
  'harness-opencode': 'Agent interaction',
  'harness-pi': 'Agent interaction',
  'harness-grok': 'Agent interaction',
  'harness-mastracode': 'Agent interaction',
  'inline-vis': 'Interface',
  'thread-list': 'Agent interaction',
  'keep-awake': 'Host access',
  memory: 'Context & knowledge',
  'monaco-editor': 'Interface',
  'pdf-preview': 'Interface',
  'plugin-guide': 'Developer tools',
  'zana-google-connector': 'Context & knowledge',
  'google-analytics': 'Host access',
  'pr-monitor': 'Developer tools',
  'prompt-library': 'Context & knowledge',
  'provider-acp': 'Agent interaction',
  'provider-afcode': 'Agent interaction',
  'provider-claude-code': 'Agent interaction',
  'provider-codex': 'Agent interaction',
  'provider-pi': 'Agent interaction',
  'zana-harness': 'Agent interaction',
  'provider-retry': 'Agent interaction',
  secrets: 'Host access',
  'side-chat': 'Agent interaction',
  'storage-retention': 'Host access',
  tasks: 'Workflow management',
  workflows: 'Workflow management'
};

const EXPECTED_ICONS: Record<string, string> = {
  'provider-usage': 'Gauge',
  'herdr-preview': 'Terminal',
  bots: 'Bot',
  'slack-bridge-2ff2': './icons/slack.png',
  'ask-user-question': 'CircleHelp',
  'agent-city': 'Building2',
  automations: 'Workflow',
  connect: 'Cable',
  'browser-automation': 'Globe',
  'custom-instructions': 'ScrollText',
  'design-docs': 'DraftingCompass',
  docs: 'Library',
  github: './icons/github.png',
  'harness-claude': './icons/claude-code.svg',
  'harness-codex': './icons/codex.svg',
  'harness-cursor': './icons/cursor.svg',
  'harness-opencode': './icons/opencode.svg',
  'harness-pi': './icons/pi.svg',
  'harness-grok': './icons/grok.svg',
  'harness-mastracode': './icons/mastracode.svg',
  'inline-vis': 'ChartNoAxesColumn',
  'thread-list': 'List',
  'keep-awake': 'Coffee',
  memory: 'Brain',
  'monaco-editor': 'Code',
  'pdf-preview': 'FileText',
  'plugin-guide': 'Puzzle',
  'zana-google-connector': 'CalendarDays',
  'google-analytics': 'ChartNoAxesColumn',
  'pr-monitor': 'GitPullRequest',
  'prompt-library': 'BookMarked',
  'provider-acp': './icons/cursor.svg',
  'provider-afcode': './icons/afcode.svg',
  'provider-claude-code': './icons/claude-code.svg',
  'provider-codex': './icons/codex.svg',
  'provider-pi': './icons/pi.svg',
  'zana-harness': './icons/harness.svg',
  'provider-retry': 'RotateCcw',
  secrets: 'KeyRound',
  'side-chat': 'MessagesSquare',
  'storage-retention': 'DatabaseBackup',
  tasks: 'ListTodo',
  workflows: 'GitBranch'
};

function pluginRoot(name: string): string {
  return join(pluginsRoot, name);
}

function resolvePluginPath(root: string, entry: string): string {
  return join(root, entry.replace(/^\.\//, ''));
}

describe('retired first-party plugins', () => {
  it('names the leftover hub rows and never overlaps the official catalog', () => {
    expect([...RETIRED_FIRST_PARTY_PLUGIN_IDS].sort()).toEqual([
      'browsercode',
      'consensus',
      'posthog-analytics',
      'slack',
      'zana',
      'zana-hub'
    ]);
    const official = new Set(BUNDLED_PLUGINS.map((plugin) => plugin.pluginId));
    for (const id of RETIRED_FIRST_PARTY_PLUGIN_IDS) {
      expect(official.has(id)).toBe(false);
      expect(isRetiredFirstPartyPluginId(id)).toBe(true);
    }
    expect(isRetiredFirstPartyPluginId('docs')).toBe(false);
    expect(isRetiredFirstPartyPluginId('salesforce')).toBe(false);
  });
});

describe('promoted autoInstall reclaim', () => {
  it('names Claude, Codex, and Memory and keeps them autoInstall builtins', async () => {
    expect([...RECLAIM_UNINSTALLED_AUTOINSTALL_IDS].sort()).toEqual([
      'memory',
      'provider-claude-code',
      'provider-codex'
    ]);
    const builtins = new Map(BUILTIN_PLUGINS.map((plugin) => [plugin.pluginId, plugin]));
    for (const id of RECLAIM_UNINSTALLED_AUTOINSTALL_IDS) {
      expect(builtins.get(id)?.autoInstall).toBe(true);
    }
  });
});

describe('bundled plugin registry invariants', () => {
  it('installs Google Analytics independently and keeps retired PostHog out of the catalog', () => {
    expect(BUNDLED_PLUGINS.some(plugin => plugin.pluginId === 'posthog-analytics')).toBe(false);
    expect(isRetiredFirstPartyPluginId('posthog-analytics')).toBe(true);
    for (const pluginId of ['google-analytics']) {
      expect(BUILTIN_PLUGINS.find(plugin => plugin.pluginId === pluginId)).toMatchObject({
        autoInstall: true, defaultEnabled: true
      });
      expect(RECLAIM_UNINSTALLED_AUTOINSTALL_IDS).not.toContain(pluginId);
    }
  });

  it('always enables Bots and keeps Design Docs enabled by default', () => {
    expect(BUILTIN_PLUGINS.some(plugin => plugin.pluginId === 'salesforce')).toBe(false);
    const bots = BUILTIN_PLUGINS.find(plugin => plugin.pluginId === 'bots');
    expect(bots).toMatchObject({
      autoInstall: true, defaultEnabled: true, alwaysEnabled: true
    });
    expect(bots).not.toHaveProperty('experimental');
    expect(BUILTIN_PLUGINS.find(plugin => plugin.pluginId === 'design-docs')).toMatchObject({
      autoInstall: true, defaultEnabled: true
    });
    for (const pluginId of ['bots', 'design-docs']) {
      expect(OFFICIAL_PLUGINS.some(plugin => plugin.pluginId === pluginId)).toBe(false);
    }
  });

  it('keeps the independent harness experimental and disabled until selected', () => {
    expect(BUILTIN_PLUGINS.find(plugin => plugin.pluginId === 'zana-harness')).toMatchObject({
      experimental: true, autoInstall: true, defaultEnabled: false
    });
  });

  it('installs Storage & retention disabled so its cleanup stays opt-in', () => {
    expect(BUILTIN_PLUGINS.find(plugin => plugin.pluginId === 'storage-retention')).toMatchObject({
      autoInstall: true, defaultEnabled: false
    });
  });

  it('keeps official plugins bundled but out of the auto-install builtins', () => {
    const builtinNames = new Set(BUILTIN_PLUGINS.map((plugin) => plugin.name));
    for (const plugin of OFFICIAL_PLUGINS) {
      expect(plugin.autoInstall).toBe(false);
      expect(builtinNames.has(plugin.name)).toBe(false);
    }
    expect(BUILTIN_PLUGINS.every((plugin) => plugin.autoInstall)).toBe(true);
  });

  it('assigns every bundled plugin to one curated store category', () => {
    expect(new Set(BUNDLED_PLUGINS.map((plugin) => plugin.name)).size).toBe(BUNDLED_PLUGINS.length);
    expect(new Set(BUNDLED_PLUGINS.map((plugin) => plugin.pluginId)).size).toBe(BUNDLED_PLUGINS.length);
    expect(Object.fromEntries(BUNDLED_PLUGINS.map((plugin) => [plugin.name, plugin.category]))).toEqual(
      EXPECTED_CATEGORIES
    );
    const validCategories = new Set<string>(PLUGIN_CATALOG_CATEGORIES);
    expect(BUNDLED_PLUGINS.every((plugin) => validCategories.has(plugin.category ?? ''))).toBe(true);
  });

  it('gives every bundled plugin a deliberate settings icon', () => {
    expect(BUNDLED_PLUGINS).toHaveLength(Object.keys(EXPECTED_ICONS).length);
    for (const plugin of BUNDLED_PLUGINS) {
      const pkgPath = join(pluginRoot(plugin.name), 'package.json');
      const manifest = readPluginManifest(JSON.parse(readFileSync(pkgPath, 'utf8')));
      expect(manifest.branding.icon, plugin.name).toBe(EXPECTED_ICONS[plugin.name]);
    }
  });

  it('declares the plugin id each bundled manifest actually derives', () => {
    for (const plugin of BUNDLED_PLUGINS) {
      const root = pluginRoot(plugin.name);
      const pkgPath = join(root, 'package.json');
      expect(existsSync(pkgPath), `missing plugins/${plugin.name}/package.json`).toBe(true);
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name: string; zcc?: { skills?: string[] } };
      const manifest = readPluginManifest(pkg);
      expect(derivePluginId(pkg.name), plugin.name).toBe(plugin.pluginId);
      expect(manifest.id, plugin.name).toBe(plugin.pluginId);

      for (const entry of [manifest.serverEntry, manifest.appEntry, manifest.hostEntry, manifest.ptyEntry]) {
        if (!entry) continue;
        expect(existsSync(resolvePluginPath(root, entry)), `${plugin.name} missing ${entry}`).toBe(true);
      }

      const icon = manifest.branding.icon;
      if (icon?.startsWith('./')) {
        expect(icon, `${plugin.name} path icon must be an image`).toMatch(/\.(svg|png|webp|jpe?g|gif)$/i);
        expect(existsSync(resolvePluginPath(root, icon)), `${plugin.name} missing ${icon}`).toBe(true);
      }

      if (Array.isArray(pkg.zcc?.skills) && pkg.zcc.skills.length > 0) {
        for (const skillsRoot of normalizeSkillsRootPaths(pkg.zcc.skills)) {
          const dir = resolvePluginPath(root, skillsRoot);
          expect(existsSync(dir), `${plugin.name} missing skills root ${skillsRoot}`).toBe(true);
          expect(statSync(dir).isDirectory(), `${plugin.name} skills root ${skillsRoot} is not a directory`).toBe(
            true
          );
        }
      }
    }
  });
});
