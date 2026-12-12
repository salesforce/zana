import { describe, expect, it } from 'vitest';
import {
  normalizeSidebarNavOrder,
  reorderSidebarNavItems
} from './sidebarNavOrder.js';

describe('sidebar navigation order', () => {
  const available = ['home', 'inbox', 'agents', 'module-id'];

  it('normalizes stale preferences and appends available entries', () => {
    expect(normalizeSidebarNavOrder(['settings', 'settings', 'removed', 'home'], available)).toEqual([
      'home',
      'inbox',
      'agents',
      'module-id'
    ]);
  });

  it('starts New Chat first on legacy rails and respects subsequent moves', () => {
    const initial = normalizeSidebarNavOrder(['inbox', 'module-id', 'agents'], available);
    expect(initial).toEqual(['home', 'inbox', 'module-id', 'agents']);
    const moved = reorderSidebarNavItems(initial, 'home', 'module-id');
    expect(normalizeSidebarNavOrder(moved, available)).toEqual(['inbox', 'module-id', 'home', 'agents']);
    expect(reorderSidebarNavItems(moved, 'home', 'inbox')).toEqual(initial);
    expect(reorderSidebarNavItems(initial, 'inbox', 'agents')).toEqual(initial);
    expect(reorderSidebarNavItems(initial, 'agents', 'home')).toEqual(initial);
    expect(reorderSidebarNavItems(moved, 'agents', 'inbox')).toEqual(moved);
  });

  it('keeps a temporarily unavailable module out of the current list', () => {
    expect(normalizeSidebarNavOrder(['module-id', 'home'], ['home', 'inbox'])).toEqual([
      'home',
      'inbox'
    ]);
  });

  it('moves one entry without changing the remaining relative order', () => {
    expect(reorderSidebarNavItems(available, 'module-id', 'agents')).toEqual([
      'home',
      'inbox',
      'module-id',
      'agents'
    ]);
  });

  it('leaves an invalid drag target unchanged', () => {
    expect(reorderSidebarNavItems(available, 'agents', 'unknown')).toEqual(available);
  });

  it('does not move either pinned navigation item', () => {
    expect(reorderSidebarNavItems(available, 'home', 'agents', ['home', 'inbox'])).toEqual(available);
    expect(reorderSidebarNavItems(available, 'agents', 'inbox', ['home', 'inbox'])).toEqual(available);
  });

  it('pins Inbox first on the project rail', () => {
    const projectIds = ['inbox', 'agents', 'feed', 'terminals'];
    expect(
      normalizeSidebarNavOrder(['feed', 'inbox', 'terminals'], projectIds, ['inbox'])
    ).toEqual(['inbox', 'agents', 'feed', 'terminals']);
    expect(
      reorderSidebarNavItems(projectIds, 'inbox', 'feed', ['inbox'])
    ).toEqual(projectIds);
  });

  it('keeps a saved Project session tree last even if it was stored after Agents', () => {
    expect(
      normalizeSidebarNavOrder(
        ['inbox', 'agents', 'sidebar-section:project-sessions', 'feed', 'terminals'],
        ['inbox', 'agents', 'feed', 'terminals', 'sidebar-section:project-sessions'],
        ['inbox'],
        ['sidebar-section:project-sessions']
      )
    ).toEqual(['inbox', 'agents', 'feed', 'terminals', 'sidebar-section:project-sessions']);
  });

  it('does not let a drag move the trailing Project session tree', () => {
    const ids = ['inbox', 'agents', 'feed', 'sidebar-section:project-sessions'];
    expect(
      reorderSidebarNavItems(ids, 'sidebar-section:project-sessions', 'agents', ['inbox'], [
        'sidebar-section:project-sessions'
      ])
    ).toEqual(ids);
    expect(
      reorderSidebarNavItems(ids, 'feed', 'sidebar-section:project-sessions', ['inbox'], [
        'sidebar-section:project-sessions'
      ])
    ).toEqual(ids);
  });

  it('maps the retired Agents collection onto the Agents destination', () => {
    expect(
      normalizeSidebarNavOrder(
        ['home', 'inbox', 'sidebar-section:agents', 'scheduler'],
        ['home', 'inbox', 'agents', 'scheduler']
      )
    ).toEqual(['home', 'inbox', 'agents', 'scheduler']);
    expect(
      normalizeSidebarNavOrder(
        ['inbox', 'feed', 'sidebar-section:agents'],
        ['inbox', 'agents', 'feed', 'terminals'],
        ['inbox']
      )
    ).toEqual(['inbox', 'feed', 'agents', 'terminals']);
  });

  it('inserts a new plugin rail row above Projects instead of after the project list', () => {
    expect(
      normalizeSidebarNavOrder(
        ['home', 'inbox', 'extensions', 'sidebar-section:projects'],
        ['home', 'inbox', 'extensions', 'plugin-guide/plugin-guide', 'sidebar-section:projects']
      )
    ).toEqual([
      'home',
      'inbox',
      'extensions',
      'plugin-guide/plugin-guide',
      'sidebar-section:projects'
    ]);
  });

  it('maps a saved sidebar-section:workspaces id onto Projects', () => {
    expect(
      normalizeSidebarNavOrder(
        ['home', 'inbox', 'extensions', 'sidebar-section:workspaces'],
        ['home', 'inbox', 'extensions', 'sidebar-section:projects']
      )
    ).toEqual(['home', 'inbox', 'extensions', 'sidebar-section:projects']);
  });

  it('persists collection sections alongside ordinary destinations', () => {
    const sections = ['home', 'inbox', 'agents', 'scheduler', 'sidebar-section:projects'];
    expect(reorderSidebarNavItems(sections, 'sidebar-section:projects', 'scheduler')).toEqual([
      'home', 'inbox', 'agents', 'sidebar-section:projects', 'scheduler'
    ]);
  });
});
