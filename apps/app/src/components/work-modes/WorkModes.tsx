import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, LayoutGrid, SlidersHorizontal, Store, Wrench } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useRouteState } from '../../hooks/useRouteState.js';
import { basicPageDestination, isBasicShortcut } from '../../lib/basic-view-page.js';
import { resolveIcon } from '../../lib/resolveIcon.js';
import { getPluginDetailRoutePath, getPluginPanelRoutePath } from '../../lib/route-paths.js';
import { ENGINEERING, PROFILE_MARKETPLACE, saveViewProfile } from '../../lib/view-profiles.js';
import { PluginSlotBoundary } from '../../plugins/PluginSlotBoundary.js';
import { destinationLabels } from '../../lib/profile-destination-labels.js';
import { inlineProfileBotPanels, layoutDestinations } from '../../lib/profile-destinations.js';
import { useSidebarItems } from '../Sidebar.js';
import { useMobileNavDismiss } from '../mobile-nav-context.js';
import { SidebarNavRow, SidebarRail, type SidebarRailItem } from '../SidebarRail.js';
import { ProfileBotsSection } from './ProfileBots.js';
import { createAuthoredViewPage, getAuthoredViewPage, launchViewPageBuild, listAuthoredViewPages } from '../../lib/view-page-authoring.js';
import { product } from '../../lib/product-client.js';
import type { PageBuilder } from './use-view-page-build.js';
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
  function openEditor(kind: 'customize' | 'duplicate') {
    close();
    shell.setEditor(kind);
    shell.onNavigate?.();
  }
  const iconFor = (provider: string) => {
    const mode = modes.find(row => row.key === provider);
    return mode ? resolveIcon(mode.panel.icon) : LayoutGrid;
  };
  const ActiveIcon = iconFor(profile.provider);
  return <details className="work-mode-switch" ref={menu} onKeyDown={event => {
      if (event.key === 'Escape' && menu.current?.open) { event.preventDefault(); event.stopPropagation(); close(); }
    }}>
      <summary aria-label={`View: ${profile.name}`} title="Switch view">
        <ActiveIcon size={14} aria-hidden="true" /><span className="work-mode-kind" aria-hidden="true">View</span><span>{profile.name}</span><ChevronDown size={12} aria-hidden="true" />
      </summary>
      <div className="work-mode-choices" aria-label="Views">
        <div className="work-mode-label">Views</div>
        <div className="work-mode-options">{profiles.map(item => {
          const Icon = iconFor(item.provider);
          return <button key={item.id} type="button" aria-label={item.name} aria-current={item.id === profile.id ? 'page' : undefined}
            onClick={() => { if (item.id !== profile.id) select(item); close(); shell.onNavigate?.(); }}>
            <Icon size={15} aria-hidden="true" /><span>{item.name}</span>
            {item.id === shell.defaultId && <small>Default</small>}
            {item.id === profile.id && <Check size={14} aria-hidden="true" />}
          </button>;
        })}</div>
        <div className="work-mode-menu-actions">
          <button type="button" onClick={() => openEditor('customize')}><SlidersHorizontal size={15} />Customize view</button>
          <button type="button" onClick={() => openEditor('duplicate')}><Copy size={15} />Duplicate view</button>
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
  const { profile } = shell;
  const route = useRouteState();
  const routePageId = route.pluginPanelPath === 'main' ? route.extensionsHubPluginId ?? route.nav : undefined;
  return shell.editor ? <div className="profile-editor-page" data-testid="profile-editor-page">
    <ProfileEditor key={profile.id + ':' + shell.editor} initial={profile} mode={shell.mode} destinations={shell.destinations} pageBuilder={pageBuilder} routePageId={routePageId} basic={shell.basic}
      layoutSources={shell.layoutSources} copyLayout={shell.copyLayout} modes={shell.modes}
      directory={shell.botDirectory} focusPins={shell.editor === 'pins'} duplicate={shell.editor === 'duplicate'} defaultId={shell.defaultId} onCancel={() => shell.setEditor(undefined)}
      onDelete={shell.remove} onSave={shell.edit} />
  </div> : null;
}

export function profileBotFallback(shell: ProfileShell) {
  if (!shell.enabled || !shell.destinations.some(row => row.section === 'bots')) return undefined;
  const { profile, botDirectory } = shell;
  const inlinePanels = inlineProfileBotPanels(botDirectory.providers);
  if (!inlinePanels.length) {
    if (!botDirectory.providers.length && !profile.pinnedBots?.length) return undefined;
    return <ProfileBotsSection key={profile.id} profile={profile} directory={botDirectory} edit={() => shell.setEditor('pins')} />;
  }
  const inlineContributors = new Set(inlinePanels.map(panel => panel.pluginId));
  const providers = botDirectory.providers.filter(panel => !inlineContributors.has(panel.pluginId));
  const pinnedBots = profile.pinnedBots?.filter(ref => !inlineContributors.has(ref.contributorId));
  if (!providers.length && !pinnedBots?.length) return undefined;
  const directory = { ...botDirectory, providers,
    bots: botDirectory.bots.filter(bot => !inlineContributors.has(bot.contributorId)),
    errors: botDirectory.errors.filter(error => providers.some(panel => panel.title === error)) };
  return <ProfileBotsSection key={profile.id} profile={{ ...profile, pinnedBots }} directory={directory} edit={() => shell.setEditor('pins')} />;
}

export function WorkModeSidebar({ shell, railVariant, basic = false, inlineDestinationIds }: {
  shell: ProfileShell;
  railVariant: 'expanded' | 'rail';
  basic?: boolean;
  inlineDestinationIds?: ReadonlySet<string>;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { pluginSubPath } = useRouteState();
  const dismissMobileNav = useMobileNavDismiss();
  const { profile, destinations } = shell;
  const viewState = { viewProfileId: profile.id };
  const nativeIds = new Map(destinations.flatMap(row => row.nativeId ? [[row.nativeId, row.id] as const] : []));
  const native = useSidebarItems(railVariant, { id: profile.id, ids: nativeIds, viewBotPinsFor: shell.viewBotPinsFor });
  const nativeItems = new Map(native.items.map(row => [row.id, row]));
  const rows = basic ? destinations.filter(row => isBasicShortcut(row) && !inlineDestinationIds?.has(row.id)) : destinations;
  const visibleLabels = destinationLabels(basic ? rows : rows.filter(row => row.visible));
  const moreLabels = basic ? visibleLabels : destinationLabels(rows.filter(row => !row.visible));
  const items: SidebarRailItem[] = rows.flatMap((row): SidebarRailItem[] => {
    const label = (row.visible ? visibleLabels : moreLabels).get(row.id) ?? row.label;
    const Icon = resolveIcon(row.icon);
    const icon = <Icon size={16} aria-hidden="true" />;
    if (row.section) {
      let content: ReactElement | undefined;
      if (row.section === 'bots') {
        content = profileBotFallback(shell);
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
    if (!basic && item?.kind === 'section') return [{ ...item, id: row.id, label, icon }];
    if (item?.kind === 'row') return [{ ...item, id: row.id, label, viewProfileId: profile.id,
      title: label === row.label ? item.title : label, to: row.id === 'app:new' && row.href ? row.href : item.to }];
    return [{ kind: 'row', id: row.id, label, icon, to: row.href ?? '#', viewProfileId: profile.id,
      testId: 'profile-nav-' + row.id, active: row.href === location.pathname + location.search }];
  });
  const saveNavigation = (order: readonly string[], hidden: readonly string[]) => {
    const byId = new Map(destinations.map(row => [row.id, row]));
    const hiddenIds = new Set(hidden);
    const ordered = order.flatMap(id => {
      const row = byId.get(id);
      byId.delete(id);
      return row ? [{ ...row, visible: !hiddenIds.has(id) }] : [];
    });
    saveViewProfile({ ...profile, destinations: layoutDestinations([...ordered, ...byId.values()], profile.home) });
  };
  if (basic) {
    const activePage = basicPageDestination(location.pathname, destinations)?.id;
    return <nav className="basic-view-shortcuts" aria-label={profile.name + ' navigation'}>
      {items.map(item => {
        if (item.kind !== 'row') return null;
        return <SidebarNavRow key={item.id} label={item.label} icon={item.icon} active={item.id === activePage}
          collapsed={false} to={item.to} viewProfileId={profile.id} badge={item.badge} running={item.running} testId={item.testId}
          disabled={item.disabled} disabledReason={item.disabledReason} onClick={event => {
            if (item.disabled) { event.preventDefault(); return; }
            item.onClick?.(event);
            dismissMobileNav?.();
          }} />;
      })}
    </nav>;
  }
  if (native.collapsed) return null;
  return <SidebarRail className="sidebar sidebar--global work-mode-sidebar" navAriaLabel={profile.name + ' navigation'}
    storageKey={'view-profile/' + profile.id} pinnedIds={[]}
    railVariant={railVariant} items={items} profileNavigation={{
      order: destinations.map(row => row.id), hidden: destinations.filter(row => !row.visible).map(row => row.id),
      customize: () => shell.setEditor('customize'), save: saveNavigation
    }} />;
}

export function BasicViewShortcuts({ shell, hidden, inlineDestinationIds }: {
  shell: ProfileShell;
  hidden: boolean;
  inlineDestinationIds?: ReadonlySet<string>;
}) {
  const [open, setOpen] = useState(true);
  if (!shell.destinations.some(row => isBasicShortcut(row) && !inlineDestinationIds?.has(row.id))) return null;
  return <details className="basic-view-group" hidden={hidden} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="basic-ui-disclosure"><ChevronRight size={14} aria-hidden="true" />View shortcuts</summary>
    {open && <WorkModeSidebar shell={shell} railVariant="expanded" basic inlineDestinationIds={inlineDestinationIds} />}
  </details>;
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
    <button className="btn" onClick={() => shell.select(shell.profiles.find(row => row.id === ENGINEERING.id)!)}>Back to Engineering</button>
  </section>;
}
