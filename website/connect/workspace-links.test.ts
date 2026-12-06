import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openConnectDatabase } from './database.mjs';
import { createOrganizations } from './organizations.mjs';
import { createWorkspaceLinks } from './workspace-links.mjs';

type Database = Awaited<ReturnType<typeof openConnectDatabase>>;
let db: Database;
const sourceId = 'a'.repeat(64);
const folderResponse = { status: 200, body: { entries: [{ kind: 'file', name: 'report.txt' }] } };
beforeEach(async () => {
  db = await openConnectDatabase(':memory:', { production: false });
  await db.migrate();
  await db.query('CREATE TABLE users(id TEXT PRIMARY KEY,github_login TEXT)');
});
afterEach(async () => { await db.close(); });

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}
async function fixture(database: Database, postgres = false) {
  const owner = randomUUID(), publisher = randomUUID();
  const account = async (id: string) => {
    if (postgres) await database.query('INSERT INTO users(id,created_at) VALUES($1,$2)', [id, Date.now()]);
    else await database.query('INSERT INTO users(id,github_login) VALUES($1,$1)', [id]);
  };
  await account(owner);
  await account(publisher);
  const orgs = createOrganizations({ db: database });
  const org = await orgs.createOrganization(owner, 'Workspace tests');
  const project = await orgs.createProject(owner, org.id, { name: 'Docs', visibility: 'organization' });
  const invite = await orgs.invite(owner, org.id, { userId: publisher, role: 'admin' });
  await orgs.respond(publisher, invite.id, true);
  const makeServer = async () => {
    const id = randomUUID();
    await database.query('INSERT INTO connect_servers(id,user_id,label,name,created_at,credential_hash) VALUES($1,$2,$3,$4,1,$5)', [id, publisher, id, 'Office', id]);
    return id;
  };
  const inviteReader = async () => {
    const id = randomUUID();
    await account(id);
    const invitation = await orgs.invite(owner, org.id, { userId: id, role: 'viewer' });
    await orgs.respond(id, invitation.id, true);
    return id;
  };
  const serverId = await makeServer();
  const input = { projectId: project.id, sourceId, folder: 'docs', serverId };
  let time = Date.now();
  const workspaceRequest = vi.fn(async (_user: string, _server: string, _command: any): Promise<{ status: number; body?: any }> => folderResponse);
  const create = (connection = database) => createWorkspaceLinks({ db: connection, workspaceRequest, now: () => time, registry: {} });
  return { owner, publisher, orgs, org, project, serverId, input, workspaceRequest, create, inviteReader, makeServer, advance: () => { time += 31_000; } };
}

it('keeps a probe invisible, coalesces same-process retries, and confirms the same ID', async () => {
  const f = await fixture(db);
  const workspaces = f.create(), second = f.create(), hold = gate();
  f.workspaceRequest.mockImplementationOnce(async () => { await hold.wait; return folderResponse; });
  const first = workspaces.link(f.publisher, f.input);
  await vi.waitFor(() => expect(f.workspaceRequest).toHaveBeenCalledTimes(1));
  const [{ id }] = await db.query('SELECT id FROM connect_workspace_links');
  expect(await workspaces.list(f.owner, f.project.id)).toEqual([]);
  await expect(workspaces.open(f.owner, f.project.id, id, '', false)).rejects.toThrow('workspace_unavailable');
  await expect(second.link(f.publisher, f.input)).rejects.toMatchObject({ message: 'workspace_check_pending', status: 409 });
  const duplicate = workspaces.link(f.publisher, f.input);
  // The duplicate was enqueued before this read in the same SQLite connection.
  await db.query('SELECT 1');
  hold.release();
  expect(await Promise.all([first, duplicate])).toEqual([{ id }, { id }]);
  expect(f.workspaceRequest).toHaveBeenCalledTimes(1);
  expect(await second.link(f.publisher, f.input)).toEqual({ id });
  expect(await second.list(f.owner, f.project.id)).toEqual([{ id, folder: 'docs', canRemove: true }]);
});

async function checkRevocation(f: Awaited<ReturnType<typeof fixture>>, other: Database) {
  const workspaces = f.create(), second = f.create(other);
  const managers = createOrganizations({ db: other });
  const hold = gate();
  f.workspaceRequest.mockImplementationOnce(async () => { await hold.wait; return folderResponse; });
  const before = workspaces.link(f.publisher, f.input);
  await vi.waitFor(() => expect(f.workspaceRequest).toHaveBeenCalledTimes(1));
  const [previous] = await other.query('SELECT id FROM connect_workspace_links WHERE project_id=$1', [f.project.id]);
  await managers.setRole(f.owner, f.org.id, { userId: f.publisher, role: 'viewer' });
  await managers.setRole(f.owner, f.org.id, { userId: f.publisher, role: 'admin' });
  const replacement = await second.link(f.publisher, f.input);
  expect(replacement.id).not.toBe(previous.id);
  hold.release();
  await expect(before).rejects.toThrow('workspace_unavailable');
  expect(await second.list(f.owner, f.project.id)).toEqual([{ ...replacement, folder: 'docs', canRemove: true }]);
}
it('invalidates the exact pending grant across demotion, restoration and explicit relink', async () => {
  await checkRevocation(await fixture(db), db);
});

it('cleans failed and expired probes and refuses an old completion after a restart', async () => {
  const f = await fixture(db);
  const workspaces = f.create(), afterRestart = f.create();
  f.workspaceRequest.mockResolvedValueOnce({ status: 503 });
  await expect(workspaces.link(f.publisher, f.input)).rejects.toThrow('workspace_host_unavailable');
  f.workspaceRequest.mockResolvedValueOnce({ status: 200, body: null });
  await expect(workspaces.link(f.publisher, f.input)).rejects.toThrow('invalid_workspace_response');
  expect(await db.query('SELECT id FROM connect_workspace_links')).toEqual([]);
  const hold = gate();
  f.workspaceRequest.mockImplementationOnce(async () => { await hold.wait; return folderResponse; });
  const expired = workspaces.link(f.publisher, f.input);
  await vi.waitFor(() => expect(f.workspaceRequest).toHaveBeenCalledTimes(3));
  f.advance();
  const fresh = await afterRestart.link(f.publisher, f.input);
  hold.release();
  await expect(expired).rejects.toThrow('workspace_unavailable');
  expect(await workspaces.list(f.owner, f.project.id)).toEqual([{ ...fresh, folder: 'docs', canRemove: true }]);
  expect(await db.query('SELECT link_id FROM connect_workspace_link_probes')).toEqual([]);
});

it('bounds live work by reader, host and service across Projects, then releases slots on completion or failure', async () => {
  const f = await fixture(db), service = f.create();
  const links = [];
  for (let i = 0; i < 5; i++) {
    const serverId = i ? await f.makeServer() : f.serverId;
    links.push((await service.link(f.publisher, { ...f.input, serverId })).id);
  }
  const readers = [];
  for (let i = 0; i < 13; i++) readers.push(await f.inviteReader());
  const hold = gate();
  f.workspaceRequest.mockClear();
  f.workspaceRequest.mockImplementation(async () => { await hold.wait; return folderResponse; });
  const read = (reader: string, link: number) => service.open(reader, f.project.id, links[link], '', false);
  const active: Promise<unknown>[] = [];
  const waitFor = async (n: number) => vi.waitFor(() => expect(f.workspaceRequest).toHaveBeenCalledTimes(n));
  try {
    for (let pair = 0; pair < 12; pair++) {
      active.push(read(readers[pair], Math.floor(pair / 3)), read(readers[pair], Math.floor(pair / 3)));
      await waitFor((pair + 1) * 2);
      if (pair === 0) await expect(read(readers[0], 1)).rejects.toMatchObject({ status: 429, message: 'workspace_busy' });
      if (pair === 2) await expect(read(readers[12], 0)).rejects.toMatchObject({ status: 429 });
    }
    await expect(read(readers[12], 4)).rejects.toMatchObject({ status: 429 });
    expect(f.workspaceRequest).toHaveBeenCalledTimes(24);
  } finally { hold.release(); await Promise.all(active); }
  f.workspaceRequest.mockRejectedValueOnce(new Error('connection interrupted'));
  await expect(read(readers[0], 0)).rejects.toThrow('connection interrupted');
  expect(await read(readers[0], 0)).toEqual({ entries: folderResponse.body.entries });
  expect(f.workspaceRequest.mock.calls.every(([account]) => account === f.publisher)).toBe(true);
});

it('checks host results, input bounds and the final reader grant', async () => {
  const f = await fixture(db);
  const service = f.create();
  await expect(service.link(f.publisher, { ...f.input, folder: 'NUL' })).rejects.toThrow('invalid_folder');
  const link = await service.link(f.publisher, f.input);
  const open = (path: string, file: boolean) => service.open(f.publisher, f.project.id, link.id, path, file);
  await expect(open(Array.from({ length: 32 }, () => 'a'.repeat(31)).join('/'), false)).rejects.toThrow('invalid_workspace_path');
  for (const [status, error] of [[400, 'invalid_workspace_path'], [404, 'workspace_unavailable'], [413, 'workspace_file_too_large']] as const) {
    f.workspaceRequest.mockResolvedValueOnce({ status });
    await expect(open('notes.txt', true)).rejects.toThrow(error);
  }
  f.workspaceRequest.mockResolvedValueOnce({ status: 200, body: { contentBase64: '!' } });
  await expect(open('notes.txt', true)).rejects.toThrow('invalid_workspace_response');
  f.workspaceRequest.mockResolvedValueOnce({ status: 200, body: null });
  await expect(service.sources(f.publisher, f.project.id, f.serverId)).rejects.toThrow('invalid_workspace_response');
  f.workspaceRequest.mockResolvedValueOnce({ status: 200, body: null });
  await expect(service.folders(f.publisher, f.project.id, f.serverId, sourceId)).rejects.toThrow('invalid_workspace_response');
  const viewer = await f.inviteReader();
  f.workspaceRequest.mockImplementationOnce(async () => {
    await f.orgs.removeMember(f.owner, f.org.id, viewer);
    return { status: 200, body: { contentBase64: 'YQ==' } };
  });
  await expect(service.open(viewer, f.project.id, link.id, 'notes.txt', true)).rejects.toThrow('project_unavailable');
});

it.skipIf(!process.env.ZCC_CONNECT_TEST_DATABASE_URL)('invalidates in-flight probes across Postgres connections and isolates the new binding', async () => {
  const url = process.env.ZCC_CONNECT_TEST_DATABASE_URL;
  const writer = await openConnectDatabase(url, { production: true }), reader = await openConnectDatabase(url, { production: true });
  let f: Awaited<ReturnType<typeof fixture>> | undefined;
  try {
    await writer.migrate();
    f = await fixture(writer, true);
    await checkRevocation(f, reader);
  } finally {
    if (f) {
      await writer.query('DELETE FROM connect_organizations WHERE id=$1', [f.org.id]);
      await writer.query('DELETE FROM connect_servers WHERE id=$1', [f.serverId]);
      await writer.query('DELETE FROM users WHERE id IN ($1,$2)', [f.owner, f.publisher]);
    }
    await Promise.all([writer.close(), reader.close()]);
  }
});
