import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createConnectApi } from './http.mjs';
import { createRegistry } from './registry.mjs';
import { openConnectDatabase } from './database.mjs';
import { connectReturn } from '../lib/connect-return';

const origin = 'https://account.example';
const secret = 'local-test-only';
const sourceId = 'a'.repeat(64);
let db: Awaited<ReturnType<typeof openConnectDatabase>>;
let api: ReturnType<typeof createConnectApi>, registry: ReturnType<typeof createRegistry>;
let workspaceRequest: ReturnType<typeof vi.fn>, serverId: string;
let orgId: string, projectId: string;

async function call(user: string, operation: string, input?: object, originHeader = origin) {
  const signed = createHmac('sha256', secret).update(user).digest('base64url');
  return api.dispatch(new Request(origin + '/api/connect/collaboration/' + operation, {
    method: input ? 'POST' : 'GET',
    headers: { cookie: 'zcc_session=' + user + '.' + signed, origin: originHeader, 'content-type': 'application/json' },
    body: input ? JSON.stringify(input) : undefined,
  }));
}
async function invite(userId: string, role: string) {
  const result = await call('owner', 'invite', { orgId, userId, role });
  expect(result.status).toBe(201);
  const { id } = await result.json();
  expect((await call(userId, 'respond', { invitationId: id, accept: true })).status).toBe(200);
  expect((await call('owner', 'grant', { projectId, userId })).status).toBe(200);
}

beforeEach(async () => {
  db = await openConnectDatabase(':memory:', { production: false });
  await db.migrate();
  await db.query('CREATE TABLE users(id TEXT PRIMARY KEY,github_login TEXT)');
  await db.query('CREATE TABLE sessions(id TEXT PRIMARY KEY,user_id TEXT,expires_at BIGINT)');
  for (const id of ['owner', 'reader', 'writer', 'elsewhere']) {
    await db.query('INSERT INTO users VALUES($1,$1)', [id]);
    await db.query('INSERT INTO sessions VALUES($1,$1,$2)', [id, Date.now() + 60_000]);
  }
  registry = createRegistry(db, { domain: 'connect.example', accountUrl: origin });
  const enrollment = await registry.startEnrollment('Mac');
  await registry.approveEnrollment('owner', enrollment.userCode);
  serverId = (await registry.pollEnrollment(enrollment.deviceCode)).serverId;
  workspaceRequest = vi.fn(async (_user, _server, args) => {
    if (args.action === 'projects') return { status: 200, body: { projects: [{ id: sourceId, name: 'App' }] } };
    if (args.action === 'read') return { status: 200, body: { contentBase64: 'AH+A' } };
    return { status: 200, body: { entries: [{ kind: args.action === 'folders' ? 'dir' : 'file', name: args.action === 'folders' ? 'docs' : 'demo.zip' }] } };
  });
  api = createConnectApi({ db, registry, sessionSecret: secret, workspaceRequest });
  orgId = (await (await call('owner', 'org-create', { name: 'Launch' })).json()).id;
  projectId = (await (await call('owner', 'project-create', { orgId, name: 'Demo', visibility: 'private' })).json()).id;
});
afterEach(async () => db.close());

const agentCall = (token: string, action: string, input?: object) => api.dispatch(new Request(
  origin + '/api/connect/collaboration/' + action, {
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    method: input ? 'POST' : 'GET', ...(input && { body: JSON.stringify(input) })
  }
));

it('issues non-enumerable single-Project credentials and enforces scope at every file entry point', async () => {
  await invite('reader', 'viewer');
  const issue = (name: string, scope: string) => call('owner', 'agent-key-create', { projectId, name, scope });
  expect((await call('reader', 'agent-key-create', { projectId, name: 'mine', scope: 'read' })).status).toBe(403);
  expect((await call('owner', 'agent-key-create', { projectId, name: 'agent', scope: 'write' }, 'https://other.example')).status).toBe(403);
  expect((await issue('   ', 'read')).status).toBe(400);
  expect((await issue('agent', 'manage')).status).toBe(400);
  const reader = await (await issue('Reader', 'read')).json();
  const writer = await (await issue('Writer', 'write')).json();
  const catalog = await (await call('owner', 'agent-keys?projectId=' + projectId)).json();
  expect(catalog.keys.map((k: { name: string }) => k.name)).toEqual(['Reader', 'Writer']);
  expect(JSON.stringify(catalog)).not.toContain(reader.token);
  const [row] = await db.query('SELECT * FROM connect_project_agent_keys WHERE id=$1', [reader.id]);
  expect(JSON.stringify(row)).not.toContain(reader.token);
  expect(row.key_hash).toMatch(/^[a-f0-9]{64}$/);
  expect(await (await agentCall(reader.token, 'agent-project')).json()).toMatchObject({ id: projectId, organizationId: orgId, scope: 'read', agentId: 'agent:' + reader.id });
  for (const action of ['home', 'desktop-projects', 'grants', 'members', 'workspaces', 'sources', 'agent-keys']) {
    expect((await agentCall(writer.token, action + '?projectId=' + projectId)).status).toBe(403);
  }
  for (const action of ['agent-key-create', 'agent-key-revoke', 'grant', 'invite', 'project-create', 'link-folder', 'capture', 'remove']) {
    expect((await agentCall(writer.token, action, { projectId })).status).toBe(403);
  }
  for (const action of ['publish', 'comment', 'upload-begin', 'upload-complete', 'upload-cancel']) {
    expect((await agentCall(reader.token, action, { projectId })).status).toBe(403);
  }
  const other = (await (await call('owner', 'project-create', { orgId, name: 'Private' })).json()).id;
  expect((await agentCall(writer.token, 'files?projectId=' + other)).status).toBe(404);
  expect((await agentCall(writer.token, 'publish', { projectId: other, path: 'x', expectedVersion: 0, contentBase64: '' })).status).toBe(404);
  const file = await (await agentCall(writer.token, 'publish', { path: 'proposal.txt', contentBase64: 'YWJj', expectedVersion: 0 })).json();
  expect((await agentCall(reader.token, 'download?fileId=' + file.id)).status).toBe(200);
  expect(await (await call('reader', 'file-history?projectId=' + projectId + '&fileId=' + file.id)).json()).toMatchObject({
    versions: [{ authorId: 'agent:' + writer.id, version: 1, byteCount: 3 }]
  });
  expect((await call('owner', 'agent-key-revoke', { projectId: other, keyId: reader.id })).status).toBe(404);
  await call('owner', 'agent-key-revoke', { projectId, keyId: reader.id });
  expect((await agentCall(reader.token, 'download?fileId=' + file.id)).status).toBe(401);
  await db.query('UPDATE connect_project_agent_keys SET expires_at=0 WHERE id=$1', [writer.id]);
  expect((await agentCall(writer.token, 'file-history?fileId=' + file.id)).status).toBe(401);
  expect((await agentCall(serverId, 'agent-project')).status).toBe(401);
});

it('retires a delegation permanently when its issuer loses management access', async () => {
  await invite('writer', 'admin');
  const key = await (await call('writer', 'agent-key-create', { projectId, name: 'Review', scope: 'write' })).json();
  const action = (role: string) => call('owner', 'role', { orgId, userId: 'writer', role });
  expect((await action('viewer')).status).toBe(200);
  expect((await agentCall(key.token, 'files')).status).toBe(401);
  expect((await action('admin')).status).toBe(200);
  expect((await agentCall(key.token, 'files')).status).toBe(401);
});

it('serves the full shared review flow through independently authenticated accounts', async () => {
  expect((await call('unknown', 'home')).status).toBe(401);
  expect((await call('reader', 'org-create', { name: 'Other' }, 'https://elsewhere.example')).status).toBe(403);
  await invite('writer', 'operator');
  await invite('reader', 'viewer');
  expect(await (await call('reader', 'home')).json()).toMatchObject({ accountId: 'reader', organizations: [{ id: orgId }] });
  expect((await (await call('reader', 'projects?orgId=' + orgId)).json()).projects).toHaveLength(1);
  expect((await (await call('owner', 'members?orgId=' + orgId)).json()).members).toHaveLength(3);
  expect((await (await call('owner', 'grants?projectId=' + projectId)).json()).grants).toHaveLength(3);
  const file = await (await call('writer', 'publish', { projectId, path: 'demo/site.html', contentBase64: 'YWJj', expectedVersion: 0 })).json();
  expect((await (await call('reader', 'files?projectId=' + projectId)).json()).folders).toEqual([{ name: 'demo', path: 'demo' }]);
  const params = new URLSearchParams({ projectId, fileId: file.id, version: '1' });
  expect((await call('writer', 'comment', { projectId, fileId: file.id, version: 1, body: 'Checked the demo' })).status).toBe(201);
  expect((await (await call('reader', 'file?' + params)).json()).comments[0].body).toBe('Checked the demo');
  const downloaded = await call('reader', 'download?' + params);
  expect(await downloaded.text()).toBe('abc');
  expect(downloaded.headers.get('content-disposition')).toContain('attachment');
  expect(downloaded.headers.get('content-type')).toBe('application/octet-stream');
  expect((await call('reader', 'publish', { projectId })).status).toBe(403);
  expect((await call('elsewhere', 'download?' + params)).status).toBe(404);
  await call('owner', 'revoke', { projectId, userId: 'reader' });
  expect((await call('reader', 'download?' + params)).status).toBe(404);
});

it('uses a specific owned server and folder for browsing, copying a snapshot and revoking a live link', async () => {
  await invite('reader', 'viewer');
  const params = new URLSearchParams({ projectId, serverId, sourceId });
  expect((await (await call('owner', 'servers?' + params)).json()).servers[0].id).toBe(serverId);
  expect((await (await call('owner', 'sources?' + params)).json()).projects[0].id).toBe(sourceId);
  expect((await (await call('owner', 'folders?' + params)).json()).entries).toEqual([{ name: 'docs', kind: 'dir' }]);
  const input = { projectId, serverId, sourceId, folder: 'docs' };
  expect((await call('reader', 'link-folder', input)).status).toBe(403);
  const { id: linkId } = await (await call('owner', 'link-folder', input)).json();
  expect((await (await call('owner', 'link-folder', input)).json()).id).toBe(linkId);
  expect((await (await call('reader', 'workspaces?' + params)).json()).links).toEqual([{ id: linkId, folder: 'docs', canRemove: false }]);
  const folder = new URLSearchParams({ projectId, linkId });
  expect((await (await call('reader', 'browse?' + folder)).json()).entries[0].name).toBe('demo.zip');
  folder.set('path', 'demo.zip');
  const live = await call('reader', 'live-download?' + folder);
  expect(new Uint8Array(await live.arrayBuffer())).toEqual(Uint8Array.from([0,127,128]));
  expect(workspaceRequest).toHaveBeenLastCalledWith('owner', serverId, { action: 'read', sourceId, folder: 'docs', path: 'demo.zip' });
  const captured = await (await call('owner', 'capture', { projectId, linkId, path: 'demo.zip', destinationPath: 'demo.zip', expectedVersion: 0 })).json();
  const revision = new URLSearchParams({ projectId, fileId: captured.id, version: '1' });
  expect((await call('reader', 'capture', { projectId, linkId })).status).toBe(403);
  workspaceRequest.mockResolvedValueOnce({ status: 503 });
  expect((await call('reader', 'live-download?' + folder)).status).toBe(503);
  expect((await call('reader', 'download?' + revision)).status).toBe(200);
  await call('owner', 'unlink-folder', { projectId, linkId });
  expect((await call('reader', 'live-download?' + folder)).status).toBe(404);
  expect((await call('reader', 'download?' + revision)).status).toBe(200);
});

it('rejects sharing a different account’s server and checks reader access again after fetching', async () => {
  await invite('reader', 'viewer');
  const other = await registry.startEnrollment('Other');
  await registry.approveEnrollment('elsewhere', other.userCode);
  const otherServer = (await registry.pollEnrollment(other.deviceCode)).serverId;
  const bind = { projectId, serverId, sourceId, folder: 'docs' };
  expect((await call('owner', 'link-folder', { ...bind, serverId: otherServer })).status).toBe(404);
  const { id: linkId } = await (await call('owner', 'link-folder', bind)).json();
  const query = new URLSearchParams({ linkId, projectId, path: '../elsewhere' });
  expect((await call('reader', 'browse?' + query)).status).toBe(400);
  query.set('path', 'file.txt');
  workspaceRequest.mockImplementationOnce(async () => {
    await call('owner', 'revoke', { projectId, userId: 'reader' });
    return { status: 200, body: { contentBase64: 'YQ==' } };
  });
  expect((await call('reader', 'live-download?' + query)).status).toBe(404);
  await registry.revoke('owner', 'server', serverId);
  expect((await call('owner', 'browse?' + query)).status).toBe(404);
});

it('returns to shared file links after sign-in and confines the return URL to the Projects page', () => {
  const target = '/projects/?project=' + projectId + '&workspace=' + orgId + '&path=src%2Fapp.ts&kind=file';
  expect(connectReturn(target)).toBe(target);
  expect(connectReturn('/projects/')).toBe('/projects/');
  for (const value of ['//other.example/', '/projects/?next=https://other.example', target + '&project=' + projectId, '/projects/?path=..%2F.env']) {
    expect(connectReturn(value)).toBe('/dashboard');
  }
});

it('checks Project grants before each stage of a direct upload and on a pinned download', async () => {
  const { createProjectFiles } = await import('./project-files.mjs');
  const { createHash, randomUUID } = await import('node:crypto');
  const bytes = Buffer.from('opaque revision');
  const storage = {
    prepareUpload: vi.fn(async () => ({ method: 'PUT', url: 'https://private.example/ticket', headers: {} })),
    verify: vi.fn(async () => true),
    retain: vi.fn(async () => {}),
    download: vi.fn(async () => new Response(bytes).body!),
  };
  api = createConnectApi({ db, registry, sessionSecret: secret, projectFiles: createProjectFiles({ db, storage }) });
  await invite('writer', 'operator');
  await invite('reader', 'viewer');
  const manifest = { projectId, requestId: randomUUID(), path: 'release.bin', expectedVersion: 0,
    byteCount: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  const listing = await (await call('reader', 'files?projectId=' + projectId)).json();
  expect(listing.uploadLimits).toMatchObject({ directUpload: true, maxFileBytes: 100 * 1024 ** 2, maxProjectBytes: 1024 ** 3 });
  expect((await call('reader', 'upload-begin', manifest)).status).toBe(403);
  expect((await call('elsewhere', 'upload-begin', manifest)).status).toBe(404);
  expect((await call('writer', 'upload-begin', manifest, 'https://another.example')).status).toBe(403);
  expect(storage.prepareUpload).not.toHaveBeenCalled();
  const offer = await call('writer', 'upload-begin', manifest);
  expect(offer.status).toBe(201);
  const { uploadId } = await offer.json();
  expect((await call('owner', 'upload-complete', { projectId, uploadId })).status).toBe(404);
  const result = await call('writer', 'upload-complete', { projectId, uploadId });
  expect(result.status).toBe(201);
  const file = await result.json();
  const url = 'download?' + new URLSearchParams({ projectId, fileId: file.id, version: '1' });
  const download = await call('reader', url);
  expect(download.headers.get('cache-control')).toBe('private, no-store');
  expect(download.headers.get('content-length')).toBe(String(bytes.length));
  expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
  await call('owner', 'revoke', { projectId, userId: 'reader' });
  expect((await call('reader', url)).status).toBe(404);
  expect(storage.download).toHaveBeenCalledTimes(1);
  const second = await (await call('writer', 'upload-begin', { ...manifest, path: 'other.bin', requestId: randomUUID() })).json();
  expect((await call('writer', 'upload-cancel', { projectId, uploadId: second.uploadId })).status).toBe(200);
  expect((await call('writer', 'upload-complete', { projectId, uploadId: second.uploadId })).status).toBe(410);
});

it('advertises database-only limits and rejects direct tickets when storage is disabled', async () => {
  const result = await (await call('owner', 'files?projectId=' + projectId)).json();
  expect(result.uploadLimits).toEqual({ inlineBytes: 4 * 1024 ** 2, maxFileBytes: 4 * 1024 ** 2,
    maxProjectBytes: 64 * 1024 ** 2, directUpload: false });
  expect((await call('owner', 'upload-begin', { projectId })).status).toBe(503);
});
