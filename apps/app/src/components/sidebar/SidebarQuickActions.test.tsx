// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SidebarQuickActions } from './SidebarQuickActions.js';
import { MobileNavDismiss } from '../mobile-nav-context.js';

const { enterProjectFocus, setBasicUiMode, scope } = vi.hoisted(() => ({
  enterProjectFocus: vi.fn(),
  setBasicUiMode: vi.fn(),
  scope: { projectId: null as string | null },
}));
vi.mock('../../store.js', () => ({
  useUi: (select: (state: unknown) => unknown) => select({ enterProjectFocus }),
  useData: (select: (state: unknown) => unknown) => select({ projects: [
    { id: 'local', name: 'Local checkout', path: '/src/local' },
    { id: 'remote', name: 'Remote checkout', path: '/mirror', remote: { remotePath: '/server/remote' } },
  ] }),
}));
vi.mock('../../lib/basic-ui.js', () => ({ setBasicUiMode }));
vi.mock('../../lib/windowScope.js', () => ({ getScopedProjectId: () => scope.projectId }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  scope.projectId = null;
});

describe('sidebar shortcuts', () => {
  it('searches registered projects and opens the selected project', () => {
    render(<SidebarQuickActions newChat={<a href="/threads/new">New chat</a>} />);
    const footer = screen.getByRole('group', { name: 'Sidebar shortcuts' });
    expect(within(footer).getByRole('link', { name: 'New chat' }).getAttribute('href')).toBe('/threads/new');
    fireEvent.click(within(footer).getByRole('button', { name: 'Projects' }));
    const list = screen.getByRole('listbox', { name: 'Projects' });
    fireEvent.change(screen.getByPlaceholderText('Search projects'), { target: { value: '/server/remote' } });
    expect(within(list).queryByRole('option', { name: /Local checkout/ })).toBeNull();
    fireEvent.click(within(list).getByRole('option', { name: /Remote checkout/ }));
    expect(enterProjectFocus).toHaveBeenCalledExactlyOnceWith('remote');
    expect(setBasicUiMode).not.toHaveBeenCalled();
  });

  it('limits a dedicated project window to its project and opens it from the mobile Basic drawer', () => {
    scope.projectId = 'local';
    const dismiss = vi.fn();
    render(<MobileNavDismiss.Provider value={dismiss}>
      <SidebarQuickActions basic newChat={<a href="/projects/local/threads/new">New chat</a>} />
    </MobileNavDismiss.Provider>);
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    const picker = screen.getByRole('dialog');
    expect(within(picker).queryByRole('button', { name: /Remote checkout/ })).toBeNull();
    fireEvent.click(within(picker).getByRole('button', { name: /Local checkout/ }));
    expect(setBasicUiMode).toHaveBeenCalledExactlyOnceWith('advanced');
    expect(enterProjectFocus).toHaveBeenCalledExactlyOnceWith('local');
    expect(dismiss).toHaveBeenCalledOnce();
  });
});
