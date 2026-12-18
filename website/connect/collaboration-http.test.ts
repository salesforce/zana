import { createHash, createHmac, randomUUID } from 'node:crypto';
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
async function invite(userId: string, role: string, grant = true) {
  const result = await call('owner', 'invite', { orgId, userId, role });
  expect(result.status).toBe(201);
  const { id } = await result.json();
  expect((await call(userId, 'respond', { invitationId: id, accept: true })).status).toBe(200);
  if (grant) expect((await call('owner', 'grant', { projectId, userId })).status).toBe(200);
}

async function grantToTeam(userId: string, name: string) {
  const created = await call('owner', 'team-create', { orgId, name });
  expect(created.status).toBe(201);
  const { id: teamId } = await created.json();
  expect((await call('owner', 'team-member-set', { orgId, teamId, userId, role: 'member' })).status).toBe(200);
  expect((await call('owner', 'team-grant', { projectId, teamId, permission: 'access' })).status).toBe(200);
  return teamId as string;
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

it('binds work sessions to a manager grant, the signing account, destination and live membership', async () => {
  await invite('writer', 'operator');
  await invite('reader', 'viewer');
  const binding = { projectId, audience: randomUUID(), revision: 'a'.repeat(64), clientProject: 'local' };
  const grant = { ...binding, userId: 'writer', scope: 'run' };
  const issue = () => call('owner', 'work-grant', grant);
  expect((await call('writer', 'work-grant', grant)).status).toBe(403);
  expect((await call('owner', 'work-grant', { ...grant, userId: 'reader' })).status).toBe(403);
  expect((await call('owner', 'work-grant', { ...grant, userId: 'elsewhere' })).status).toBe(404);
  expect((await call('writer', 'work-login', binding)).status).toBe(403);
  const { id } = await (await issue()).json();
  expect(await (await issue()).json()).toEqual({ id, scope: 'run' });
  expect((await call('owner', 'work-grant', { ...grant, scope: 'review' })).status).toBe(409);
  expect(await (await call('owner', 'work-grants', binding)).json()).toMatchObject({ grants: [{ id, userId: 'writer' }] });
  expect((await agentCall('zpa_' + 'x'.repeat(43), 'work-login', binding)).status).toBe(403);
  const login = async () => {
    const { token } = await (await call('writer', 'work-login', { ...binding, userId: 'owner' })).json();
    expect(token).toMatch(/^zrw_[a-f0-9]{64}$/);
    return createHash('sha256').update(token).digest('hex');
  };
  const check = (hash: string, patch = {}) => call('elsewhere', 'work-check', { ...binding, hash, ...patch });
  const first = await login();
  expect(await (await check(first)).json()).toMatchObject({ grantId: id, userId: 'writer', scope: 'run' });
  expect((await check(first, { audience: randomUUID() })).status).toBe(403);
  expect((await check(first, { revision: 'b'.repeat(64) })).status).toBe(403);
  const next = await login();
  expect((await check(first)).status).toBe(403);
  expect((await call('owner', 'work-revoke', { ...binding, grantId: id })).status).toBe(200);
  await issue();
  expect((await check(next)).status).toBe(403);
  const fresh = await login();
  await call('owner', 'role', { orgId, userId: 'writer', role: 'viewer' });
  await call('owner', 'role', { orgId, userId: 'writer', role: 'operator' });
  expect((await check(fresh)).status).toBe(403);
  await issue();
  const last = await login();
  await db.query('DELETE FROM sessions WHERE user_id=$1', ['writer']);
  expect((await check(last)).status).toBe(403);
});

it('keeps overlapping team access but never resurrects a removed work grant', async () => {
  await invite('reader', 'viewer', false);
  const first = await grantToTeam('reader', 'First');
  const second = await grantToTeam('reader', 'Second');
  const binding = { projectId, audience: randomUUID(), revision: 'b'.repeat(64), clientProject: 'local' };
  expect((await call('owner', 'work-grant', { ...binding, userId: 'reader', scope: 'review' })).status).toBe(200);
  await call('owner', 'team-revoke', { projectId, teamId: first });
  expect((await call('reader', 'work-login', binding)).status).toBe(200);
  await call('owner', 'team-member-remove', { orgId, teamId: second, userId: 'reader' });
  await call('owner', 'grant', { projectId, userId: 'reader' });
  expect((await call('reader', 'work-login', binding)).status).toBe(403);
});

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
  for (const action of ['home', 'desktop-projects', 'grants', 'members', 'workspaces', 'sources', 'agent-keys', 'teams', 'team', 'team-grants']) {
    expect((await agentCall(writer.token, action + '?projectId=' + projectId)).status).toBe(403);
  }
  for (const action of ['agent-key-create', 'agent-key-revoke', 'grant', 'invite', 'project-create', 'project-link', 'project-unlink', 'project-links', 'link-folder', 'capture', 'remove', 'team-create', 'team-member-set', 'team-grant', 'team-revoke']) {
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

it.each(['individual', 'team'])('checks %s access again after fetching a live file and rejects another account’s server', async grant => {
  await invite('reader', 'viewer', grant === 'individual');
  const teamId = grant === 'team' ? await grantToTeam('reader', 'Reviewers') : null;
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
    const revoked = teamId
      ? await call('owner', 'team-revoke', { projectId, teamId })
      : await call('owner', 'revoke', { projectId, userId: 'reader' });
    expect(revoked.status).toBe(200);
    return { status: 200, body: { contentBase64: 'YQ==' } };
  });
  expect((await call('reader', 'live-download?' + query)).status).toBe(404);
  await registry.revoke('owner', 'server', serverId);
  expect((await call('owner', 'browse?' + query)).status).toBe(404);
});

it('combines individual, team and organization grants without crossing organization boundaries', async () => {
  await invite('reader', 'viewer');
  await invite('writer', 'operator', false);
  const first = await grantToTeam('reader', 'Review');
  const second = await grantToTeam('reader', 'Release');
  const outsideOrg = (await (await call('owner', 'org-create', { name: 'Research' })).json()).id;
  const outsideTeam = (await (await call('owner', 'team-create', { orgId: outsideOrg, name: 'Review' })).json()).id;
  expect((await call('owner', 'team-grant', { projectId, teamId: outsideTeam, permission: 'access' })).status).toBe(404);
  expect((await call('owner', 'grant', { projectId, userId: 'elsewhere' })).status).toBe(404);

  const file = await (await call('owner', 'publish', { projectId, path: 'review.txt', contentBase64: 'YWJj', expectedVersion: 0 })).json();
  const download = 'download?' + new URLSearchParams({ projectId, fileId: file.id, version: '1' });
  const readerAccess = async (status: number) => {
    const response = await call('reader', download);
    expect(response.status).toBe(status);
    if (status === 200) expect(await response.text()).toBe('abc');
  };
  await readerAccess(200);
  expect((await call('writer', download)).status).toBe(404);
  expect((await call('elsewhere', download)).status).toBe(404);

  expect((await call('owner', 'revoke', { projectId, userId: 'reader' })).status).toBe(200);
  await readerAccess(200);
  expect((await call('owner', 'team-revoke', { projectId, teamId: first })).status).toBe(200);
  await readerAccess(200);

  expect((await call('owner', 'visibility', { projectId, visibility: 'organization' })).status).toBe(200);
  expect((await call('owner', 'team-revoke', { projectId, teamId: second })).status).toBe(200);
  await readerAccess(200);
  expect((await call('writer', download)).status).toBe(200);
  expect((await call('elsewhere', download)).status).toBe(404);

  expect((await call('owner', 'visibility', { projectId, visibility: 'private' })).status).toBe(200);
  await readerAccess(404);
  expect((await call('writer', download)).status).toBe(404);
});

it('stops a team-only writer from publishing an upload when membership is removed during verification', async () => {
  const { createProjectFiles } = await import('./project-files.mjs');
  const { createHash, randomUUID } = await import('node:crypto');
  await invite('writer', 'operator', false);
  const teamId = await grantToTeam('writer', 'Publishers');
  const bytes = Buffer.from('team revision');
  const storage = {
    prepareUpload: vi.fn(async () => ({ method: 'PUT', url: 'https://private.example/ticket', headers: {} })),
    verify: vi.fn(async () => {
      const removed = await call('owner', 'team-member-remove', { orgId, teamId, userId: 'writer' });
      expect(removed.status).toBe(200);
      return true;
    }),
    retain: vi.fn(),
  };
  api = createConnectApi({ db, registry, sessionSecret: secret, projectFiles: createProjectFiles({ db, storage }) });
  const reservation = await call('writer', 'upload-begin', {
    projectId, requestId: randomUUID(), path: 'review.txt', expectedVersion: 0,
    byteCount: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')
  });
  expect(reservation.status).toBe(201);
  const { uploadId } = await reservation.json();
  expect((await call('writer', 'upload-complete', { projectId, uploadId })).status).toBe(404);
  expect(storage.verify).toHaveBeenCalledOnce();
  expect(storage.retain).not.toHaveBeenCalled();
  expect(await (await call('owner', 'files?projectId=' + projectId)).json()).toMatchObject({ files: [] });
});

it('returns to shared file links after sign-in and confines the return URL to the Projects page', () => {
  const target = '/projects/?project=' + projectId + '&workspace=' + orgId + '&path=src%2Fapp.ts&kind=file';
  expect(connectReturn(target)).toBe(target);
  expect(connectReturn('/projects/')).toBe('/projects/');
  const teamView = '/projects/?org=' + orgId + '&kind=teams&team=' + projectId;
  const accessView = '/projects/?project=' + projectId + '&kind=access&team=' + orgId;
  expect(connectReturn(teamView)).toBe(teamView);
  expect(connectReturn(accessView)).toBe(accessView);
  for (const value of ['//other.example/', '/projects/?next=https://other.example', target + '&project=' + projectId, '/projects/?path=..%2F.env', teamView + '&team=' + orgId, '/projects/?team=https%3A%2F%2Fother.example']) {
    expect(connectReturn(value)).toBe('/dashboard');
  }
});

it('authorizes team sharing with a session and applies roster changes to pinned file downloads', async () => {
  await invite('writer', 'operator');
  await invite('reader', 'viewer');
  for (const userId of ['writer', 'reader']) await call('owner', 'revoke', { projectId, userId });
  const create = (name: string) => call('owner', 'team-create', { orgId, name });
  expect((await call('reader', 'team-create', { orgId, name: 'Unapproved' })).status).toBe(403);
  expect((await call('owner', 'team-create', { orgId, name: 'Other origin' }, 'https://other.example')).status).toBe(403);
  const leads = (await (await create('Release')).json()).id;
  const readers = (await (await create('Reviewers')).json()).id;
  expect((await call('owner', 'team-member-set', { orgId, teamId: leads, userId: 'writer', role: 'lead' })).status).toBe(200);
  expect((await call('owner', 'team-member-set', { orgId, teamId: readers, userId: 'reader', role: 'member' })).status).toBe(200);
  expect((await call('owner', 'team-grant', { projectId, teamId: leads, permission: 'manage_sharing' })).status).toBe(200);
  expect((await call('writer', 'agent-key-create', { projectId, name: 'Key', scope: 'read' })).status).toBe(403);
  expect((await call('writer', 'team-grant', { projectId, teamId: readers, permission: 'access' })).status).toBe(200);
  const file = await (await call('writer', 'publish', { projectId, path: 'review.txt', contentBase64: 'YWJj', expectedVersion: 0 })).json();
  const link = 'download?' + new URLSearchParams({ projectId, fileId: file.id, version: '1' });
  expect(await (await call('reader', link)).text()).toBe('abc');
  expect((await call('owner', 'team-member-remove', { orgId, teamId: readers, userId: 'reader' })).status).toBe(200);
  expect((await call('reader', link)).status).toBe(404);
});

it('seals team assets to the current roster and preserves their file link across a rename', async () => {
  await invite('writer', 'operator', false);
  await invite('reader', 'viewer', false);
  const { id: teamId } = await (await call('owner', 'team-create', { orgId, name: 'Release' })).json();
  const open = (user: string) => call(user, 'team-assets-open', { orgId, teamId });
  const detail = 'team?' + new URLSearchParams({ orgId, teamId });
  expect((await open('owner')).status).toBe(404);
  expect(await (await call('owner', detail)).json()).not.toHaveProperty('assets');
  for (const userId of ['writer', 'reader']) {
    expect((await call('owner', 'team-member-set', { orgId, teamId, userId, role: 'member' })).status).toBe(200);
  }
  expect(await (await call('reader', detail)).json()).toMatchObject({ assets: { projectId: null } });
  const [first, retry] = await Promise.all([open('writer'), open('reader')]);
  expect([first.status, retry.status]).toEqual([200, 200]);
  const { id: assetsId } = await first.json();
  expect(await retry.json()).toEqual({ id: assetsId });
  const assetsRoute = 'project?projectId=' + assetsId;
  expect(await (await call('reader', assetsRoute)).json()).toMatchObject({
    assetTeam: { id: teamId, name: 'Release' }, canWrite: false, canManage: false
  });
  expect(await (await call('writer', 'projects?orgId=' + orgId)).json()).toEqual({ projects: [] });
  expect(await (await call('writer', 'desktop-projects')).json()).toMatchObject({ projects: [] });
  expect((await call('reader', 'publish', { projectId: assetsId })).status).toBe(403);
  const file = await (await call('writer', 'publish', {
    projectId: assetsId, path: 'checklist.md', contentBase64: 'YWJj', expectedVersion: 0
  })).json();
  const link = 'download?' + new URLSearchParams({ projectId: assetsId, fileId: file.id, version: '1' });
  expect(await (await call('reader', link)).text()).toBe('abc');
  expect((await call('owner', link)).status).toBe(404);
  expect((await call('elsewhere', link)).status).toBe(404);
  await call('owner', 'team-member-set', { orgId, teamId, userId: 'owner', role: 'lead' });
  for (const [action, args] of [
    ['visibility', { visibility: 'organization' }],
    ['grant', { userId: 'elsewhere' }],
    ['team-grant', { teamId, permission: 'access' }],
    ['agent-key-create', { name: 'Review', scope: 'read' }]
  ] as const) {
    expect((await call('owner', action, { projectId: assetsId, ...args })).status).toBe(403);
  }
  expect((await call('owner', 'team-rename', { orgId, teamId, name: 'Release engineering' })).status).toBe(200);
  expect(await (await call('reader', assetsRoute)).json()).toMatchObject({ name: 'Release engineering assets' });
  expect(await (await call('reader', link)).text()).toBe('abc');
  await call('owner', 'team-member-remove', { orgId, teamId, userId: 'reader' });
  expect((await call('reader', link)).status).toBe(404);
  expect((await open('reader')).status).toBe(404);
  expect((await call('owner', 'team-delete', { orgId, teamId })).status).toBe(200);
  expect((await call('writer', link)).status).toBe(404);
  expect(await db.query('SELECT id FROM connect_project_files WHERE id=$1', [file.id])).toEqual([]);
  expect((await call('owner', 'project?projectId=' + projectId)).status).toBe(200);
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

it('keeps participant links private and revokes only the removed checkout across two installations', async () => {
  await invite('writer', 'operator');
  await invite('reader', 'viewer');
  const localId = randomUUID();
  const first = { projectId, installationId: randomUUID(), localId };
  const second = { ...first, installationId: randomUUID() };
  const links = async (user: string) => (await call(user, 'project-links', { projectId })).json();
  const link = async (user: string, input: typeof first) => (await call(user, 'project-link', input)).json();
  const [one, replay] = await Promise.all([link('writer', first), link('writer', first)]);
  expect(one).toEqual({ id: expect.any(String), installationId: first.installationId, localId });
  expect(replay).toEqual(one);
  const two = await link('writer', second);
  const review = await link('reader', first);
  expect(review.id).not.toBe(one.id);
  expect((await links('writer')).links).toHaveLength(2);
  expect(await links('reader')).toEqual({ links: [review] });
  expect(await links('owner')).toEqual({ links: [] });
  expect((await call('elsewhere', 'project-links', { projectId })).status).toBe(404);
  expect((await call('writer', 'project-link', { ...first, path: '/private' })).status).toBe(400);
  expect((await call('writer', 'project-link', { ...first, userId: 'reader' })).status).toBe(400);
  expect((await call('writer', 'project-link', { ...first, localId: 'bad' })).status).toBe(400);
  const binding = { projectId, audience: randomUUID(), revision: 'a'.repeat(64) };
  const login = async (linkId: string) => call('writer', 'work-login', { ...binding, clientProject: localId, linkId });
  expect((await login(one.id)).status).toBe(403);
  expect((await call('owner', 'work-grant', { ...binding, userId: 'writer', scope: 'run' })).status).toBe(200);
  expect((await login(review.id)).status).toBe(403);
  expect((await login('bad')).status).toBe(403);
  expect((await call('writer', 'work-login', { ...binding, clientProject: randomUUID(), linkId: one.id })).status).toBe(403);
  const create = async (linkId: string) => {
    const receipt = await (await login(linkId)).json();
    expect(receipt.linkId).toBe(linkId);
    return createHash('sha256').update(receipt.token).digest('hex');
  };
  const check = async (hash: string) => (await call('elsewhere', 'work-check', { ...binding, hash })).status;
  const a = await create(one.id);
  const b = await create(two.id);
  expect(await check(a)).toBe(200);
  await call('reader', 'project-unlink', { projectId, linkId: one.id });
  expect(await check(a)).toBe(200);
  const fresh = await create(one.id);
  expect(await check(a)).toBe(403);
  expect(await check(b)).toBe(200);
  await call('writer', 'project-unlink', { projectId, linkId: one.id });
  expect(await check(fresh)).toBe(403);
  expect(await check(b)).toBe(200);
  expect(await links('writer')).toEqual({ links: [two] });
  const relink = await link('writer', first);
  expect(relink.id).not.toBe(one.id);
  await call('writer', 'project-unlink', { projectId, linkId: one.id });
  expect((await links('writer')).links).toContainEqual(relink);
  expect((await call('owner', 'revoke', { projectId, userId: 'writer' })).status).toBe(200);
  expect(await check(b)).toBe(403);
  expect((await call('owner', 'grant', { projectId, userId: 'writer' })).status).toBe(200);
  expect(await links('writer')).toEqual({ links: [] });
  expect(await links('reader')).toEqual({ links: [review] });
});
