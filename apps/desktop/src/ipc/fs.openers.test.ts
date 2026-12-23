import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '@zana-ai/zcc-desktop-contract';
import { bindIpcCtx } from './ctx.js';
const h = vi.hoisted(() => ({
  projects: vi.fn(() => [] as { path: string }[]),
  search: vi.fn(),
  worktrees: vi.fn(async () => [] as { path: string }[]),
  openIn: vi.fn(),
  trusted: vi.fn(),
  locate: vi.fn(),
  folders: ['/trusted'] as string[] | undefined
}));
vi.mock('@zana-ai/zcc-server/services/projects/git', () => ({ listWorktrees: h.worktrees }));
vi.mock('@zana-ai/zcc-server/services/projects/fs', async original => ({
  ...await original<typeof import('@zana-ai/zcc-server/services/projects/fs')>(), searchFiles: h.search
}));
vi.mock('electron', () => ({ ipcMain: { handle() {} }, BrowserWindow: {}, dialog: {}, shell: {}, clipboard: {} }));
vi.mock('./shared.js', () => ({ trustedProjectRoot: h.trusted, rejectRoot: () => ({ ok: false }) }));
vi.mock('../native/openers.js', () => ({ openIn: h.openIn }));
vi.mock('../native/preview-file-location.js', () => ({ previewFileLocation: h.locate }));
vi.mock('@zana-ai/zcc-server/electron-data-dir', () => ({ electronZccDataDir: () => '/data' }));
vi.mock('@zana-ai/zcc-host-daemon/identity', () => ({ readPersistedHostId: () => 'local' }));
vi.mock('@zana-ai/zcc-server/services/projects/store', () => ({
  store: { listProjects: h.projects, getConfig: () => ({ editorCodeBinary: 'my-code', terminalApp: 'pwsh', trustedPreviewFolders: h.folders }) },
  worktreeRoot: () => '/unused'
}));
import { registerFsIpc } from './fs.js';
const handlers = new Map<string, (...args: any[]) => any>();
beforeEach(() => {
  vi.clearAllMocks(); handlers.clear(); h.openIn.mockResolvedValue({ ok: true });
  const bind = (channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler);
  bindIpcCtx({ safeHandleFromWindow: bind, localProjects: () => [], safeHandle: bind } as never);
  registerFsIpc();
});

it('confines again when revealing and never calls the OS opener for unavailable files', async () => {
  const input = { path: 'app.dmg', source: 'workspace' };
  h.locate.mockResolvedValueOnce({ ok: true, path: '/real/project/app.dmg' });
  await expect(handlers.get(IPC.openers.revealFile)!(input)).resolves.toEqual({ ok: true });
  expect(h.openIn).toHaveBeenCalledExactlyOnceWith('finder', '/real/project/app.dmg');
  h.openIn.mockClear(); h.locate.mockResolvedValueOnce({ ok: false, message: 'Unavailable' });
  await expect(handlers.get(IPC.openers.revealFile)!(input)).resolves.toEqual({ ok: false, message: 'Unavailable' });
  expect(h.openIn).not.toHaveBeenCalled();
});

it('hands the trusted preview folders from main config to the location resolver', async () => {
  h.locate.mockResolvedValue({ ok: false });
  await handlers.get(IPC.openers.fileLocation)!({ path: 'a.md', source: 'workspace' });
  expect(h.locate.mock.calls[0][1].trustedPreviewFolders()).toEqual(['/trusted']);
  h.folders = undefined;
  expect(h.locate.mock.calls[0][1].trustedPreviewFolders()).toEqual([]);
  h.folders = ['/trusted'];
});

it('reads authoritative thread scope from the server and refuses server failures', async () => {
  h.locate.mockResolvedValue({ ok: false });
  await handlers.get(IPC.openers.fileLocation)!({ path: 'app.dmg', source: 'workspace' });
  const deps = h.locate.mock.calls[0][1];
  expect(deps).toMatchObject({ dataDir: '/data', localHostId: 'local', projects: [] });
  const request = vi.spyOn(globalThis, 'fetch');
  try {
    request.mockResolvedValueOnce(new Response(JSON.stringify({ thread: { hostId: 'local', cwd: '/real/project' } })));
    await expect(deps.thread('t1')).resolves.toEqual({ hostId: 'local', cwd: '/real/project' });
    expect(String(request.mock.calls[0][0])).toContain('/api/v1/threads/t1');
    request.mockResolvedValueOnce(new Response('', { status: 404 }));
    await expect(deps.thread('cli-1')).resolves.toBeNull();
    request.mockResolvedValueOnce(new Response('', { status: 503 }));
    await expect(deps.thread('t1')).rejects.toThrow('Thread unavailable');
  } finally { request.mockRestore(); }
});
const overrides = expect.objectContaining({ codeBinary: 'my-code', terminalApp: 'pwsh' });
it('opens the file inside a project root only once main trusts that root', async () => {
  h.trusted.mockResolvedValueOnce('/real/project');
  await expect(handlers.get(IPC.openers.openIn)!('code', '/real/project/a.ts', { projectRoot: '/project' })).resolves.toEqual({ ok: true });
  expect(h.trusted).toHaveBeenCalledWith('/project');
  expect(h.openIn).toHaveBeenCalledWith('code', '/real/project/a.ts', overrides, '/real/project');
});
it('drops an untrusted or malformed project root', async () => {
  h.trusted.mockResolvedValueOnce(null);
  await handlers.get(IPC.openers.openIn)!('cursor', '/etc/a.ts', { projectRoot: '/etc' });
  await handlers.get(IPC.openers.openIn)!('cursor', '/etc/a.ts', { projectRoot: 42 });
  await handlers.get(IPC.openers.openIn)!('finder', '/etc/a.ts');
  expect(h.trusted).toHaveBeenCalledOnce();
  expect(h.openIn.mock.calls.map((c) => c[3])).toEqual([null, null, null]);
});

it('cancels only the specified scan in the authenticated window and releases its listeners', async () => {
  const win = { webContents: new EventEmitter() };
  const other = { webContents: new EventEmitter() };
  const root = process.cwd();
  h.projects.mockReturnValueOnce([{ path: '/missing' }, { path: root }]);
  h.projects.mockReturnValueOnce([{ path: root }]);
  const waiting = Promise.withResolvers<void>();
  h.search.mockImplementation(async (_root, _query, _opts, signal: AbortSignal) => {
    await waiting.promise;
    return { hits: [], scanned: 0, truncated: signal.aborted };
  });
  const search = handlers.get(IPC.fs.searchFiles)!;
  const cancel = handlers.get(IPC.fs.cancelSearch)!;
  const pending = search(win, root, 'needle', {}, 'abc');
  const second = search(other, root, 'needle', {}, 'abc');
  await vi.waitFor(() => expect(h.search).toHaveBeenCalledTimes(2));
  expect(h.worktrees).not.toHaveBeenCalled();
  expect(h.search.mock.calls[0][4]).toBe(h.search.mock.calls[0][0]);
  expect(await search(win, root, 'needle', {}, 'abc')).toMatchObject({ truncated: true });
  expect(await search(win, root, 'needle', {}, 'x'.repeat(65))).toMatchObject({ truncated: true });
  cancel(win, 'xyz');
  expect(h.search.mock.calls[0][3].aborted).toBe(false);
  cancel(win, 'abc');
  waiting.resolve();
  expect(await pending).toMatchObject({ truncated: true });
  expect(await second).toMatchObject({ truncated: false });
  expect(win.webContents.eventNames()).toEqual([]);
  expect(other.webContents.eventNames()).toEqual([]);
  cancel(win, 'abc');
});

it('cancels during worktree discovery and rejects a foreign root', async () => {
  const win = { webContents: new EventEmitter() };
  const root = process.cwd();
  const delayed = Promise.withResolvers<{ path: string }[]>();
  h.projects.mockReturnValueOnce([{ path: '/missing' }, { path: '/also-missing' }]);
  h.worktrees.mockReturnValueOnce(delayed.promise);
  const search = handlers.get(IPC.fs.searchFiles)!;
  const pending = search(win, root, 'needle', {}, 'pending');
  handlers.get(IPC.fs.cancelSearch)!(win, 'pending');
  delayed.resolve([]);
  expect(await pending).toMatchObject({ truncated: true });
  expect(h.worktrees).toHaveBeenCalledOnce();
  expect(await search(win, root, 'needle')).toEqual({ hits: [], scanned: 0, truncated: false });
  expect(h.search).not.toHaveBeenCalled();
  expect(win.webContents.eventNames()).toEqual([]);
});

it('stops outstanding reads when a document is replaced, the renderer exits or its window closes', async () => {
  for (const event of ['did-start-navigation', 'render-process-gone', 'destroyed']) {
    const win = { webContents: new EventEmitter() };
    const root = process.cwd();
    h.projects.mockReturnValueOnce([{ path: root }]);
    const ready = Promise.withResolvers<AbortSignal>();
    h.search.mockImplementationOnce(async (_root, _query, _opts, signal: AbortSignal) => {
      ready.resolve(signal);
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return { hits: [], scanned: 0, truncated: true };
    });
    const pending = handlers.get(IPC.fs.searchFiles)!(win, root, 'test');
    const signal = await ready.promise;
    win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    win.webContents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    expect(signal.aborted).toBe(false);
    win.webContents.emit(event, { isMainFrame: true, isSameDocument: false });
    expect(signal.aborted).toBe(true);
    expect(await pending).toMatchObject({ truncated: true });
    expect(win.webContents.eventNames()).toEqual([]);
  }
});

it('bounds scans per window and releases a slot after a failure', async () => {
  const win = { webContents: new EventEmitter() };
  const root = process.cwd();
  const gate = Promise.withResolvers<void>();
  for (let i = 0; i < 5; i++) h.projects.mockReturnValueOnce([{ path: root }]);
  h.search.mockImplementationOnce(async () => {
    await gate.promise;
    throw new Error('failed read');
  });
  const result = { hits: [], scanned: 2, truncated: false };
  h.search.mockImplementation(async () => { await gate.promise; return result; });
  const search = handlers.get(IPC.fs.searchFiles)!;
  const scans = Array.from({ length: 4 }, (_, i) => search(win, root, 'needle', {}, String(i)));
  expect(await search(win, root, 'needle')).toMatchObject({ truncated: true });
  gate.resolve();
  const settled = await Promise.allSettled(scans);
  expect(settled.map(item => item.status)).toEqual(['rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
  expect(await search(win, root, 'needle')).toEqual(result);
  expect(win.webContents.eventNames()).toEqual([]);
});
