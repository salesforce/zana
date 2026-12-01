import { describe, expect, it } from 'vitest';
import { canShowInBasic, isBasicViewPage } from './basic-view-page.js';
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
  destination('clients', { href: root + '/clients', owner, localPageId: 'clients', basic: true }),
  destination('pipeline', { href: root + '/pipeline', owner, localPageId: 'pipeline' }),
  destination('inbox', { href: '/inbox?item=5', basic: true }),
  destination('hidden', { href: '/scheduler', basic: true, visible: false }),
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

  it('shows only selected pages and their descendants or registered related routes', () => {
    for (const path of [root + '/clients', root + '/clients/acme', root + '/record~123', '/inbox']) {
      expect(allowed(path), path).toBe(true);
    }
    for (const path of [root + '/pipeline', root + '/pipeline~123', root + '/clients-other',
      root + '/throw', root + '/%X', '/inboxes', '/scheduler', '/projects']) {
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
