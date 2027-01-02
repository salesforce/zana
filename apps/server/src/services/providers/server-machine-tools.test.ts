import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  archiveConversationThread,
  createConversationThread,
  destroyHost,
  ensureServerPlacementHost,
  openDatabase,
  SERVER_PLACEMENT_HOST_ID,
  upsertHost,
  type ConversationThreadRow,
} from '@zana-ai/zcc-db';
import type { ProductHttpContext } from '../../http/product-context.js';
import { callServerMachineTool, serverMachineTools } from './server-machine-tools.js';

let root: string;
let db: ReturnType<typeof openDatabase>;
let thread: ConversationThreadRow;
let ctx: ProductHttpContext;
let projects: Record<string, unknown>[];
function paths(...values: string[]) {
  return {
    paths: values.map((path) => ({
      kind: 'file',
      name: path.split('/').at(-1),
      path,
      score: 1,
      positions: [],
    })),
    truncated: false,
  };
}
const rpc = vi.fn(async (): Promise<unknown> => paths('src/a.ts'));
const resolve = vi.fn((id: string) => id);
const session = { instanceId: 'owner-session' };
const getSession = vi.fn((): typeof session | undefined => session);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-tool-'));
  db = openDatabase(join(root, 'test.sqlite'));
  ensureServerPlacementHost(db);
  rpc.mockClear();
  getSession.mockClear();
  resolve.mockClear();
  thread = createConversationThread(db, {
    projectId: 'project',
    hostId: SERVER_PLACEMENT_HOST_ID,
    environmentId: null,
    providerId: 'server-test',
  });
  projects = [{ id: 'project', path: '/app/current', sources: [{ hostId: 'elsewhere', path: '/other' }] }];
  ctx = {
    db,
    toProjects: () => projects,
    hostHub: { callHostOnlineRpc: rpc, resolveHostId: resolve, getSession },
  } as unknown as ProductHttpContext;
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});
function primary() {
  upsertHost(db, {
    id: 'primary',
    name: 'Primary',
    homeDir: '/home/test',
    hostKeyHash: 'a'.repeat(64),
    isPrimary: true,
  });
}
function call(input: unknown = {}, signal = new AbortController().signal) {
  return callServerMachineTool(ctx, thread, 'project_files_list', input, signal);
}
it('offers metadata only after a project owner is enrolled and connected, never picking an alternate source', async () => {
  expect(serverMachineTools(ctx, thread)).toEqual([]);
  expect((await call()).success).toBe(false);
  primary();
  expect(serverMachineTools(ctx, thread).map((t) => t.name)).toEqual(['project_files_list']);
  expect((await call({ query: 'src/a', limit: 7 })).success).toBe(true);
  expect(rpc).toHaveBeenCalledWith({
    hostId: 'primary',
    timeoutMs: 5000,
    command: {
      type: 'host.list_paths',
      path: '/app/current',
      includeFiles: true,
      includeDirectories: true,
      limit: 7,
      query: 'src/a',
    },
  });
  resolve.mockImplementationOnce(() => {
    throw Error('offline');
  });
  expect(serverMachineTools(ctx, thread)).toEqual([]);
  resolve.mockReturnValueOnce('elsewhere');
  expect((await call()).success).toBe(false);
  expect(rpc).toHaveBeenCalledTimes(1);
});
it('requires an explicit remote owner and its saved remote checkout, refusing unavailable or destroyed hosts', async () => {
  primary();
  projects[0].remote = { remotePath: '/repos/fixed' };
  expect(serverMachineTools(ctx, thread)).toEqual([]);
  projects[0].hostId = 'remote';
  expect(serverMachineTools(ctx, thread)).toEqual([]);
  upsertHost(db, { id: 'remote', name: 'Remote', hostKeyHash: 'b'.repeat(64), isPrimary: false });
  expect((await call()).success).toBe(true);
  expect(rpc).toHaveBeenCalledWith(
    expect.objectContaining({
      hostId: 'remote',
      command: expect.objectContaining({ path: '/repos/fixed' }),
    }),
  );
  destroyHost(db, 'remote');
  expect((await call()).success).toBe(false);
  expect(rpc).toHaveBeenCalledOnce();
});
it('refuses stale thread bindings, unregistered projects, Quick Agents and ambient roots', async () => {
  primary();
  for (const overrides of [
    { id: 'no' },
    { providerId: 'other' },
    { providerThreadId: 'stale' },
    { environmentId: 'other' },
    { hostId: 'other' },
    { projectId: 'no' },
  ])
    expect(serverMachineTools(ctx, { ...thread, ...overrides })).toEqual([]);
  for (const path of ['', '/', '/home/test', 'relative', '/repo/../other', 'C:\\']) {
    projects[0].path = path;
    expect((await call()).success).toBe(false);
  }
  projects[0].path = '/app/current';
  projects[0].quickAgent = true;
  expect(serverMachineTools(ctx, thread)).toEqual([]);
  projects = [];
  expect(serverMachineTools(ctx, thread)).toEqual([]);
  expect(rpc).not.toHaveBeenCalled();
});
it('does not accept alternate hosts, paths, hidden names, arbitrary tools or large limits', async () => {
  primary();
  for (const input of [
    { hostId: 'other' },
    { path: '../../anything' },
    { projectId: 'x' },
    { query: '../passwd' },
    { query: '.git' },
    { query: '/other' },
    { query: 'D:\\secrets' },
    { query: 'a\u0000b' },
    { limit: 61 },
    { limit: -1 },
  ]) {
    expect((await call(input)).success).toBe(false);
  }
  expect(
    (await callServerMachineTool(ctx, thread, 'project_file_read', {}, new AbortController().signal))
      .success,
  ).toBe(false);
  expect((await call({}, AbortSignal.abort())).success).toBe(false);
  expect(rpc).not.toHaveBeenCalled();
});
it('projects only safe relative metadata and bounds the reply even for unexpected host rows', async () => {
  primary();
  rpc.mockResolvedValueOnce(
    paths(
      'src/a.ts',
      'src/.env',
      'credentials.csv',
      'keys/key.pem',
      '.git/config',
      '../private',
      'src/.zcc/doc',
      'node_modules/private',
      'C:/file',
      '/home/dir',
      'bad\\path',
      'app/token.secret',
      'last.ts',
    ),
  );
  const result = await call({ limit: 12 });
  expect(result).toEqual({
    success: true,
    contentItems: [
      {
        type: 'inputText',
        text: JSON.stringify({ paths: [{ path: 'src/a.ts', kind: 'file' }], truncated: true }),
      },
    ],
  });
});
it('discards results when cancellation, host failure, scope change or archive wins the race', async () => {
  primary();
  const abort = new AbortController();
  rpc.mockImplementationOnce(async () => {
    abort.abort();
    return paths('ignored');
  });
  expect((await call({}, abort.signal)).success).toBe(false);
  rpc.mockRejectedValueOnce(new Error('sensitive host details'));
  expect(JSON.stringify(await call())).not.toContain('sensitive');
  rpc.mockImplementationOnce(async () => {
    projects[0].path = '/other';
    return paths('ignored');
  });
  expect((await call()).success).toBe(false);
  rpc.mockImplementationOnce(async () => {
    archiveConversationThread(db, thread.id);
    return paths('ignored');
  });
  expect((await call()).success).toBe(false);
});

const read = (input: unknown, enabled = true, signal = new AbortController().signal) =>
  callServerMachineTool(ctx, thread, 'project_file_read', input, signal, enabled);

it('requires opt-in at both discovery and dispatch and sends only a relative path within the fixed project', async () => {
  primary();
  expect(serverMachineTools(ctx, thread, true).map((t) => t.name)).toEqual([
    'project_files_list',
    'project_file_read',
  ]);
  expect(serverMachineTools(ctx, thread, true)[1]?.programNamespace).toBeUndefined();
  expect((await read({ path: 'src/page.ts' }, false)).success).toBe(false);
  expect(rpc).not.toHaveBeenCalled();
  rpc.mockResolvedValueOnce({ content: 'hello 🌏' });
  expect(await read({ path: 'src/page.ts' })).toEqual({
    success: true,
    contentItems: [
      {
        type: 'inputText',
        text: JSON.stringify({ path: 'src/page.ts', content: 'hello 🌏' }),
      },
    ],
  });
  expect(rpc).toHaveBeenCalledExactlyOnceWith({
    hostId: 'primary',
    timeoutMs: 5000,
    command: { type: 'host.read_project_text', root: '/app/current', relPath: 'src/page.ts' },
  });
});

it('uses only the registered remote owner, and fails closed on unsupported commands', async () => {
  primary();
  projects[0].remote = { remotePath: '/remote/work' };
  projects[0].hostId = 'remote';
  upsertHost(db, { id: 'remote', name: 'Remote', hostKeyHash: 'c'.repeat(64), isPrimary: false });
  rpc.mockRejectedValueOnce(new Error('unsupported_command'));
  expect((await read({ path: 'README.md' })).success).toBe(false);
  expect(rpc).toHaveBeenCalledExactlyOnceWith({
    hostId: 'remote',
    timeoutMs: 5000,
    command: { type: 'host.read_project_text', root: '/remote/work', relPath: 'README.md' },
  });
});

it('denies unsafe names and any supplied scope before making an RPC', async () => {
  primary();
  for (const path of [
    '../etc/passwd',
    '/etc/config.ts',
    'C:\\test.ts',
    'x//a.ts',
    'dir/./a.ts',
    '.env',
    'app/.ssh/key.txt',
    'secrets/password.md',
    'token.json',
    'private_key.txt',
    'id_rsa.txt',
    'node_modules/file.ts',
    'code.js\0.md',
    'big.bin',
    'db.sqlite',
    'service-account.json',
  ]) {
    expect((await read({ path })).success, path).toBe(false);
  }
  for (const key of ['root', 'hostId', 'projectId', 'allProjects', 'encoding', 'limit']) {
    expect((await read({ path: 'a.ts', [key]: 'x' })).success).toBe(false);
  }
  expect((await read({ path: 'a.ts' }, true, AbortSignal.abort())).success).toBe(false);
  getSession.mockReturnValueOnce(undefined);
  expect((await read({ path: 'a.ts' })).success).toBe(false);
  projects[0].path = 'C:\\work';
  expect(serverMachineTools(ctx, thread, true).map((t) => t.name)).toEqual(['project_files_list']);
  expect((await read({ path: 'a.ts' })).success).toBe(false);
  expect(rpc).not.toHaveBeenCalled();
});

it('discards malformed, binary, oversize, stale and cancelled text replies', async () => {
  primary();
  const request = { path: 'a.ts' };
  for (const result of [
    { content: 'x'.repeat(32769) },
    { content: '界'.repeat(12000) },
    { content: 'x\0y' },
    { content: 'unpaired\ud800' },
    { content: 'host data', path: '/etc/other' },
    { content: 2 },
  ]) {
    rpc.mockResolvedValueOnce(result);
    expect((await read(request)).success).toBe(false);
  }
  const ctrl = new AbortController();
  rpc.mockImplementationOnce(async () => {
    ctrl.abort();
    return { content: 'private reply' };
  });
  expect((await read(request, true, ctrl.signal)).success).toBe(false);
  rpc.mockResolvedValueOnce({ content: 'private reply' });
  getSession.mockReturnValueOnce(session).mockReturnValueOnce({ instanceId: 'replacement' });
  expect((await read(request)).success).toBe(false);
  rpc.mockImplementationOnce(async () => {
    projects[0].path = '/other';
    return { content: 'private reply' };
  });
  expect((await read(request)).success).toBe(false);
  rpc.mockImplementationOnce(async () => {
    archiveConversationThread(db, thread.id);
    return { content: 'private reply' };
  });
  expect(JSON.stringify(await read(request))).not.toContain('private reply');
});

it('keeps server skills available offline and rejects a machine catalog after host changes', async () => {
  const { callSkill } = await import('./server-skills.js');
  const { mkdirSync, writeFileSync, realpathSync } = await import('node:fs');
  const { injectedSkillRootsPath } = await import('../../plugins/injected-skill-roots.js');
  const { skillPolicyPath } = await import('../skills/skill-policy.js');
  const dataDir = realpathSync(root);
  const home = join(dataDir, 'skills');
  mkdirSync(join(home, 'test-skill'), { recursive: true });
  writeFileSync(join(home, 'test-skill', 'SKILL.md'), '---\ndescription: Test\n---\nFixture');
  writeFileSync(
    injectedSkillRootsPath(dataDir),
    JSON.stringify({ directoryRoots: [home], rootOwners: { [home]: 'provider' } }),
  );
  const invoke = (input: unknown) =>
    callSkill({ ...ctx, dataDir }, thread, input, new AbortController().signal);
  const server = await invoke({ source: 'server' });
  expect(JSON.stringify(server)).toContain('test-skill');
  expect(JSON.stringify(server)).not.toContain(dataDir);
  writeFileSync(skillPolicyPath(dataDir), JSON.stringify({ version: 1, skills: { 'test-skill': 'off' } }));
  expect(JSON.stringify(await invoke({ source: 'server' }))).not.toContain('test-skill');
  expect((await invoke({ source: 'machine' })).success).toBe(false);
  expect((await invoke({ source: 'server', resource: 'foo.md' })).success).toBe(false);
  primary();
  rpc.mockResolvedValueOnce({ rows: [], nextOffset: null } as never);
  expect((await invoke({ source: 'machine' })).success).toBe(true);
  rpc.mockImplementationOnce(async () => {
    projects = [];
    return { rows: [], nextOffset: null } as never;
  });
  expect((await invoke({ source: 'machine' })).success).toBe(false);
});

it('confirms page metadata against the selected machine and the requested revision',async()=>{
 primary();
 const revision='a'.repeat(64);
 const input={path:'src/file.ts',range:{offset:2,revision,maxBytes:8}};
 const range={offset:2,bytes:4,totalBytes:9,revision,nextOffset:6,complete:false};
 rpc.mockResolvedValueOnce({content:'🌸',range} as never);
 expect((await read(input)).success).toBe(true);
 for(const invalid of [{revision:'b'.repeat(64)},{complete:true},{bytes:1},{offset:3},{nextOffset:null}]){
 rpc.mockResolvedValueOnce({content:'🌸',range:{...range,...invalid}} as never);
 expect((await read(input)).success).toBe(false);
 }
 rpc.mockResolvedValueOnce({content:'missing metadata'} as never);
 expect((await read(input)).success).toBe(false);
});

it('offers opted-in reads for registered hidden checkouts on the correct local or remote machine', async () => {
  primary();
  upsertHost(db, { id: 'remote', name: 'Remote', hostKeyHash: 'c'.repeat(64), isPrimary: false });
  for (const [hostId, path] of [['primary', '/home/test/.worktrees/feature'], ['remote', '/srv/.hidden/repo']] as const) {
    projects[0] = { id: 'project', path, hostId, ...(hostId === 'remote' && { remote: { remotePath: path } }) };
    expect(serverMachineTools(ctx, thread, true).map(t => t.name)).toContain('project_file_read');
    expect((await read({ path: 'app.ts' }, false)).success).toBe(false);
    rpc.mockResolvedValueOnce({ content: 'sample' });
    expect((await read({ path: 'app.ts' })).success).toBe(true);
    expect(rpc).toHaveBeenLastCalledWith(expect.objectContaining({ hostId,
      command: { type: 'host.read_project_text', root: path, relPath: 'app.ts' },
    }));
  }
  expect(rpc).toHaveBeenCalledTimes(2);
});

it('does not advertise or send text reads to protected Project roots', async () => {
  primary();
  for (const path of ['/home/test/.ssh/repo', '/home/test/.aws', '/home/test/.git/config', '/home/test/.config/gh']) {
    projects[0].path = path;
    expect(serverMachineTools(ctx, thread, true).map(t => t.name)).not.toContain('project_file_read');
    expect((await read({ path: 'app.ts' })).success).toBe(false);
  }
  expect(rpc).not.toHaveBeenCalled();
});
