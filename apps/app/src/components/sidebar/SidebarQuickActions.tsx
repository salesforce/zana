import type { ReactNode } from 'react';
import { Folder } from 'lucide-react';
import { useData, useUi } from '../../store.js';
import { setBasicUiMode } from '../../lib/basic-ui.js';
import { getScopedProjectId } from '../../lib/windowScope.js';
import { composerProjectLabel } from '../composer-project-default.js';
import { useMobileNavDismiss } from '../mobile-nav-context.js';
import { MobileProjectPicker } from '../MobileProjectPicker.js';
import { PopoverPicklist } from '../ui/PopoverPicklist.js';
import './sidebar-quick-actions.css';

export function SidebarQuickActions({ newChat, basic = false }: { newChat: ReactNode; basic?: boolean }) {
  const dismissMobileNav = useMobileNavDismiss();
  const scopedProjectId = getScopedProjectId();
  const projects = useData(state => state.projects);
  const enterProjectFocus = useUi(state => state.enterProjectFocus);
  const options = projects.filter(project => !scopedProjectId || project.id === scopedProjectId).map(project => ({
    value: project.id,
    label: composerProjectLabel(project),
    description: project.remote?.remotePath ?? project.path,
  }));
  const pickerProps = {
    ariaLabel: 'Projects',
    title: 'Projects',
    className: 'sidebar-projects-shortcut',
    value: '',
    placeholder: 'Projects',
    triggerIcon: <Folder size={16} aria-hidden="true" />,
    options,
    onChange: (projectId: string) => {
      if (basic) setBasicUiMode('advanced');
      enterProjectFocus(projectId);
      dismissMobileNav?.();
    },
    searchPlaceholder: 'Search projects',
    emptyHint: 'No projects found',
  };

  return <div className="sidebar-quick-actions" role="group" aria-label="Sidebar shortcuts">
    {newChat}
    {dismissMobileNav ? <MobileProjectPicker {...pickerProps} /> : (
      <PopoverPicklist {...pickerProps} triggerClassName="nav-item" searchable />
    )}
  </div>;
}
