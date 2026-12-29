import { describe, expect, it, vi } from 'vitest';
import { definePluginApp, isPluginAppDefinition, useWindowTitle } from './app.js';
import {
  collectPluginApp,
  PLUGIN_COMPOSER_SCOPE_KINDS,
  threadPanelActionMatchesScope
} from './app-contract.js';
import { collectPluginAppRegistrations } from './internal/plugin-app-collector.js';
import { shimLegacyExtensionManifest } from './legacy-shim.js';

describe('definePluginApp', () => {
  it('validates machine placement for settings sections in both collectors', () => {
    const section = { component: () => null };
    const badSetup = definePluginApp(app => app.slots.settingsSection({
      ...section, id: 'bad-setup', experimental_machineSetup: 'true' as unknown as boolean
    }));
    expect(() => collectPluginApp('example', 1, badSetup)).toThrow(/experimental_machineSetup/);
    expect(() => collectPluginAppRegistrations(badSetup)).toThrow(/experimental_machineSetup/);
    const definition = definePluginApp(app => {
      app.slots.settingsSection({ ...section, id: 'default' });
      app.slots.settingsSection({ ...section, id: 'hidden', experimental_showInMachines: false, experimental_machineSetup: true });
      app.slots.settingsSection({ ...section, id: 'visible', experimental_showInMachines: true, experimental_machineRows: section.component });
    });
    for (const set of [collectPluginAppRegistrations(definition), collectPluginApp('example', 1, definition)]) {
      expect(set.settingsSections[0]).not.toHaveProperty('experimental_showInMachines');
      expect(set.settingsSections[0]).not.toHaveProperty('experimental_machineSetup');
      expect(set.settingsSections[1].experimental_machineSetup).toBe(true);
      expect(set.settingsSections[1].experimental_showInMachines).toBe(false);
      expect(set.settingsSections[2].experimental_showInMachines).toBe(true);
      expect(set.settingsSections[2].experimental_machineRows).toBe(section.component);
    }
    const invalid = definePluginApp(app => app.slots.settingsSection({
      ...section, id: 'invalid', experimental_showInMachines: 'false' as unknown as boolean
    }));
    expect(() => collectPluginApp('example', 1, invalid)).toThrow(/experimental_showInMachines/);
    expect(() => collectPluginAppRegistrations(invalid)).toThrow(/experimental_showInMachines/);
  });

  it('rejects invalid workspace renderers in both collectors', () => {
    const invalid = definePluginApp(app => app.slots.settingsSection({
      id: 'cloud', component: () => null, experimental_machineRows: true as unknown as () => null
    }));
    expect(() => collectPluginApp('example', 1, invalid)).toThrow(/experimental_machineRows/);
    expect(() => collectPluginAppRegistrations(invalid)).toThrow(/experimental_machineRows/);
  });

  it('carries a validated Basic home View ID through panel registration', () => {
    const definition = (view: string) => definePluginApp(app => app.slots.navPanel({
      id: 'cockpit', title: 'Cockpit', icon: 'LayoutDashboard', placement: 'unlisted',
      experimental_basicHomeFor: view, component: () => null
    }));
    expect(collectPluginApp('example', 1, definition('engineering')).navPanels[0]?.experimental_basicHomeFor).toBe('engineering');
    expect(() => collectPluginApp('example', 1, definition('/outside'))).toThrow('must be a View ID');
  });
  it('collects and validates a Notifications section in both app hosts', () => {
    const Section = () => null;
    const definition = (component: typeof Section) => definePluginApp(app => app.slots.navPanel({
      id: 'activity', path: 'activity', title: 'Activity', icon: 'Bell', component: Section,
      experimental_activityPanel: component
    }));
    expect(collectPluginApp('example', 1, definition(Section)).navPanels[0]?.experimental_activityPanel).toBe(Section);
    expect(collectPluginAppRegistrations(definition(Section)).navPanels[0]?.experimental_activityPanel).toBe(Section);
    const invalid = definition('section' as unknown as typeof Section);
    expect(() => collectPluginApp('example', 1, invalid)).toThrow(/experimental_activityPanel/);
    expect(() => collectPluginAppRegistrations(invalid)).toThrow(/experimental_activityPanel/);
  });

  it('opts into fenced code only for directives that explicitly request it in both collectors', () => {
    const definition = definePluginApp(app => {
      app.slots.messageDirective({ id: 'chart', codeFence: true, component: () => null });
      app.slots.messageDirective({ id: 'ticket', component: () => null });
    });
    for (const set of [collectPluginAppRegistrations(definition), collectPluginApp('example', 1, definition)]) {
      expect(set.messageDirectives[0]).toMatchObject({ id: 'chart', codeFence: true });
      expect(set.messageDirectives[1]).not.toHaveProperty('codeFence');
    }
  });

  it('preserves the own-reply scope and leaves existing message actions unscoped', () => {
    const run = vi.fn();
    const definition = definePluginApp(app => {
      app.slots.messageAction({ id: 'save', title: 'Save reply', scope: 'owned-replies', run });
      app.slots.messageAction({ id: 'copy', title: 'Copy message', run });
    });
    expect(collectPluginAppRegistrations(definition).messageActions).toEqual([
      { id: 'save', title: 'Save reply', scope: 'owned-replies', run },
      { id: 'copy', title: 'Copy message', run }
    ]);
  });

  it('preserves per-tab footer ownership without changing the default', () => {
    const slots = collectPluginApp('example', 1, definePluginApp(app => {
      app.slots.projectTab({ id: 'workbench', label: 'Workbench', statusbar: 'hidden', component: () => null });
      app.slots.projectTab({ id: 'other', label: 'Other', component: () => null });
    }));
    expect(slots.projectTabs[0]?.statusbar).toBe('hidden');
    expect(slots.projectTabs[1]?.statusbar).toBeUndefined();
  });
  it('does not recurse when the host runtime points definePluginApp at this function', () => {
    const g = globalThis as { __ZCC_PLUGIN_RUNTIME__?: { definePluginApp: typeof definePluginApp } };
    const previous = g.__ZCC_PLUGIN_RUNTIME__;
    g.__ZCC_PLUGIN_RUNTIME__ = { definePluginApp };
    try {
      const def = definePluginApp((app) => {
        app.slots.navPanel({
          id: 'main',
          title: 'PR Monitor',
          icon: 'GitPullRequest',
          component: () => null
        });
      });
      expect(isPluginAppDefinition(def)).toBe(true);
    } finally {
      g.__ZCC_PLUGIN_RUNTIME__ = previous;
    }
  });

  it('collects v1 slots and stamps generation', () => {
    const def = definePluginApp((app) => {
      app.slots.navPanel({
        id: 'home',
        title: 'Tasks',
        icon: 'ListTodo',
        component: () => null
      });
      app.slots.homepageSection({
        id: 'summary',
        title: 'Open tasks',
        component: () => null
      });
      app.slots.pendingInteraction({
        id: 'confirm',
        component: () => null
      });
    });
    expect(isPluginAppDefinition(def)).toBe(true);
    const set = collectPluginApp('tasks', 3, def);
    expect(set.generation).toBe(3);
    expect(set.navPanels).toHaveLength(1);
    expect(set.navPanels[0]?.pluginId).toBe('tasks');
    expect(set.homepageSections[0]?.id).toBe('summary');
    expect(set.pendingInteractions[0]?.id).toBe('confirm');
  });

  it('throws when callPluginRpc has no host bridge', async () => {
    const { callPluginRpc } = await import('./app.js');
    await expect(callPluginRpc('notes', 'ping')).rejects.toThrow(/plugin host is not available/);
  });

  it('keeps the bare message and code of a host RPC rejection', async () => {
    const { callPluginRpc } = await import('./app.js');
    const g = globalThis as { __ZCC_PLUGIN_HOST__?: unknown };
    const previous = g.__ZCC_PLUGIN_HOST__;
    try {
      const failure = Object.assign(new Error('a design doc must keep at least one file'), { code: 'invalid' });
      g.__ZCC_PLUGIN_HOST__ = { callRpc: async () => { throw failure; } };
      const caught = await callPluginRpc('docs', 'rm').catch((e: unknown) => e);
      expect(caught).toBe(failure);
      expect(caught).toMatchObject({ message: 'a design doc must keep at least one file', code: 'invalid' });
    } finally {
      g.__ZCC_PLUGIN_HOST__ = previous;
    }
  });

  it('asks the host for a Zana-drawn approval and fails closed without one', async () => {
    const { experimental_requestApproval } = await import('./app.js');
    const request = { binding: { action: 'agent.publish', target: 'org', targetLabel: 'dev', subject: 'Help' }, title: 'Publish' };
    const g = globalThis as { __ZCC_PLUGIN_HOST__?: unknown };
    const previous = g.__ZCC_PLUGIN_HOST__;
    try {
      delete g.__ZCC_PLUGIN_HOST__;
      await expect(experimental_requestApproval('notes', request)).resolves.toEqual({ approved: false, reason: 'unavailable' });
      g.__ZCC_PLUGIN_HOST__ = { callRpc: async () => null };
      await expect(experimental_requestApproval('notes', request)).resolves.toEqual({ approved: false, reason: 'unavailable' });
      const requestApproval = vi.fn(async () => ({ approved: true as const, token: 't', expiresAt: 1 }));
      g.__ZCC_PLUGIN_HOST__ = { callRpc: async () => null, requestApproval };
      await expect(experimental_requestApproval('notes', request)).resolves.toEqual({ approved: true, token: 't', expiresAt: 1 });
      expect(requestApproval).toHaveBeenCalledWith('notes', request);
    } finally {
      g.__ZCC_PLUGIN_HOST__ = previous;
    }
  });

  it('collects provider icons, composer, and content scripts without throwing', () => {
    const def = definePluginApp((app) => {
      app.slots.experimental_providerIcon({
        providerId: 'claude-code',
        icon: () => null
      });
      app.slots.threadPanelAction({
        id: 'board',
        title: 'Tasks',
        component: () => null
      });
      app.slots.messageDirective({
        id: 'task',
        hideInAssistant: true,
        component: () => null
      });
      app.composer.customize({
        id: 'retry',
        actions: [{ id: 'retry-action', component: () => null }]
      });
      app.contentScripts.register({
        id: 'boot',
        mount() {}
      });
    });
    const set = collectPluginApp('provider-claude-code', 1, def);
    expect(set.providerIcons).toHaveLength(1);
    expect(set.providerIcons[0]?.providerId).toBe('claude-code');
    expect(set.threadPanelActions[0]?.id).toBe('board');
    expect(set.threadPanelActions[0]?.scopes).toBeUndefined();
    expect(
      collectPluginApp(
        'tasks',
        1,
        definePluginApp((app) => {
          app.slots.threadPanelAction({
            id: 'live',
            title: 'Live',
            component: () => null,
            scopes: ['thread', 'agent-session']
          });
        })
      ).threadPanelActions[0]?.scopes
    ).toEqual(['thread', 'agent-session']);
    expect(() =>
      collectPluginApp(
        'tasks',
        1,
        definePluginApp((app) => {
          app.slots.threadPanelAction({
            id: 'bad',
            title: 'Bad',
            component: () => null,
            scopes: ['sidebar'] as never
          });
        })
      )
    ).toThrow(/"scopes" must be a non-empty array/);
    expect(set.messageDirectives[0]).toMatchObject({ id: 'task', hideInAssistant: true });
    expect(set.composerCustomizations[0]?.id).toBe('retry');
    expect(set.contentScripts[0]?.id).toBe('boot');
  });

  it.each([true, false, undefined])('collects the project tab shortcut opt-in (%s)', projectTabShortcut => {
    const def = definePluginApp(app => app.slots.threadPanelAction({
      id: 'notes', title: 'Notes', component: () => null, projectTabShortcut
    }));
    for (const set of [collectPluginAppRegistrations(def), collectPluginApp('notes', 1, def)]) {
      expect(set.threadPanelActions[0]?.projectTabShortcut).toBe(projectTabShortcut || undefined);
    }
  });

  it.each(['experimental_ownedThreadTitle', 'experimental_ownedThreadIcon'] as const)(
    'collects and validates the owning plugin’s %s in both collectors', field => {
      const view = () => null;
      const definition = (component: typeof view) => definePluginApp(app => {
        app.slots.threadPanelAction({ id: 'profile', title: 'Profile', component: () => null, [field]: component });
      });
      for (const collect of [collectPluginAppRegistrations, (def: ReturnType<typeof definition>) => collectPluginApp('notes', 1, def)]) {
        expect(collect(definition(view)).threadPanelActions[0]?.[field]).toBe(view);
        expect(() => collect(definition('invalid' as never))).toThrow(field);
      }
    }
  );

  it('collects composer meta/advanced and accepts the cli-agent scope', () => {
    const def = definePluginApp((app) => {
      app.composer.customize({
        id: 'yolo',
        scopes: ['cli-agent'],
        meta: [{ id: 'yolo-chip', component: () => null }],
        advanced: [{ id: 'extra', component: () => null }]
      });
    });
    const set = collectPluginApp('harness-claude', 1, def);
    expect(set.composerCustomizations[0]?.scopes).toEqual(['cli-agent']);
    expect(set.composerCustomizations[0]?.meta?.[0]?.id).toBe('yolo-chip');
    expect(set.composerCustomizations[0]?.advanced?.[0]?.id).toBe('extra');
    expect(PLUGIN_COMPOSER_SCOPE_KINDS).toContain('cli-agent');
  });

  it('rejects an unknown composer scope', () => {
    expect(() =>
      collectPluginApp(
        'bad',
        1,
        definePluginApp((app) => {
          app.composer.customize({
            id: 'bad-scope',
            scopes: ['sidebar'] as never
          });
        })
      )
    ).toThrow(/invalid scope kind/);
  });

  it('defaults threadPanelAction scopes to thread-only', () => {
    expect(threadPanelActionMatchesScope({}, 'thread')).toBe(true);
    expect(threadPanelActionMatchesScope({}, 'agent-session')).toBe(false);
    expect(threadPanelActionMatchesScope({ scopes: ['agent-session'] }, 'thread')).toBe(false);
    expect(threadPanelActionMatchesScope({ scopes: ['thread', 'agent-session'] }, 'agent-session')).toBe(true);
  });

  it('matches plugin-page actions only beside their own plugin\'s pages', () => {
    const page = { pluginId: 'salesforce', page: 'salesforce' };
    const any = { pluginId: 'salesforce', scopes: ['plugin-page'] as const };
    expect(threadPanelActionMatchesScope(any, 'plugin-page', page)).toBe(true);
    // Without the page nothing matches; another plugin's page never lists it.
    expect(threadPanelActionMatchesScope(any, 'plugin-page')).toBe(false);
    expect(threadPanelActionMatchesScope(any, 'plugin-page', { pluginId: 'gus', page: 'salesforce' })).toBe(false);
    expect(threadPanelActionMatchesScope(any, 'thread', page)).toBe(false);
    const narrowed = { ...any, pages: ['studio'] };
    expect(threadPanelActionMatchesScope(narrowed, 'plugin-page', page)).toBe(false);
    expect(threadPanelActionMatchesScope(narrowed, 'plugin-page', { pluginId: 'salesforce', page: 'studio' })).toBe(true);
  });

  it('collects plugin-page scopes with deduplicated pages and rejects bad pages', () => {
    const collect = (registration: Record<string, unknown>) =>
      collectPluginApp(
        'salesforce',
        1,
        definePluginApp((app) => {
          app.slots.threadPanelAction({ id: 'tool', title: 'Tool', component: () => null, ...registration });
        })
      ).threadPanelActions[0];
    const action = collect({ scopes: ['plugin-page'], pages: [' studio ', 'studio', 'org'] });
    expect(action?.scopes).toEqual(['plugin-page']);
    expect(action?.pages).toEqual(['studio', 'org']);
    expect(collect({ scopes: ['plugin-page'] })?.pages).toBeUndefined();
    expect(() => collect({ pages: ['studio'] })).toThrow(/"pages" needs "plugin-page"/);
    expect(() => collect({ scopes: ['thread'], pages: ['studio'] })).toThrow(/"pages" needs "plugin-page"/);
    expect(() => collect({ scopes: ['plugin-page'], pages: [] })).toThrow(/non-empty array of page ids/);
    expect(() => collect({ scopes: ['plugin-page'], pages: ['  '] })).toThrow(/non-empty array of page ids/);
    expect(() => collect({ scopes: ['plugin-page'], pages: 'studio' })).toThrow(/non-empty array of page ids/);
  });

  it('collects commandPaletteAction and rejects a missing run', () => {
    const def = definePluginApp((app) => {
      app.slots.commandPaletteAction({
        id: 'open',
        title: 'Open PR Monitor',
        run: () => undefined
      });
    });
    const set = collectPluginApp('pr-monitor', 1, def);
    expect(set.commandPaletteActions).toHaveLength(1);
    expect(set.commandPaletteActions[0]?.title).toBe('Open PR Monitor');
    expect(() =>
      collectPluginApp(
        'pr-monitor',
        1,
        definePluginApp((app) => {
          app.slots.commandPaletteAction({
            id: 'open',
            title: 'Broken'
          } as never);
        })
      )
    ).toThrow(/"run" must be a function/);
  });

  it('collects experimental_createProjectAction and rejects a missing run', () => {
    const def = definePluginApp((app) => {
      app.slots.experimental_createProjectAction({
        id: 'dx-project',
        title: 'Salesforce DX project',
        icon: 'Cloud',
        component: () => null,
        run: (ctx) => {
          ctx.openDialog();
        }
      });
    });
    const set = collectPluginApp('salesforce', 1, def);
    expect(set.createProjectActions).toHaveLength(1);
    expect(set.createProjectActions[0]).toMatchObject({
      id: 'dx-project',
      title: 'Salesforce DX project',
      icon: 'Cloud',
      pluginId: 'salesforce'
    });
    expect(typeof set.createProjectActions[0]?.component).toBe('function');
    expect(() =>
      collectPluginApp(
        'salesforce',
        1,
        definePluginApp((app) => {
          app.slots.experimental_createProjectAction({
            id: 'dx-project',
            title: 'Broken'
          } as never);
        })
      )
    ).toThrow(/"run" must be a function/);
    expect(() =>
      collectPluginApp(
        'salesforce',
        1,
        definePluginApp((app) => {
          app.slots.experimental_createProjectAction({
            id: 'dx-project',
            title: 'Broken',
            component: 'not-a-component' as never,
            run: () => undefined
          });
        })
      )
    ).toThrow(/"component" must be a React component function/);
  });

  it('collects projectStatusbarItem and rejects invalid registrations', () => {
    const def = definePluginApp((app) => {
      app.slots.projectStatusbarItem({
        id: 'orgs',
        align: 'right',
        order: 10,
        icon: 'Cloud',
        label: 'prod',
        tooltip: 'Current org',
        component: () => null,
        run: (ctx) => {
          ctx.openMenu([]);
        }
      });
      app.slots.projectStatusbarItem({
        id: 'live',
        align: 'left',
        item: () => null
      });
    });
    const set = collectPluginApp('salesforce', 1, def);
    expect(set.projectStatusbarItems).toHaveLength(2);
    expect(set.projectStatusbarItems[0]).toMatchObject({
      id: 'orgs',
      align: 'right',
      order: 10,
      icon: 'Cloud',
      label: 'prod',
      tooltip: 'Current org',
      pluginId: 'salesforce'
    });
    expect(set.projectStatusbarItems[1]).toMatchObject({ id: 'live', align: 'left' });
    expect(typeof set.projectStatusbarItems[1]?.item).toBe('function');
    expect(
      collectPluginApp(
        'salesforce',
        1,
        definePluginApp((app) => {
          app.slots.projectStatusbarItem({ id: 'plain', label: 'ok' });
        })
      ).projectStatusbarItems[0]?.align
    ).toBe('right');
    expect(() =>
      collectPluginApp(
        'salesforce',
        1,
        definePluginApp((app) => {
          app.slots.projectStatusbarItem({ id: 'missing' } as never);
        })
      )
    ).toThrow(/"label" is required unless "item" is set/);
    expect(() =>
      collectPluginApp(
        'salesforce',
        1,
        definePluginApp((app) => {
          app.slots.projectStatusbarItem({ id: 'bad-align', label: 'x', align: 'center' as never });
        })
      )
    ).toThrow(/"align" must be "left" or "right"/);
    expect(() =>
      collectPluginApp(
        'salesforce',
        1,
        definePluginApp((app) => {
          app.slots.projectStatusbarItem({ id: 'a', label: 'A' });
          app.slots.projectStatusbarItem({ id: 'a', label: 'B' });
        })
      )
    ).toThrow(/duplicate id/);
  });

  it('defaults navPanel path to id and rejects duplicate slot ids', () => {
    const def = definePluginApp((app) => {
      app.slots.navPanel({
        id: 'main',
        title: 'Docs',
        icon: 'Library',
        component: () => null
      });
    });
    const set = collectPluginApp('docs', 1, def);
    expect(set.navPanels[0]?.path).toBe('main');
    expect(() =>
      collectPluginApp(
        'docs',
        2,
        definePluginApp((app) => {
          app.slots.navPanel({
            id: 'main',
            title: 'A',
            icon: 'Box',
            component: () => null
          });
          app.slots.navPanel({
            id: 'main',
            title: 'B',
            icon: 'Box',
            component: () => null
          });
        })
      )
    ).toThrow(/duplicate id/);
  });

  it('collects a project-specific menu title and rejects non-functions', async () => {
    const titleForProject = async (projectId: string) => `Enable ${projectId}`;
    const set = collectPluginApp('probe', 1, definePluginApp((app) => {
      app.slots.experimental_projectMenuAction({
        id: 'toggle', title: 'Probe', placement: 'project', titleForProject, run: () => undefined
      });
    }));
    await expect(set.projectMenuActions[0]?.titleForProject?.('project-1')).resolves.toBe('Enable project-1');
    expect(() => collectPluginApp('probe', 2, definePluginApp((app) => {
      app.slots.experimental_projectMenuAction({
        id: 'toggle', title: 'Probe', placement: 'project', titleForProject: 'bad' as never, run: () => undefined
      });
    }))).toThrow(/titleForProject.*function/);
  });

  it('collects unlisted navPanels and footer toPluginPanel registrations', () => {
    const def = definePluginApp((app) => {
      app.slots.navPanel({
        id: 'orgs',
        title: 'Salesforce',
        icon: 'Cloud',
        placement: 'unlisted',
        component: () => null
      });
      app.slots.sidebarFooterAction({
        id: 'orgs',
        title: 'Salesforce',
        icon: 'Cloud',
        run: ({ toPluginPanel }) => {
          toPluginPanel('orgs');
        }
      });
    });
    const set = collectPluginApp('salesforce', 1, def);
    expect(set.navPanels[0]?.placement).toBe('unlisted');
    expect(set.sidebarFooterActions[0]?.title).toBe('Salesforce');
  });

  it('rejects unknown navPanel placement', () => {
    expect(() =>
      collectPluginApp(
        'salesforce',
        1,
        definePluginApp((app) => {
          app.slots.navPanel({
            id: 'orgs',
            title: 'Salesforce',
            icon: 'Cloud',
            placement: 'hidden' as 'sidebar',
            component: () => null
          });
        })
      )
    ).toThrow(/unlisted/);
  });
});

describe('useWindowTitle', () => {
  it('forwards to the host and does nothing on a host without it', () => {
    const g = globalThis as { __ZCC_PLUGIN_RUNTIME__?: { useWindowTitle?: (title: unknown) => void } };
    const previous = g.__ZCC_PLUGIN_RUNTIME__;
    try {
      g.__ZCC_PLUGIN_RUNTIME__ = {};
      expect(() => useWindowTitle({ title: 'Studio' })).not.toThrow();
      const host = vi.fn();
      g.__ZCC_PLUGIN_RUNTIME__ = { useWindowTitle: host };
      useWindowTitle({ title: 'Studio', badge: 'Production', tone: 'danger' });
      useWindowTitle(null);
      expect(host.mock.calls).toEqual([[{ title: 'Studio', badge: 'Production', tone: 'danger' }], [null]]);
    } finally {
      g.__ZCC_PLUGIN_RUNTIME__ = previous;
    }
  });
});

describe('shimLegacyExtensionManifest', () => {
  it('projects extension.json into a package.json zcc block', () => {
    const pkg = shimLegacyExtensionManifest(
      {
        id: 'zana',
        version: '0.1.0',
        title: 'Zana',
        icon: 'Ticket',
        entry: { main: 'main.mjs', renderer: 'renderer.js' },
        projectTab: { global: false, label: 'Zana' }
      },
      'zana'
    );
    expect(pkg.name).toBe('zcc-plugin-zana');
    expect(pkg.zcc.server).toBe('main.mjs');
    expect(pkg.zcc.app).toBe('renderer.js');
    expect(pkg.zcc.projectTab?.global).toBe(false);
    expect(pkg.zcc.skills).toEqual([]);
  });

  it('maps extension.json skill paths to BB directory roots and mcpServers to a map', () => {
    const pkg = shimLegacyExtensionManifest(
      {
        id: 'acme',
        title: 'Acme',
        icon: 'Box',
        entry: { renderer: 'renderer.js' },
        skills: [{ path: 'skills/foo/SKILL.md', slug: 'foo' }],
        mcpServers: [
          { name: 'tools', type: 'stdio', command: 'acme-bin', alwaysOn: true }
        ]
      },
      'acme'
    );
    expect(pkg.zcc.skills).toEqual(['skills']);
    expect(pkg.zcc.mcpServers).toEqual({
      tools: { type: 'stdio', command: 'acme-bin', alwaysOn: true }
    });
  });
});


describe('panel action categories', () => {
  for (const slot of ['threadPanelAction', 'experimental_newThreadPanelAction'] as const) {
    it(`${slot} trims optional categories and leaves uncategorized actions compatible`, () => {
      const set = collectPluginApp('example', 1, definePluginApp((app) => {
        for (const [id, category] of [['explicit', ' Data '], ['blank', '  '], ['default', undefined]]) {
          app.slots[slot]({ id: id!, title: 'Tool', category, component: () => null });
        }
      }));
      const actions = [...set.threadPanelActions, ...set.newThreadPanelActions];
      expect(actions.map((action) => action.category)).toEqual(['Data', undefined, undefined]);
    });
    it(`${slot} rejects non-string categories`, () => {
      expect(() => collectPluginApp('example', 1, definePluginApp((app) => {
        app.slots[slot]({ id: 'tool', title: 'Tool', category: 42 as never, component: () => null });
      }))).toThrow('"category" must be a string');
    });
  }
});


describe.each([
  ['host', (definition: ReturnType<typeof definePluginApp>) => collectPluginApp('test', 1, definition)],
  ['test harness', collectPluginAppRegistrations]
] as const)('%s question form registration', (_name, collect) => {
  it('retains the form adapter without requiring a custom component', () => {
    const questionForm = () => ({ questions: [], toResponse: () => null });
    const result = collect(definePluginApp(app => app.slots.pendingInteraction({ id: 'questions', questionForm })));
    expect(result.pendingInteractions[0]).toMatchObject({ id: 'questions', questionForm });
    expect(result.pendingInteractions[0]?.component).toBeUndefined();
  });

  it.each([
    { component: () => null, questionForm: () => ({ questions: [], toResponse: () => null }) },
    { questionForm: true },
    {}
  ])('rejects ambiguous or missing renderers: %s', registration => {
    expect(() => collect(definePluginApp(app => app.slots.pendingInteraction({ id: 'questions', ...registration } as never)))).toThrow();
  });
});

describe.each([
  ['host', (definition: ReturnType<typeof definePluginApp>) => collectPluginApp('test', 1, definition)],
  ['test harness', collectPluginAppRegistrations]
] as const)('%s sidebar registration', (_name, collect) => {
  const registration = { id: 'sample', path: 'sample', title: 'Sample', icon: 'List', component: () => null };
  it.each(['experimental_basicSidebarSection', 'experimental_sidebarSection'] as const)('validates %s', (key) => {
    const section = () => null;
    const appWith = (value: unknown) => definePluginApp(app => app.slots.navPanel({
      ...registration, [key]: value as typeof section
    }));
    expect(collect(appWith(section)).navPanels[0]?.[key]).toBe(section);
    expect(() => collect(appWith(42))).toThrow(key);
  });
});

describe('experimental work modes', () => {
  const component = () => null;
  const sidebar = () => null;

  it('retains a bot directory and rejects an invalid capability at registration', () => {
    const directory = {list: vi.fn(),open: vi.fn(),recordThread: vi.fn(),changeChannel:'directory:changed'};
    const definition = (value: unknown) => definePluginApp(app => {
      app.slots.navPanel({id:'crew',path:'crew',title:'Crew',icon:'Bot',component,experimental_profileBots:value as typeof directory});
    });
    for (const collect of [collectPluginAppRegistrations,(def: ReturnType<typeof definition>) => collectPluginApp('example',1,def)]) {
      expect(collect(definition(directory)).navPanels[0]?.experimental_profileBots).toBe(directory);
      for (const bad of [null, {}, {...directory,open:1}, {...directory,recordThread:1}, {...directory,changeChannel:''}])
        expect(() => collect(definition(bad))).toThrow(/profile bot directory/);
    }
  });

  it('retains the registered sidebar in the collected panel', () => {
    const slots = collectPluginApp('demo', 7, definePluginApp(app => {
      app.slots.navPanel({
        id: 'records', title: 'Records', icon: 'BriefcaseBusiness', placement: 'unlisted',
        component, experimental_workMode: { sidebar },
      });
    }));
    expect(slots.navPanels[0]).toMatchObject({
      pluginId: 'demo', generation: 7, experimental_workMode: { sidebar },
    });
  });

  it('rejects a hub-owned mode or an invalid sidebar', () => {
    function collect(placement: 'extensions' | 'unlisted', value: unknown) {
      return collectPluginApp('demo', 1, definePluginApp(app => app.slots.navPanel({
        id: 'records', title: 'Records', icon: 'BriefcaseBusiness', placement, component,
        experimental_workMode: value as { sidebar: typeof sidebar },
      })));
    }
    expect(() => collect('extensions', { sidebar })).toThrow(/standalone plugin page/);
    expect(() => collect('unlisted', null)).toThrow(/standalone plugin page/);
    expect(() => collect('unlisted', { sidebar: 'invalid' })).toThrow(/experimental_workMode.sidebar/);
  });
});

describe('view provider contract', () => {
  const sidebar = () => null;
  const route = (id: string) => id;
  const listConnections = async () => [{ id: 'test', label: 'Test connection' }];
  function register(options: unknown) {
    return collectPluginApp('example', 1, definePluginApp(app => app.slots.navPanel({
      id:'desk',title:'Desk',icon:'Layout',component:()=>null,experimental_workMode:options as {sidebar: typeof sidebar}
    }))).navPanels[0]!.experimental_workMode;
  }
  it('preserves an explicit record-context capability', () => {
    expect(register({ sidebar, sidebarLabel: 'Case queues' })?.sidebarLabel).toBe('Case queues');
    expect(register({ sidebar, supportsRecordContext: false })?.supportsRecordContext).toBe(false);
    expect(register({ sidebar, supportsRecordContext: true })?.supportsRecordContext).toBe(true);
  });
  it('keeps opaque connection and destination functions and normalizes entries', () => {
    const destinationForPath = () => 'all';
    expect(register({sidebar, destinationPath:route, destinationForPath, listConnections, destinations:[{id:'all',label:'All'}, {id:'urgent',label:'Urgent', icon:'Flag', visible:false}]}))
      .toEqual({sidebar, destinationPath:route, destinationForPath, listConnections, destinations:[{id:'all',label:'All'}, {id:'urgent',label:'Urgent', icon:'Flag', visible:false}]});
  });
  it('preserves a declared Basic home', () => {
    const destinations = [{ id: 'overview', label: 'Overview' }];
    expect(register({ sidebar, destinations, basicHome: 'overview' })?.basicHome).toBe('overview');
  });
  it.each([
    {destinations:[]}, {destinations:[null]}, {destinations:[{id:'../home',label:'Bad'}]},
    {destinations:[{id:'a',label:'A'},{id:'a',label:'Duplicate'}]}, {destinations:[{id:'a',label:'x'.repeat(81)}]},
    {listConnections:'bad'}, {destinationPath:'bad'}, {destinationForPath:'bad'}, { supportsRecordContext: 'yes' }, { sidebarLabel: 123 }, { sidebarLabel: 'x'.repeat(81) },
    {basicHome:'missing'}, {destinations:[{id:'private',label:'Private',visible:false}], basicHome:'private'},
  ])('rejects invalid profile registration %j', options => {
    expect(()=>register({sidebar,...options})).toThrow();
  });
});

it('preserves only valid, titled machine setup contributions in both collectors', () => {
  const definition = (mode: unknown, title = 'Lab') => definePluginApp(app => app.slots.settingsSection({
    id: 'lab', title, component: () => null, experimental_machineSetup: mode as true
  }));
  for (const collect of [
    (value: ReturnType<typeof definition>) => collectPluginApp('sample', 1, value),
    (value: ReturnType<typeof definition>) => collectPluginAppRegistrations(value)
  ]) {
    for (const mode of [true, 'configure']) expect(collect(definition(mode)).settingsSections[0]?.experimental_machineSetup).toBe(mode);
    expect(collect(definition(false)).settingsSections[0]?.experimental_machineSetup).toBeUndefined();
    expect(() => collect(definition('exec'))).toThrow(/experimental_machineSetup/);
    expect(() => collect(definition(true, ''))).toThrow();
  }
});
