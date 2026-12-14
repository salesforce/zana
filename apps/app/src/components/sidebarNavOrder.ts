import { arrayMove } from '@dnd-kit/sortable';
import { navPanelListsInSidebar, type PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';

export const PINNED_SIDEBAR_NAV_IDS = ['inbox'] as const;

/** Retired collapsible collection; saved orders map this onto the Agents row. */
export const LEGACY_AGENTS_SECTION_ID = 'sidebar-section:agents';
/** Pre-rename Projects section id; saved orders map this onto the new id. */
export const LEGACY_WORKSPACES_SECTION_ID = 'sidebar-section:workspaces';
export const PROJECTS_SECTION_SORT_ID = 'sidebar-section:projects';
export const PROFILE_PROJECTS_ID = 'collection:projects';
export const NATIVE_PINNED_BOTS_ID = 'profile-pinned-bots';

/** Both the live rail and an unsaved Engineering view use this insertion order for new items. */
export function defaultGlobalSidebarOrder(moduleIds: readonly string[], panels: readonly PluginNavPanelRegistration[]): string[] {
  const pluginRows = panels.filter(panel => navPanelListsInSidebar(panel.placement)).sort(
    (a, b) => Number(!!a.experimental_sidebarSection) - Number(!!b.experimental_sidebarSection)
  );
  return ['home', 'inbox', 'conversation-history', 'followups', 'suggestions', 'agents', 'scheduler', 'extensions',
    ...moduleIds, ...pluginRows.map(panel => panel.pluginId + '/' + (panel.path ?? panel.id)), NATIVE_PINNED_BOTS_ID,
    PROJECTS_SECTION_SORT_ID];
}
export function isProjectsSection(id: string): boolean {
  return id === PROJECTS_SECTION_SORT_ID || id === PROFILE_PROJECTS_ID;
}
/** Bottom-of-rail Project session tree on the focused-project nav. Always last. */
export const PROJECT_SESSIONS_SECTION_SORT_ID = 'sidebar-section:project-sessions';
export const TRAILING_PROJECT_NAV_IDS = [PROJECT_SESSIONS_SECTION_SORT_ID] as const;

function canonicalizeSidebarNavId(id: string, available: Set<string>): string {
  if (id === LEGACY_AGENTS_SECTION_ID && available.has('agents')) return 'agents';
  if (id === LEGACY_WORKSPACES_SECTION_ID && available.has(PROJECTS_SECTION_SORT_ID)) {
    return PROJECTS_SECTION_SORT_ID;
  }
  return id;
}

/** Keep a saved order valid as optional features and extensions come and go.
 *  Unseen ids insert before the next already-placed neighbor from `availableIds`
 *  so a new plugin rail lands above Projects, not under it.
 *  `trailingIds` (the focused-project session tree) always stay last.
 */
export function normalizeSidebarNavOrder(
  value: unknown,
  availableIds: readonly string[],
  pinnedIds: readonly string[] = PINNED_SIDEBAR_NAV_IDS,
  trailingIds: readonly string[] = []
): string[] {
  const available = new Set(availableIds);
  const pinned = pinnedIds.filter((id) => available.has(id));
  const newChatFirst = !Array.isArray(value) || !value.includes('home') || !value.includes('inbox') || value[0] === 'home';
  if (newChatFirst && pinned[0] === 'inbox' && available.has('home')) {
    pinned.unshift('home');
  }
  const pinnedSet = new Set(pinned);
  const trailingSet = new Set(trailingIds.filter((id) => available.has(id)));
  const seen = new Set<string>();
  const order: string[] = [...pinned];
  for (const id of pinned) seen.add(id);
  if (Array.isArray(value)) {
    for (const raw of value) {
      if (typeof raw !== 'string') continue;
      const id = canonicalizeSidebarNavId(raw, available);
      if (!available.has(id) || pinnedSet.has(id) || trailingSet.has(id) || seen.has(id)) continue;
      seen.add(id);
      order.push(id);
    }
  }
  for (const id of availableIds) {
    if (seen.has(id) || trailingSet.has(id)) continue;
    const at = availableIds.indexOf(id);
    const nextKnown = availableIds.slice(at + 1).find((candidate) => seen.has(candidate) && !trailingSet.has(candidate));
    if (nextKnown) {
      order.splice(order.indexOf(nextKnown), 0, id);
    } else {
      order.push(id);
    }
    seen.add(id);
  }
  for (const id of trailingIds) {
    if (!available.has(id) || seen.has(id)) continue;
    order.push(id);
    seen.add(id);
  }
  return order;
}

export function reorderSidebarNavItems(
  order: readonly string[],
  activeId: string,
  overId: string,
  pinnedIds: readonly string[] = PINNED_SIDEBAR_NAV_IDS,
  trailingIds: readonly string[] = []
): string[] {
  const pinned = new Set(pinnedIds);
  const trailing = new Set(trailingIds);
  if (activeId === 'home') pinned.delete('inbox');
  else if (pinned.has('inbox') && order[0] === 'home') pinned.add('home');
  if (pinned.has(activeId) || pinned.has(overId)) return [...order];
  if (trailing.has(activeId) || trailing.has(overId)) return [...order];
  const from = order.indexOf(activeId);
  const to = order.indexOf(overId);
  if (from < 0 || to < 0 || from === to) return [...order];
  const next = arrayMove([...order], from, to);
  if (trailing.size === 0) return next;
  const middle = next.filter((id) => !trailing.has(id));
  const tail = trailingIds.filter((id) => next.includes(id));
  return [...middle, ...tail];
}
