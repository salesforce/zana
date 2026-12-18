import { useEffect, useRef, type ReactNode } from 'react';
import { ArrowUpRight, Bell, Bot, Star, X } from 'lucide-react';
import { useUi } from '../store.js';
import './quick-access-panel.css';

const TABS = [
  { id: 'notifications', label: 'Notifications', Icon: Bell },
  { id: 'favorites', label: 'Favorites', Icon: Star },
  { id: 'activity', label: 'Bot activity', Icon: Bot }
] as const;

export type QuickAccessTab = (typeof TABS)[number]['id'];

/** Shared, non-modal quick access surface. The workspace remains interactive. */
export function QuickAccessPanel({ kind, hasActivity, workingCount, children }: {
  kind: QuickAccessTab;
  hasActivity: boolean;
  workingCount: number;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const setNotificationsOpen = useUi(s => s.setNotificationsDrawerOpen);
  const setFavoritesOpen = useUi(s => s.setFavoritesDrawerOpen);
  const anchor = kind === 'favorites' ? 'favorites' : 'notifications';
  const setOpen = anchor === 'favorites' ? setFavoritesOpen : setNotificationsOpen;
  const tabs = hasActivity ? TABS : TABS.slice(0, 2);
  const label = tabs.find(tab => tab.id === kind)!.label;
  const select = (tab: QuickAccessTab) => {
    if (tab === 'favorites') setFavoritesOpen(true);
    else setNotificationsOpen(true, tab);
  };
  const close = () => {
    setOpen(false);
    // An empty bell disappears when the drawer closes.
    const bell = anchor === 'notifications' && document.querySelector<HTMLButtonElement>('.titlebar-bell.has-unread');
    const trigger = bell || document.querySelector<HTMLButtonElement>('.titlebar-more');
    (trigger ?? document.querySelector<HTMLButtonElement>('.sidebar-trigger-overlay > button'))?.focus();
  };

  useEffect(() => {
    panel.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
  }, [kind]);

  useEffect(() => {
    const element = panel.current!;
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || element.contains(target)) return;
      if (target.closest('.titlebar-bell')) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [setOpen]);

  return (
    <aside
      ref={panel}
      id={`${anchor}-panel`}
      className={`quick-access-panel ${kind}-drawer`}
      aria-label={label}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <header className="quick-access-header">
        <div role="tablist" aria-label="Quick access" className="quick-access-tabs"
          onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const index = tabs.findIndex(tab => tab.id === kind);
            const step = event.key === 'ArrowRight' ? 1 : -1;
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
              : (index + step + tabs.length) % tabs.length;
            select(tabs[next]!.id);
          }}>
          {tabs.map(({ id, label, Icon }) => (
            <button key={id} type="button" role="tab" id={`quick-access-${id}`} aria-selected={kind === id}
              aria-label={id === 'activity' && workingCount > 0 ? `${label}, ${workingCount} working` : undefined}
              aria-controls={kind === id ? 'quick-access-content' : undefined}
              tabIndex={kind === id ? 0 : -1} onClick={() => select(id)}>
              <Icon size={14} aria-hidden="true" /> {label}
              {id === 'activity' && workingCount > 0 &&
                <span className="quick-access-tab-count" aria-hidden="true" title={`${workingCount} working`}>
                  {workingCount}
                </span>}
            </button>
          ))}
        </div>
        <button type="button" className="quick-access-icon-button" onClick={close}
          aria-label={`Close ${label.toLowerCase()}`} title="Close (Esc)"><X size={16} aria-hidden="true" /></button>
      </header>
      <div className="quick-access-view" id="quick-access-content" role="tabpanel" aria-labelledby={`quick-access-${kind}`}>
        {children}
      </div>
    </aside>
  );
}

export function QuickAccessPanelContent({ summary, children, footer, onViewAll, footerButtonClass }: {
  summary: ReactNode;
  children: ReactNode;
  footer?: string;
  onViewAll?: () => void;
  footerButtonClass?: string;
}) {
  return <>
    <div className="quick-access-summary">{summary}</div>
    <div className="quick-access-content">{children}</div>
    {footer && <footer className="quick-access-footer">
      <button type="button" className={footerButtonClass} onClick={onViewAll}>
        {footer}<ArrowUpRight size={14} aria-hidden="true" />
      </button>
    </footer>}
  </>;
}
