/** @vitest-environment happy-dom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ProjectAssetsView } from './ProjectAssetsView.js';
import { ShareProjectDialog } from './ShareProjectDialog.js';
import { ThreadAssetAction } from '../../components/thread/secondary-panel/ThreadAssetAction.js';
import { AssetsChild, SharedAssetProjects } from '../../components/listpane/SharedAssetProjects.js';
import { refreshAssets, useAssetCatalog, useAssetUpdates } from '../../lib/project-assets.js';
import type { AssetProject } from '@zana-ai/zcc-desktop-contract';

const api = {
  catalog: vi.fn(),
  directory: vi.fn(),
  members: vi.fn(),
  upload: vi.fn(),
  open: vi.fn(),
  create: vi.fn(),
  publishThread: vi.fn(),
  onChanged: vi.fn()
};
const project = {
  id: 'cloud',
  name: 'Northstar',
  organizationId: 'sales',
  localId: 'local',
  canWrite: true,
  canManage: true
};
const org = { id: 'sales', name: 'Commercial team', role: 'owner' as const };
const catalog = { accountId: 'owner', organizations: [org], projects: [project] };
const file = { id: 'pdf', path: 'briefs/proposal.pdf', version: 2, byteCount: 10 };
const dir = { files: [], folders: [{ name: 'briefs', path: 'briefs' }] };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('cc', { projectAssets: api });
  api.catalog.mockResolvedValue(catalog);
  api.onChanged.mockReturnValue(vi.fn());
  api.members.mockResolvedValue([]);
  useAssetCatalog.setState({ data: catalog, loaded: true, error: '', revision: 0 });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const view = () =>
  render(
    <MemoryRouter initialEntries={['/project-assets/cloud']}>
      <Routes>
        <Route path="/project-assets/:assetProjectId" element={<ProjectAssetsView />} />
      </Routes>
    </MemoryRouter>
  );
it('browses folders and opens file versions and access for the selected project', async () => {
  api.directory.mockImplementation(async (_id, path) => (path ? { folders: [], files: [file] } : dir));
  view();
  fireEvent.click(await screen.findByRole('button', { name: 'briefs' }));
  fireEvent.click(await screen.findByRole('button', { name: /proposal.pdf/ }));
  await waitFor(() => expect(api.open).toHaveBeenCalledWith('cloud', 'files', 'pdf'));
  fireEvent.click(screen.getByRole('button', { name: 'Manage access' }));
  await waitFor(() => expect(api.open).toHaveBeenCalledWith('cloud', 'access'));
  api.upload.mockResolvedValue(true);
  fireEvent.click(screen.getByRole('button', { name: 'Upload file' }));
  await screen.findByText('File published.');
  expect(api.upload).toHaveBeenCalledWith('cloud', 'briefs');
  fireEvent.click(screen.getByRole('button', { name: 'Up one folder' }));
  await screen.findByRole('button', { name: 'briefs' });
});
it('shows viewer permissions and clears inaccessible files after a failed refresh', async () => {
  useAssetCatalog.setState({
    data: { ...catalog, projects: [{ ...project, canManage: false, canWrite: false }] }
  });
  api.directory.mockResolvedValueOnce({ folders: [], files: [file] }).mockRejectedValue(Error('Revoked'));
  view();
  await screen.findByText('proposal.pdf');
  expect(screen.queryByText('Upload file')).toBeNull();
  expect(screen.queryByText('Manage access')).toBeNull();
  api.catalog.mockResolvedValue({ ...catalog, projects: [] });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh assets' }));
  await screen.findByText('This project is unavailable for your account.');
  expect(screen.queryByText('proposal.pdf')).toBeNull();
});
it('shares a registered project and creates an asset-only project with its own name', async () => {
  api.create.mockResolvedValue({ id: 'cloud' });
  const created = vi.fn();
  const first = render(
    <ShareProjectDialog local={{ id: 'local', name: 'Northstar' }} onClose={() => {}} onCreated={created} />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Share project' }));
  await waitFor(() => expect(created).toHaveBeenCalledWith('cloud'));
  expect(api.create).toHaveBeenCalledWith(
    expect.objectContaining({ localId: 'local', name: 'Northstar', organizationId: 'sales' })
  );
  first.unmount();
  render(<ShareProjectDialog onClose={() => {}} onCreated={created} />);
  const create = screen.getByRole('button', { name: 'Create project' });
  expect(create.hasAttribute('disabled')).toBe(true);
  fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Expansion' } });
  fireEvent.click(create);
  await waitFor(() =>
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ localId: undefined, name: 'Expansion' }))
  );
});
it('offers account setup, membership setup and recoverable errors', async () => {
  const data = () => useAssetCatalog.setState({ data: null, loaded: true });
  data();
  render(<ShareProjectDialog onClose={() => {}} onCreated={() => {}} />);
  expect(screen.getByRole('button', { name: 'Sign in to Zana' })).toBeTruthy();
  act(() => useAssetCatalog.setState({ data: { ...catalog, organizations: [] } }));
  fireEvent.click(screen.getByRole('button', { name: 'Open organizations' }));
  await waitFor(() => expect(api.open).toHaveBeenCalled());
  act(() => useAssetCatalog.setState({ error: 'Connect unreachable' }));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByRole('button', { name: 'Create project' });
});
it('publishes the selected thread file and handles rejection and cancellation', async () => {
  const attachment = { projectId: 'local', threadId: 't', path: 'brief.pdf', storage: true };
  render(<ThreadAssetAction {...attachment} />);
  api.publishThread
    .mockRejectedValueOnce(Error('Unavailable'))
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  fireEvent.click(screen.getByText('Add to Assets'));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByText('Add to Assets'));
  await waitFor(() => expect(screen.getByText('Add to Assets').hasAttribute('disabled')).toBe(false));
  fireEvent.click(screen.getByText('Add to Assets'));
  await screen.findByText('Added to Assets');
  expect(api.publishThread).toHaveBeenCalledWith({ ...attachment, sharedProjectId: 'cloud' });
});
it('keeps received projects independent of the local thread tree and respects filtering and disclosure', () => {
  const open = vi.fn(),
    create = vi.fn();
  const rows: AssetProject[] = [{ ...project, localId: null }];
  const tree = render(
    <MemoryRouter>
      <SharedAssetProjects projects={rows} filter="" open={open} create={create} />
    </MemoryRouter>
  );
  fireEvent.click(screen.getByRole('button', { name: 'Assets in Northstar' }));
  expect(open).toHaveBeenCalledWith('cloud');
  fireEvent.click(screen.getByRole('button', { name: 'Northstar' }));
  expect(screen.queryByText('Assets')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'New shared project' }));
  expect(create).toHaveBeenCalled();
  tree.rerender(
    <MemoryRouter>
      <SharedAssetProjects projects={rows} filter="missing" open={open} create={create} />
    </MemoryRouter>
  );
  expect(screen.queryByText('Northstar')).toBeNull();
  tree.unmount();
  render(
    <MemoryRouter initialEntries={['/project-assets/cloud']}>
      <AssetsChild project={project} open={open} />
    </MemoryRouter>
  );
  expect(screen.getByText('Assets').getAttribute('aria-current')).toBe('page');
});
it('drops stale account requests and unsubscribes after the window unmounts', async () => {
  let finish!: (data: typeof catalog) => void;
  api.catalog.mockImplementationOnce(
    () =>
      new Promise((r) => {
        finish = r;
      })
  );
  function Watch() {
    useAssetUpdates();
    return null;
  }
  const watch = render(<Watch />);
  api.catalog.mockResolvedValue(null);
  await act(async () => api.onChanged.mock.calls[0][0](true));
  await waitFor(() => expect(useAssetCatalog.getState().data).toBeNull());
  await act(async () => finish(catalog));
  expect(useAssetCatalog.getState().data).toBeNull();
  api.catalog.mockRejectedValueOnce(Error('Offline'));
  await act(async () => {
    await refreshAssets();
  });
  expect(useAssetCatalog.getState().error).toBe('Offline');
  watch.unmount();
  expect(api.onChanged.mock.results[0].value).toHaveBeenCalledOnce();
});

it('reports asset loading errors and shows upload guidance for an empty project', async () => {
  useAssetCatalog.setState({ data: null, loaded: false, error: '' });
  api.directory.mockRejectedValueOnce(Error('Offline')).mockResolvedValue({ folders: [], files: [] });
  view();
  await screen.findByText('Checking project access…');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Offline');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh assets' }));
  await screen.findByText('Upload the first file or add a file from a thread.');

  api.upload.mockResolvedValueOnce(false);
  fireEvent.click(screen.getByRole('button', { name: 'Upload file' }));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Upload file' }).disabled).toBe(false));
  expect(screen.queryByText('File published.')).toBeNull();
  act(() => useAssetCatalog.setState({ data: { ...catalog, projects: [{ ...project, canWrite: false }] } }));
  await screen.findByText('No files have been published yet.');
});
