import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '@zana-ai/zcc-desktop-contract';
import { bindIpcCtx } from './ctx.js';

vi.mock('electron', () => ({ ipcMain: {}, BrowserWindow: { getFocusedWindow: () => null }, dialog: {}, shell: {} }));
vi.mock('./shared-product-registry.js', () => ({ registerSharedProduct() {} }));
const cfg = vi.hoisted(() => ({ folder: false }));
vi.mock('@zana-ai/zcc-server/services/projects/store', () => ({
  store: { listProjects: () => [], getConfig: () => ({ pluginFolderInstallEnabled: cfg.folder }) },
  scratchWorkspaceRoot: () => '/unused', worktreeRoot: () => '/unused'
}));
vi.mock('@zana-ai/zcc-server/services/projects/git-clone', () => ({ cloneProject: vi.fn() }));
import { cloneProject } from '@zana-ai/zcc-server/services/projects/git-clone';
import { OPEN_POLICY_TEST_FLAG } from '@zana-ai/zcc-server/plugins/install-policy';
import { registerExtensionsIpc } from './extensions.js';

const handlers = new Map<string, (...args: any[]) => any>();
const installPlugin = vi.fn();
const flags = globalThis as Record<symbol, unknown>;

beforeEach(() => {
  flags[OPEN_POLICY_TEST_FLAG] = false;
  cfg.folder = false; handlers.clear(); vi.clearAllMocks();
  bindIpcCtx({ safeHandle: (c: string, h: (...a: any[]) => any) => handlers.set(c, h),
    runtimeSupervisor: { installPlugin }, mainWindow: () => null,
    extensionEntries: [], builtinIds: new Set(), safeSend() {}, logMainError() {} } as any);
  registerExtensionsIpc();
});
afterEach(() => { flags[OPEN_POLICY_TEST_FLAG] = true; });

const install = (input: Record<string, unknown>) => handlers.get(IPC.extensions.install)!(input);

it.each([
  ['git', { kind: 'git', url: 'https://example.test/p.git' }],
  ['npm', { kind: 'npm', name: 'some-plugin' }],
  ['localArchive', { kind: 'localArchive' }],
  ['localDir', { kind: 'localDir' }]
])('refuses %s install by policy before any work', async (_n, input) => {
  const result = await install(input);
  expect(result).toMatchObject({ ok: false, code: 'INSTALL_POLICY' });
  expect(cloneProject).not.toHaveBeenCalled();
  expect(installPlugin).not.toHaveBeenCalled();
});

it('folder opt-in keeps git/npm refused', async () => {
  cfg.folder = true;
  await expect(install({ kind: 'git', url: 'https://example.test/p.git' })).resolves.toMatchObject({ code: 'INSTALL_POLICY' });
});

const adoptLocalSource = vi.fn();
const rebindWithAdopt = () => {
  handlers.clear();
  bindIpcCtx({ safeHandle: (c: string, h: (...a: any[]) => any) => handlers.set(c, h),
    runtimeSupervisor: { installPlugin }, mainWindow: () => null, adoptLocalSource,
    extensionEntries: [], builtinIds: new Set(), safeSend() {}, logMainError() {} } as any);
  registerExtensionsIpc();
};

it('adoptLocal is refused by policy before opening the picker', async () => {
  const result = await handlers.get(IPC.extensions.adoptLocal)!();
  expect(result).toMatchObject({ ok: false, code: 'INSTALL_POLICY' });
});

it('adoptLocal passes the gate with the folder opt-in (then needs a window)', async () => {
  cfg.folder = true;
  const result = await handlers.get(IPC.extensions.adoptLocal)!();
  expect(result).toMatchObject({ ok: false, code: 'NO_WINDOW' });
});

it('adoptLocalGit is refused by policy before cloning, even with the folder opt-in', async () => {
  rebindWithAdopt();
  for (const folder of [false, true]) {
    cfg.folder = folder;
    const result = await handlers.get(IPC.extensions.adoptLocalGit)!({ url: 'https://example.test/p.git' });
    expect(result).toMatchObject({ ok: false, code: 'INSTALL_POLICY' });
  }
  expect(cloneProject).not.toHaveBeenCalled();
  expect(adoptLocalSource).not.toHaveBeenCalled();
});

it('adoptLocal/adoptLocalGit proceed when the policy is open', async () => {
  rebindWithAdopt();
  flags[OPEN_POLICY_TEST_FLAG] = true;
  (cloneProject as any).mockResolvedValue({ ok: false, code: 'CLONE_FAILED', message: 'nope' });
  const git = await handlers.get(IPC.extensions.adoptLocalGit)!({ url: 'https://example.test/p.git' });
  expect(git).toMatchObject({ ok: false, code: 'CLONE_FAILED' });
  expect(cloneProject).toHaveBeenCalledOnce();
  expect(await handlers.get(IPC.extensions.adoptLocal)!()).toMatchObject({ code: 'NO_WINDOW' });
});

const resolveRelease = vi.hoisted(() => vi.fn());
vi.mock('@zana-ai/zcc-server/services/extensions/extension-registry', async (orig) => ({
  ...(await orig<object>()), resolveMarketplaceRelease: resolveRelease, applyRelease: vi.fn()
}));

it('registry-channel marketplace install of a non-installed id is refused before resolving', async () => {
  const result = await install({ kind: 'marketplace', id: 'not-a-catalog-entry' });
  expect(result).toMatchObject({ ok: false, code: 'INSTALL_POLICY' });
  expect(resolveRelease).not.toHaveBeenCalled();
});

it('registry-channel update of an already-installed id is not policy-gated', async () => {
  handlers.clear();
  bindIpcCtx({ safeHandle: (c: string, h: (...a: any[]) => any) => handlers.set(c, h),
    runtimeSupervisor: { installPlugin }, mainWindow: () => null,
    extensionEntries: [{ id: 'installed-ext' }], builtinIds: new Set(), safeSend() {}, logMainError() {} } as any);
  registerExtensionsIpc();
  resolveRelease.mockResolvedValue(null);
  const result = await install({ kind: 'marketplace', id: 'installed-ext' });
  expect(result).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  expect(resolveRelease).toHaveBeenCalledOnce();
});
