import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openConnectDatabase } from './database.mjs';
import { createOrganizations } from './organizations.mjs';
import { createProjectFiles, MAX_PROJECT_FILE_BYTES } from './project-files.mjs';

let db: Awaited<ReturnType<typeof openConnectDatabase>>;
let files: ReturnType<typeof createProjectFiles>;
let orgs: ReturnType<typeof createOrganizations>;
let orgId: string;
let projectId: string;
const time = 1_800_000_000_000;
const input = (path: string, content = 'version one') => ({ path, expectedVersion: 0, contentBase64: Buffer.from(content).toString('base64') });

beforeEach(async () => {
  db = await openConnectDatabase(':memory:', { production: false });
  await db.migrate();
  await db.query('CREATE TABLE users (id TEXT PRIMARY KEY,github_login TEXT)');
  for (const id of ['owner', 'reviewer', 'viewer', 'other']) await db.query('INSERT INTO users VALUES($1,$1)', [id]);
  orgs = createOrganizations({ db });
  files = createProjectFiles({ db, now: () => time });
  orgId = (await orgs.createOrganization('owner', 'Studio')).id;
  projectId = (await orgs.createProject('owner', orgId, { name: 'Site', visibility: 'private' })).id;
  for (const [userId, role] of [['reviewer', 'operator'], ['viewer', 'viewer']]) {
    const invitation = await orgs.invite('owner', orgId, { userId, role });
    await orgs.respond(userId, invitation.id, true);
    await orgs.grantProject('owner', projectId, userId);
  }
});
afterEach(async () => { await db?.close(); });

it('pins exact frontend and binary snapshots, preview links and discussion across revisions', async () => {
  const first = await files.publish('owner', projectId, { ...input('releases/app.zip'), contentBase64: 'AID/', previewUrl: 'https://demo.example/' });
  const comment = await files.comment('reviewer', projectId, first.id, { version: 1, body: '  Checked source archive.  ' });
  const second = await files.publish('reviewer', projectId, { ...input(first.path, 'replacement'), fileId: first.id, expectedVersion: 1 });
  expect(second).toEqual({ ...first, byteCount: 11, version: 2 });
  expect(await files.details('viewer', projectId, first.id, 1)).toEqual({
    ...first, byteCount: 3, latestVersion: 2, authorId: 'owner', sha256: createHash('sha256').update(Buffer.from([0, 128, 255])).digest('hex'),
    previewUrl: 'https://demo.example/', versions: [2, 1], comments: [{ id: comment.id, authorId: 'reviewer', body: 'Checked source archive.', createdAt: time }]
  });
  expect(await files.details('reviewer', projectId, first.id)).toMatchObject({ version: 2, authorId: 'reviewer', previewUrl: null, comments: [] });
  expect(await files.download('viewer', projectId, first.id, 1)).toEqual({ fileName: 'app.zip', bytes: Buffer.from([0, 128, 255]) });
  expect(await files.download('viewer', projectId, first.id)).toEqual({ fileName: 'app.zip', bytes: Buffer.from('replacement') });
  await expect(files.details('viewer', projectId, first.id, 3)).rejects.toThrow('file_unavailable');
  await expect(files.download('viewer', projectId, first.id, 0)).rejects.toThrow('invalid_file_version');
});

it('browses immediate folders, normalizes names and rejects file/folder collisions', async () => {
  const one = await files.publish('owner', projectId, input('docs/re\u0301sume\u0301.md'));
  await files.publish('reviewer', projectId, input('docs/backend/main.ts'));
  const root = await files.publish('reviewer', projectId, input('notes.md', ''));
  expect(await files.list('viewer', projectId)).toEqual({ directory: '', folders: [{ name: 'docs', path: 'docs' }], files: [root] });
  expect(await files.list('viewer', projectId, 'docs')).toEqual({
    directory: 'docs', folders: [{ name: 'backend', path: 'docs/backend' }], files: [{ ...one, path: 'docs/résumé.md' }]
  });
  expect(await files.download('viewer', projectId, root.id)).toEqual({ fileName: 'notes.md', bytes: Buffer.alloc(0) });
  await expect(files.list('viewer', projectId, 'missing')).rejects.toThrow('folder_unavailable');
  await expect(files.publish('owner', projectId, input('docs'))).rejects.toThrow('file_folder_conflict');
  await expect(files.publish('owner', projectId, input('notes.md/child'))).rejects.toThrow('file_folder_conflict');
});

it('rechecks access for each read and write including saved revision links and other Projects', async () => {
  const file = await files.publish('owner', projectId, input('source/backend.ts'));
  const other = await orgs.createOrganization('other', 'Elsewhere');
  const otherProject = await orgs.createProject('other', other.id, { name: 'Private' });
  await expect(files.publish('viewer', projectId, input('notes.md'))).rejects.toMatchObject({ status: 403 });
  await expect(files.comment('viewer', projectId, file.id, { version: 1, body: 'Hello' })).rejects.toMatchObject({ status: 403 });
  await expect(files.remove('reviewer', projectId, file.id, { expectedVersion: 1 })).rejects.toMatchObject({ status: 403 });
  await expect(files.download('other', projectId, file.id, 1)).rejects.toMatchObject({ status: 404 });
  await expect(files.download('other', otherProject.id, file.id)).rejects.toThrow('file_unavailable');
  await orgs.revokeProject('owner', projectId, 'viewer');
  await expect(files.list('viewer', projectId)).rejects.toMatchObject({ status: 404 });
  await expect(files.details('viewer', projectId, file.id, 1)).rejects.toMatchObject({ status: 404 });
  await orgs.removeMember('owner', orgId, 'reviewer');
  await expect(files.download('reviewer', projectId, file.id, 1)).rejects.toMatchObject({ status: 404 });
  await expect(files.comment('reviewer', projectId, file.id, { version: 1, body: 'Hello' })).rejects.toMatchObject({ status: 404 });
});

it('recovers lost responses, serializes competing versions and rejects stale references after delete', async () => {
  const first = input('package.zip');
  const [a, b] = await Promise.all([files.publish('owner', projectId, first), files.publish('owner', projectId, first)]);
  expect(a).toEqual(b);
  const firstRevision = { ...input(a.path, 'second'), fileId: a.id, expectedVersion: 1 };
  const competing = await Promise.allSettled([
    files.publish('owner', projectId, firstRevision),
    files.publish('reviewer', projectId, { ...firstRevision, contentBase64: 'Ag==' })
  ]);
  expect(competing.map(r => r.status)).toEqual(['fulfilled', 'rejected']);
  expect(await files.publish('owner', projectId, firstRevision)).toMatchObject({ id: a.id, version: 2 });
  await expect(files.publish('owner', projectId, { ...firstRevision, expectedVersion: 2, fileId: '' })).rejects.toThrow('file_version_conflict');
  await expect(files.remove('owner', projectId, a.id, { expectedVersion: 1 })).rejects.toThrow('file_version_conflict');
  await files.comment('reviewer', projectId, a.id, { version: 2, body: 'Second version.' });
  expect(await files.remove('owner', projectId, a.id, { expectedVersion: 2 })).toEqual({ removed: true });
  const replacement = await files.publish('owner', projectId, first);
  expect(replacement.id).not.toBe(a.id);
  await expect(files.publish('owner', projectId, firstRevision)).rejects.toThrow('file_version_conflict');
  await expect(files.details('owner', projectId, a.id)).rejects.toThrow('file_unavailable');
  expect(await db.query('SELECT id FROM connect_project_file_comments')).toEqual([]);
});

it('validates selected relative paths, canonical bytes, revision numbers, external preview links and comment size', async () => {
  for (const path of ['', '/root', './notes', 'docs/../outside', 'a//b', 'C:\\root', 'a/ ', 'bad\nname', 'x'.repeat(256), 'x/'.repeat(33) + 'a']) {
    await expect(files.publish('owner', projectId, input(path))).rejects.toThrow('invalid_file_path');
  }
  for (const previewUrl of ['javascript:void(0)', 'http://example.test/', 'https://u:p@example.test', 'example.test']) {
    await expect(files.publish('owner', projectId, { ...input('notes'), previewUrl })).rejects.toThrow('invalid_preview_url');
  }
  for (const contentBase64 of [null, 'bad~', 'IA', 'IQ==\n']) {
    await expect(files.publish('owner', projectId, { ...input('notes'), contentBase64 })).rejects.toThrow('invalid_file_content');
  }
  await expect(files.publish('owner', projectId, { ...input('notes'), expectedVersion: -1 })).rejects.toThrow('invalid_file_version');
  await expect(files.publish('owner', projectId, { ...input('notes'), contentBase64: Buffer.alloc(MAX_PROJECT_FILE_BYTES + 1).toString('base64') })).rejects.toMatchObject({ status: 413 });
  const file = await files.publish('owner', projectId, input('notes'));
  for (const body of ['', null, 'x'.repeat(2001), 'hello\0']) {
    await expect(files.comment('owner', projectId, file.id, { version: 1, body })).rejects.toThrow('invalid_file_comment');
  }
});

it('preserves history when storage, revision and comment quotas are reached, and releases it on removal', async () => {
  const one = await files.publish('owner', projectId, input('readme'));
  for (let i = 1; i < 32; i++) {
    await files.publish('owner', projectId, { ...input(one.path, String(i)), expectedVersion: i, fileId: one.id });
  }
  await expect(files.publish('owner', projectId, { ...input(one.path), expectedVersion: 32, fileId: one.id })).rejects.toThrow('file_version_limit');
  expect(await files.details('viewer', projectId, one.id, 1)).toMatchObject({ latestVersion: 32, version: 1 });
  for (let i = 0; i < 100; i++) await files.comment('reviewer', projectId, one.id, { body: String(i), version: 1 });
  await expect(files.comment('reviewer', projectId, one.id, { body: 'over', version: 1 })).rejects.toThrow('file_comment_limit');
  // Seed realistic usage metadata without putting a large buffer in every test process.
  await db.query('UPDATE connect_project_file_versions SET byte_count=$1 WHERE file_id=$2 AND version=1', [64 * 1024 * 1024, one.id]);
  await expect(files.publish('owner', projectId, input('extra'))).rejects.toThrow('project_storage_limit');
  await files.remove('owner', projectId, one.id, { expectedVersion: 32 });
  expect(await files.publish('owner', projectId, input('extra'))).toMatchObject({ version: 1 });
});

it.skipIf(!process.env.ZCC_CONNECT_TEST_DATABASE_URL)('preserves binary bytes and serializes concurrent writers and membership on Postgres', async () => {
  const url = process.env.ZCC_CONNECT_TEST_DATABASE_URL;
  const writerDb = await openConnectDatabase(url, { production: true });
  const readerDb = await openConnectDatabase(url, { production: true });
  const owner = randomUUID();
  const teammate = randomUUID();
  let organization;
  try {
    await writerDb.migrate();
    for (const id of [owner, teammate]) await writerDb.query('INSERT INTO users(id,created_at) VALUES($1,$2)', [id, time]);
    const membership = createOrganizations({ db: writerDb });
    const writer = createProjectFiles({ db: writerDb });
    const reader = createProjectFiles({ db: readerDb });
    organization = await membership.createOrganization(owner, 'Source');
    const invite = await membership.invite(owner, organization.id, { userId: teammate, role: 'operator' });
    await membership.respond(teammate, invite.id, true);
    const project = await membership.createProject(owner, organization.id, { name: 'Library', visibility: 'organization' });
    const payload = { ...input('src.tar'), contentBase64: 'Af8A' };
    const competing = await Promise.allSettled([writer.publish(owner, project.id, payload), reader.publish(teammate, project.id, payload)]);
    const successful = competing.filter(r => r.status === 'fulfilled');
    expect(successful).toHaveLength(1);
    expect(competing.filter(r => r.status === 'rejected')).toHaveLength(1);
    const id = successful[0].value.id;
    expect((await reader.download(teammate, project.id, id, 1)).bytes).toEqual(Buffer.from([1, 255, 0]));
    await reader.comment(teammate, project.id, id, { version: 1, body: 'Reviewed v1' });
    await membership.removeMember(owner, organization.id, teammate);
    await expect(reader.download(teammate, project.id, id, 1)).rejects.toMatchObject({ status: 404 });
    expect((await writer.details(owner, project.id, id, 1)).comments).toEqual([expect.objectContaining({ authorId: teammate, body: 'Reviewed v1' })]);
  } finally {
    if (organization) await writerDb.query('DELETE FROM connect_organizations WHERE id=$1', [organization.id]);
    await writerDb.query('DELETE FROM users WHERE id IN ($1,$2)', [owner, teammate]);
    await Promise.all([writerDb.close(), readerDb.close()]);
  }
});
