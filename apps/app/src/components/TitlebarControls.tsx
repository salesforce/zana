import { useEffect, useId, useRef, useState } from 'react';
import { Bell, ChevronDown, Star } from 'lucide-react';
import { useFavoriteCount } from '../hooks/useAgentCards.js';
import { useUi } from '../store.js';
import { BasicUiModeSwitch } from './basic/BasicShellChrome.js';
import { HelpMenu } from './help/HelpMenu.js';
import { TitlebarThemeToggle } from './TitlebarThemeToggle.js';
import './titlebar-controls.css';

interface Props {
  basic: boolean;
  currentPageAvailable?: boolean;
  discoveryEnabled: boolean;
  unread: number;
  notificationsOpen: boolean;
}

// The count is only visible in this menu. Subscribe to live cards and threads
// while it is open so streamed updates never invalidate the entire app shell.
function FollowedCount() {
  const count = useFavoriteCount();
  return count > 0 ? <span className="titlebar-control-count">{count}</span> : null;
}

export function TitlebarControls({ basic, currentPageAvailable, discoveryEnabled, unread, notificationsOpen }: Props) {
  const [open, setOpen] = useState(false);
  const [helpSlot, setHelpSlot] = useState<HTMLDivElement | null>(null);
  const overflowRoot = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const bellVisible = unread > 0 || notificationsOpen;
  const badge = unread > 99 ? '99+' : unread;
  const close = () => { setOpen(false); more.current?.focus(); };

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector('button')?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!overflowRoot.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  return <div className="titlebar-controls">
    {bellVisible && <button type="button" className={`titlebar-bell${unread ? ' has-unread' : ''}${notificationsOpen ? ' active' : ''}`}
      aria-label={unread ? `Notifications — ${unread} unread` : 'Notifications'}
      title="Notifications" aria-expanded={notificationsOpen} aria-controls={notificationsOpen ? 'notifications-panel' : undefined}
      onClick={() => { setOpen(false); useUi.getState().toggleNotificationsDrawer(); }}>
      <Bell size={15} aria-hidden="true" />
      {unread > 0 && <span className="titlebar-bell-badge" aria-hidden="true">{badge}</span>}
    </button>}
    <div className="titlebar-view-controls">
      <BasicUiModeSwitch currentPageAvailable={currentPageAvailable} onSelect={() => setOpen(false)} />
      <div className="titlebar-overflow" ref={overflowRoot}
        onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false); }}
        onKeyDown={event => {
          if (!open) return;
          if (event.key === 'Escape') { event.stopPropagation(); close(); return; }
          const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
          if (!step || !panel.current?.contains(event.target as Node)) return;
          const items = Array.from(panel.current.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          items[(index + step + items.length) % items.length]?.focus();
          event.preventDefault();
        }}>
        <button type="button" ref={more} className="titlebar-more" aria-label="More controls" title="More controls"
          aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
        <div ref={panel} className="titlebar-more-panel" role="group" aria-label="Title bar controls" id={id} hidden={!open}>
          {/* While the bell is visible it is the entry point; the row covers the no-unread case. */}
          {!bellVisible && <button type="button" className="titlebar-control-row" onClick={() => {
            close(); useUi.getState().setNotificationsDrawerOpen(true);
          }}><Bell size={15} aria-hidden="true" />Notifications</button>}
          {!basic && <button type="button" className="titlebar-control-row" onClick={() => {
            close(); useUi.getState().setFavoritesDrawerOpen(true);
          }}><Star size={15} aria-hidden="true" />Followed agents{open && <FollowedCount />}</button>}
          <div ref={setHelpSlot} />
          <div className="titlebar-control-divider" />
          <TitlebarThemeToggle onSelect={close} />
        </div>
        {!basic && <HelpMenu discoveryEnabled={discoveryEnabled && !open && !notificationsOpen}
          overflow={{ slot: helpSlot, anchor: more, onOpen: close }} />}
      </div>
    </div>
  </div>;
}
