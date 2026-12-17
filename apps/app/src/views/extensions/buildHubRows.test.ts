import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AppModule } from '@zana-ai/zcc-extension-sdk/renderer';
import type { ExtensionEntry } from '@zana-ai/zcc-domain/product';
import { buildHubRows, canOpenGlobalPanel } from '@/views/extensions/ExtensionsHub';

/**
 * Regression guard for the "extension vanishes from the Installed list when its
 * consent prompt opens" bug. The hub used to build its rows by mapping ONLY over
 * the loaded/merged module set, so an extension that `reconcileExtensionModules`
 * drops (unconsented / widened / disabled / version-incompatible) lost its row
 * entirely — the user could neither see it nor grant consent / re-enable /
 * uninstall it. `buildHubRows` now unions the loaded modules with ALL discovered
 * disk entries, synthesizing a display-only placeholder for the ones with no
 * loaded module.
 */

function mod(id: string, title: string, extra: Partial<AppModule> = {}): AppModule {
  return { id, title, icon: 'Box', ...extra };
}

function entry(id: string, over: Partial<ExtensionEntry> = {}): ExtensionEntry {
  return {
    id,
    enabled: true,
    loaded: true,
    consented: true,
    needsConsent: null,
    manifest: {
      id,
      title: id,
      icon: 'Box',
      engines: { zccApi: '^1.0.0' },
      entry: { renderer: 'renderer.js' }
    },
    path: `/ext/${id}`,
    ...over
  } as unknown as ExtensionEntry;
}

describe('buildHubRows — union of loaded modules + discovered entries', () => {
  it('keeps a row for an unconsented extension that is NOT in the module set (the bug)', () => {
    // The extension is discovered (in entries) but reconcile dropped it from the
    // loaded modules because it needs consent — it must still get a row.
    const modules = [mod('slack', 'Slack')]; // built-in only
    const entries = [
      entry('acme.widget-a1b2', {
        consented: false,
        needsConsent: 'widened',
        manifest: {
          id: 'acme.widget-a1b2',
          title: 'Widget',
          icon: 'Box',
          engines: { zccApi: '^1.0.0' },
          entry: { renderer: 'renderer.js' },
          permissions: ['storage', 'net']
        }
      } as unknown as Partial<ExtensionEntry>)
    ];

    const rows = buildHubRows(modules, entries);
    const ids = rows.map((r) => r.module.id);
    expect(ids).toContain('acme.widget-a1b2');

    const widget = rows.find((r) => r.module.id === 'acme.widget-a1b2');
    // The placeholder carries the manifest's display metadata…
    expect(widget?.module.title).toBe('Widget');
    // …its disk entry rides along (so About + Permissions cards + status render)…
    expect(widget?.entry?.needsConsent).toBe('widened');
    // …and it carries NO executable contribution, so no unconsented code mounts.
    expect(widget?.module.panel).toBeUndefined();
    expect(widget?.module.settingsPanel).toBeUndefined();
  });

  it('keeps a row for a disabled extension so its Enable action is reachable', () => {
    const rows = buildHubRows(
      [mod('slack', 'Slack')],
      [entry('foo-0001', { enabled: false })]
    );
    expect(rows.map((r) => r.module.id)).toContain('foo-0001');
  });

  it('uses the real (executable) module for a consented, loaded extension', () => {
    const panel = () => null;
    const modules = [mod('slack', 'Slack'), mod('foo-0001', 'Foo', { panel })];
    const rows = buildHubRows(modules, [entry('foo-0001')]);
    const foo = rows.find((r) => r.module.id === 'foo-0001');
    // The loaded module wins — not a placeholder — so its panel is preserved.
    expect(foo?.module.panel).toBe(panel);
    expect(foo?.entry?.id).toBe('foo-0001');
  });

  it('does not duplicate a row when an entry is also a loaded module', () => {
    const modules = [mod('foo-0001', 'Foo', { panel: () => null })];
    const rows = buildHubRows(modules, [entry('foo-0001')]);
    expect(rows.filter((r) => r.module.id === 'foo-0001')).toHaveLength(1);
  });

  it('keeps built-in compiled modules out of Installed unless they are actually installed', () => {
    const rows = buildHubRows(
      [mod('docs', 'Docs')],
      [entry('aaa-0001', { manifest: { id: 'aaa-0001', title: 'Aardvark', icon: 'Box', engines: { zccApi: '^1' }, entry: { renderer: 'r.js' } } } as unknown as Partial<ExtensionEntry>)]
    );
    expect(rows.map((r) => r.module.title)).toEqual(['Aardvark']);
    expect(rows.find((r) => r.module.id === 'docs')).toBeUndefined();
  });
});

describe('canOpenGlobalPanel', () => {
  const panel = () => null;

  it('opens a normal extension panel from the Extensions hub', () => {
    expect(canOpenGlobalPanel(mod('global', 'Global', { panel }))).toBe(true);
  });

  it('keeps Settings-only, project-only, and panel-less modules out of the launcher', () => {
    expect(canOpenGlobalPanel(mod('settings', 'Settings', { panel, placement: 'settings' }))).toBe(false);
    expect(canOpenGlobalPanel(mod('project', 'Project', { panel, projectTab: { global: false } }))).toBe(false);
    expect(canOpenGlobalPanel(mod('commands', 'Commands'))).toBe(false);
  });
});

describe('Installed collection chrome', () => {
  it('renders an installed-card collection with a single add menu', () => {
    const source = ['ExtensionsHub.tsx', 'InstalledPluginCard.tsx', 'InstalledPluginCollection.tsx', 'PluginToolbar.tsx']
      .map((file) => readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')).join('\n');
    expect(source).toContain('ext-installed-row');
    expect(source).toContain('Search installed plugins');
    expect(source).toContain('Add plugin');
    expect(source).toContain('aria-label="Add a plugin"');
    expect(source).toContain('CREATE_PLUGIN_PROMPT');
    const settingsSource = readFileSync(new URL('../settings/PluginSettingsView.tsx', import.meta.url), 'utf8');
    expect(settingsSource).toContain('shouldMountHostSettings');
    expect(source).toContain('moduleHostCallReady');
    expect(source).toContain('ext-installed-switch-spacer');
    expect(source).toContain("id: 'all', label: 'All'");
    expect(source).toContain('ext-hub-about-open');
    expect(source).not.toContain('ext-dev-guide-step-num');
    expect(source).not.toContain('ext-installed-new-chevron');
  });
});

describe('Extensions hub More menu', () => {
  const source = ['ExtensionsHub.tsx', 'InstalledPluginCard.tsx', 'InstalledPluginCollection.tsx', 'PluginToolbar.tsx']
      .map((file) => readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')).join('\n');

  it('dismisses on outside mousedown and Escape', () => {
    expect(source).toContain('if (!moreOpen) return;');
    expect(source).toContain('moreRef.current && !moreRef.current.contains(e.target as Node)');
    expect(source).toContain("if (e.key === 'Escape') setMoreOpen(false);");
    expect(source).toContain('<div className="ext-hub-more-wrap" ref={moreRef}>');
    expect(source).toContain('aria-label="More"');
    expect(source).toContain('<MoreHorizontal size={14} />');
  });

  it('holds catalog maintenance instead of crowding the browse toolbar', () => {
    expect(source).toContain("checkingUpdates ? 'Checking for updates…' : 'Check for updates'");
    expect(source).toContain('product.pluginApps');
    expect(source).toContain('.checkUpdates()');
    expect(source).toContain('pluginAvailableVersion');
    expect(source).toContain('applyHubPluginUpdate');
    expect(
      source.split('className="ext-installed-header"').length - 1
    ).toBe(1);
    expect(source).toContain('toolbarExtra={maintenanceActions}');
    expect(source).not.toContain('ext-hub-top-actions');
  });
});
