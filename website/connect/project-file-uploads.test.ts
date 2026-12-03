import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openConnectDatabase } from './database.mjs';
import { assetKeyHash, createAssetKeys } from './project-agent-keys.mjs';
import { createOrganizations } from './organizations.mjs';
import { createProjectFiles, MAX_PROJECT_FILE_BYTES } from './project-files.mjs';

type Database = Awaited<ReturnType<typeof openConnectDatabase>>;
type ObjectInfo = { key: string; byteCount: number; sha256: string };
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function makeStorage() {
  const objects = new Map<string, Buffer>();
  return {
    objects,
    prepareUpload: vi.fn(async ({ key }: ObjectInfo & { expiresIn: number; signedAt: number }) => ({
      method: 'PUT' as const, url: 'https://storage.example.test/' + key, headers: {}
    })),
    verify: vi.fn(async ({ key, byteCount, sha256 }: ObjectInfo) => {
      const bytes = objects.get(key);
      return Boolean(bytes && bytes.length === byteCount && hash(bytes) === sha256);
    }),
    retain: vi.fn(async (_key: string) => {}),
    download: vi.fn(async ({ key }: ObjectInfo) => new Response(new Uint8Array(objects.get(key)!)).body!),
    remove: vi.fn(async (key: string) => { objects.delete(key); })
  };
}

function uploadInput(path: string, bytes: Buffer) {
  return { requestId: randomUUID(), path, expectedVersion: 0, byteCount: bytes.length, sha256: hash(bytes) };
}

let time: number;
let db: Database;
let storage: ReturnType<typeof makeStorage>;
let files: ReturnType<typeof createProjectFiles>;
let orgs: ReturnType<typeof createOrganizations>;
let projectId: string;
let orgId: string;

beforeEach(async () => {
  time = Date.now();
  db = await openConnectDatabase(':memory:', { production: false });
  await db.migrate();
  await db.query('CREATE TABLE users(id TEXT PRIMARY KEY,github_login TEXT)');
  for (const name of ['owner', 'editor', 'viewer']) await db.query('INSERT INTO users VALUES($1,$1)', [name]);
  orgs = createOrganizations({ db });
  orgId = (await orgs.createOrganization('owner', 'Studio')).id;
  projectId = (await orgs.createProject('owner', orgId, { name: 'Graphics', visibility: 'private' })).id;
  for (const [name, role] of [['editor', 'operator'], ['viewer', 'viewer']]) {
    const invitation = await orgs.invite('owner', orgId, { userId: name, role });
    await orgs.respond(name, invitation.id, true);
    await orgs.grantProject('owner', projectId, name);
  }
  storage = makeStorage();
  files = createProjectFiles({ db, storage, now: () => time });
});
afterEach(async () => { await db.close(); });

it('binds large uploads to the individual key and checks revocation again before committing', async () => {
  const keys = createAssetKeys({ db, now: () => time });
  const issue = async (name: string) => {
    const key = await keys.issue('owner', projectId, { name, scope: 'write' });
    return { ...key, actor: { keyHash: assetKeyHash('Bearer ' + key.token) } };
  };
  const first = await issue('one'), second = await issue('two');
  const bytes = Buffer.from('private');
  const input = uploadInput('brief', bytes);
  const ticket = await files.beginUpload(first.actor, projectId, input);
  storage.objects.set(storage.prepareUpload.mock.calls[0][0].key, bytes);
  await expect(files.completeUpload(second.actor, projectId, ticket)).rejects.toThrow('upload_unavailable');
  await expect(files.cancelUpload(second.actor, projectId, ticket)).rejects.toThrow('upload_unavailable');
  storage.verify.mockImplementationOnce(async () => {
    await keys.revoke('owner', projectId, first.id);
    return true;
  });
  await expect(files.completeUpload(first.actor, projectId, ticket)).rejects.toThrow('invalid_asset_key');
  expect((await files.list('owner', projectId)).files).toHaveLength(0);
});

it('keeps inline and object revisions in one history, with stable completion after a lost response', async () => {
  const legacy = createProjectFiles({ db });
  expect(legacy.limits()).toMatchObject({ directUpload: false, maxFileBytes: MAX_PROJECT_FILE_BYTES });
  const v1 = await legacy.publish('owner', projectId, { path: 'assets/demo.zip', expectedVersion: 0, contentBase64: 'AQI=' });

  // An existing installation creates the new table additively when it migrates again.
  await db.query('DROP TABLE connect_project_file_uploads');
  await db.migrate();
  expect(files.limits()).toMatchObject({ directUpload: true, maxFileBytes: 100 * 1024 * 1024 });
  const bytes = Buffer.alloc(MAX_PROJECT_FILE_BYTES + 1, 11);
  const input = { ...uploadInput(v1.path, bytes), expectedVersion: 1, fileId: v1.id };
  const first = await files.beginUpload('editor', projectId, input);
  expect(first.upload).toMatchObject({ method: 'PUT' });
  expect(await files.beginUpload('editor', projectId, input)).toEqual(first);
  await expect(files.beginUpload('editor', projectId, { ...input, path: 'other.zip' })).rejects.toThrow('upload_request_conflict');
  const key = storage.prepareUpload.mock.calls[0][0].key;
  expect(key).toBe(`project-files/${projectId}/${first.uploadId}`);
  storage.objects.set(key, bytes);
  const complete = () => files.completeUpload('editor', projectId, first);
  const [v2, replay] = await Promise.all([complete(), complete()]);
  expect(v2).toEqual(replay);
  expect(v2).toMatchObject({ id: v1.id, version: 2, byteCount: bytes.length });
  expect(storage.retain).toHaveBeenCalledWith(key);
  expect(await files.beginUpload('editor', projectId, input)).toEqual({ uploadId: first.uploadId, published: v2 });
  expect((await files.download('viewer', projectId, v1.id, 1)).bytes).toEqual(Buffer.from([1, 2]));
  const download = await files.download('viewer', projectId, v1.id, 2);
  expect(download).toMatchObject({ byteCount: bytes.length, fileName: 'demo.zip' });
  expect(hash(Buffer.from(await new Response(download.stream).arrayBuffer()))).toBe(input.sha256);
  expect(await files.details('viewer', projectId, v1.id, 2)).toMatchObject({ sha256: input.sha256, versions: [2, 1] });
  expect((await db.query('SELECT length(content) AS bytes FROM connect_project_file_versions WHERE file_id=$1 AND version=2', [v1.id]))[0].bytes).toBe(0);

  await expect(legacy.download('viewer', projectId, v1.id, 2)).rejects.toMatchObject({ status: 503 });
  expect((await legacy.download('viewer', projectId, v1.id, 1)).bytes.length).toBe(2);
  await files.publish('owner', projectId, { path: v1.path, fileId: v1.id, expectedVersion: 2, contentBase64: 'Ag==' });
  expect(await complete()).toEqual(v2);
  time += 3 * 60 * 60 * 1000;
  expect(await files.cleanupUploads()).toEqual({ removed: 0, failed: 0 });
});

it('binds uploads to the issuing actor and Project and validates request, size, and verified content', async () => {
  const input = uploadInput('docs/source.zip', Buffer.from('payload'));
  const other = await orgs.createProject('owner', orgId, { name: 'Other' });
  await expect(files.beginUpload('viewer', projectId, input)).rejects.toMatchObject({status: 403});
  await expect(createProjectFiles({ db }).beginUpload('owner', projectId, input)).rejects.toMatchObject({status: 503});
  for (const invalid of [{ requestId: 'invalid' }, { sha256: 'bad' }, { byteCount: 0 }, { byteCount: 0.5 }]) {
    await expect(files.beginUpload('owner', projectId, { ...input, ...invalid })).rejects.toThrow('invalid_upload');
  }
  await expect(files.beginUpload('owner', projectId, { ...input, byteCount: 101 * 1024 * 1024 })).rejects.toMatchObject({status: 413});
  const first = await files.beginUpload('editor', projectId, input);
  await expect(files.completeUpload('owner', projectId, first)).rejects.toMatchObject({status: 404});
  await expect(files.completeUpload('owner', other.id, first)).rejects.toMatchObject({status: 404});
  await expect(files.completeUpload('editor', projectId, { uploadId: 'invalid' })).rejects.toMatchObject({status: 404});
  await expect(files.completeUpload('editor', projectId, first)).rejects.toThrow('upload_not_ready');
  storage.objects.set(storage.prepareUpload.mock.calls[0][0].key, Buffer.from('changed'));
  await expect(files.completeUpload('editor', projectId, first)).rejects.toThrow('upload_not_ready');
  expect(storage.retain).not.toHaveBeenCalled();
  await files.cancelUpload('editor', projectId, first);
  await expect(files.completeUpload('editor', projectId, first)).rejects.toThrow('upload_expired');
  await expect(files.beginUpload('editor', projectId, input)).rejects.toThrow('upload_expired');
});

it('publishes a slow transfer and refreshes a PUT for the same reservation without extending the final deadline', async () => {
  const minute = 60_000;
  const started = time = 1_800_000_000_000;
  const bytes = Buffer.from('slow upload');
  const input = uploadInput('slow.bin', bytes);
  const first = await files.beginUpload('owner', projectId, input);
  const resumable = uploadInput('retry.bin', bytes);
  const second = await files.beginUpload('editor', projectId, resumable);
  expect(first).toMatchObject({ expiresAt: started + 15 * minute, finalizeBy: started + 24 * 60 * minute });
  expect(storage.prepareUpload.mock.calls[0][0]).toMatchObject({ signedAt: started, expiresIn: 900 });

  time += 25 * minute;
  expect(await files.cleanupUploads()).toEqual({ removed: 0, failed: 0 });
  storage.objects.set(storage.prepareUpload.mock.calls[0][0].key, bytes);
  expect(await files.completeUpload('owner', projectId, first)).toMatchObject({ path: input.path, version: 1 });
  const refresh = await files.beginUpload('editor', projectId, resumable);
  expect(refresh).toMatchObject({ uploadId: second.uploadId, expiresAt: time + 15 * minute, finalizeBy: second.finalizeBy });
  expect(storage.prepareUpload.mock.calls.at(-1)![0]).toEqual({ ...storage.prepareUpload.mock.calls[1][0], signedAt: time });
  expect(await db.query('SELECT id FROM connect_project_file_uploads WHERE author_id=$1', ['editor'])).toEqual([{ id: second.uploadId }]);

  time = second.finalizeBy - 9_300;
  const last = await files.beginUpload('editor', projectId, resumable);
  const signature = storage.prepareUpload.mock.calls.at(-1)![0];
  expect(signature.expiresIn).toBe(10);
  expect(last.expiresAt).toBe(signature.signedAt + signature.expiresIn * 1000);
  expect(last.expiresAt).toBe(last.finalizeBy);
  storage.objects.set(signature.key, bytes);
  time = last.finalizeBy;
  await expect(files.beginUpload('editor', projectId, resumable)).rejects.toMatchObject({ message: 'upload_expired', status: 410 });
  await expect(files.completeUpload('editor', projectId, last)).rejects.toMatchObject({ message: 'upload_expired', status: 410 });
  expect(await files.cleanupUploads()).toEqual({ removed: 0, failed: 0 });
  time += minute;
  expect(await files.cleanupUploads()).toEqual({ removed: 1, failed: 0 });
  expect(storage.objects.has(signature.key)).toBe(false);
});

it('releases cancelled quota after at most 15 minutes and keeps a grace period for deleting the object', async () => {
  const minute = 60_000;
  const bytes = Buffer.from('data');
  const limited = createProjectFiles({ db, storage, now: () => time, maxFileBytes: 4, maxProjectBytes: 4 });
  const args = uploadInput('old.bin', bytes);
  const pending = await limited.beginUpload('owner', projectId, args);
  time += 30 * minute;
  await expect(limited.beginUpload('editor', projectId, uploadInput('next.bin', bytes))).rejects.toThrow('project_storage_limit');
  const refresh = await limited.beginUpload('owner', projectId, args);
  const cancelledAt = time;
  await limited.cancelUpload('owner', projectId, refresh);
  time += 14 * minute;
  await limited.cancelUpload('owner', projectId, pending);
  await expect(limited.beginUpload('editor', projectId, uploadInput('next.bin', bytes))).rejects.toThrow('project_storage_limit');
  time = cancelledAt + 15 * minute;
  expect(await limited.beginUpload('editor', projectId, uploadInput('next.bin', bytes))).toHaveProperty('uploadId');
  expect(await limited.cleanupUploads()).toEqual({ removed: 0, failed: 0 });
  time += minute;
  expect(await limited.cleanupUploads()).toEqual({ removed: 1, failed: 0 });
});

it('handles cancellation or expiry while verifying and retaining an object', async () => {
  const bytes = Buffer.from('data');
  const args = uploadInput('cancelled', bytes);
  const ticket = await files.beginUpload('editor', projectId, args);
  storage.verify.mockImplementationOnce(async () => {
    await files.cancelUpload('editor', projectId, ticket);
    return true;
  });
  await expect(files.completeUpload('editor', projectId, ticket)).rejects.toThrow('upload_expired');
  expect(storage.retain).not.toHaveBeenCalled();
  const cancelled = await files.beginUpload('editor', projectId, uploadInput('during-retain', bytes));
  storage.objects.set(storage.prepareUpload.mock.calls.at(-1)![0].key, bytes);
  storage.retain.mockImplementationOnce(async () => { await files.cancelUpload('editor', projectId, cancelled); });
  await expect(files.completeUpload('editor', projectId, cancelled)).rejects.toThrow('upload_expired');
  const next = await files.beginUpload('owner', projectId, uploadInput('expired', bytes));
  const key = storage.prepareUpload.mock.calls.at(-1)![0].key;
  storage.objects.set(key, bytes);
  storage.retain.mockImplementationOnce(async () => { time = next.finalizeBy; });
  await expect(files.completeUpload('owner', projectId, next)).rejects.toThrow('upload_expired');
  expect((await files.list('owner', projectId)).files).toEqual([]);
  expect(await files.cleanupUploads()).toEqual({ removed: 2, failed: 0 });
  expect(storage.objects.has(key)).toBe(true);
  time += 60_000;
  expect(await files.cleanupUploads()).toEqual({ removed: 1, failed: 0 });
  expect(storage.objects.has(key)).toBe(false);
});

it('bounds expired upload records when object cleanup repeatedly fails', async () => {
  const bytes = Buffer.from('x');
  for (let day = 0; day < 16; day++) {
    for (let index = 0; index < 16; index++) {
      await files.beginUpload('editor', projectId, uploadInput('abandoned', bytes));
    }
    time += 24 * 60 * 60_000 + 60_000;
  }
  const args = uploadInput('new', bytes);
  await expect(files.beginUpload('editor', projectId, args)).rejects.toThrow('upload_limit');
  storage.remove.mockRejectedValue(new Error('object service unavailable'));
  expect(await files.cleanupUploads()).toEqual({ removed: 0, failed: 16 });
  await expect(files.beginUpload('editor', projectId, args)).rejects.toThrow('upload_limit');
  storage.remove.mockResolvedValue(undefined);
  time += 60_000;
  expect(await files.cleanupUploads()).toEqual({ removed: 16, failed: 0 });
  expect(await files.beginUpload('editor', projectId, args)).toHaveProperty('uploadId');
});

it('checks version, hierarchy, and reserved plus committed bytes across simultaneous writers', async () => {
  const limited = createProjectFiles({ db, storage, now: () => time, maxFileBytes: 12, maxProjectBytes: 16 });
  const bytes = Buffer.from('abcdef');
  const input = uploadInput('cover', bytes);
  const first = await limited.beginUpload('owner', projectId, input);
  const editor = await limited.beginUpload('editor', projectId, input);
  await expect(limited.beginUpload('editor', projectId, uploadInput('other', bytes))).rejects.toThrow('project_storage_limit');
  await expect(limited.publish('owner', projectId, { path: 'inline', expectedVersion: 0, contentBase64: bytes.toString('base64') })).rejects.toThrow('project_storage_limit');
  for (const [{ key }] of storage.prepareUpload.mock.calls) storage.objects.set(key, bytes);
  const results = await Promise.allSettled([
    limited.completeUpload('owner', projectId, first),
    limited.completeUpload('editor', projectId, editor)
  ]);
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: { message: 'file_version_conflict' } });
  await expect(limited.beginUpload('owner', projectId, uploadInput('cover/child', bytes))).rejects.toThrow('file_folder_conflict');
  await expect(limited.beginUpload('owner', projectId, { ...uploadInput('cover', bytes), expectedVersion: 1, fileId: randomUUID() })).rejects.toThrow('file_version_conflict');
});

it('counts cancelled tickets until expiry and retries interrupted object deletion after file or Project removal', async () => {
  const bytes = Buffer.from('test');
  const input = uploadInput('sample', bytes);
  const row = await files.beginUpload('owner', projectId, input);
  storage.objects.set(storage.prepareUpload.mock.calls[0][0].key, bytes);
  const file = await files.completeUpload('owner', projectId, row);
  await expect(files.cancelUpload('owner', projectId, row)).rejects.toThrow('file_version_conflict');
  for (let i = 0; i < 16; i++) {
    const pending = await files.beginUpload('editor', projectId, uploadInput('draft', bytes));
    await files.cancelUpload('editor', projectId, pending);
  }
  await expect(files.beginUpload('owner', projectId, uploadInput('other', bytes))).rejects.toThrow('upload_limit');
  await files.remove('owner', projectId, file.id, { expectedVersion: 1 });
  await expect(files.completeUpload('owner', projectId, row)).rejects.toThrow('file_unavailable');
  expect(await files.cleanupUploads()).toEqual({ removed: 0, failed: 0 });
  time += 3 * 60 * 60 * 1000;
  const afterExpiry = await files.beginUpload('editor', projectId, uploadInput('last', bytes));
  storage.objects.set(storage.prepareUpload.mock.calls.at(-1)![0].key, bytes);
  await files.completeUpload('editor', projectId, afterExpiry);
  await db.query('DELETE FROM connect_shared_projects WHERE id=$1', [projectId]);
  storage.remove.mockRejectedValueOnce(new Error('temporary outage'));
  expect(await files.cleanupUploads()).toEqual({ removed: 15, failed: 1 });
  time += 3 * 60 * 60 * 1000;
  expect(await files.cleanupUploads()).toEqual({ removed: 3, failed: 0 });
  expect(await db.query('SELECT id FROM connect_project_file_uploads')).toEqual([]);
  expect(storage.objects.size).toBe(0);
});

it('reauthorizes after asynchronous verification, presigning and opening a download', async () => {
  const bytes = Buffer.from('proof');
  const ticket = await files.beginUpload('editor', projectId, uploadInput('proof', bytes));
  storage.objects.set(storage.prepareUpload.mock.calls[0][0].key, bytes);
  storage.verify.mockImplementationOnce(async () => {
    await orgs.revokeProject('owner', projectId, 'editor');
    return true;
  });
  await expect(files.completeUpload('editor', projectId, ticket)).rejects.toMatchObject({ status: 404 });
  expect((await files.list('owner', projectId)).files).toHaveLength(0);
  await orgs.grantProject('owner', projectId, 'editor');
  const file = await files.completeUpload('editor', projectId, ticket);
  const cancel = vi.fn();
  storage.download.mockImplementationOnce(async () => {
    await orgs.revokeProject('owner', projectId, 'viewer');
    return new ReadableStream<Uint8Array>({ cancel });
  });
  await expect(files.download('viewer', projectId, file.id)).rejects.toMatchObject({ status: 404 });
  expect(cancel).toHaveBeenCalled();
  storage.prepareUpload.mockImplementationOnce(async () => {
    await orgs.revokeProject('owner', projectId, 'editor');
    return { url: 'https://storage.example.test/unused', method: 'PUT', headers: {} };
  });
  await expect(files.beginUpload('editor', projectId, uploadInput('orphan', bytes))).rejects.toMatchObject({ status: 404 });
});

it('retains the storage charge for deleted external bytes until they are purged', async () => {
  const limited = createProjectFiles({ db, storage, now: () => time, maxFileBytes: 4, maxProjectBytes: 4 });
  const bytes = Buffer.from('test');
  const ticket = await limited.beginUpload('owner', projectId, uploadInput('full', bytes));
  storage.objects.set(storage.prepareUpload.mock.calls[0][0].key, bytes);
  const first = await limited.completeUpload('owner', projectId, ticket);
  await limited.remove('owner', projectId, first.id, { expectedVersion: first.version });
  await expect(limited.beginUpload('owner', projectId, uploadInput('later', bytes))).rejects.toThrow('project_storage_limit');
  time += 2 * 60 * 60_000;
  expect(await limited.cleanupUploads()).toEqual({ removed: 1, failed: 0 });
  expect(await limited.beginUpload('owner', projectId, uploadInput('later', bytes))).toHaveProperty('uploadId');
});

it.skipIf(!process.env.ZCC_CONNECT_TEST_DATABASE_URL)('holds a reservation across independent Postgres connections and tracks objects after Project deletion', async () => {
  const url = process.env.ZCC_CONNECT_TEST_DATABASE_URL;
  const first = await openConnectDatabase(url, { production: true });
  const second = await openConnectDatabase(url, { production: true });
  const owner = randomUUID();
  let org: string | undefined, project: string | undefined;
  try {
    await first.migrate();
    await first.query('INSERT INTO users(id,created_at) VALUES($1,$2)', [owner, time]);
    const members = createOrganizations({ db: first });
    org = (await members.createOrganization(owner, 'Large-file Postgres test')).id;
    project = (await members.createProject(owner, org, { name: 'Private upload', visibility: 'private' })).id;
    const create = (db: Database) => createProjectFiles({ db, storage, now: () => time, maxFileBytes: 8, maxProjectBytes: 8 });
    const clientA = create(first), clientB = create(second);
    const bytes = Buffer.from('payload');
    const args = uploadInput('build.zip', bytes);
    const [reservation, retry] = await Promise.all([clientA.beginUpload(owner, project, args), clientB.beginUpload(owner, project, args)]);
    expect(reservation).toEqual(retry);
    time += 20 * 60_000;
    expect(await clientB.beginUpload(owner, project, args)).toMatchObject({
      uploadId: reservation.uploadId, finalizeBy: reservation.finalizeBy, expiresAt: reservation.expiresAt + 20 * 60_000
    });
    await expect(clientB.beginUpload(owner, project, uploadInput('other.zip', bytes))).rejects.toThrow('project_storage_limit');
    storage.objects.set(storage.prepareUpload.mock.calls[0][0].key, bytes);
    const [file, replay] = await Promise.all([clientA.completeUpload(owner, project, reservation), clientB.completeUpload(owner, project, retry)]);
    expect(file).toEqual(replay);
    const keys = createAssetKeys({ db: first });
    const reader = await keys.issue(owner, project, { name: 'Release reader', scope: 'read' });
    const actor = { keyHash: assetKeyHash('Bearer ' + reader.token) };
    expect((await clientB.history(actor, project, file.id)).versions[0]).toMatchObject({ authorId: owner, version: 1 });
    const download = await clientB.download(actor, project, file.id, file.version);
    expect(Buffer.from(await new Response(download.stream).arrayBuffer())).toEqual(bytes);
    await keys.revoke(owner, project, reader.id);
    await expect(clientB.download(actor, project, file.id)).rejects.toThrow('invalid_asset_key');
    await first.query('DELETE FROM connect_shared_projects WHERE id=$1', [project]);
    const detached = await first.query('SELECT id,committed_file_id,committed_version FROM connect_project_file_uploads WHERE project_id=$1', [project]);
    expect(detached).toEqual([{ id: reservation.uploadId, committed_file_id: null, committed_version: file.version }]);
  } finally {
    if (org) await first.query('DELETE FROM connect_organizations WHERE id=$1', [org]);
    if (project) await first.query('DELETE FROM connect_project_file_uploads WHERE project_id=$1', [project]);
    await first.query('DELETE FROM users WHERE id=$1', [owner]);
    await Promise.all([first.close(), second.close()]);
  }
});
