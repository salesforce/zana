import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAuthoredPage,
  getAuthoredPage,
  listAuthoredPages,
  startAuthoredPageBuild
} from './authored-view-pages.js';
import type { ProductHttpContext } from './product-context.js';

const { start, thread } = vi.hoisted(() => ({ start: vi.fn(), thread: vi.fn() }));
vi.mock('../services/threads/conversation-create.js', () => ({ createConversationFromRequest: start }));
vi.mock('@zana-ai/zcc-db', () => ({ getConversationThread: thread }));
const sandbox = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  homedir: () => sandbox.home
}));
beforeEach(async () => {
  start.mockReset();
  thread.mockReset();
  sandbox.home = await mkdtemp(join(tmpdir(), 'zcc-authored-'));
});
afterEach(async () => {
  await rm(sandbox.home, { recursive: true, force: true });
});

async function setup() {
  const dataDir = join(sandbox.home, 'data');
  await mkdir(dataDir);
  const sources = new Map<
    string,
    { id: string; sourceKind: string; rootDir: string; appEntry: string | null; serverEntry?: string }
  >();
  const projects = new Map<string, { id: string; path: string; remote?: boolean }>();
  const install = vi.fn(async (dir: string) => {
    const id = basename(dir);
    sources.set(id, { id, sourceKind: 'path', rootDir: dir, appEntry: './app.tsx' });
  });
  const add = vi.fn(async (dir: string) => {
    const p = { id: 'project-' + basename(dir), path: dir };
    projects.set(p.id, p);
    return p;
  });
  const appUrl = vi
    .fn<(id: string) => string | null>()
    .mockImplementation((id) => '/plugins/' + id + '/assets/app.js?v=1');
  const ctx = {
    productInstanceId: randomUUID(),
    dataDir,
    plugins: {
      get: (id: string) => sources.get(id),
      list: () => [...sources.values()],
      install,
      reload: vi.fn(),
      appUrl
    },
    projects: { list: () => [...projects.values()], add },
    hub: { emit: vi.fn() }
  } as unknown as ProductHttpContext;
  return { dataDir, ctx, sources, projects, install, add, appUrl };
}

describe('personal page source ownership and preview', () => {
  it('allocates one unlisted page for concurrent retries, records no user paths, and detects a real reload', async () => {
    const { ctx, sources, appUrl, install } = await setup();
    const key = randomUUID();
    const [first, again] = await Promise.all([
      createAuthoredPage(ctx, 'Desk', key),
      createAuthoredPage(ctx, 'Desk', key)
    ]);
    expect(first).toEqual(again);
    expect(first).toEqual({
      appUrl: expect.stringContaining('app.js?v=1'),
      name: 'Desk',
      pluginId: expect.stringMatching(/^desk-/),
      projectId: expect.any(String),
      revision: expect.any(String),
      starterRevision: first.revision
    });
    expect(install).toHaveBeenCalledTimes(1);
    const source = sources.get(first.pluginId)!;
    expect(await readFile(join(source.rootDir, 'app.tsx'), 'utf8')).toContain("placement: 'unlisted'");
    expect(await readFile(join(source.rootDir, 'app.js'), 'utf8')).toContain("placement: 'unlisted'");
    const guide = await readFile(join(source.rootDir, 'AGENTS.md'), 'utf8');
    expect(guide).toContain('ZCC_SERVER_URL');
    expect(guide).not.toContain('zcc plugin install .');
    expect(await listAuthoredPages(ctx)).toEqual([first]);
    appUrl.mockReturnValue('/app?v=2');
    expect((await getAuthoredPage(ctx, first.pluginId))?.revision).toBe(first.revision);
    await writeFile(join(source.rootDir, 'app.js'), 'export default {};');
    appUrl.mockReturnValue('/app?v=3');
    const changed = await getAuthoredPage(ctx, first.pluginId);
    expect(changed?.starterRevision).toBe(first.revision);
    expect(changed?.revision).not.toBe(first.revision);
    await writeFile(join(source.rootDir, 'app.css'), 'main{color:teal}');
    appUrl.mockReturnValue('/app?v=4');
    const styled = await getAuthoredPage(ctx, first.pluginId);
    expect(styled?.revision).not.toBe(changed?.revision);
    source.serverEntry = 'server.mjs';
    await writeFile(join(source.rootDir, 'server.mjs'), 'export default () => {};');
    appUrl.mockReturnValue('/app?v=5');
    expect((await getAuthoredPage(ctx, first.pluginId))?.revision).not.toBe(styled?.revision);
    await rm(join(source.rootDir, 'server.mjs'));
    appUrl.mockReturnValue('/app?v=6');
    expect(await listAuthoredPages(ctx)).toMatchObject([{ pluginId: first.pluginId, revision: null }]);
    await expect(createAuthoredPage(ctx, 'Other name', key)).rejects.toThrow('another page');
    appUrl.mockReturnValue(null);
    expect((await getAuthoredPage(ctx, first.pluginId))?.revision).toBeNull();
  });
  it('resumes an interrupted install and project registration without allocating another source', async () => {
    const { ctx, install, add } = await setup();
    const key = randomUUID();
    install.mockRejectedValueOnce(Error('network'));
    await expect(createAuthoredPage(ctx, 'Desk', key)).rejects.toThrow('network');
    add.mockRejectedValueOnce(Error('disk'));
    await expect(createAuthoredPage(ctx, 'Desk', key)).rejects.toThrow('disk');
    const page = await createAuthoredPage(ctx, 'Desk', key);
    expect(install).toHaveBeenCalledTimes(2);
    expect(await readdir(join(sandbox.home, 'zcc-workspace', 'extensions'))).toEqual([page.pluginId]);
  });
  it('omits missing, replaced, and foreign projects and never redirects an edit to their source', async () => {
    const { ctx, projects, sources } = await setup();
    const key = randomUUID();
    const page = await createAuthoredPage(ctx, 'Desk', key);
    const project = projects.get(page.projectId)!;
    project.remote = true;
    expect(await listAuthoredPages(ctx)).toEqual([]);
    project.remote = false;
    project.path = sandbox.home;
    expect(await getAuthoredPage(ctx, page.pluginId)).toBeUndefined();
    project.path = sources.get(page.pluginId)!.rootDir;
    sources.get(page.pluginId)!.sourceKind = 'git';
    expect(await getAuthoredPage(ctx, page.pluginId)).toBeUndefined();
    sources.delete(page.pluginId);
    await expect(createAuthoredPage(ctx, 'Desk', key)).rejects.toThrow('removed or moved');
    expect(await getAuthoredPage(ctx, 'outside')).toBeUndefined();
  });
  it('rejects malformed input, absent plugin host and symlinked project roots', async () => {
    const { ctx } = await setup();
    for (const name of ['', {}, 'bad\u0001', 'x'.repeat(61)])
      await expect(createAuthoredPage(ctx, name)).rejects.toThrow('page name');
    await expect(createAuthoredPage(ctx, 'Desk', '../../other')).rejects.toThrow('Invalid page');
    await expect(createAuthoredPage({ ...ctx, plugins: undefined }, 'Desk')).rejects.toThrow('unavailable');
    await mkdir(join(sandbox.home, 'outside'));
    await symlink(join(sandbox.home, 'outside'), join(sandbox.home, 'zcc-workspace'), 'dir');
    await expect(createAuthoredPage(ctx, 'Desk')).rejects.toThrow('moved');
  });
});

describe('one build per personal page', () => {
  it('shares simultaneous dispatch, rejects competitors, and restores a receipt after restart', async () => {
    const { ctx } = await setup();
    const page = await createAuthoredPage(ctx, 'Desk');
    const input = {
      launchId: randomUUID(),
      providerId: 'codex',
      view: 'Sales',
      mode: 'create',
      request: 'Group by owner'
    };
    const edit = { ...input, mode: 'edit', request: 'Change heading' };
    let finish!: () => void;
    start.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    const first = startAuthoredPageBuild(ctx, page.pluginId, 18996, input);
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    const duplicate = startAuthoredPageBuild(ctx, page.pluginId, 18996, input);
    await expect(startAuthoredPageBuild(ctx, page.pluginId, 18996, edit)).rejects.toThrow('Another build');
    const launch = start.mock.calls[0]![1];
    expect(launch).toMatchObject({
      id: expect.any(String),
      projectId: page.projectId,
      title: 'Build Desk',
      providerId: 'codex',
      environment: { kind: 'unmanaged' }
    });
    expect(launch.input[0]).toContain(ctx.productInstanceId);
    expect(launch.input[0]).toContain('ZCC_SERVER_URL=http://127.0.0.1:18996 zcc plugin reload ' + page.pluginId);
    expect(launch.input[0]).toContain('Group by owner');
    expect(launch.input[0]).not.toContain('zcc plugin build');
    finish();
    const receipt = await first;
    expect(await duplicate).toEqual(receipt);
    expect(receipt).toEqual({ threadId: launch.id, baseline: page.revision });
    const restarted = { ...ctx };
    let status = 'active';
    thread.mockImplementation((_db, id) => (id === launch.id ? { id, projectId: page.projectId, status } : null));
    expect((await getAuthoredPage(restarted, page.pluginId))?.lastBuild).toEqual(receipt);
    expect(await startAuthoredPageBuild(restarted, page.pluginId, 18996, input)).toEqual(receipt);
    await expect(startAuthoredPageBuild(restarted, page.pluginId, 18996, edit)).rejects.toThrow('Another build');
    status = 'idle';
    start.mockResolvedValue({});
    const next = await startAuthoredPageBuild(restarted, page.pluginId, 18996, edit);
    expect(next.threadId).not.toBe(launch.id);
    expect(start).toHaveBeenCalledTimes(2);
    await expect(startAuthoredPageBuild(restarted, page.pluginId, 18996, input)).rejects.toThrow('superseded');
  });
  it('permits retry after failure before dispatch and rejects invalid targets before writing', async () => {
    const { ctx } = await setup();
    const page = await createAuthoredPage(ctx, 'Desk');
    const input = { launchId: randomUUID(), providerId: 'codex', mode: 'edit', request: 'Change heading' };
    await expect(startAuthoredPageBuild(ctx, page.pluginId, undefined, input)).rejects.toThrow('identify');
    await expect(startAuthoredPageBuild(ctx, page.pluginId, 18996, { ...input, launchId: 'bad' })).rejects.toThrow(
      'Invalid'
    );
    start.mockRejectedValueOnce(Error('provider disconnected')).mockResolvedValueOnce({});
    await expect(startAuthoredPageBuild(ctx, page.pluginId, 18996, input)).rejects.toThrow(
      'provider disconnected'
    );
    expect((await getAuthoredPage(ctx, page.pluginId))?.lastBuild).toBeUndefined();
    const retry = await startAuthoredPageBuild(ctx, page.pluginId, 18996, input);
    expect(start.mock.calls[0]![1].id).toBe(retry.threadId);
  });
});
