import { describe, expect, it } from 'vitest';
import { basicSidebarSections, canShowInBasic, isBasicSidebarResourcePath, isBasicViewPage } from './basic-view-page.js';
import { pluginSidebarPanelHref } from '../plugins/plugin-nav-href.js';
import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import type { ProfileDestination } from './profile-destinations.js';
import type { PluginWorkMode } from './work-mode.js';

const root = '/plugins/records/sales';
const owner: PluginWorkMode = {
  key: 'records/sales', href: root,
  panel: { pluginId: 'records', id: 'sales', title: 'Sales', icon: 'Box', generation: 1, component: () => null,
    experimental_workMode: { sidebar: () => null, destinationForPath: subPath => {
      if (subPath === 'record~123') return ['pipeline', 'clients'];
      if (subPath === 'pipeline~123') return 'pipeline';
      if (subPath === 'throw') throw Error('Bad path');
    } },
  },
};
const destination = (id: string, props: Partial<ProfileDestination> = {}): ProfileDestination => ({
  id, label: id, icon: 'Box', available: true, visible: true, ...props
});
const destinations = [
  destination('clients', { href: root + '/clients', owner, localPageId: 'clients', basic: true, visible: false }),
  destination('pipeline', { href: root + '/pipeline', owner, localPageId: 'pipeline' }),
  destination('inbox', { href: '/inbox?item=5', basic: true }),
  destination('basic-only', { href: '/scheduler', basic: true, visible: false }),
  destination('unavailable', { href: '/projects', basic: true, available: false }),
];
const shell = { destinations, enabled: true };
const allowed = (path: string, search = '') => isBasicViewPage(path, search, shell);

describe('Basic view pages', () => {
  it('keeps the experimental toggle available and gates view utilities', () => {
    const off = { ...shell, enabled: false };
    expect(isBasicViewPage('/settings/experimental', '', off)).toBe(true);
    expect(isBasicViewPage('/extensions/plugins/browse', '?collection=views', off)).toBe(false);
    expect(allowed('/extensions/plugins/browse', '?collection=views')).toBe(true);
    expect(allowed('/extensions/plugins', '?profileSetup=1')).toBe(true);
    expect(allowed('/extensions/plugins', '?profileDestination=clients')).toBe(true);
    expect(allowed('/extensions/plugins')).toBe(false);
  });

  it('uses Basic selection for pages and their descendants or registered related routes', () => {
    for (const path of [root + '/clients', root + '/clients/acme', root + '/record~123', '/inbox', '/scheduler']) {
      expect(allowed(path), path).toBe(true);
    }
    for (const path of [root + '/pipeline', root + '/pipeline~123', root + '/clients-other',
      root + '/throw', root + '/%X', '/inboxes', '/projects']) {
      expect(allowed(path), path).toBe(false);
    }
  });

  it('assigns overlapping paths to the more specific page', () => {
    const child = destination('settings', { href: root + '/clients/settings' });
    const nested = { ...shell, destinations: [...destinations, child] };
    expect(isBasicViewPage(root + '/clients/settings/preferences', '', nested)).toBe(false);
  });

  it('keeps chat, sidebar collections and unavailable pages out of the chooser', () => {
    expect(canShowInBasic(destination('app:new', { href: '/' }))).toBe(false);
    expect(canShowInBasic(destination('collection:projects'))).toBe(false);
    expect(canShowInBasic(destinations[4]!)).toBe(false);
  });
});

describe('Basic sidebar resources', () => {
  const Section = () => null;
  const panel: PluginNavPanelRegistration = {
    id: 'updates', path: 'updates', pluginId: 'example', title: 'Updates', icon: 'Box', generation: 1,
    component: Section, experimental_basicSidebarSection: Section, experimental_basicSidebarPathPrefix: 'channel'
  };

  it('supports the registered resource subtree without enabling sibling pages', () => {
    const path = '/plugins/example/updates';
    expect(basicSidebarSections([panel])).toEqual([{ Section, panel, destination: undefined }]);
    expect(isBasicSidebarResourcePath(path + '/channel/new', panel)).toBe(true);
    expect(isBasicSidebarResourcePath(path + '/channel/new/profile', panel)).toBe(true);
    for (const rejected of [path, path + '/profile', path + '/channel', path + '/channel/', path + '/channels/new', '/plugins/other/updates/channel/new']) {
      expect(isBasicSidebarResourcePath(rejected, panel), rejected).toBe(false);
    }
    expect(isBasicSidebarResourcePath(path + '/channel/new', { ...panel, experimental_basicSidebarPathPrefix: undefined })).toBe(false);
  });

  it('offers the section only when selected in a custom View that owns the rail', () => {
    const selected = destination('panel:example/updates', { basic: true, href: '/plugins/example/updates' });
    expect(basicSidebarSections([panel], { destinations: [selected], useProfileRail: true })[0]?.destination).toBe(selected);
    expect(basicSidebarSections([panel], { destinations: [{ ...selected, basic: false }], useProfileRail: true })).toEqual([]);
    expect(basicSidebarSections([{ ...panel, experimental_basicSidebarSection: undefined }])).toEqual([]);
  });

  it('builds panel-bound resource links for both placements and rejects invalid segments', () => {
    expect(pluginSidebarPanelHref(panel, 'channel/account name')).toBe('/plugins/example/updates/channel/account%20name');
    const extensions = { ...panel, placement: 'extensions' as const };
    const path = '/extensions/pages/example/updates/channel/new';
    expect(pluginSidebarPanelHref(extensions, 'channel/new')).toBe(path);
    expect(isBasicSidebarResourcePath(path, extensions)).toBe(true);
    for (const subPath of ['', 'channel/../settings', 'channel//new', 'channel/' + 'x'.repeat(2048)]) {
      expect(pluginSidebarPanelHref(panel, subPath)).toBeUndefined();
    }
  });
});
