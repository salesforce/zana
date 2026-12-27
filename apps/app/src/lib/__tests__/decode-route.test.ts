import { describe, expect, it } from 'vitest';
import { decodeRoutePath, decodeRouteString, scopedProjectIdFromSearch, scopedWindowLockReplace } from '../decode-route.js';

describe('decodeRouteString', () => {
  it('decodes a whole route string the same as its parsed parts', () => {
    const path = '/projects/p%201/threads/t1?view=files#section';
    expect(decodeRouteString(path)).toEqual(decodeRoutePath('/projects/p%201/threads/t1', '#section', '?view=files'));
    expect(decodeRouteString(path)).toMatchObject({ focusedProjectId: 'p 1', threadId: 't1' });
  });
});

describe('decodeRoutePath', () => {
  it.each([
    ['/', { nav: 'home', focusedProjectId: null }],
    ['/inbox', { nav: 'inbox' }],
    ['/history', { nav: 'conversation-history', focusedProjectId: null }],
    ['/projects/p%201/history', { nav: 'conversation-history', focusedProjectId: 'p 1', projectMode: null }],
    ['/project-assets/shared-1', { nav: 'projects', focusedProjectId: null }],
    [
      '/projects/p1/inbox',
      { nav: 'inbox', focusedProjectId: 'p1', projectMode: null, isProjectFocused: false }
    ],
    ['/setup/machine', { nav: 'setup', focusedProjectId: null, threadId: null }],
    ['/agents', { nav: 'agents' }],
    ['/threads/new', { nav: 'agents' }],
    ['/threads/abc', { nav: 'agents' }],
    ['/sessions/sess-1', { nav: 'agents', sessionId: 'sess-1', isProjectFocused: false, focusedProjectId: null }],
    ['/followups', { nav: 'followups' }],
    ['/suggestions', { nav: 'suggestions' }],
    ['/scheduler', { nav: 'scheduler' }],
    ['/schedules/new', { nav: 'scheduler', isNewSchedule: true }],
    ['/schedules/sched-1', { nav: 'scheduler', scheduleId: 'sched-1' }],
    ['/goals', { nav: 'goals' }],
    ['/settings', { nav: 'settings', settingsTab: 'global' }],
    ['/settings/terminal', { nav: 'settings', settingsTab: 'terminal' }],
    ['/settings/connectivity', { nav: 'settings', settingsTab: 'connectivity' }],
    ['/settings/inbox', { nav: 'settings', settingsTab: 'inbox' }],
    ['/settings/keyboard', { nav: 'settings', settingsTab: 'keyboard' }],
    ['/settings/composer', { nav: 'settings', settingsTab: 'composer' }],
    ['/settings/project', { nav: 'settings', settingsTab: 'project' }],
    ['/extensions', { nav: 'extensions', extensionsTab: 'installed' }],
    ['/extensions/plugins', { nav: 'extensions', extensionsTab: 'installed' }],
    ['/extensions/plugins/browse', { nav: 'extensions', extensionsTab: 'marketplace' }],
    ['/extensions/plugins/slack', { nav: 'extensions', extensionsTab: 'marketplace', settingsExtensionId: 'slack' }],
    ['/extensions/skills', { nav: 'extensions', extensionsTab: 'skills' }],
    ['/extensions/mcp', { nav: 'extensions', extensionsTab: 'mcp' }],
    [
      '/extensions/pages/plugin-guide/plugin-guide',
      {
        nav: 'extensions',
        extensionsTab: 'page',
        extensionsHubPluginId: 'plugin-guide',
        pluginPanelPath: 'plugin-guide',
        pluginSubPath: ''
      }
    ],
    ['/projects/p1', { nav: 'projects', focusedProjectId: 'p1', projectMode: 'agents', isProjectFocused: true }],
    ['/projects/p1/threads/new', { nav: 'projects', focusedProjectId: 'p1', projectMode: 'agents', isProjectFocused: true, isNewThread: true }],
    ['/projects/p1/threads/abc', { nav: 'projects', focusedProjectId: 'p1', projectMode: 'agents', isProjectFocused: true, isThreadView: true, threadId: 'abc' }],
    ['/projects/p1/sessions/sess-1', { nav: 'projects', focusedProjectId: 'p1', projectMode: 'agents', isProjectFocused: true, sessionId: 'sess-1' }],
    ['/projects/p1/schedules/new', { nav: 'projects', focusedProjectId: 'p1', projectMode: 'scheduler', isProjectFocused: true, isNewSchedule: true }],
    ['/projects/p1/schedules/sched-1', { nav: 'projects', focusedProjectId: 'p1', projectMode: 'scheduler', isProjectFocused: true, scheduleId: 'sched-1' }],
    ['/projects/p1/terminals', { nav: 'projects', focusedProjectId: 'p1', projectMode: 'terminals', isProjectFocused: true }],
    ['/projects/p1/salesforce%3Aagent-script', { nav: 'projects', focusedProjectId: 'p1', projectMode: 'salesforce:agent-script', isProjectFocused: true }],
    ['/projects/p1/settings', { nav: 'settings', settingsTab: 'project', focusedProjectId: 'p1', isProjectSettings: true }],
    ['/plugins/docs/panel', { nav: 'docs', pluginPanelPath: 'panel', pluginSubPath: '' }],
    ['/plugins/docs/panel/sub', { nav: 'docs', pluginPanelPath: 'panel', pluginSubPath: 'sub' }]
  ] as const)('decodes %s', (path, expected) => {
    expect(decodeRoutePath(path)).toEqual(expect.objectContaining(expected));
  });

  it('reads a settings hash as the subsection anchor', () => {
    expect(decodeRoutePath('/settings/global', '#appearance').settingsAnchor).toBe('appearance');
  });

  it('strips empty hashes and falls back when decodeURIComponent fails', () => {
    expect(decodeRoutePath('/settings', '').settingsAnchor).toBeNull();
    expect(decodeRoutePath('/settings', '#').settingsAnchor).toBeNull();
    expect(decodeRoutePath('/settings', '#%').settingsAnchor).toBe('%');
    expect(decodeRoutePath('/settings', '#%E0%A4').settingsAnchor).toBe('%E0%A4');
  });

  it('decodes malformed path params without throwing', () => {
    expect(decodeRoutePath('/settings/%E0%A4').settingsTab).toBe('%E0%A4');
    expect(decodeRoutePath('/projects/%E0%A4').focusedProjectId).toBe('%E0%A4');
  });

  it('treats unknown paths as home and keeps a hash anchor', () => {
    expect(decodeRoutePath('/not-a-route', '#x')).toEqual(
      expect.objectContaining({ nav: 'home', settingsAnchor: 'x' })
    );
  });

  it('lets /extensions/plugins/browse win over :pluginId', () => {
    expect(decodeRoutePath('/extensions/plugins/browse').extensionsTab).toBe('marketplace');
    expect(decodeRoutePath('/extensions/plugins/browse').settingsExtensionId).toBeNull();
  });

  it('keeps Browse when an author query is present', () => {
    expect(decodeRoutePath('/extensions/plugins/browse', '', '?author=Ada')).toEqual(
      expect.objectContaining({
        nav: 'extensions',
        extensionsTab: 'marketplace',
        settingsExtensionId: null
      })
    );
  });

  it('opens catalog detail beside Browse unless view=installed', () => {
    expect(decodeRoutePath('/extensions/plugins/tasks')).toEqual(
      expect.objectContaining({
        nav: 'extensions',
        extensionsTab: 'marketplace',
        settingsExtensionId: 'tasks'
      })
    );
    expect(decodeRoutePath('/extensions/plugins/tasks', '', '?view=installed')).toEqual(
      expect.objectContaining({
        nav: 'extensions',
        extensionsTab: 'installed',
        settingsExtensionId: 'tasks'
      })
    );
  });

  it('round-trips Plugins hub page subPaths', () => {
    expect(decodeRoutePath('/extensions/pages/guide/guide/app-shell')).toEqual(
      expect.objectContaining({
        nav: 'extensions',
        extensionsTab: 'page',
        extensionsHubPluginId: 'guide',
        pluginPanelPath: 'guide',
        pluginSubPath: 'app-shell'
      })
    );
  });

  it('round-trips nested plugin panel subPaths', () => {
    const decoded = decodeRoutePath('/plugins/github/issues/org/repo/42');
    expect(decoded).toEqual(
      expect.objectContaining({
        nav: 'github',
        pluginPanelPath: 'issues',
        pluginSubPath: 'org/repo/42'
      })
    );
  });

  it('lets /projects/:id/settings win over :mode', () => {
    const decoded = decodeRoutePath('/projects/p1/settings');
    expect(decoded.isProjectSettings).toBe(true);
    expect(decoded.projectMode).toBeNull();
  });

  it('reads scoped project ids from the query alias', () => {
    expect(scopedProjectIdFromSearch('?projectId=abc')).toBe('abc');
    expect(scopedProjectIdFromSearch('projectId=abc')).toBe('abc');
    expect(scopedProjectIdFromSearch('surface=popover')).toBeNull();
    expect(scopedProjectIdFromSearch('?projectId=')).toBeNull();
    expect(scopedProjectIdFromSearch('?projectId=%20')).toBeNull();
  });

  it('replaces a locked window that leaves /projects/:id back onto the project', () => {
    expect(
      scopedWindowLockReplace({ pathname: '/inbox', search: '', hash: '' }, 'p1')
    ).toEqual({ pathname: '/projects/p1', search: '?projectId=p1', hash: '' });
    expect(
      scopedWindowLockReplace(
        { pathname: '/inbox', search: '?surface=x', hash: '#h' },
        'p1'
      )
    ).toEqual({ pathname: '/projects/p1', search: '?surface=x&projectId=p1', hash: '#h' });
    expect(
      scopedWindowLockReplace({ pathname: '/projects/p1', search: '?projectId=p1', hash: '' }, 'p1')
    ).toBeNull();
    expect(
      scopedWindowLockReplace({ pathname: '/projects/p1/inbox', search: '?projectId=p1', hash: '' }, 'p1')
    ).toBeNull();
    expect(
      scopedWindowLockReplace({ pathname: '/projects/p2/inbox', search: '?projectId=p1', hash: '' }, 'p1')
    ).toEqual({ pathname: '/projects/p1', search: '?projectId=p1', hash: '' });
    expect(
      scopedWindowLockReplace({ pathname: '/projects/p1/threads/new', search: '', hash: '' }, 'p1')
    ).toBeNull();
    expect(
      scopedWindowLockReplace({ pathname: '/projects/p1/threads/abc', search: '', hash: '' }, 'p1')
    ).toBeNull();
    expect(
      scopedWindowLockReplace({ pathname: '/projects/p1/sessions/sess-1', search: '', hash: '' }, 'p1')
    ).toBeNull();
    expect(
      scopedWindowLockReplace({ pathname: '/projects/p1/schedules/sched-1', search: '', hash: '' }, 'p1')
    ).toBeNull();
    expect(
      scopedWindowLockReplace({ pathname: '/projects/p1/terminals', search: '', hash: '' }, 'p1')
    ).toBeNull();
    expect(
      scopedWindowLockReplace({ pathname: '/projects/other', search: '', hash: '' }, 'p1')
    ).toEqual({ pathname: '/projects/p1', search: '?projectId=p1', hash: '' });
  });

  it('keeps a global thread URL as that thread under the locked project', () => {
    expect(
      scopedWindowLockReplace({ pathname: '/threads/abc', search: '', hash: '' }, 'p1')
    ).toEqual({ pathname: '/projects/p1/threads/abc', search: '?projectId=p1', hash: '' });
    expect(
      scopedWindowLockReplace({ pathname: '/threads/new', search: '', hash: '' }, 'p1')
    ).toEqual({ pathname: '/projects/p1/threads/new', search: '?projectId=p1', hash: '' });
    expect(
      scopedWindowLockReplace({ pathname: '/sessions/sess-1', search: '', hash: '' }, 'p1')
    ).toEqual({ pathname: '/projects/p1/sessions/sess-1', search: '?projectId=p1', hash: '' });
    expect(
      scopedWindowLockReplace({ pathname: '/schedules/sched-1', search: '', hash: '' }, 'p1')
    ).toEqual({ pathname: '/projects/p1/schedules/sched-1', search: '?projectId=p1', hash: '' });
    expect(
      scopedWindowLockReplace({ pathname: '/schedules/new', search: '', hash: '' }, 'p1')
    ).toEqual({ pathname: '/projects/p1/schedules/new', search: '?projectId=p1', hash: '' });
  });

  it.each(['machine', 'project%3Alocal%3Aopen'])('keeps setup %s inside a locked project window', (id) => {
    const pathname = `/setup/${id}`;
    const scoped = { pathname, search: '?surface=x&projectId=p1', hash: '#draft' };
    expect(scopedWindowLockReplace(scoped, 'p1')).toBeNull();
    for (const search of ['', '?surface=x', '?surface=x&projectId=other']) {
      const next = scopedWindowLockReplace({ pathname, search, hash: '#draft' }, 'p1');
      expect(next).toEqual({
        pathname,
        search: search ? '?surface=x&projectId=p1' : '?projectId=p1',
        hash: '#draft'
      });
      expect(scopedWindowLockReplace(next!, 'p1')).toBeNull();
    }
    // Only recognized setup routes bypass the normal project-home redirect.
    expect(scopedWindowLockReplace({ pathname: `${pathname}/extra`, search: '', hash: '' }, 'p1'))
      .toEqual({ pathname: '/projects/p1', search: '?projectId=p1', hash: '' });
  });
});
