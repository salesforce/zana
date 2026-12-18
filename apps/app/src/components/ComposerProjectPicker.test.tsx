// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Project } from '@zana-ai/zcc-domain/product';
import type { Host } from '@zana-ai/zcc-domain/thread-runtime';
import { ComposerProjectPicker } from './ComposerProjectPicker.js';
import { useThreads, type ThreadListItem } from '../thread-store.js';
const h = vi.hoisted(() => ({ remember: vi.fn(), openSetup: vi.fn(), hosts: [] as Host[], compact: false }));
vi.mock('../hooks/useCompactLayout.js', () => ({ useCompactLayout: () => h.compact }));
vi.mock('../hooks/useHosts.js', () => ({ useHosts: () => h.hosts }));
vi.mock('../store.js', () => ({ useData: (select: (s: unknown) => unknown) => select({ rememberLastProjectId: h.remember }) }));
vi.mock('./setup/useSetupNavigation.js', () => ({ useSetupNavigation: () => h.openSetup }));
const scratch = { id: 'default', name: 'Default Project', quickAgent: true, path: '/scratch' } as Project;
const repo = { id: 'repo', name: 'API', hostId: 'remote', path: '/api' } as Project;
const hosts = [{ id: 'local', name: 'Laptop', isPrimary: true, status: 'connected' }, { id: 'remote', name: 'Devbox', status: 'connected' }, { id: 'offline', name: 'Offline box', status: 'disconnected' }] as Host[];
afterEach(() => { cleanup(); useThreads.setState({ threads: [] }); vi.clearAllMocks(); h.compact = false; });
function thread(projectId: string, hostId: string, createdAt: number): ThreadListItem {
  return { id: String(createdAt), projectId, hostId, createdAt, environmentId: null, providerId: 'codex', status: 'idle', title: null, cwd: null, branchName: null, isWorktree: false };
}
function setup(props: Partial<React.ComponentProps<typeof ComposerProjectPicker>> = {}) {
  h.hosts = hosts;
  const change = vi.fn(), hostChange = vi.fn();
  render(<ComposerProjectPicker projects={[scratch, repo]} value="default" hostId="local" onChange={change} onHostChange={hostChange} {...props} />);
  return { change, hostChange };
}
function open() { fireEvent.click(screen.getByRole('button', { name: 'Machine and project' })); return screen.getByRole('listbox', { name: 'Machine and project' }); }
describe('composer machine and project picker', () => {
  it.each([false, true])('selects a second checkout by its own path (compact: %s)', compact => {
    h.compact = compact;
    const project = { ...repo, hostId: undefined, sources: [{ id: 'second', hostId: 'remote', path: '/srv/shop', createdAt: 1 }] };
    const onSourceChange = vi.fn();
    const { change, hostChange } = setup({ projects: [project], value: project.id, onSourceChange });
    fireEvent.click(screen.getByRole('button', { name: 'Machine and project' }));
    fireEvent.change(screen.getByPlaceholderText('Search machines or projects…'), { target: { value: '/srv/shop' } });
    fireEvent.click(screen.getByRole(compact ? 'button' : 'option', { name: 'Devbox › API /srv/shop' }));
    expect(change).toHaveBeenCalledWith(project.id);
    expect(onSourceChange).toHaveBeenCalledWith({ projectId: project.id, hostId: 'remote', id: 'second' });
    expect(hostChange).toHaveBeenCalledWith('remote');
  });
  it('does not display a removed mapping as a local draft or offer it to a Project-only picker', () => {
    setup({ projects: [{ ...repo, hostId: undefined }], value: 'repo', hostId: 'remote' });
    expect(screen.getByRole('button', { name: 'Machine and project' }).textContent).toContain('Devbox');
    open();
    fireEvent.change(screen.getByPlaceholderText('Search machines or projects…'), { target: { value: 'Devbox' } });
    expect(screen.getByRole('option', { name: /Checkout unavailable/ }).getAttribute('aria-disabled')).toBe('true');
  });
  it('keeps project-only launchers on the canonical location', () => {
    const project = { ...repo, hostId: undefined, sources: [{ id: 'other', hostId: 'remote', path: '/srv/shop', createdAt: 1 }] };
    setup({ projects: [project], value: project.id, onHostChange: undefined });
    open();
    fireEvent.change(screen.getByPlaceholderText('Search machines or projects…'), { target: { value: 'API' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
  });
  it('uses the mobile scrollable dialog and selects the complete machine location', () => {
    h.compact = true;
    const { change, hostChange } = setup();
    const trigger = screen.getByRole('button', { name: 'Machine and project' });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Choose project' });
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Close project picker' }));
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'Devbox' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Devbox › Default Project General tasks on Devbox' }));
    expect(change).toHaveBeenCalledWith('default');
    expect(hostChange).toHaveBeenCalledWith('remote');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it('keeps the add-project action available in an empty mobile search', () => {
    h.compact = true;
    setup({ value: 'repo', hostId: 'remote' });
    fireEvent.click(screen.getByRole('button', { name: 'Machine and project' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'unmatched' } });
    expect(screen.getByRole('status').textContent).toBe('No matching machines or projects');
    fireEvent.click(screen.getByRole('button', { name: 'Add project on Devbox' }));
    expect(h.openSetup).toHaveBeenCalledWith(expect.objectContaining({ kind: 'project', mode: 'open', group: expect.objectContaining({ hostId: 'remote' }) }));
  });
  it('shows Recents on mobile, with normal search results and no duplicate rows', () => {
    h.compact = true;
    useThreads.setState({ threads: [thread('repo', 'remote', 1)] });
    const { change, hostChange } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Machine and project' }));
    const dialog = screen.getByRole('dialog', { name: 'Choose project' });
    const recents = within(dialog).getByRole('group', { name: 'Recents' });
    expect(within(recents).getByRole('button', { name: 'Devbox › API /api' })).toBe(within(dialog).getByRole('button', { name: 'Devbox › API /api' }));
    const search = within(dialog).getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'API' } });
    expect(within(dialog).queryByRole('group', { name: 'Recents' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Devbox › API /api' })).toBeTruthy();
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(within(within(dialog).getByRole('group', { name: 'Recents' })).getByRole('button'));
    expect(change).toHaveBeenCalledWith('repo');
    expect(hostChange).toHaveBeenCalledWith('remote');
  });
  it('shows a combined location and searches project and machine names', () => {
    setup(); expect(screen.getByRole('button', { name: 'Machine and project' }).textContent).toContain('Default Project');
    const list = open(); expect(within(list).getAllByRole('option')).toHaveLength(1);
    fireEvent.change(screen.getByPlaceholderText('Search machines or projects…'), { target: { value: 'Devbox' } });
    expect(within(list).getAllByRole('option')).toHaveLength(2); // global search includes both projects on Devbox
    fireEvent.change(screen.getByPlaceholderText('Search machines or projects…'), { target: { value: 'unmatched' } });
    expect(screen.getByText('No matching machines or projects')).toBeTruthy();
  });
  it('opens on recent locations and lets keyboard users select them across machines', () => {
    const starts = [thread('default', 'local', 1), thread('default', 'offline', 2), thread('repo', 'remote', 3)];
    useThreads.setState({ threads: starts });
    const { change, hostChange } = setup();
    const list = open();
    const recents = within(list).getByRole('group', { name: 'Recents' });
    const search = screen.getByRole('combobox');
    expect(within(list).getAllByRole('option')).toHaveLength(3);
    expect(within(recents).getAllByRole('option').map(row => row.getAttribute('aria-label'))).toEqual([
      'API, Devbox', 'Default Project, Offline box · Offline', expect.stringMatching(/^Default Project, This /)
    ]);
    expect(search.getAttribute('aria-activedescendant')).toBe(within(recents).getByRole('option', { name: 'API, Devbox' }).id);
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(change).toHaveBeenCalledWith('default');
    expect(hostChange).toHaveBeenCalledWith('offline');

    open();
    expect(within(screen.getByRole('group', { name: 'Recents' })).getAllByRole('option')[0].getAttribute('aria-label')).toBe('API, Devbox');
    act(() => useThreads.setState({ threads: [...starts, thread('default', 'offline', 4)] }));
    expect(within(screen.getByRole('group', { name: 'Recents' })).getAllByRole('option')[0].getAttribute('aria-label')).toBe('Default Project, Offline box · Offline');
  });
  it('hides the recent section when searching or explicitly browsing a machine', () => {
    useThreads.setState({ threads: [thread('repo', 'remote', 1)] });
    setup();
    const list = open();
    const search = screen.getByRole('combobox');
    fireEvent.change(search, { target: { value: 'API' } });
    expect(within(list).queryByRole('group', { name: 'Recents' })).toBeNull();
    expect(within(list).getByRole('option', { name: 'Devbox › API /api' })).toBeTruthy();
    fireEvent.change(search, { target: { value: '' } });
    expect(within(list).getByRole('group', { name: 'Recents' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Devbox Online 2' }));
    expect(within(list).queryByRole('group', { name: 'Recents' })).toBeNull();
    expect(within(list).getAllByRole('option')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Add project on Devbox' })).toBeTruthy();
  });
  it('selects the whole location including a remote default and remembers the project', () => {
    const { change, hostChange } = setup(); open();
    fireEvent.click(screen.getByRole('button', { name: 'Devbox Online 2' }));
    fireEvent.click(screen.getByRole('option', { name: 'Devbox › Default Project General tasks on Devbox' }));
    expect(change).toHaveBeenCalledWith('default'); expect(hostChange).toHaveBeenCalledWith('remote'); expect(h.remember).toHaveBeenCalledWith('default');
  });
  it('selects named projects only on their registered target', () => {
    const { change, hostChange } = setup(); open(); fireEvent.click(screen.getByRole('button', { name: 'Devbox Online 2' })); fireEvent.click(screen.getByRole('option', { name: 'Devbox › API /api' }));
    expect(change).toHaveBeenCalledWith('repo'); expect(hostChange).toHaveBeenCalledWith('remote');
  });
  it('keeps an existing thread fixed and starts a new draft explicitly', () => {
    const start = vi.fn(); const { change } = setup({ value: 'repo', hostId: 'remote', onStartNewThread: start });
    fireEvent.click(screen.getByRole('button', { name: 'Thread location — start a new thread elsewhere' }));
    fireEvent.click(screen.getByRole('option', { name: 'Devbox › Default Project New thread on Devbox' }));
    expect(start).toHaveBeenCalledWith({ projectId: 'default', hostId: 'remote' }); expect(change).not.toHaveBeenCalled();
  });
  it('shows the recorded host for older threads even when the project binding has changed', () => {
    setup({ value: 'repo', hostId: 'local', onStartNewThread: vi.fn() });
    expect(screen.getByRole('button', { name: 'Thread location — start a new thread elsewhere' }).textContent).toContain('API');
    fireEvent.click(screen.getByRole('button', { name: 'Thread location — start a new thread elsewhere' }));
    expect(screen.getByRole('option', { name: /Current thread location/ }).getAttribute('aria-disabled')).toBe('true');
  });
  it('keeps an unavailable recorded location disabled while allowing a new thread on the registered machine', () => {
    const start = vi.fn();
    const { change } = setup({ value: 'repo', hostId: 'removed-host', onStartNewThread: start });
    fireEvent.click(screen.getByRole('button', { name: 'Thread location — start a new thread elsewhere' }));
    const current = screen.getByRole('option', { name: 'Unavailable machine › API Current thread location' });
    expect(current.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(current);
    expect(start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('option', { name: 'Devbox › API New thread on Devbox' }));
    expect(start).toHaveBeenCalledWith({ projectId: 'repo', hostId: 'remote' });
    expect(change).not.toHaveBeenCalled();
  });
  it('truncates a long machine name in the trigger and identifies offline new-thread choices', () => {
    const name = 'Development machine with a very long name';
    h.hosts = hosts.map(host => host.id === 'remote' ? { ...host, name, status: 'disconnected' } : host);
    const start = vi.fn();
    render(<ComposerProjectPicker projects={[scratch, repo]} value="repo" hostId="remote" onChange={vi.fn()} onStartNewThread={start} title="Recorded thread location" />);
    const trigger = screen.getByRole('button', { name: 'Thread location — start a new thread elsewhere' });
    expect(trigger.textContent).toContain(`${name.slice(0, 23)}… › API`);
    expect(trigger.title).toBe('Recorded thread location');
    fireEvent.click(trigger);
    expect(screen.getByRole('option', { name: `${name} › API New thread on ${name} · Offline` })).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: `${name} › Default Project New thread on ${name} · Offline` }));
    expect(start).toHaveBeenCalledWith({ projectId: 'default', hostId: 'remote' });
  });
  it('opens folder setup on the selected machine without changing the composer location', () => {
    const { change, hostChange } = setup({ value: 'repo', hostId: 'remote' }); open();
    fireEvent.click(screen.getByRole('button', { name: 'Add project on Devbox' }));
    expect(h.openSetup).toHaveBeenCalledWith(expect.objectContaining({ kind: 'project', mode: 'open', group: expect.objectContaining({ hostId: 'remote' }) }));
    expect(change).not.toHaveBeenCalled(); expect(hostChange).not.toHaveBeenCalled();
  });
  it('supports a locked project and Escape without changing the location', () => {
    setup({ disabled: true }); fireEvent.click(screen.getByRole('button', { name: 'Machine and project' })); expect(screen.queryByRole('listbox')).toBeNull();
    cleanup(); const { change } = setup(); open(); fireEvent.keyDown(document, { key: 'Escape' }); expect(change).not.toHaveBeenCalled();
  });
  it('does not offer foreign default targets to callers that cannot pass a host', () => {
    setup({ onHostChange: undefined }); const list = open();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Devbox' } });
    expect(within(list).getAllByRole('option')).toHaveLength(1);
    expect(screen.queryByRole('option', { name: /Devbox › Default Project/ })).toBeNull();
  });
});
