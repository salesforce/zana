import { fixedNavShortcutKey } from '../lib/keyboard-shortcut-settings.js';
import { History } from 'lucide-react';
import { useConversationHistory } from './history/history-store.js';
import { navPanelListsInSidebar, type PluginNavPanelRegistration, type PluginSidebarSectionProps } from '@zana-ai/zcc-plugin-sdk';
import { useMemo, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Blocks,
  Bot,
  Clock,
  Inbox,
  MessageCircleQuestion,
  Sparkles,
  SquarePen,
  type LucideIcon
} from 'lucide-react';
import {
  useUi,
  useData,
  useUnreadInboxCount,
  useEnabledSchedulerCount,
  useRunningSchedulerCount,
  useAgentNavCounts,
  type NavId
} from '../store.js';
import { resolveIcon } from '../lib/resolveIcon.js';
import { DEFAULT_PLUGIN_PANEL_PATH, getNavRoutePath, getThreadRoutePath } from '../lib/route-paths.js';
import { hrefForPluginNavPanel, pluginSidebarPanelHref } from '../plugins/plugin-nav-href.js';
import { inlineProfileBotPanels } from '../lib/profile-destinations.js';
import { useMergedModules } from '../modules/index.js';
import { useAppSettingsRouteMemory } from '../hooks/useAppSettingsRouteMemory.js';
import { useRouteState } from '../hooks/useRouteState.js';
import { ProjectsList } from './listpane/ProjectsList.js';
import { useMobileNavDismiss } from './mobile-nav-context.js';
import { defaultGlobalSidebarOrder, NATIVE_PINNED_BOTS_ID, PINNED_SIDEBAR_NAV_IDS, PROJECTS_SECTION_SORT_ID } from './sidebarNavOrder.js';
import {
  GLOBAL_NAV_ORDER_KEY
} from './sidebarSortable.js';
import {
  SidebarCountBadge,
  SidebarRail,
  type ProfileRailPreferences,
  type SidebarRailItem
} from './SidebarRail.js';
import { listNavPanels, subscribePluginSlots } from '../plugins/plugin-slots.js';
import { PluginSlotBoundary } from '../plugins/PluginSlotBoundary.js';
import type { PaneContent } from '../lib/split-layout/types.js';

interface NavEntry {
  id: NavId;
  label: string;
  icon: LucideIcon;
}

const homeNavItem: NavEntry = { id: 'home', label: 'New Chat', icon: SquarePen };
const inboxNavItem: NavEntry = { id: 'inbox', label: 'Inbox', icon: Inbox };
const agentsNavItem: NavEntry = { id: 'agents', label: 'Agents', icon: Bot };
const schedulerNavItem: NavEntry = { id: 'scheduler', label: 'Scheduler', icon: Clock };

// Next Steps launcher (afl-03) — opt-in via AppConfig.suggestionsEnabled. The
// nav id stays 'suggestions' (stable internal id); only the label is user-facing.
// Slots in right after Inbox (its sibling surface).
const suggestionsNavItem: NavEntry = { id: 'suggestions', label: 'Next Steps', icon: Sparkles };
// Global (cross-project) Follow-ups — same experimental gate as the
// project-scoped workspace mode (AppConfig.followUpsEnabled); 'followups' was
// already a valid CoreNavId (for the scoped mode) but had no top-level panel
// until now. Slots in right after Inbox, alongside its sibling launchers.
const followupsNavItem: NavEntry = { id: 'followups', label: 'Follow-ups', icon: MessageCircleQuestion };

// Plugins / Skills / MCP live on the focused Extensions workspace (not
// Settings). Extensions itself is a content/discovery destination (browse +
// install, the VSCode-style store), so it earns a system-level rail entry
// alongside Settings.
const extensionsNavItem: NavEntry = { id: 'extensions', label: 'Plugins', icon: Blocks };

/** Core destinations that stay full-main (no split-pane drag payload). */
const NON_SPLITTABLE_NAV_IDS = new Set<string>([
  'extensions',
  'settings',
  'suggestions',
  'followups',
  'projects',
  'goals'
]);

function PluginSidebarSection({ panel, Section, active, to, id, viewProfileId, ...sectionProps }: {
  panel: PluginNavPanelRegistration;
  Section: NonNullable<PluginNavPanelRegistration['experimental_sidebarSection']>;
  active: boolean;
  to: string;
  id: string;
  viewProfileId?: string;
} & Pick<PluginSidebarSectionProps, 'dragHandle' | 'onNavigate' | 'viewBotPins'>) {
  const { threadId, pluginSubPath } = useRouteState();
  const navigate = useNavigate();
  const label = `Open ${panel.title} panel`;
  function openThread(id: string) {
    const to = getThreadRoutePath(id);
    if (viewProfileId) void navigate(to, { state: { viewProfileId } });
    else void navigate(to);
  }
  return <PluginSlotBoundary pluginId={panel.pluginId} generation={panel.generation}>
    <Section {...sectionProps} activeThreadId={threadId} openThread={openThread}
      activePanelSubPath={active ? pluginSubPath : undefined}
      openPanel={subPath => {
        const target = pluginSidebarPanelHref(panel, subPath);
        if (!target) return;
        let prevented = false;
        sectionProps.onNavigate?.({ preventDefault: () => { prevented = true; } });
        if (!prevented) void navigate(target, { state: viewProfileId ? { viewProfileId } : undefined });
      }}
      panelLink={<Link to={to} state={viewProfileId ? { viewProfileId } : undefined}
        aria-current={active ? 'page' : undefined}
        data-sidebar-nav-id={id} onClick={sectionProps.onNavigate}>
        {label}
      </Link>} />
  </PluginSlotBoundary>;
}

type SidebarView = {
  id: string;
  ids?: ReadonlyMap<string, string>;
  viewBotPinsFor?: (contributorId: string) => PluginSidebarSectionProps['viewBotPins'];
};

export function useSidebarItems(railVariant: 'expanded' | 'rail', profile?: SidebarView) {
  const route = useRouteState();
  const { nav, pluginPanelPath } = route;
  const savedCollapsed = useUi((s) => s.sidebarCollapsed);
  const mobile = !!useMobileNavDismiss();
  const collapsed = savedCollapsed && !mobile;
  const rail = railVariant === 'rail' && !mobile;
  const unreadInbox = useUnreadInboxCount();
  const enabledSchedules = useEnabledSchedulerCount();
  const runningSchedules = useRunningSchedulerCount();
  const agentCounts = useAgentNavCounts();
  const suggestionsEnabled = useData((s) => s.suggestionsEnabled);
  const followUpsEnabled = useData((s) => s.followUpsEnabled);
  const routeMemory = useAppSettingsRouteMemory();
  const modules = useMergedModules();
  const navPanels = useSyncExternalStore(subscribePluginSlots, listNavPanels, listNavPanels);
  const pluginIds = useMemo(
    () => new Set(navPanels.map((panel) => panel.pluginId)),
    [navPanels]
  );
  const pluginPanels = useMemo(
    () => navPanels.filter((panel) => navPanelListsInSidebar(panel.placement)),
    [navPanels]
  );
  const inlineBotPanels = useMemo(() => new Set(inlineProfileBotPanels(navPanels)), [navPanels]);
  const extraItems = useMemo(() => {
    const extras: NavEntry[] = [];
    if (followUpsEnabled) extras.push(followupsNavItem);
    if (suggestionsEnabled) extras.push(suggestionsNavItem);
    return extras;
  }, [followUpsEnabled, suggestionsEnabled]);
  // Built-ins and legacy disk modules with a real panel keep a rail shortcut.
  // Plugin navPanels are listed separately so every path is reachable. A
  // plugin-app load error must not grow a fake panel — those stay off this list.
  const moduleNavItems: NavEntry[] = modules
    .filter((module) =>
      !!module.panel &&
      !('loadError' in module && (module as { loadError?: string }).loadError) &&
      module.placement !== 'settings' &&
      module.projectTab?.global !== false &&
      !pluginIds.has(module.id)
    )
    .map((module) => ({
      id: module.id,
      label: module.title,
      icon: resolveIcon(module.icon)
    }));

  const toRow = (item: NavEntry, mobileGroup?: 'featured' | 'tools'): SidebarRailItem => {
    const Icon = item.icon;
    const showBadge = item.id === 'inbox' && unreadInbox > 0;
    // Scheduler badge only appears when a scheduled agent is running right now;
    // it shows that live count in gold and adds a pulsing dot on the icon so
    // the "running" state reads at a glance. An armed-but-idle schedule shows
    // no badge.
    const isScheduler = item.id === 'scheduler';
    const isAgents = item.id === 'agents';
    const running = (isScheduler && runningSchedules > 0) || (isAgents && agentCounts.active > 0);
    const scheduleTitle = `${runningSchedules} running · ${enabledSchedules} scheduled`;
    const agentsTitle =
      agentCounts.blocked > 0
        ? `${agentCounts.active} active · ${agentCounts.blocked} need you`
        : `${agentCounts.active} active`;
    let badge: ReactNode;
    if (showBadge) {
      badge = (
        <SidebarCountBadge
          count={unreadInbox}
          label={`${unreadInbox} unread`}
          title={`${unreadInbox} unread`}
        />
      );
    } else if (isScheduler && running) {
      badge = (
        <SidebarCountBadge
          count={runningSchedules}
          label={scheduleTitle}
          title={scheduleTitle}
          kind="running"
        />
      );
    } else if (isAgents && agentCounts.active > 0) {
      badge = (
        <SidebarCountBadge
          count={agentCounts.active}
          label={agentsTitle}
          title={agentsTitle}
          kind={agentCounts.blocked > 0 ? 'blocked' : 'running'}
        />
      );
    }
    const splitContent: PaneContent | undefined =
      item.id === 'home'
        ? { kind: 'home' }
        : item.id === 'inbox'
          ? { kind: 'inbox' }
          : item.id === 'agents'
            ? { kind: 'agents' }
            : item.id === 'scheduler'
              ? { kind: 'scheduler' }
              : NON_SPLITTABLE_NAV_IDS.has(item.id)
                ? undefined
                : {
                    kind: 'plugin-panel',
                    pluginId: item.id,
                    panelPath: DEFAULT_PLUGIN_PANEL_PATH,
                    subPath: ''
                  };
    return {
      kind: 'row',
      id: item.id,
      label: item.label,
      mobileGroup,
      icon: <Icon size={16} strokeWidth={1.7} aria-hidden="true" />,
      to: item.id === 'extensions' ? routeMemory.toolsRoutePath : getNavRoutePath(item.id),
      testId: `nav-${item.id}`,
      active: nav === item.id,
      running,
      badge,
      splitContent,
      command: item.id === 'home' ? 'thread.new' : undefined,
      fixedShortcutKey: fixedNavShortcutKey(item.id),
      title: collapsed || rail
        ? running
          ? `${item.label} — ${isAgents ? agentsTitle : scheduleTitle}`
          : item.label
        : undefined
    };
  };

  const items: SidebarRailItem[] = [
    { kind: 'row', id: 'conversation-history', label: 'History', icon: <History size={16} />,
      to: '#', testId: 'nav-conversation-history', active: false,
      onClick: (event) => { event.preventDefault(); useConversationHistory.getState().open(undefined); } },
    toRow(homeNavItem, 'featured'),
    toRow(inboxNavItem),
    ...extraItems.map((item) => toRow(item, 'tools')),
    toRow(agentsNavItem, 'featured'),
    toRow(schedulerNavItem, 'tools'),
    toRow(extensionsNavItem, 'tools'),
    ...moduleNavItems.map((item) => toRow(item, 'tools')),
    ...pluginPanels.map((panel): SidebarRailItem => {
      const path = panel.path ?? panel.id;
      const Icon = resolveIcon(panel.icon);
      const Accessory = panel.experimental_sidebarAccessory;
      const Section = panel.experimental_sidebarSection;
      const id = `${panel.pluginId}/${path}`;
      const to = hrefForPluginNavPanel(panel.pluginId, path);
      const active = nav === panel.pluginId && (pluginPanelPath === path || pluginPanelPath === null);
      return {
        kind: 'row',
        id,
        label: panel.title,
        mobileGroup: 'tools',
        icon: <Icon size={16} strokeWidth={1.7} aria-hidden="true" />,
        to,
        testId: `nav-${id}`,
        active,
        expandedSection: Section ? <PluginSidebarSection key={panel.generation} panel={panel} Section={Section} active={active} to={to}
          id={profile?.ids?.get(id) ?? id} viewProfileId={profile?.id}
          viewBotPins={inlineBotPanels.has(panel) ? profile?.viewBotPinsFor?.(panel.pluginId) : undefined} /> : undefined,
        title: collapsed || rail ? panel.title : undefined,
        badge: Accessory ? (
          <PluginSlotBoundary pluginId={panel.pluginId} generation={panel.generation}>
            <Accessory />
          </PluginSlotBoundary>
        ) : undefined,
        splitContent: {
          kind: 'plugin-panel',
          pluginId: panel.pluginId,
          panelPath: path,
          subPath: ''
        }
      };
    }),
    {
      kind: 'section',
      id: PROJECTS_SECTION_SORT_ID,
      node: <ProjectsList placement="sidebar" />
    }
  ];
  const byId = new Map(items.map(item => [item.id, item]));
  const order = defaultGlobalSidebarOrder(moduleNavItems.map(item => item.id), pluginPanels);
  return { items: order.flatMap(id => byId.get(id) ?? []), collapsed };
}

export function Sidebar({ railVariant = 'expanded', profileNavigation, profileBotFallback, profile }: {
  profileBotFallback?: ReactElement;
  profile?: SidebarView;
  railVariant?: 'expanded' | 'rail';
  profileNavigation?: ProfileRailPreferences;
} = {}) {
  const { items, collapsed } = useSidebarItems(railVariant, profile);
  if (profileBotFallback) items.push({ kind: 'section', id: NATIVE_PINNED_BOTS_ID, label: 'Pinned bots', icon: <Bot size={16} />, node: profileBotFallback });

  // The shell owns the single persistent toggle. Returning no rail removes the
  // navigation column while its fixed trigger stays available above the shell.
  if (collapsed) return null;

  return (
    <SidebarRail
      className="sidebar sidebar--global"
      data-sidebar="sidebar"
      navAriaLabel="Main navigation"
      storageKey={GLOBAL_NAV_ORDER_KEY}
      pinnedIds={profileNavigation ? [] : PINNED_SIDEBAR_NAV_IDS}
      trailingIds={profileBotFallback ? [NATIVE_PINNED_BOTS_ID] : []}
      profileNavigation={profileNavigation}
      items={items}
      railVariant={railVariant}
    />
  );
}
