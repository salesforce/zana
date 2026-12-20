import {
  cloneElement,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type HTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode
} from 'react';
import type { AppCommandId } from '@zana-ai/zcc-domain/thread-runtime';
import { DndContext } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { Link } from 'react-router-dom';
import { Ellipsis, Settings } from 'lucide-react';
import { openBugReport } from '../lib/report-bug.js';
import { useUi } from '../store.js';
import { useRouteState } from '../hooks/useRouteState.js';
import { useAppSettingsRouteMemory } from '../hooks/useAppSettingsRouteMemory.js';
import { resolveIcon } from '../lib/resolveIcon.js';
import { listSidebarFooterActions, subscribePluginSlots } from '../plugins/plugin-slots.js';
import { hrefForPluginNavPanel } from '../plugins/plugin-nav-href.js';
import { getPluginSettingsRoutePath } from '../lib/route-paths.js';
import { titleWithFixedShortcut, titleWithShortcut } from '../lib/keyboard-shortcut-settings.js';
import { appNavigate } from '../lib/app-navigate.js';
import { SidebarResizer } from './SidebarResizer.js';
import { NewWindowButton } from './sidebar/NewWindowButton.js';
import { SidebarUpdatesBadge } from './sidebar/SidebarUpdatesBadge.js';
import { SidebarFooterSlot } from './sidebar/SidebarFooterSlot.js';
import { SidebarAccountButton } from './sidebar/SidebarAccountButton.js';
import { SidebarCollectionDivider } from './sidebar/SidebarCollectionDivider.js';
import {
  SortableNavItem,
  SortableSidebarSection,
  PROJECT_NAV_ORDER_KEY,
  useSortableSidebarNav
} from './sidebarSortable.js';
import { SidebarNavigationPopup, type SidebarNavigationPopupState } from './sidebar/SidebarNavigationPopup.js';
import { usePaneContentSplitDrag } from './sidebar/useThreadRowSplitDrag.js';
import { usePaneContentSplitIndicator } from './sidebar/paneContentSplitIndicator.js';
import { SplitPaneMiniMap } from './sidebar/SplitPaneMiniMap.js';
import type { PaneContent } from '../lib/split-layout/types.js';
import './sidebar/sidebar-appearance.css';
import { useMobileNavDismiss } from './mobile-nav-context.js';
import { RailProjects } from './sidebar/RailProjects.js';
import { isProjectsSection } from './sidebarNavOrder.js';
import { MobileSidebarNav } from './MobileSidebarNav.js';
import { OpenPluginLauncher } from './plugins/PluginLauncher.js';

export interface SidebarRailRow {
  kind: 'row';
  id: string;
  label: string;
  viewProfileId?: string;
  /** Mobile promotes featured destinations and groups tools behind a disclosure. */
  mobileGroup?: 'featured' | 'tools';
  icon: ReactNode;
  to: string;
  testId: string;
  active: boolean;
  title?: string;
  /** App command whose current shortcut is appended to the tooltip (never to the accessible name). */
  command?: AppCommandId;
  /** Key of a fixed (non-remappable) Mod+key shortcut, for rows with no command. */
  fixedShortcutKey?: string;
  badge?: ReactNode;
  running?: boolean;
  onClick?: (event: { preventDefault: () => void; metaKey?: boolean; ctrlKey?: boolean }) => void;
  /** When set, cmd-click and drag-to-edge open this content in the split workspace. */
  splitContent?: PaneContent;
  /** Use a collection at this position while the desktop rail is expanded. */
  expandedSection?: ReactElement;
  /** Row stays visible with navigation suppressed; `disabledReason` replaces the title tooltip. */
  disabled?: boolean;
  disabledReason?: string;
}

export interface SidebarRailSection {
  kind: 'section';
  id: string;
  label?: string;
  icon?: ReactNode;
  node: ReactElement;
}

export interface ProfileRailPreferences {
  homeId: string;
  order: readonly string[];
  hidden: string[];
  save(order: readonly string[], hidden: readonly string[]): void;
  customize(): void;
}

export type SidebarRailItem = SidebarRailRow | SidebarRailSection;

/** Tooltip text for a row: its title (or label) plus the bound shortcut, if any. */
export function railRowTitle(
  item: Pick<SidebarRailRow, 'title' | 'label' | 'command' | 'fixedShortcutKey'>
): string | undefined {
  if (item.command) return titleWithShortcut(item.title ?? item.label, item.command);
  if (item.fixedShortcutKey) return titleWithFixedShortcut(item.title ?? item.label, item.fixedShortcutKey);
  return item.title;
}

/**
 * Shared sortable rail chrome for the global Sidebar and the project rail.
 * Catalogs pass destinations; this component owns drag-and-drop, the
 * Settings/plugin utility dock, and the column resizer. Back/forward live on
 * the persistent title-bar overlay so they survive rail collapse.
 */
export function SidebarRail({
  className,
  navAriaLabel,
  storageKey,
  pinnedIds,
  trailingIds = [],
  items,
  header,
  newWindowProjectId,
  settingsRoutePath,
  railVariant = 'expanded',
  profileNavigation
}: {
  className: string;
  navAriaLabel: string;
  storageKey: string;
  pinnedIds: readonly string[];
  trailingIds?: readonly string[];
  items: readonly SidebarRailItem[];
  header?: ReactNode;
  newWindowProjectId?: string;
  /** Overrides remembered global settings for a project-scoped rail. */
  settingsRoutePath?: string;
  /** Icon-only 52px rail. Ignored in the mobile drawer. */
  railVariant?: 'expanded' | 'rail';
  profileNavigation?: ProfileRailPreferences;
}): ReactElement {
  const savedCollapsed = useUi((s) => s.sidebarCollapsed);
  const dismissMobileNav = useMobileNavDismiss();
  const openPluginLauncher = useContext(OpenPluginLauncher);
  const rail = railVariant === 'rail' && !dismissMobileNav;
  const collapsed = (savedCollapsed && !dismissMobileNav) || rail;
  const globalHiddenIds = useUi((s) => storageKey === PROJECT_NAV_ORDER_KEY ? s.projectSidebarNavHidden : s.sidebarNavHidden);
  const hiddenIds = profileNavigation?.hidden ?? globalHiddenIds;
  const hidden = new Set(hiddenIds ?? []);
  const moreButton = useRef<HTMLButtonElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const requestedSection = useRef<string | null>(null);
  useEffect(() => {
    if (rail || !requestedSection.current) return;
    const sections = navRef.current?.querySelectorAll<HTMLElement>('[data-sortable-sidebar-section-id], [data-sidebar-section-id]');
    const section = Array.from(sections ?? []).find(node => (node.dataset.sortableSidebarSectionId ?? node.dataset.sidebarSectionId) === requestedSection.current);
    const control = section?.querySelector<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), [tabindex="0"]');
    control?.focus();
    requestedSection.current = null;
  }, [rail]);
  const collapseBehavior = useUi((s) => s.sidebarCollapseBehavior);
  const [popup, setPopup] = useState<SidebarNavigationPopupState | null>(null);
  const [saveError, setSaveError] = useState(false);
  const closePopup = useCallback(() => setPopup(null), []);
  const saveHidden = (ids: string[], resetOrder?: string[]) => {
    setSaveError(false);
    if (profileNavigation) {
      try { profileNavigation.save(resetOrder ?? profileNavigation.order, ids); } catch { setSaveError(true); }
      return;
    }
    void useUi.getState().setSidebarNavHidden(storageKey, ids, resetOrder).catch(() => setSaveError(true));
  };
  const { nav } = useRouteState();
  const routeMemory = useAppSettingsRouteMemory();
  const footerActions = useSyncExternalStore(
    subscribePluginSlots,
    listSidebarFooterActions,
    listSidebarFooterActions
  );
  const itemsById = new Map(items.map((item) => [item.id, item]));
  const newChatId = profileNavigation ? 'app:new' : 'home';
  const separateNewChat = !!dismissMobileNav || storageKey === PROJECT_NAV_ORDER_KEY;
  hidden.delete(newChatId);
  const navIds = items.filter(item => !separateNewChat || item.id !== newChatId).map(item => item.id);
  const drag = useSortableSidebarNav(
    storageKey,
    navIds,
    pinnedIds,
    trailingIds,
    profileNavigation && { order: profileNavigation.order, onChange: order => {
      try { profileNavigation.save(order, profileNavigation.hidden); } catch { setSaveError(true); }
    } }
  );
  const {
    pinnedNavIds,
    sortableNavIds,
    trailingNavIds,
    sensors,
    collisionDetection,
    onDragStart,
    onDragCancel,
    onDragEnd,
    consumeNavClick
  } = drag;
  const orderedIds = [...pinnedNavIds, ...sortableNavIds, ...trailingNavIds];
  const rows = orderedIds.map((id) => itemsById.get(id)!).filter((item): item is SidebarRailRow => item.kind === 'row');
  const hiddenRows = profileNavigation ? [] : rows.filter((row) => hidden.has(row.id));
  const hasExpandedCollection = !rail && rows.some((row) => row.expandedSection && !hidden.has(row.id));
  const visibleIds = (ids: readonly string[]) => ids.filter((id) =>
    !hidden.has(id) || (!profileNavigation && itemsById.get(id)?.kind === 'section'));
  const openContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-sidebar-nav-id]');
    if (!row && target.closest('.sidebar-section-sortable')) return;
    event.preventDefault();
    event.stopPropagation();
    setPopup({ kind: 'context', itemId: row?.dataset.sidebarNavId, x: event.clientX, y: event.clientY });
  };

  const onNavigate = (event: { preventDefault: () => void }) => {
    if (consumeNavClick()) event.preventDefault();
  };

  const renderItem = (id: string, sortable: boolean, inMenu = false) => {
    const item = itemsById.get(id);
    if (!item) return null;
    if (item.kind === 'section' && rail) {
      if (isProjectsSection(id)) return <RailProjects key={id} />;
      if (!item.label || !item.icon) return null;
      return <button key={id} className="nav-item" type="button" title={item.label} aria-label={item.label}
        onClick={() => {
          requestedSection.current = id;
          useUi.getState().setSidebarMode('expanded');
        }}>
        <span className="nav-item-icon">{item.icon}</span>
      </button>;
    }
    const collection = item.kind === 'section' ? item.node
      : !rail && !dismissMobileNav && !inMenu ? item.expandedSection : undefined;
    if (collection) {
      const divider = !dismissMobileNav && !rail && sortable && isProjectsSection(id)
        ? <SidebarCollectionDivider storageKey={storageKey} />
        : undefined;
      const section = cloneElement(
        collection as ReactElement<{
          dragHandle?: HTMLAttributes<HTMLElement>;
          onNavigate?: (event: { preventDefault: () => void }) => void;
        }>,
        { onNavigate }
      );
      if (!sortable) {
        return (
          <div key={id} className="sidebar-section-sortable" data-sidebar-section-id={id}>
            {section}
          </div>
        );
      }
      return (
        <SortableSidebarSection key={id} id={id} footer={divider}>
          {section}
        </SortableSidebarSection>
      );
    }
    if (item.kind === 'section') return null;
    const row = item.splitContent && !dismissMobileNav && !inMenu ? (
      <SplitEnabledNavRow
        item={item}
        collapsed={collapsed}
        consumeNavClick={consumeNavClick}
      />
    ) : (
      <SidebarNavRow
        label={item.label}
        icon={item.icon}
        active={item.active}
        collapsed={inMenu ? false : collapsed}
        title={railRowTitle(item)}
        testId={item.testId}
        badge={item.badge}
        running={item.running}
        to={item.to}
        viewProfileId={item.viewProfileId}
        disabled={item.disabled}
        disabledReason={item.disabledReason}
        role={inMenu ? 'menuitem' : undefined}
        data-sidebar-nav-id={item.id}
        onClick={(event) => {
          if (item.disabled) {
            event.preventDefault();
            return;
          }
          if (consumeNavClick()) {
            event.preventDefault();
            return;
          }
          item.onClick?.(event);
          dismissMobileNav?.();
        }}
      />
    );
    if (!sortable) return <Fragment key={id}>{row}</Fragment>;
    return (
      <SortableNavItem key={id} id={id} role={id === newChatId ? 'link' : undefined} dropOnly={pinnedIds.includes(id)}>
        {row}
      </SortableNavItem>
    );
  };

  return (
    <aside className={`${className}${rail ? ' sidebar--rail' : ''}`}>
      {header}
      {separateNewChat && renderItem(newChatId, false)}
      {dismissMobileNav ? (
        <MobileSidebarNav
          items={visibleIds(orderedIds).map((id) => itemsById.get(id)!)}
          navAriaLabel={navAriaLabel}
          renderItem={(id) => renderItem(id, false)}
        />
      ) : <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        onDragStart={onDragStart}
        onDragCancel={onDragCancel}
        onDragEnd={onDragEnd}
      >
        <div className="sidebar-sections" onContextMenu={openContextMenu}>
          <nav ref={navRef}
            className={`sidebar-nav sidebar-nav--sortable${hasExpandedCollection ? ' sidebar-nav--with-collection' : ''}`}
            aria-label={navAriaLabel}
            data-testid="sidebar-navigation"
            onKeyDown={(event) => {
              if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
              const row = (event.target as HTMLElement).closest<HTMLElement>('[data-sidebar-nav-id]');
              if (!row) return;
              event.preventDefault();
              const rect = row.getBoundingClientRect();
              setPopup({ kind: 'context', itemId: row.dataset.sidebarNavId, x: rect.right, y: rect.top });
            }}
          >
            {visibleIds(pinnedNavIds).map((id) => renderItem(id, false))}
            <SortableContext items={visibleIds(sortableNavIds)} strategy={verticalListSortingStrategy}>
              {visibleIds(sortableNavIds).map((id) => renderItem(id, true))}
            </SortableContext>
            {visibleIds(trailingNavIds).map((id) => renderItem(id, false))}
          </nav>
        </div>
      </DndContext>}
      {saveError && <span role="alert" className="sidebar-navigation-error">Couldn’t save sidebar visibility. Try again.</span>}
      {popup && <SidebarNavigationPopup popup={popup} rows={rows} hidden={hidden} hiddenRows={hiddenRows} pinnedIds={pinnedIds} drag={drag}
        viewHomeId={profileNavigation?.homeId}
        returnFocus={moreButton} onClose={closePopup}
        onCustomize={() => {
          if (profileNavigation) { closePopup(); profileNavigation.customize(); }
          else setPopup({ ...popup, kind: 'customize' });
        }}
        onReportBug={() => { dismissMobileNav?.(); openBugReport(); }}
        onOpenPlugin={openPluginLauncher ? () => {
          if (moreButton.current) openPluginLauncher(moreButton.current, rows.filter(row => row.id !== newChatId && !hidden.has(row.id) && !row.disabled).map(row => row.to));
        } : undefined}
        onVisibleChange={(id, visible) => saveHidden(visible ? (hiddenIds ?? []).filter((key) => key !== id) : [...(hiddenIds ?? []), id])}
        onReset={() => {
          useUi.getState().setSidebarCollapseBehavior('two-state');
          saveHidden([], items.map((item) => item.id));
        }}
        renderHiddenItem={(id) => renderItem(id, false, true)}
        collapseBehavior={collapseBehavior}
        onCollapseBehaviorChange={(b) => useUi.getState().setSidebarCollapseBehavior(b)} />}
      {storageKey !== PROJECT_NAV_ORDER_KEY && <SidebarFooterSlot />}
      <div className="sidebar-utility-bar" aria-label="Sidebar utilities">
        <SidebarAccountButton />
        <Link
          to={settingsRoutePath ?? routeMemory.settingsRoutePath}
          className={`sidebar-utility-button sidebar-utility-button--settings ${nav === 'settings' ? 'active' : ''}`}
          aria-label="Settings"
          aria-current={nav === 'settings' ? 'page' : undefined}
          title={titleWithShortcut('Settings', 'settings.open')}
          onClick={() => dismissMobileNav?.()}
        >
          <Settings size={16} strokeWidth={1.7} aria-hidden="true" />
        </Link>
        <SidebarUpdatesBadge onNavigate={dismissMobileNav ?? undefined} />
        <NewWindowButton projectId={newWindowProjectId} />
        {footerActions.map((action) => {
          const Icon = resolveIcon(action.icon);
          const active = nav === action.pluginId;
          return (
            <button
              key={`${action.id}:${action.generation}`}
              type="button"
              className={`sidebar-utility-button${active ? ' active' : ''}`}
              aria-label={action.title}
              aria-current={active ? 'page' : undefined}
              title={action.title}
              onClick={() => {
                void action.run({
                  openSettings() {
                    appNavigate(getPluginSettingsRoutePath(action.pluginId));
                  },
                  toPluginPanel(path, options) {
                    return appNavigate(hrefForPluginNavPanel(action.pluginId, path, options?.subPath), {
                      replace: options?.replace
                    });
                  }
                });
              }}
            >
              <Icon size={18} />
            </button>
          );
        })}
        <button
          ref={moreButton}
          type="button"
          className={`sidebar-utility-button sidebar-utility-button--more${hiddenRows.some((row) => row.active) ? ' has-active' : ''}`}
          aria-label="More"
          title="More"
          aria-haspopup="menu"
          aria-expanded={popup !== null}
          onClick={() => {
            if (popup) { closePopup(); return; }
            // The utility bar sits at the bottom of the rail, so the menu opens upward.
            const rect = moreButton.current!.getBoundingClientRect();
            setPopup({ kind: 'more', x: rect.left, y: rect.top - 4, placement: 'above' });
          }}
        >
          <Ellipsis size={18} aria-hidden="true" />
        </button>
      </div>
      {!dismissMobileNav && !rail && <SidebarResizer />}
    </aside>
  );
}

/** Must forward extra props — SortableNavItem cloneElement's dnd-kit
 *  listeners onto this component, not onto a host <a>. */
function SplitEnabledNavRow({
  item,
  collapsed,
  consumeNavClick,
  onPointerDown,
  ...sortableRest
}: {
  item: SidebarRailRow;
  collapsed: boolean;
  consumeNavClick: () => boolean;
} & Omit<HTMLAttributes<HTMLAnchorElement>, 'onClick' | 'children' | 'title'>) {
  const splitContent = item.splitContent;
  const { onPointerDown: onSplitPointerDown, openInSplit, consumeClick } = usePaneContentSplitDrag({
    content: splitContent ?? { kind: 'home' },
    title: item.label
  });
  const indicator = usePaneContentSplitIndicator(splitContent ?? { kind: 'home' }, splitContent !== undefined);
  return (
    <SidebarNavRow
      {...sortableRest}
      data-sidebar-nav-id={item.id}
      label={item.label}
      icon={item.icon}
      active={item.active}
      collapsed={collapsed}
      title={railRowTitle(item)}
      testId={item.testId}
      badge={item.badge}
      running={item.running}
      to={item.to}
      viewProfileId={item.viewProfileId}
      disabled={item.disabled}
      disabledReason={item.disabledReason}
      accessory={
        indicator.miniMap ? (
          <SplitPaneMiniMap slots={indicator.miniMap} label={`${item.label} split layout`} />
        ) : undefined
      }
      onPointerDown={onPointerDown}
      onSplitPointerDown={splitContent && !item.disabled ? onSplitPointerDown : undefined}
      onClick={(event) => {
        if (item.disabled) {
          event.preventDefault();
          return;
        }
        if (consumeNavClick()) {
          event.preventDefault();
          return;
        }
        if (consumeClick()) {
          event.preventDefault();
          return;
        }
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault();
          openInSplit();
          return;
        }
        item.onClick?.(event);
      }}
    />
  );
}

export function SidebarNavRow({
  label,
  icon,
  active,
  collapsed,
  title,
  testId,
  badge,
  running,
  to,
  viewProfileId,
  accessory,
  disabled,
  disabledReason,
  onClick,
  onPointerDown,
  onSplitPointerDown,
  ...rest
}: {
  label: string;
  icon: ReactNode;
  active: boolean;
  collapsed: boolean;
  title?: string;
  testId?: string;
  badge?: ReactNode;
  running?: boolean;
  to: string;
  viewProfileId?: string;
  accessory?: ReactNode;
  disabled?: boolean;
  disabledReason?: string;
  onClick?: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
  onPointerDown?: (event: ReactPointerEvent<HTMLAnchorElement>) => void;
  onSplitPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
} & Omit<
  HTMLAttributes<HTMLAnchorElement>,
  'onClick' | 'onPointerDown' | 'children' | 'title'
>): ReactElement {
  return (
    <Link
      to={to}
      state={viewProfileId ? { viewProfileId } : undefined}
      {...rest}
      data-testid={testId}
      className={`nav-item ${active ? 'active' : ''} ${disabled ? 'nav-item--disabled' : ''}`}
      onClick={onClick}
      onPointerDown={(event) => {
        if (!disabled) {
          onPointerDown?.(event);
          onSplitPointerDown?.(event);
        }
      }}
      aria-current={active ? 'page' : undefined}
      aria-disabled={disabled || undefined}
      aria-label={collapsed ? label : undefined}
      title={disabled && disabledReason ? disabledReason : title ?? label}
    >
      <span className="nav-item-icon">
        {icon}
        {running && <span className="nav-running-dot" aria-hidden="true" />}
      </span>
      <span className="nav-item-label">{label}</span>
      {badge}
      {accessory}
    </Link>
  );
}

export function SidebarCountBadge({
  count,
  label,
  title,
  kind
}: {
  count: number;
  label: string;
  title: string;
  kind?: 'running' | 'blocked';
}): ReactElement {
  return (
    <span
      className={`nav-badge${kind ? ` nav-badge--${kind}` : ''}`}
      aria-label={label}
      title={title}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}
