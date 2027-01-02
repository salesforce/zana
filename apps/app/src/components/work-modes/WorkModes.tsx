import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Check, ChevronDown, Copy, LayoutGrid, Settings2, SlidersHorizontal, Store, Wrench } from 'lucide-react';
import { DndContext } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useRouteState } from '../../hooks/useRouteState.js';
import { basicPageDestination, isBasicShortcut } from '../../lib/basic-view-page.js';
import { basicConversationsSection, orderBasicSidebarItems } from '../../lib/basic-sidebar-layout.js';
import { resolveIcon } from '../../lib/resolveIcon.js';
import { getPluginDetailRoutePath, getPluginPanelRoutePath } from '../../lib/route-paths.js';
import { DEFAULT_VIEW, PROFILE_MARKETPLACE, profileCatalogue, saveViewProfile, setDefaultView, setViewHidden } from '../../lib/view-profiles.js';
import { PluginSlotBoundary } from '../../plugins/PluginSlotBoundary.js';
import { destinationLabels } from '../../lib/profile-destination-labels.js';
import { layoutDestinations } from '../../lib/profile-destinations.js';
import { PluginSidebarSection, useSidebarItems } from '../Sidebar.js';
import { useMobileNavDismiss } from '../mobile-nav-context.js';
import { SidebarNavRow, SidebarRail, type SidebarRailItem } from '../SidebarRail.js';
import { SortableNavItem, SortableSidebarSection, useSortableSidebarNav } from '../sidebarSortable.js';
import { SidebarCollectionDivider } from '../sidebar/SidebarCollectionDivider.js';
import { PrimaryAssistantRailHeader } from '../sidebar/PrimaryAssistantShortcut.js';
import { ViewManager } from './ViewManager.js';
import { ProfileBotsSection, profileBotsSectionKey } from './ProfileBots.js';
import { createAuthoredViewPage, getAuthoredViewPage, launchViewPageBuild, listAuthoredViewPages } from '../../lib/view-page-authoring.js';
import { product } from '../../lib/product-client.js';
import type { PageBuilder } from './use-view-page-build.js';
import { MAX_PROFILE_BOT_PINS } from '@zana-ai/zcc-domain';
import { resolveProfileBotPins } from '../../lib/profile-bots.js';
import type { PluginSidebarSectionProps } from '@zana-ai/zcc-plugin-sdk';
import { ProfileEditor } from './ProfileEditor.js';
import type { ProfileShell } from './use-view-profiles.js';
import './work-modes.css';
export { useWorkModes } from './use-view-profiles.js';

export function WorkModeMenu(shell: ProfileShell & { onNavigate?: () => void }) {
  const { profile, profiles, select, modes } = shell;
  const menu = useRef<HTMLDetailsElement>(null);
  const navigate = useNavigate();
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false;
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);
  function close() {
    if (menu.current) { menu.current.open = false; menu.current.querySelector('summary')?.focus(); }
  }
  const iconFor = (provider: string) => {
    const mode = modes.find(row => row.key === provider);
    return mode ? resolveIcon(mode.panel.icon) : LayoutGrid;
  };
  const ActiveIcon = iconFor(profile.provider);
  const hiddenCount = profiles.filter(item => shell.hiddenProfiles.has(item.id)).length;
  return <details className="work-mode-switch" ref={menu} onKeyDown={event => {
      if (event.key === 'Escape' && menu.current?.open) { event.preventDefault(); event.stopPropagation(); close(); }
    }}>
      <summary aria-label={`View: ${profile.name}`} title="Switch view">
        <ActiveIcon size={14} aria-hidden="true" /><span className="work-mode-kind" aria-hidden="true">View</span><span>{profile.name}</span><ChevronDown size={12} aria-hidden="true" />
      </summary>
      <div className="work-mode-choices" aria-label="Views">
        <div className="work-mode-label">Views</div>
        <div className="work-mode-options">{profiles.filter(item => !shell.hiddenProfiles.has(item.id)).map(item => {
          const Icon = iconFor(item.provider);
          return <button key={item.id} type="button" aria-label={item.name} aria-current={item.id === profile.id ? 'page' : undefined}
            onClick={() => { if (item.id !== profile.id) select(item); close(); shell.onNavigate?.(); }}>
            <Icon size={15} aria-hidden="true" /><span>{item.name}</span>
            {item.id === shell.defaultId && item.id !== DEFAULT_VIEW.id && <small>Opens on startup</small>}
            {item.id === profile.id && <Check size={14} aria-hidden="true" />}
          </button>;
        })}</div>
        <div className="work-mode-menu-actions">
          <button type="button" onClick={() => { close(); shell.setEditor('manage'); shell.onNavigate?.(); }}>
            <Settings2 size={15} aria-hidden="true" />Manage Views
            {hiddenCount > 0 && <small>{hiddenCount} hidden</small>}
          </button>
          <button type="button" onClick={() => { close(); shell.setEditor('customize'); shell.onNavigate?.(); }}><SlidersHorizontal size={15} />Customize view</button>
          <button type="button" onClick={() => { close(); shell.setEditor('duplicate'); shell.onNavigate?.(); }}><Copy size={15} />Duplicate view</button>
          <button type="button" onClick={() => { close(); void navigate(PROFILE_MARKETPLACE); shell.onNavigate?.(); }}><Store size={15} />Browse views</button>
        </div>
      </div>
    </details>;
}

const pageBuilder: PageBuilder = {
  list: listAuthoredViewPages, get: getAuthoredViewPage, create: createAuthoredViewPage, launch: launchViewPageBuild,
  async threadStatus(id, projectId) {
    const { thread } = await product.threads.get(id);
    return thread.projectId === projectId && typeof thread.status === 'string' ? thread.status : undefined;
  },
};

export function WorkModeEditor(shell: ProfileShell) {
  const { editor, editorProfile, fromManager } = shell;
  const route = useRouteState();
  const navigate = useNavigate();
  const routePageId = editorProfile.id === shell.profile.id && route.pluginPanelPath === 'main'
    ? route.extensionsHubPluginId ?? route.nav : undefined;
  if (editor === 'manage') return <ViewManager profiles={shell.profiles} hiddenProfiles={shell.hiddenProfiles} modes={shell.modes}
    activeId={shell.profile.id} defaultId={shell.defaultId}
    onVisibilityChange={setViewHidden} onSetDefault={setDefaultView} onDelete={shell.remove}
    onCustomize={id => shell.setEditor('customize', id)} onDuplicate={id => shell.setEditor('duplicate', id)}
    onBrowse={() => void navigate(PROFILE_MARKETPLACE)} onClose={shell.closeEditor} />;
  if (!editor) return null;
  return <ProfileEditor key={editorProfile.id + '/' + editor + '/' + fromManager} initial={editorProfile}
    mode={shell.modes.find(mode => mode.key === editorProfile.provider)} destinations={shell.editorDestinations}
    pageBuilder={pageBuilder} routePageId={routePageId} basic={shell.basic}
    basicSections={editor === 'duplicate' ? [] : shell.basicSections}
    layoutSources={shell.layoutSources} copyLayout={shell.copyLayout} modes={shell.modes}
    directory={shell.botDirectory} focusPins={editor === 'pins'} duplicate={editor === 'duplicate'} defaultId={shell.defaultId}
    fromManager={fromManager} onCancel={shell.closeEditor}
    onDelete={fromManager ? undefined : () => shell.remove(editorProfile.id)} onSave={shell.edit} />;
}

export function profileBotSection(shell: ProfileShell) {
  if (!shell.enabled || !shell.botDirectory.providers.length && !shell.profile.pinnedBots?.length) return undefined;
  return <ViewBots key={shell.profile.id} shell={shell} />;
}

export function viewBotPins(shell: ProfileShell, contributorId: string): NonNullable<PluginSidebarSectionProps['viewPins']> {
  const { profile, botDirectory: directory } = shell;
  const pins = resolveProfileBotPins(profile, directory);
  const directoryReady = !directory.loading && directory.errors.length === 0;
  return {
    ids: pins.filter(ref => ref.contributorId === contributorId).map(ref => ref.botId),
    canAdd: pins.length < MAX_PROFILE_BOT_PINS && directoryReady,
    edit: () => shell.setEditor('pins'),
    set(botId, pinned) {
      const latest = profileCatalogue().find(row => row.id === profile.id);
      if (!latest || !directoryReady && latest.pinnedBots === undefined) return;
      const existing = resolveProfileBotPins(latest, directory);
      const others = existing.filter(ref => ref.contributorId !== contributorId || ref.botId !== botId);
      if (pinned) {
        if (others.length !== existing.length || existing.length >= MAX_PROFILE_BOT_PINS) return;
        saveViewProfile({ ...latest, pinnedBots: [...existing, { contributorId, botId }] });
      } else if (others.length !== existing.length) {
        saveViewProfile({ ...latest, pinnedBots: others });
      }
    }
  };
}

function ViewBots({ shell, ...controls }: { shell: ProfileShell } & Pick<PluginSidebarSectionProps, 'dragHandle' | 'onNavigate'>) {
  const { profile, botDirectory: directory } = shell;
  const edit = () => shell.setEditor('pins');
  const panel = directory.providers.length === 1 ? directory.providers[0] : undefined;
  if (!panel?.experimental_sidebarSection) return <ProfileBotsSection profile={profile} directory={directory} edit={edit} />;
  const to = getPluginPanelRoutePath({ pluginId: panel.pluginId, path: panel.path ?? panel.id });
  return <PluginSidebarSection {...controls} panel={panel} Section={panel.experimental_sidebarSection}
    active={false} to={to} id="collection:bots" viewProfileId={profile.id} stateKey={profileBotsSectionKey(profile.id)} viewPins={viewBotPins(shell, panel.pluginId)} />;
}

function useWorkModeSidebarItems(shell: ProfileShell, railVariant: 'expanded' | 'rail', basic: boolean) {
  const navigate = useNavigate();
  const location = useLocation();
  const { pluginSubPath } = useRouteState();
  const dismissMobileNav = useMobileNavDismiss();
  const { profile, destinations } = shell;
  const viewState = { viewProfileId: profile.id };
  const nativeIds = new Map(destinations.flatMap(row => row.nativeId ? [[row.nativeId, row.id] as const] : []));
  const pinnedBotsVisible = !basic && destinations.some(row => row.section === 'bots' && row.visible);
  const native = useSidebarItems(railVariant, true, { id: profile.id, ids: nativeIds });
  const nativeItems = new Map(native.items.map(row => [row.id, row]));
  const visibleLabels = destinationLabels(destinations.filter(row => row.visible));
  const rows = basic ? destinations.filter(isBasicShortcut) : destinations;
  const items: SidebarRailItem[] = rows.flatMap((row): SidebarRailItem[] => {
    // The expanded collection already provides its directory links.
    if (!basic && pinnedBotsVisible && shell.botDirectory.providers.some(panel =>
      row.id === 'panel:' + panel.pluginId + '/' + panel.id)) return [];
    const label = visibleLabels.get(row.id) ?? row.label;
    const Icon = resolveIcon(row.icon);
    const icon = <Icon size={16} aria-hidden="true" />;
    if (row.section) {
      let content: ReactElement | undefined;
      if (row.section === 'bots') {
        content = profileBotSection(shell);
      } else if (row.owner) {
        const { panel, href, key } = row.owner;
        const Section = panel.experimental_workMode?.sidebar;
        if (Section) {
          const onPage = location.pathname === href || location.pathname.startsWith(href + '/');
          content = <PluginSlotBoundary pluginId={panel.pluginId} generation={panel.generation}>
            <Section pluginId={panel.pluginId} active={onPage} subPath={onPage ? pluginSubPath : ''} viewProfile={shell.bindingFor(key)}
              openPage={(subPath = '') => {
                if (typeof subPath !== 'string' || subPath.length > 2048 || subPath.split('/').some(part => part === '.' || part === '..')) return;
                void navigate(getPluginPanelRoutePath({ pluginId: panel.pluginId, path: panel.path ?? panel.id, subPath }), { state: viewState });
                dismissMobileNav?.();
              }} />
          </PluginSlotBoundary>;
        }
      }
      return content ? [{ kind: 'section', id: row.id, label, icon, node: content }] : [];
    }
    const item = row.nativeId ? nativeItems.get(row.nativeId) : undefined;
    if (item?.kind === 'section') return [{ ...item, id: row.id, label, icon }];
    if (item?.kind === 'row') return [{ ...item, id: row.id, label, viewProfileId: profile.id,
      title: label === row.label ? item.title : label, to: row.id === 'app:new' && row.href ? row.href : item.to }];
    return [{ kind: 'row', id: row.id, label, icon, to: row.href ?? '#', viewProfileId: profile.id,
      testId: 'profile-nav-' + row.id, active: row.href === location.pathname + location.search }];
  });
  return { items, collapsed: native.collapsed };
}

export function WorkModeSidebar({ shell, railVariant }: { shell: ProfileShell; railVariant: 'expanded' | 'rail' }) {
  const { destinations, profile } = shell;
  const { items, collapsed } = useWorkModeSidebarItems(shell, railVariant, false);
  const saveNavigation = (order: readonly string[], hidden: readonly string[]) => {
    const byId = new Map(destinations.map(row => [row.id, row]));
    const hiddenIds = new Set(hidden);
    const ordered = order.flatMap(id => {
      const row = byId.get(id);
      byId.delete(id);
      return row ? [{ ...row, visible: !hiddenIds.has(id) }] : [];
    });
    shell.saveSidebar({ ...profile, destinations: layoutDestinations([...ordered, ...byId.values()], profile.home) });
  };
  if (collapsed) return null;
  return <SidebarRail className="sidebar sidebar--global work-mode-sidebar" navAriaLabel={profile.name + ' navigation'}
    storageKey={'view-profile/' + profile.id} pinnedIds={[]}
    header={<PrimaryAssistantRailHeader viewId={profile.id} />}
    railVariant={railVariant} items={items} profileNavigation={{
      homeId: profile.home, order: destinations.map(row => row.id), hidden: destinations.filter(row => !row.visible).map(row => row.id),
      customize: () => shell.setEditor('customize'), save: saveNavigation
    }} />;
}

type SidebarSectionInteraction = Pick<PluginSidebarSectionProps, 'dragHandle' | 'onNavigate'>;
export type BasicSidebarSection = {
  id: string;
  render(interaction?: SidebarSectionInteraction): ReactElement;
};

export type BasicSidebarAction = { id: string; node: ReactElement; role?: 'link' };
type BasicListProps = {
  searching: boolean;
  sections: readonly BasicSidebarSection[];
  actions?: readonly BasicSidebarAction[];
};

export function BasicViewSidebarItems({ shell, ...list }: BasicListProps & { shell: ProfileShell }) {
  const { profile, destinations } = shell;
  const { pathname } = useLocation();
  const dismissMobileNav = useMobileNavDismiss();
  const { items } = useWorkModeSidebarItems(shell, 'expanded', true);
  const activePage = basicPageDestination(pathname, destinations)?.id;
  const pages: BasicSidebarAction[] = list.searching ? [] : items.flatMap(item => item.kind === 'row' ? [{
    id: item.id, role: 'link' as const,
    node: <SidebarNavRow label={item.label} icon={item.icon} active={item.id === activePage}
      collapsed={false} to={item.to} viewProfileId={profile.id} badge={item.badge} running={item.running} testId={item.testId}
      disabled={item.disabled} disabledReason={item.disabledReason} onClick={event => {
        if (item.disabled) { event.preventDefault(); return; }
        item.onClick?.(event);
        dismissMobileNav?.();
      }} />,
  }] : []);
  return <BasicOrderedList {...list} pages={pages} scope={'view-profile/' + profile.id}
    order={profile.basicSidebarOrder} save={shell.saveBasicSidebarOrder} />;
}

export function BasicProjectSidebarItems({ projectId, ...list }: BasicListProps & { projectId: string | null }) {
  const scope = 'default/' + (projectId ?? 'global');
  const key = 'zcc.basicSidebarOrder.' + scope;
  const [order, setOrder] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
      return Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : [];
    } catch { return []; }
  });
  return <BasicOrderedList {...list} scope={scope} order={order} save={ids => {
    setOrder(ids);
    try { localStorage.setItem(key, JSON.stringify(ids)); } catch { /* session only */ }
  }} />;
}

function BasicOrderedList({ scope, searching, sections, actions = [], pages = [], order, save }: BasicListProps & {
  scope: string; order?: string[]; save(ids: string[]): void; pages?: readonly BasicSidebarAction[];
}) {
  const dismissMobileNav = useMobileNavDismiss();
  const ordered = orderBasicSidebarItems([...actions, ...pages, ...sections], order);
  const ids = ordered.map(item => item.id);
  const canReorder = !searching && !dismissMobileNav && ids.length > 1;
  const drag = useSortableSidebarNav(scope, ids, [], [], { order: ids, onChange: save });
  const onNavigate: SidebarSectionInteraction['onNavigate'] = event => {
    if (drag.consumeNavClick()) event.preventDefault();
  };
  return <DndContext sensors={drag.sensors} collisionDetection={drag.collisionDetection}
    onDragStart={drag.onDragStart} onDragCancel={drag.onDragCancel} onDragEnd={drag.onDragEnd}>
    <SortableContext items={ids} strategy={verticalListSortingStrategy}>
      {ordered.map(item => 'node' in item ? <div key={item.id} data-basic-sidebar-item={item.id}
        onClickCapture={event => {
          if (drag.consumeNavClick()) { event.preventDefault(); event.stopPropagation(); }
        }}>
        {canReorder ? <SortableNavItem id={item.id} role={item.role}>{item.node}</SortableNavItem> : item.node}
      </div> : <BasicSidebarSectionRow key={item.id} section={item} sortable={canReorder} onNavigate={onNavigate}
        resizeKey={!searching && !dismissMobileNav ? 'basic/' + scope : undefined} />)}
    </SortableContext>
  </DndContext>;
}

function BasicSortableSection({ section, dragHandle, onNavigate }: SidebarSectionInteraction & { section: BasicSidebarSection }) {
  return section.render({ dragHandle, onNavigate });
}

export function BasicSidebarSectionRow({ section, sortable = false, onNavigate, resizeKey }: {
  section: BasicSidebarSection;
  sortable?: boolean;
  onNavigate?: SidebarSectionInteraction['onNavigate'];
  resizeKey?: string;
}) {
  const divider = resizeKey && section.id === basicConversationsSection.id
    ? <SidebarCollectionDivider storageKey={resizeKey} defaultShare={0.45} />
    : undefined;
  return <SortableSidebarSection id={section.id} disabled={!sortable} footer={divider}>
    <BasicSortableSection section={section} onNavigate={onNavigate} />
  </SortableSidebarSection>;
}

export function ProfileSetup({ shell }: { shell: ProfileShell }) {
  const [pluginId] = shell.profile.provider.split('/');
  return <section className="profile-setup">
    <Wrench size={26} aria-hidden="true" /><h1>Set up {shell.profile.name}</h1>
    {shell.missingDestination ? <>
      <p>{shell.missingDestination.label} is unavailable. Choose another destination for this view.</p>
      <button className="btn primary" onClick={() => shell.setEditor('customize')}>Customize view</button>
    </> : <><p>This view needs the {pluginId} plugin. Install or enable it to open this view.</p>
    <Link className="btn primary" to={getPluginDetailRoutePath(pluginId!)}>Open plugin</Link></>}
    <button className="btn" onClick={() => shell.select(shell.profiles.find(row => row.id === DEFAULT_VIEW.id)!)}>Back to Default</button>
  </section>;
}
