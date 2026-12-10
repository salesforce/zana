import { Folder } from 'lucide-react';
import { useData, useUi } from '../../store.js';
import { setBasicUiMode } from '../../lib/basic-ui.js';
import { composerProjectLabel } from '../composer-project-default.js';
import { useMobileNavDismiss } from '../mobile-nav-context.js';
import { MobileProjectPicker } from '../MobileProjectPicker.js';
import { PopoverPicklist } from '../ui/PopoverPicklist.js';
import './basic-project-shortcut.css';

export function BasicProjectShortcut() {
  const dismissMobileNav = useMobileNavDismiss();
  const projects = useData(state => state.projects);
  const enterProjectFocus = useUi(state => state.enterProjectFocus);
  const options = projects.map(project => ({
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
      setBasicUiMode('advanced');
      enterProjectFocus(projectId);
      dismissMobileNav?.();
    },
    searchPlaceholder: 'Search projects',
    emptyHint: 'No projects found',
  };

  return <div className="basic-project-shortcut">
    {dismissMobileNav ? <MobileProjectPicker {...pickerProps} /> : (
      <PopoverPicklist {...pickerProps} triggerClassName="nav-item" searchable />
    )}
  </div>;
}
