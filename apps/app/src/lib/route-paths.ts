import { matchPath } from 'react-router-dom';

export const APP_ROOT_ROUTE_PATH = '/';
export const PROJECT_ASSETS_ROUTE_PATH = '/project-assets/:assetProjectId';
export const INBOX_ROUTE_PATH = '/inbox';
export const HISTORY_ROUTE_PATH = '/history';
export const PROJECT_HISTORY_ROUTE_PATH = '/projects/:projectId/history';
export const AGENTS_ROUTE_PATH = '/agents';
export const NEW_THREAD_ROUTE_PATH = '/threads/new';
export const THREAD_ROUTE_PATH = '/threads/:threadId';
export const SESSION_ROUTE_PATH = '/sessions/:sessionId';
export const FOLLOWUPS_ROUTE_PATH = '/followups';
export const SUGGESTIONS_ROUTE_PATH = '/suggestions';
export const SCHEDULER_ROUTE_PATH = '/scheduler';
export const NEW_SCHEDULE_ROUTE_PATH = '/schedules/new';
export const SCHEDULE_ROUTE_PATH = '/schedules/:scheduleId';
export const GOALS_ROUTE_PATH = '/goals';

export const SETTINGS_ROUTE_PATH = '/settings';
export const SETTINGS_SECTION_ROUTE_PATH = '/settings/:section';
export const SETTINGS_PLUGIN_ROUTE_PATH = '/settings/plugins/:pluginId';
export const SETTINGS_PROJECT_ALIAS_ROUTE_PATH = '/settings/project';

export const TOOLS_ROUTE_PATH = '/extensions';
export const TOOLS_PLUGINS_ROUTE_PATH = '/extensions/plugins';
export const TOOLS_PLUGIN_BROWSE_ROUTE_PATH = '/extensions/plugins/browse';
export const TOOLS_PLUGIN_DETAIL_ROUTE_PATH = '/extensions/plugins/:pluginId';
export const TOOLS_SKILLS_ROUTE_PATH = '/extensions/skills';
export const TOOLS_MCP_ROUTE_PATH = '/extensions/mcp';
export const TOOLS_HUB_PAGE_ROOT_ROUTE_PATH = '/extensions/pages/:pluginId/:pageId';
export const TOOLS_HUB_PAGE_ROUTE_PATH = '/extensions/pages/:pluginId/:pageId/*';

export const PROJECT_ROUTE_PATH = '/projects/:projectId';
export const PROJECT_SETTINGS_ROUTE_PATH = '/projects/:projectId/settings';
export const PROJECT_INBOX_ROUTE_PATH = '/projects/:projectId/inbox';
export const PROJECT_NEW_THREAD_ROUTE_PATH = '/projects/:projectId/threads/new';
export const PROJECT_THREAD_ROUTE_PATH = '/projects/:projectId/threads/:threadId';
export const PROJECT_SESSION_ROUTE_PATH = '/projects/:projectId/sessions/:sessionId';
export const PROJECT_NEW_SCHEDULE_ROUTE_PATH = '/projects/:projectId/schedules/new';
export const PROJECT_SCHEDULE_ROUTE_PATH = '/projects/:projectId/schedules/:scheduleId';
export const PROJECT_MODE_ROUTE_PATH = '/projects/:projectId/:mode';

export const DEFAULT_PLUGIN_PANEL_PATH = 'panel';
export const PLUGIN_PANEL_ROOT_ROUTE_PATH = '/plugins/:pluginId/:panelPath';
export const PLUGIN_PANEL_ROUTE_PATH = '/plugins/:pluginId/:panelPath/*';

export const PROJECT_MODES = [
  'agents',
  'terminals',
  'explorer',
  'skills',
  'library',
  'scheduler',
  'goals',
  'followups',
  'feed'
] as const;

export type ProjectMode = (typeof PROJECT_MODES)[number];

export const PROJECT_MODE_SET = new Set<string>(PROJECT_MODES);

/** First path segments under `/projects/:id/` that are not project-view modes. */
export const PROJECT_VIEW_RESERVED_SEGMENTS = new Set([
  'settings',
  'inbox',
  'history',
  'threads',
  'sessions',
  'schedules'
]);

export interface PluginPanelRoutePathArgs {
  pluginId: string;
  /** The nav panel's registered path segment (validated: [a-zA-Z0-9_-]+). */
  path: string;
  /** Location inside the panel; segments are encoded, slashes preserved. */
  subPath?: string;
}

export interface IsRoutePathArgs {
  path: string;
}

export interface ResolveRouteHrefArgs {
  currentOrigin: string;
  href: string;
}

export interface RouteHrefResolution {
  path: string;
}

export function getRootRoutePath(): string {
  return APP_ROOT_ROUTE_PATH;
}

export function getHistoryRoutePath(projectId?: string): string {
  return projectId ? `/projects/${encodeURIComponent(projectId)}/history` : HISTORY_ROUTE_PATH;
}

export function getInboxRoutePath(): string {
  return INBOX_ROUTE_PATH;
}

/** The Inbox scoped to one project: the project rail's Inbox. */
export function getProjectInboxRoutePath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/inbox`;
}

export function getAgentsRoutePath(): string {
  return AGENTS_ROUTE_PATH;
}

export function getThreadRoutePath(threadId: string, projectId?: string | null): string {
  if (!projectId) return `/threads/${encodeURIComponent(threadId)}`;
  return `/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}`;
}

export function threadIdFromPath(pathname: string): string | undefined {
  if (pathname === NEW_THREAD_ROUTE_PATH || matchPath(PROJECT_NEW_THREAD_ROUTE_PATH, pathname)) {
    return undefined;
  }
  return (
    matchPath(THREAD_ROUTE_PATH, pathname)?.params.threadId ??
    matchPath(PROJECT_THREAD_ROUTE_PATH, pathname)?.params.threadId
  );
}

export function projectIdFromThreadPath(pathname: string): string | undefined {
  return matchPath(PROJECT_THREAD_ROUTE_PATH, pathname)?.params.projectId;
}

export function getAgentSessionRoutePath(sessionId: string, projectId?: string | null): string {
  if (!projectId) return `/sessions/${encodeURIComponent(sessionId)}`;
  return `/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}`;
}

export function sessionIdFromPath(pathname: string): string | undefined {
  return (
    matchPath(SESSION_ROUTE_PATH, pathname)?.params.sessionId ??
    matchPath(PROJECT_SESSION_ROUTE_PATH, pathname)?.params.sessionId
  );
}

export function projectIdFromSessionPath(pathname: string): string | undefined {
  return matchPath(PROJECT_SESSION_ROUTE_PATH, pathname)?.params.projectId;
}

export function getNewThreadRoutePath(projectId?: string): string {
  if (!projectId) return NEW_THREAD_ROUTE_PATH;
  return `/projects/${encodeURIComponent(projectId)}/threads/new`;
}

export function getFollowUpsRoutePath(): string {
  return FOLLOWUPS_ROUTE_PATH;
}

export function getSuggestionsRoutePath(): string {
  return SUGGESTIONS_ROUTE_PATH;
}

export function getSchedulerRoutePath(): string {
  return SCHEDULER_ROUTE_PATH;
}

export function getScheduleRoutePath(scheduleId: string, projectId?: string | null): string {
  if (!projectId) return `/schedules/${encodeURIComponent(scheduleId)}`;
  return `/projects/${encodeURIComponent(projectId)}/schedules/${encodeURIComponent(scheduleId)}`;
}

export function getNewScheduleRoutePath(projectId?: string | null): string {
  if (!projectId) return NEW_SCHEDULE_ROUTE_PATH;
  return `/projects/${encodeURIComponent(projectId)}/schedules/new`;
}

export function scheduleIdFromPath(pathname: string): string | undefined {
  if (pathname === NEW_SCHEDULE_ROUTE_PATH || matchPath(PROJECT_NEW_SCHEDULE_ROUTE_PATH, pathname)) {
    return undefined;
  }
  return (
    matchPath(SCHEDULE_ROUTE_PATH, pathname)?.params.scheduleId ??
    matchPath(PROJECT_SCHEDULE_ROUTE_PATH, pathname)?.params.scheduleId
  );
}

export function projectIdFromSchedulePath(pathname: string): string | undefined {
  return (
    matchPath(PROJECT_SCHEDULE_ROUTE_PATH, pathname)?.params.projectId ??
    matchPath(PROJECT_NEW_SCHEDULE_ROUTE_PATH, pathname)?.params.projectId
  );
}

export function getGoalsRoutePath(): string {
  return GOALS_ROUTE_PATH;
}

export function getSettingsRoutePath(section?: string, anchor?: string): string {
  const base =
    section === undefined || section === ''
      ? SETTINGS_ROUTE_PATH
      : `/settings/${encodeURIComponent(section)}`;
  if (!anchor) return base;
  return `${base}#${encodeURIComponent(anchor)}`;
}

/** Canonical plugin configuration destination, independent of the management hub. */
export function getPluginSettingsRoutePath(pluginId: string, params: Record<string, string> = {}): string {
  const query = new URLSearchParams(params).toString();
  return `/settings/plugins/${encodeURIComponent(pluginId)}${query ? `?${query}` : ''}`;
}

/** Saved Configure/setup links remain valid. Keep plugin-owned query parameters. */
export function legacyPluginSettingsRoute(location: { pathname: string; search: string; hash: string }): string | null {
  const match = matchPath(TOOLS_PLUGIN_DETAIL_ROUTE_PATH, location.pathname);
  const params = new URLSearchParams(location.search);
  if (!match?.params.pluginId || (location.hash !== '#plugin-configure' && !params.has('setting'))) return null;
  params.delete('view');
  if (!params.has('area')) params.set('area', params.has('setting') || !params.has('setup') ? 'configuration' : 'plugin');
  const target = getPluginSettingsRoutePath(decodeRouteParam(match.params.pluginId));
  return `${target}?${params.toString()}${location.hash}`;
}

export function getProjectSettingsRoutePath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/settings`;
}

export function getProjectRoutePath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}`;
}

export function getProjectModeRoutePath(projectId: string, mode: string): string {
  if (mode === 'agents') return getProjectRoutePath(projectId);
  return `/projects/${encodeURIComponent(projectId)}/${encodeURIComponent(mode)}`;
}

/** Undo `encodeURIComponent` on a route param. React Router leaves `%3A` encoded. */
export function decodeRouteParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * True on Extensions and every canonical route nested under it.
 */
export function isExtensionsRoutePath(pathname: string): boolean {
  return (
    pathname === TOOLS_ROUTE_PATH ||
    matchPath(`${TOOLS_ROUTE_PATH}/*`, pathname) !== null
  );
}

export function isSettingsRoutePath(pathname: string): boolean {
  return (
    pathname === SETTINGS_ROUTE_PATH ||
    matchPath(`${SETTINGS_ROUTE_PATH}/*`, pathname) !== null
  );
}

export function isProjectInboxRoutePath(pathname: string): boolean {
  return matchPath(PROJECT_INBOX_ROUTE_PATH, pathname) !== null;
}

export function isProjectRoutePath(pathname: string): boolean {
  return (
    matchPath(PROJECT_ROUTE_PATH, pathname) !== null ||
    matchPath(`${PROJECT_ROUTE_PATH}/*`, pathname) !== null
  );
}

export function getSkillsRoutePath(): string {
  return TOOLS_SKILLS_ROUTE_PATH;
}

export function getMcpRoutePath(): string {
  return TOOLS_MCP_ROUTE_PATH;
}

export function getPluginsRoutePath(): string {
  return TOOLS_PLUGINS_ROUTE_PATH;
}

export function getPluginBrowseRoutePath(): string {
  return TOOLS_PLUGIN_BROWSE_ROUTE_PATH;
}

export function getPluginDetailRoutePath(
  pluginId: string,
  options?: { view?: 'installed' }
): string {
  const path = `${TOOLS_PLUGINS_ROUTE_PATH}/${encodeURIComponent(pluginId)}`;
  return options?.view === 'installed' ? `${path}?view=installed` : path;
}

export function getExtensionsTabRoutePath(
  tab: 'marketplace' | 'installed' | 'skills' | 'mcp' | 'page',
  pluginId?: string | null
): string {
  switch (tab) {
    case 'marketplace':
      return TOOLS_PLUGIN_BROWSE_ROUTE_PATH;
    case 'installed':
      return pluginId ? getPluginDetailRoutePath(pluginId, { view: 'installed' }) : TOOLS_PLUGINS_ROUTE_PATH;
    case 'skills':
      return TOOLS_SKILLS_ROUTE_PATH;
    case 'mcp':
      return TOOLS_MCP_ROUTE_PATH;
    case 'page':
      return TOOLS_PLUGINS_ROUTE_PATH;
  }
}

export function getExtensionsHubPageRoutePath({
  pluginId,
  pageId,
  subPath
}: {
  pluginId: string;
  pageId: string;
  subPath?: string;
}): string {
  const root = `/extensions/pages/${encodeURIComponent(pluginId)}/${encodeURIComponent(pageId)}`;
  if (subPath === undefined || subPath === '') return root;
  const encoded = subPath
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return encoded.length > 0 ? `${root}/${encoded}` : root;
}

export function getPluginPanelRoutePath({
  pluginId,
  path,
  subPath
}: PluginPanelRoutePathArgs): string {
  const root = `/plugins/${encodeURIComponent(pluginId)}/${encodeURIComponent(path)}`;
  if (subPath === undefined || subPath === '') return root;
  const encoded = subPath
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return encoded.length > 0 ? `${root}/${encoded}` : root;
}

const GLOBAL_NAV_PATHS: Record<string, string> = {
  home: APP_ROOT_ROUTE_PATH,
  inbox: INBOX_ROUTE_PATH,
  'conversation-history': HISTORY_ROUTE_PATH,
  agents: AGENTS_ROUTE_PATH,
  followups: FOLLOWUPS_ROUTE_PATH,
  suggestions: SUGGESTIONS_ROUTE_PATH,
  scheduler: SCHEDULER_ROUTE_PATH,
  extensions: TOOLS_ROUTE_PATH,
  settings: SETTINGS_ROUTE_PATH,
  projects: APP_ROOT_ROUTE_PATH,
  goals: GOALS_ROUTE_PATH
};

/**
 * Map a shell nav id to its canonical path. Module ids become plugin-panel URLs.
 * `projects` without a project falls back to the app root — callers that have a
 * project should use {@link getProjectModeRoutePath}.
 */
export function getNavRoutePath(nav: string): string {
  const known = GLOBAL_NAV_PATHS[nav];
  if (known !== undefined) return known;
  return getPluginPanelRoutePath({ pluginId: nav, path: DEFAULT_PLUGIN_PANEL_PATH });
}

export function getSettingsTabRoutePath(tab: string, projectId?: string | null): string {
  if (tab === 'project') {
    return projectId ? getProjectSettingsRoutePath(projectId) : SETTINGS_PROJECT_ALIAS_ROUTE_PATH;
  }
  return getSettingsRoutePath(tab);
}

const baseRoutePatterns: readonly string[] = [
  APP_ROOT_ROUTE_PATH,
  INBOX_ROUTE_PATH,
  HISTORY_ROUTE_PATH,
  PROJECT_HISTORY_ROUTE_PATH,
  AGENTS_ROUTE_PATH,
  NEW_THREAD_ROUTE_PATH,
  THREAD_ROUTE_PATH,
  SESSION_ROUTE_PATH,
  FOLLOWUPS_ROUTE_PATH,
  SUGGESTIONS_ROUTE_PATH,
  SCHEDULER_ROUTE_PATH,
  NEW_SCHEDULE_ROUTE_PATH,
  SCHEDULE_ROUTE_PATH,
  GOALS_ROUTE_PATH,
  SETTINGS_ROUTE_PATH,
  SETTINGS_SECTION_ROUTE_PATH,
  SETTINGS_PLUGIN_ROUTE_PATH,
  SETTINGS_PROJECT_ALIAS_ROUTE_PATH,
  TOOLS_ROUTE_PATH,
  TOOLS_PLUGINS_ROUTE_PATH,
  TOOLS_PLUGIN_BROWSE_ROUTE_PATH,
  TOOLS_PLUGIN_DETAIL_ROUTE_PATH,
  TOOLS_SKILLS_ROUTE_PATH,
  TOOLS_MCP_ROUTE_PATH,
  TOOLS_HUB_PAGE_ROOT_ROUTE_PATH,
  TOOLS_HUB_PAGE_ROUTE_PATH,
  PROJECT_ROUTE_PATH,
  PROJECT_SETTINGS_ROUTE_PATH,
  PROJECT_INBOX_ROUTE_PATH,
  PROJECT_NEW_THREAD_ROUTE_PATH,
  PROJECT_THREAD_ROUTE_PATH,
  PROJECT_SESSION_ROUTE_PATH,
  PROJECT_NEW_SCHEDULE_ROUTE_PATH,
  PROJECT_SCHEDULE_ROUTE_PATH,
  PROJECT_MODE_ROUTE_PATH,
  PLUGIN_PANEL_ROOT_ROUTE_PATH,
  PLUGIN_PANEL_ROUTE_PATH
];

export const ROUTE_PATTERNS = baseRoutePatterns;

const ABSOLUTE_HTTP_URL_PATTERN = /^https?:\/\//iu;

function stripPathSuffix(path: string): string {
  const queryIndex = path.indexOf('?');
  const hashIndex = path.indexOf('#');
  const suffixIndex =
    queryIndex === -1
      ? hashIndex
      : hashIndex === -1
        ? queryIndex
        : Math.min(queryIndex, hashIndex);
  return suffixIndex === -1 ? path : path.slice(0, suffixIndex);
}

export function isRoutePath({ path }: IsRoutePathArgs): boolean {
  const pathname = stripPathSuffix(path);
  return ROUTE_PATTERNS.some((pattern) => matchPath(pattern, pathname) !== null);
}

export function resolveRouteHref({
  currentOrigin,
  href
}: ResolveRouteHrefArgs): RouteHrefResolution | null {
  if (
    href.length === 0 ||
    href.startsWith('//') ||
    (!href.startsWith('/') && !ABSOLUTE_HTTP_URL_PATTERN.test(href))
  ) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(href, currentOrigin);
  } catch {
    return null;
  }

  if (url.origin !== currentOrigin || !isRoutePath({ path: url.pathname })) {
    return null;
  }

  return {
    path: `${url.pathname}${url.search}${url.hash}`
  };
}

export function getLocationRoutePath(location: {
  pathname: string;
  search: string;
  hash: string;
}): string {
  return `${location.pathname}${location.search}${location.hash}`;
}
