import { createContext, useContext } from 'react';
import { Download, LoaderCircle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { getSettingsRoutePath } from '../../lib/route-paths.js';
import './updates-badge.css';

export const UpdateBadgeContext = createContext({ count: 0, pluginCount: 0, busy: false });

export function SidebarUpdatesBadge({ onNavigate }: { onNavigate?: () => void }) {
  const { count, busy } = useContext(UpdateBadgeContext);
  if (!count && !busy) return null;
  const label = busy ? 'Updates in progress' : count === 1 ? '1 update available' : `${count} updates available`;
  return <Link className="sidebar-utility-button sidebar-utility-button--updates"
    to={getSettingsRoutePath('updates')} title={label} aria-label={label} data-testid="sidebar-updates"
    onClick={event => {
      if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) onNavigate?.();
    }}>
    {busy ? <LoaderCircle className="settings-spin" size={16} aria-hidden /> : <Download size={16} aria-hidden />}
    {count > 0 && <span aria-hidden>{count > 99 ? '99+' : count}</span>}
  </Link>;
}
