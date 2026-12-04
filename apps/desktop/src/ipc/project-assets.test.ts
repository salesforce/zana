import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '@zana-ai/zcc-desktop-contract';
const { pick, confirm } = vi.hoisted(() => ({ pick: vi.fn(), confirm: vi.fn() }));
vi.mock('electron', () => ({ dialog: { showOpenDialog: pick, showMessageBox: confirm } }));
import { registerProjectAssets } from './project-assets.js';

const id = randomUUID(),
  org = randomUUID(),
  local = randomUUID(),
  file = randomUUID();
const row = { id, localId: local, name: 'Sales', canWrite: true };
const limits = { directUpload: false, inlineBytes: 100, maxFileBytes: 100 };
const request = vi.fn();
const live = { request, signal: new AbortController().signal };
const client = { assetAccount: vi.fn(), openAssets: vi.fn() };
const deps = {
  project: vi.fn(),
  scope: vi.fn(),
  threadProject: vi.fn(),
  serverUrl: () => 'http://127.0.0.1/',
  changed: vi.fn()
};
const handlers = new Map<string, Function>();
const run = (name: keyof typeof IPC.projectAssets, ...args: unknown[]) =>
  handlers.get(IPC.projectAssets[name])!({ id: 7 }, ...args);
const attachment = {
  projectId: local,
  sharedProjectId: id,
  threadId: 'thread-7',
  path: 'proposal.md',
  storage: true
};
beforeEach(() => {
  vi.resetAllMocks();
  requests();
  client.assetAccount.mockResolvedValue(live);
  deps.project.mockReturnValue({ name: 'Registered name' });
  deps.threadProject.mockResolvedValue(local);
  registerProjectAssets(((key: string, fn: Function) => handlers.set(key, fn)) as never, client as never, deps);
});
afterEach(() => vi.unstubAllGlobals());
function requests() {
  request.mockImplementation(async (action) => {
    if (action === 'desktop-projects') return { projects: [row] };
    if (action === 'members') return { members: [{ id: 'n', name: 'Nia' }] };
    if (action === 'files') return { uploadLimits: limits };
    if (action === 'project') return row;
    return { id };
  });
}
it('maps catalog, member, directory, create and review actions to the signed-in account', async () => {
  expect(await run('catalog')).toEqual({ projects: [row] });
  expect(await run('members', org)).toHaveLength(1);
  await run('directory', id, 'briefs');
  expect(request).toHaveBeenLastCalledWith('files', { projectId: id, directory: 'briefs' });
  await run('create', { organizationId: org, creationId: file, localId: local, name: 'Ignored', memberId: 'n' });
  expect(request).toHaveBeenLastCalledWith(
    'project-create',
    {},
    expect.objectContaining({ name: 'Registered name', visibility: 'private', localId: local, memberId: 'n' })
  );
  deps.project.mockReturnValueOnce({ name: 'x'.repeat(121) });
  await run('create', { organizationId: org, localId: local, creationId: file, name: 'Short title' });
  expect(request).toHaveBeenLastCalledWith('project-create', {}, expect.objectContaining({ name: 'Short title', localId: local }));
  await run('create', { organizationId: org, creationId: file, name: 'Cloud only' });
  expect(request).toHaveBeenLastCalledWith(
    'project-create',
    {},
    expect.objectContaining({ name: 'Cloud only', localId: undefined })
  );
  await run('open', id, 'access', file);
  expect(client.openAssets.mock.calls[0][0].get('project')).toBe(id);
  expect(client.openAssets.mock.calls[0][0].get('kind')).toBe('access');
  await expect(run('open', 'bad')).rejects.toThrow('Invalid project');
  await expect(run('directory', id, '../elsewhere')).rejects.toThrow('directory');
  await expect(run('create', { organizationId: org, creationId: file, name: ' ' })).rejects.toThrow('name');
  deps.scope.mockReturnValue('another');
  await expect(run('publishThread', attachment)).rejects.toThrow('unavailable');
});
it('requires a live account, a matching thread and a writable binding before reading bytes', async () => {
  client.assetAccount.mockResolvedValueOnce(null);
  expect(await run('catalog')).toBeNull();
  client.assetAccount.mockResolvedValueOnce(null);
  await expect(run('members', org)).rejects.toThrow('Sign in');
  request.mockRejectedValueOnce(Error('Sign in to your Zana account.'));
  expect(await run('catalog')).toBeNull();
  request.mockRejectedValueOnce(Error('unavailable'));
  await expect(run('catalog')).rejects.toThrow('unavailable');
  deps.threadProject.mockResolvedValueOnce('other');
  await expect(run('publishThread', attachment)).rejects.toThrow('does not belong');
  await expect(run('publishThread', { ...attachment, sharedProjectId: org })).rejects.toThrow('publishing access');
  await expect(run('publishThread', { ...attachment, path: 'folder/' })).rejects.toThrow('Select a file');
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockResolvedValueOnce({ response: 0 });
  expect(await run('publishThread', attachment)).toBe(false);
});
it('uses the bounded thread download and publishes only the selected file', async () => {
  const download = vi.fn(async () => new Response('notes', { headers: { 'content-length': '5' } }));
  vi.stubGlobal('fetch', download);
  confirm.mockResolvedValue({ response: 1 });
  expect(await run('publishThread', attachment)).toBe(true);
  expect(download).toHaveBeenCalledWith(
    expect.objectContaining({ pathname: '/api/v1/file-preview/download' }),
    expect.anything()
  );
  expect(request).toHaveBeenLastCalledWith(
    'publish',
    {},
    { projectId: id, expectedVersion: 0, path: 'proposal.md', contentBase64: 'bm90ZXM=' }
  );
  expect(deps.changed).toHaveBeenCalledOnce();
});
it('reads a native-picked file only after confirming write access and handles cancellation and concurrent picks', async () => {
  request.mockResolvedValueOnce({ canWrite: false });
  await expect(run('upload', id, '')).rejects.toThrow('role');
  expect(pick).not.toHaveBeenCalled();
  let finish!: (v: unknown) => void;
  pick.mockImplementationOnce(
    () =>
      new Promise((ok) => {
        finish = ok;
      })
  );
  const pending = run('upload', id, '');
  await vi.waitFor(() => expect(pick).toHaveBeenCalledOnce());
  await expect(run('upload', id, '')).rejects.toThrow('Another file');
  finish({ canceled: true });
  expect(await pending).toBe(false);
  const dir = await mkdtemp(join(tmpdir(), 'zcc-assets-test-'));
  try {
    const path = join(dir, 'proposal.csv');
    await writeFile(path, 'a,b');
    pick.mockResolvedValue({ filePaths: [path] });
    expect(await run('upload', id, 'reports')).toBe(true);
    expect(request).toHaveBeenLastCalledWith(
      'publish',
      {},
      expect.objectContaining({ path: 'reports/proposal.csv', projectId: id })
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
