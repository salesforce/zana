// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ServerFiles from './ServerFiles';

const projectId = 'review';
const link = { id: 'shared', folder: 'reports', canRemove: true };
function stub(serve: (action: string, params: URLSearchParams, body?: Record<string, string>) => unknown) {
  const fn = vi.fn(async (path: string, init: RequestInit) => {
    const url = new URL(path, location.origin);
    const result = serve(url.pathname.split('/').filter(Boolean).at(-1)!, url.searchParams, init.body ? JSON.parse(String(init.body)) : undefined);
    return result instanceof Response ? result : Response.json(result);
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

it('opens a saved file using the parent directory on the server, then navigates and copies a link', async () => {
  window.history.replaceState(null, '', '/projects/?project=review&workspace=shared&path=api%2Fserver.ts&kind=file');
  const downloadClipboard = vi.fn(async () => {});
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText: downloadClipboard } } }));
  const fetcher = stub((action, params) => {
    if (action === 'workspaces') return { links: [link] };
    expect(action).toBe('browse');
    expect(params.get('linkId')).toBe('shared');
    expect(params.get('path')).toBe('api');
    return { entries: [{ kind: 'file', name: 'server.ts' }] };
  });
  render(<ServerFiles projectId={projectId} canManage={false}/>);
  const download = await screen.findByRole('link', { name: 'Download file' });
  expect(download.getAttribute('href')).toBe('/api/connect/collaboration/live-download/?projectId=review&linkId=shared&path=api%2Fserver.ts');
  expect(screen.queryByRole('button', { name: 'Unlink' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Link server folder' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Copy file link' }));
  await screen.findByText('Link copied.');
  expect(downloadClipboard).toHaveBeenCalledWith(window.location.href);
  fireEvent.click(screen.getByRole('button', { name: 'Up one folder' }));
  fireEvent.click(await screen.findByRole('button', { name: 'server.ts' }));
  expect(window.location.search).toContain('kind=file');
  expect(fetcher.mock.calls.every(([url]) => !url.includes('/sources/') && !url.includes('/live-download/'))).toBe(true);
});

it('lets a manager select one top-level folder and stop sharing it with confirmation', async () => {
  let linked = false;
  const fetcher = stub((action, params, body) => {
    switch (action) {
      case 'workspaces': return { links: linked ? [link] : [] };
      case 'servers': return { servers: [{ id: 's-off', name: 'Offline machine', live: false }, { id: 's1', name: 'Build machine', live: true }] };
      case 'sources':
        expect(params.get('serverId')).toBe('s1');
        return { projects: [{ id: 'repo', name: 'Product' }] };
      case 'folders':
        expect(params.get('sourceId')).toBe('repo');
        return { entries: [{ kind: 'dir', name: 'reports' }, { kind: 'file', name: 'index.md' }] };
      case 'link-folder':
        expect(body).toEqual({ projectId, sourceId: 'repo', serverId: 's1', folder: 'reports' });
        linked = true; return { id: link.id };
      case 'unlink-folder':
        expect(body).toEqual({ projectId, linkId: link.id }); linked = false; return { removed: true };
      default: throw new Error(action);
    }
  });
  render(<ServerFiles projectId={projectId} canManage/>);
  await screen.findByText('No server folders are shared with this Project.');
  fireEvent.click(screen.getByRole('button', { name: 'Link server folder' }));
  const offline = await screen.findByRole('option', { name: 'Offline machine (offline)' });
  expect((offline as HTMLOptionElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Server'), { target: { value: 's1' } });
  await screen.findByRole('option', { name: 'Product' });
  fireEvent.change(screen.getByLabelText('Registered Project'), { target: { value: 'repo' } });
  await screen.findByRole('option', { name: 'reports' });
  expect(screen.queryByRole('option', { name: 'index.md' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Top-level folder'), { target: { value: 'reports' } });
  fireEvent.click(screen.getByRole('button', { name: 'Share folder' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Unlink' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(fetcher.mock.calls.some(([url]) => url.includes('/unlink-folder/'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Unlink' }));
  fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }));
  await screen.findByText('No server folders are shared with this Project.');
});

it('handles offline, moved and revoked files without offering stale downloads', async () => {
  let available: 'offline' | 'moved' | 'revoked' = 'offline';
  window.history.replaceState(null, '', '/projects/?project=review&workspace=shared&path=archive.zip&kind=file');
  stub(action => {
    if (action === 'workspaces') return { links: available === 'revoked' ? [] : [link] };
    return available === 'offline' ? Response.json({ error: 'workspace_host_unavailable' }, { status: 503 }) : { entries: [] };
  });
  render(<ServerFiles projectId={projectId} canManage={false}/>);
  expect((await screen.findByRole('alert')).textContent).toContain('Bring it online');
  available = 'moved'; fireEvent.click(screen.getByRole('button', { name: 'Refresh folders' }));
  await screen.findByText('This file is no longer in the shared folder.');
  expect(screen.queryByRole('link', { name: 'Download file' })).toBeNull();
  available = 'revoked'; fireEvent.click(screen.getByRole('button', { name: 'Refresh folders' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('access has changed'));
});

it('captures a live file into the chosen Project path, requiring the writer to confirm the next version', async () => {
  window.history.replaceState(null, '', '/projects/?project=review&workspace=shared&path=server.ts&kind=file');
  let current = true;
  const captured = vi.fn();
  const refreshed = vi.fn();
  stub((action, params, body) => {
    if (action === 'workspaces') return { links: [link] };
    if (action === 'browse') return { entries: [{ kind: 'file', name: 'server.ts' }] };
    if (action === 'files') {
      expect(params.get('directory')).toBe(current ? 'reports' : 'exports');
      return current ? { files: [{ id: 'stored', path: 'reports/server.ts', version: 2 }] } : Response.json({ error: 'folder_unavailable' }, { status: 404 });
    }
    if (action === 'capture') {
      captured(body);
      return { id: 'stored', path: body!.destinationPath, version: current ? 3 : 1 };
    }
    throw new Error(action);
  });
  render(<ServerFiles projectId={projectId} canManage={false} canPublish onPublished={refreshed}/>);
  const trigger = await screen.findByText('Save version to Project files');
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: 'Save snapshot' }));
  await screen.findByText('Version 2 is already saved at this path.', { exact: false });
  expect(captured).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save version 3' }));
  const saved = await screen.findByRole('link', { name: 'Open saved version 3' });
  expect(saved.getAttribute('href')).toBe('/projects/?project=review&file=stored&version=3');
  expect(captured).toHaveBeenCalledWith({ projectId, linkId: 'shared', path: 'server.ts', destinationPath: 'reports/server.ts', fileId: 'stored', expectedVersion: 2 });
  current = false;
  fireEvent.change(screen.getByLabelText('Destination in Project files'), { target: { value: 'exports/new.ts' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save snapshot' }));
  await screen.findByRole('link', { name: 'Open saved version 1' });
  expect(captured).toHaveBeenLastCalledWith({ projectId, linkId: 'shared', path: 'server.ts', destinationPath: 'exports/new.ts', expectedVersion: 0 });
  expect(refreshed).toHaveBeenCalledTimes(2);
});
