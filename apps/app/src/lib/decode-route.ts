import { matchPath } from 'react-router-dom';
import {
  PROJECT_ASSETS_ROUTE_PATH,
  AGENTS_ROUTE_PATH,
  APP_ROOT_ROUTE_PATH,
  FOLLOWUPS_ROUTE_PATH,
  GOALS_ROUTE_PATH,
  INBOX_ROUTE_PATH,
  HISTORY_ROUTE_PATH,
  PROJECT_HISTORY_ROUTE_PATH,
  PLUGIN_PANEL_ROOT_ROUTE_PATH,
  PLUGIN_PANEL_ROUTE_PATH,
  PROJECT_ROUTE_PATH,
  PROJECT_SETTINGS_ROUTE_PATH,
  PROJECT_INBOX_ROUTE_PATH,
  PROJECT_NEW_THREAD_ROUTE_PATH,
  PROJECT_THREAD_ROUTE_PATH,
  PROJECT_SESSION_ROUTE_PATH,
  PROJECT_NEW_SCHEDULE_ROUTE_PATH,
  PROJECT_SCHEDULE_ROUTE_PATH,
  PROJECT_MODE_ROUTE_PATH,
  SESSION_ROUTE_PATH,
  SCHEDULER_ROUTE_PATH,
  NEW_SCHEDULE_ROUTE_PATH,
  SCHEDULE_ROUTE_PATH,
  SETTINGS_PROJECT_ALIAS_ROUTE_PATH,
  SETTINGS_ROUTE_PATH,
  SETTINGS_SECTION_ROUTE_PATH,
  SETTINGS_PLUGIN_ROUTE_PATH,
  SUGGESTIONS_ROUTE_PATH,
  NEW_THREAD_ROUTE_PATH,
  THREAD_ROUTE_PATH,
  TOOLS_MCP_ROUTE_PATH,
  TOOLS_PLUGIN_BROWSE_ROUTE_PATH,
  TOOLS_PLUGIN_DETAIL_ROUTE_PATH,
  TOOLS_PLUGINS_ROUTE_PATH,
  TOOLS_ROUTE_PATH,
  TOOLS_SKILLS_ROUTE_PATH,
  TOOLS_HUB_PAGE_ROOT_ROUTE_PATH,
  TOOLS_HUB_PAGE_ROUTE_PATH,
  getAgentSessionRoutePath,
  getNewScheduleRoutePath,
  getNewThreadRoutePath,
  getProjectRoutePath,
  getScheduleRoutePath,
  getThreadRoutePath
} from './route-paths.js';

export interface DecodedRoute {
  nav: string;
  settingsTab: string;
  settingsAnchor: string | null;
  extensionsTab: 'marketplace' | 'installed' | 'skills' | 'mcp' | 'page';
  settingsExtensionId: string | null;
  extensionsHubPluginId: string | null;
  focusedProjectId: string | null;
  projectMode: string | null;
  isProjectSettings: boolean;
  isProjectFocused: boolean;
  isNewThread: boolean;
  isThreadView: boolean;
  threadId: string | null;
  sessionId: string | null;
  scheduleId: string | null;
  isNewSchedule: boolean;
  pluginPanelPath: string | null;
  pluginSubPath: string;
}

const DEFAULT_DECODED: DecodedRoute = {
  nav: 'home',
  settingsTab: 'global',
  settingsAnchor: null,
  extensionsTab: 'installed',
  settingsExtensionId: null,
  extensionsHubPluginId: null,
  focusedProjectId: null,
  projectMode: null,
  isProjectSettings: false,
  isProjectFocused: false,
  isNewThread: false,
  isThreadView: false,
  threadId: null,
  sessionId: null,
  scheduleId: null,
  isNewSchedule: false,
  pluginPanelPath: null,
  pluginSubPath: ''
};

function hashAnchor(hash: string): string | null {
  if (hash.length <= 1) return null;
  try {
    return decodeURIComponent(hash.slice(1)) || null;
  } catch {
    return hash.slice(1) || null;
  }
}

function param(match: ReturnType<typeof matchPath>, name: string): string | undefined {
  const value = match?.params[name];
  if (typeof value !== 'string' || value.length === 0) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Pure pathname (+ optional hash/search) → shell destination. The only decoder
 * the URL layer uses; keep matching order so static segments win over params.
 */
export function decodeRoutePath(pathname: string, hash = '', search = ''): DecodedRoute {
  const anchor = hashAnchor(hash);
  if (matchPath(PROJECT_ASSETS_ROUTE_PATH, pathname)) return { ...DEFAULT_DECODED, nav: 'projects' };
  if (matchPath('/setup/:setupId', pathname)) return { ...DEFAULT_DECODED, nav: 'setup' };

  if (pathname === APP_ROOT_ROUTE_PATH) {
    return { ...DEFAULT_DECODED, settingsAnchor: anchor };
  }

  const historyProject = param(matchPath(PROJECT_HISTORY_ROUTE_PATH, pathname), 'projectId');
  if (matchPath(HISTORY_ROUTE_PATH, pathname) || historyProject) {
    return { ...DEFAULT_DECODED, nav: 'conversation-history', focusedProjectId: historyProject ?? null };
  }
  if (pathname === INBOX_ROUTE_PATH) {
    return { ...DEFAULT_DECODED, nav: 'inbox', settingsAnchor: anchor };
  }
  if (pathname === AGENTS_ROUTE_PATH) {
    return { ...DEFAULT_DECODED, nav: 'agents', settingsAnchor: anchor };
  }
  if (pathname === NEW_THREAD_ROUTE_PATH) {
    return { ...DEFAULT_DECODED, nav: 'agents', settingsAnchor: anchor };
  }
  const threadMatch = matchPath(THREAD_ROUTE_PATH, pathname);
  if (threadMatch) {
    return {
      ...DEFAULT_DECODED,
      nav: 'agents',
      settingsAnchor: anchor,
      threadId: param(threadMatch, 'threadId') ?? null
    };
  }
  const sessionMatch = matchPath(SESSION_ROUTE_PATH, pathname);
  if (sessionMatch) {
    return {
      ...DEFAULT_DECODED,
      nav: 'agents',
      settingsAnchor: anchor,
      sessionId: param(sessionMatch, 'sessionId') ?? null
    };
  }
  if (pathname === FOLLOWUPS_ROUTE_PATH) {
    return { ...DEFAULT_DECODED, nav: 'followups', settingsAnchor: anchor };
  }
  if (pathname === SUGGESTIONS_ROUTE_PATH) {
    return { ...DEFAULT_DECODED, nav: 'suggestions', settingsAnchor: anchor };
  }
  if (pathname === SCHEDULER_ROUTE_PATH) {
    return { ...DEFAULT_DECODED, nav: 'scheduler', settingsAnchor: anchor };
  }
  if (pathname === NEW_SCHEDULE_ROUTE_PATH) {
    return { ...DEFAULT_DECODED, nav: 'scheduler', isNewSchedule: true, settingsAnchor: anchor };
  }
  const scheduleMatch = matchPath(SCHEDULE_ROUTE_PATH, pathname);
  if (scheduleMatch) {
    return {
      ...DEFAULT_DECODED,
      nav: 'scheduler',
      settingsAnchor: anchor,
      scheduleId: param(scheduleMatch, 'scheduleId') ?? null
    };
  }
  if (pathname === GOALS_ROUTE_PATH) {
    return { ...DEFAULT_DECODED, nav: 'goals', settingsAnchor: anchor };
  }

  if (pathname === SETTINGS_ROUTE_PATH || pathname === SETTINGS_PROJECT_ALIAS_ROUTE_PATH) {
    return {
      ...DEFAULT_DECODED,
      nav: 'settings',
      settingsTab: pathname === SETTINGS_PROJECT_ALIAS_ROUTE_PATH ? 'project' : 'global',
      settingsAnchor: anchor
    };
  }
  if (matchPath(SETTINGS_PLUGIN_ROUTE_PATH, pathname)) {
    return { ...DEFAULT_DECODED, nav: 'settings', settingsTab: 'plugins', settingsAnchor: anchor };
  }
  const settingsSection = matchPath(SETTINGS_SECTION_ROUTE_PATH, pathname);
  if (settingsSection) {
    const section = param(settingsSection, 'section') ?? 'global';
    return {
      ...DEFAULT_DECODED,
      nav: 'settings',
      settingsTab: section === 'project' ? 'project' : section,
      settingsAnchor: anchor
    };
  }

  if (pathname === TOOLS_ROUTE_PATH || pathname === TOOLS_PLUGINS_ROUTE_PATH) {
    return { ...DEFAULT_DECODED, nav: 'extensions', extensionsTab: 'installed' };
  }
  if (pathname === TOOLS_PLUGIN_BROWSE_ROUTE_PATH) {
    return { ...DEFAULT_DECODED, nav: 'extensions', extensionsTab: 'marketplace' };
  }
  if (pathname === TOOLS_SKILLS_ROUTE_PATH) {
    return { ...DEFAULT_DECODED, nav: 'extensions', extensionsTab: 'skills' };
  }
  if (pathname === TOOLS_MCP_ROUTE_PATH) {
    return { ...DEFAULT_DECODED, nav: 'extensions', extensionsTab: 'mcp' };
  }
  const hubPageWithSplat = matchPath(TOOLS_HUB_PAGE_ROUTE_PATH, pathname);
  const hubPage = hubPageWithSplat ?? matchPath(TOOLS_HUB_PAGE_ROOT_ROUTE_PATH, pathname);
  if (hubPage) {
    const pluginId = param(hubPage, 'pluginId');
    const pageId = param(hubPage, 'pageId');
    const splat = hubPageWithSplat?.params['*'];
    let subPath = '';
    if (typeof splat === 'string' && splat.length > 0) {
      subPath = splat
        .split('/')
        .filter((segment) => segment.length > 0)
        .map((segment) => {
          try {
            return decodeURIComponent(segment);
          } catch {
            return segment;
          }
        })
        .join('/');
    }
    if (pluginId && pageId) {
      return {
        ...DEFAULT_DECODED,
        nav: 'extensions',
        extensionsTab: 'page',
        extensionsHubPluginId: pluginId,
        pluginPanelPath: pageId,
        pluginSubPath: subPath
      };
    }
  }
  const pluginDetail = matchPath(TOOLS_PLUGIN_DETAIL_ROUTE_PATH, pathname);
  if (pluginDetail) {
    const pluginId = param(pluginDetail, 'pluginId');
    const view = new URLSearchParams(
      search.startsWith('?') ? search.slice(1) : search
    ).get('view');
    return {
      ...DEFAULT_DECODED,
      nav: 'extensions',
      extensionsTab: view === 'installed' ? 'installed' : 'marketplace',
      settingsExtensionId: pluginId ?? null
    };
  }

  const projectSettings = matchPath(PROJECT_SETTINGS_ROUTE_PATH, pathname);
  if (projectSettings) {
    const projectId = param(projectSettings, 'projectId') ?? null;
    return {
      ...DEFAULT_DECODED,
      nav: 'settings',
      settingsTab: 'project',
      settingsAnchor: anchor,
      focusedProjectId: projectId,
      isProjectSettings: true
    };
  }

  // The project's Inbox: the same Inbox nav, focused on that project, so route
  // memory can tell it apart from the cross-project `/inbox`. Not a project
  // mode (no `projectMode`), and not `isProjectFocused`, matching `/inbox`
  // with a sticky focus.
  const projectInboxId = param(matchPath(PROJECT_INBOX_ROUTE_PATH, pathname), 'projectId');
  if (projectInboxId) {
    return { ...DEFAULT_DECODED, nav: 'inbox', settingsAnchor: anchor, focusedProjectId: projectInboxId };
  }

  const projectNewSchedule = matchPath(PROJECT_NEW_SCHEDULE_ROUTE_PATH, pathname);
  if (projectNewSchedule) {
    const projectId = param(projectNewSchedule, 'projectId') ?? null;
    return {
      ...DEFAULT_DECODED,
      nav: 'projects',
      focusedProjectId: projectId,
      projectMode: 'scheduler',
      isProjectFocused: true,
      isNewSchedule: true
    };
  }

  const projectSchedule = matchPath(PROJECT_SCHEDULE_ROUTE_PATH, pathname);
  if (projectSchedule) {
    const projectId = param(projectSchedule, 'projectId') ?? null;
    return {
      ...DEFAULT_DECODED,
      nav: 'projects',
      focusedProjectId: projectId,
      projectMode: 'scheduler',
      isProjectFocused: true,
      scheduleId: param(projectSchedule, 'scheduleId') ?? null
    };
  }

  const projectNewThread = matchPath(PROJECT_NEW_THREAD_ROUTE_PATH, pathname);
  if (projectNewThread) {
    const projectId = param(projectNewThread, 'projectId') ?? null;
    return {
      ...DEFAULT_DECODED,
      nav: 'projects',
      focusedProjectId: projectId,
      projectMode: 'agents',
      isProjectFocused: true,
      isNewThread: true
    };
  }

  const projectThread = matchPath(PROJECT_THREAD_ROUTE_PATH, pathname);
  if (projectThread) {
    const projectId = param(projectThread, 'projectId') ?? null;
    return {
      ...DEFAULT_DECODED,
      nav: 'projects',
      focusedProjectId: projectId,
      projectMode: 'agents',
      isProjectFocused: true,
      isThreadView: true,
      threadId: param(projectThread, 'threadId') ?? null
    };
  }

  const projectSession = matchPath(PROJECT_SESSION_ROUTE_PATH, pathname);
  if (projectSession) {
    const projectId = param(projectSession, 'projectId') ?? null;
    return {
      ...DEFAULT_DECODED,
      nav: 'projects',
      focusedProjectId: projectId,
      projectMode: 'agents',
      isProjectFocused: true,
      sessionId: param(projectSession, 'sessionId') ?? null
    };
  }

  const projectHome = matchPath(PROJECT_ROUTE_PATH, pathname);
  if (projectHome) {
    const projectId = param(projectHome, 'projectId') ?? null;
    return {
      ...DEFAULT_DECODED,
      nav: 'projects',
      focusedProjectId: projectId,
      projectMode: 'agents',
      isProjectFocused: true
    };
  }

  const projectMode = matchPath(PROJECT_MODE_ROUTE_PATH, pathname);
  if (projectMode) {
    const projectId = param(projectMode, 'projectId') ?? null;
    const mode = param(projectMode, 'mode') ?? 'agents';
    return {
      ...DEFAULT_DECODED,
      nav: 'projects',
      focusedProjectId: projectId,
      projectMode: mode,
      isProjectFocused: true
    };
  }

  const pluginPanelWithSplat = matchPath(PLUGIN_PANEL_ROUTE_PATH, pathname);
  const pluginPanel = pluginPanelWithSplat ?? matchPath(PLUGIN_PANEL_ROOT_ROUTE_PATH, pathname);
  if (pluginPanel) {
    const pluginId = param(pluginPanel, 'pluginId');
    const panelPath = param(pluginPanel, 'panelPath');
    const splat = pluginPanelWithSplat?.params['*'];
    let subPath = '';
    if (typeof splat === 'string' && splat.length > 0) {
      subPath = splat
        .split('/')
        .filter((segment) => segment.length > 0)
        .map((segment) => {
          try {
            return decodeURIComponent(segment);
          } catch {
            return segment;
          }
        })
        .join('/');
    }
    if (pluginId) {
      return {
        ...DEFAULT_DECODED,
        nav: pluginId,
        pluginPanelPath: panelPath ?? null,
        pluginSubPath: subPath
      };
    }
  }

  return { ...DEFAULT_DECODED, settingsAnchor: anchor };
}

/** Base for parsing an app route string (path + query + hash) with `URL`. */
const ROUTE_PARSE_BASE = 'http://zcc.local';

/** A whole app route string (as remembered or navigated to) → shell destination. */
export function decodeRouteString(path: string): DecodedRoute {
  const url = new URL(path, ROUTE_PARSE_BASE);
  return decodeRoutePath(url.pathname, url.hash, url.search);
}

/** Query-param alias used by dedicated project windows. */
export function scopedProjectIdFromSearch(search: string): string | null {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const id = params.get('projectId');
  return id && id.trim() ? id : null;
}

/**
 * Where a project-locked window must sit. Returns null when the URL is already
 * on `/projects/:lockId` (settings or workspace). A global `/threads/:id` click
 * is rewritten onto that project's thread route. Setup pages keep the window's
 * project query; any other path — including a
 * query-less `/inbox` after a full document load — is replaced back onto the
 * project home, keeping `?projectId=`.
 */
export function scopedWindowLockReplace(
  location: { pathname: string; search: string; hash: string },
  lockId: string
): { pathname: string; search: string; hash: string } | null {
  const decoded = decodeRoutePath(location.pathname, location.hash, location.search);
  if (decoded.focusedProjectId === lockId) return null;
  const params = new URLSearchParams(
    location.search.startsWith('?') ? location.search.slice(1) : location.search
  );
  params.set('projectId', lockId);
  const search = `?${params.toString()}`;
  if (decoded.nav === 'setup') {
    return scopedProjectIdFromSearch(location.search) === lockId
      ? null
      : { pathname: location.pathname, search, hash: location.hash };
  }
  // Keep the conversation when a rail click used the global `/threads/:id`
  // shape — bouncing to the project home made those clicks look dead.
  if (decoded.threadId) {
    return {
      pathname: getThreadRoutePath(decoded.threadId, lockId),
      search,
      hash: location.hash
    };
  }
  if (decoded.sessionId) {
    return {
      pathname: getAgentSessionRoutePath(decoded.sessionId, lockId),
      search,
      hash: location.hash
    };
  }
  if (decoded.scheduleId) {
    return {
      pathname: getScheduleRoutePath(decoded.scheduleId, lockId),
      search,
      hash: location.hash
    };
  }
  if (decoded.isNewSchedule || location.pathname === NEW_SCHEDULE_ROUTE_PATH) {
    return {
      pathname: getNewScheduleRoutePath(lockId),
      search,
      hash: location.hash
    };
  }
  if (decoded.isNewThread || location.pathname === NEW_THREAD_ROUTE_PATH) {
    return {
      pathname: getNewThreadRoutePath(lockId),
      search,
      hash: location.hash
    };
  }
  return {
    pathname: getProjectRoutePath(lockId),
    search,
    hash: location.hash
  };
}
