import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureProjectFileStorage } from './project-file-storage.mjs';

const bucket = 'private-projects';
const key = `project-files/${randomUUID()}/${randomUUID()}`;
const bytes = Buffer.from([0, 1, 255, 240, 17, 55, 67]);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const checksum = Buffer.from(sha256, 'hex').toString('base64');
const revision = { key, byteCount: bytes.length, sha256 };
const expiration = 600;
let stopServer: (() => Promise<void>) | undefined;

// Exercise the AWS client's actual signer, serializers, XML parsing, and Node
// download stream against a loopback-only S3 protocol fixture.
async function fixture(handler?: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler ?? ((_req, res) => res.writeHead(500).end()));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  stopServer = () => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = `http://127.0.0.1:${address.port}`;
  const storage = await configureProjectFileStorage({
    PROJECT_FILES_S3_BUCKET: bucket, PROJECT_FILES_S3_REGION: 'us-east-1', PROJECT_FILES_S3_ENDPOINT: endpoint,
    NODE_ENV: 'test'
  });
  assert.ok(storage);
  return { endpoint, storage };
}

beforeEach(() => {
  vi.stubEnv('AWS_PROFILE', undefined);
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'fixture-key');
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'fixture-secret');
  vi.stubEnv('AWS_SESSION_TOKEN', undefined);
  vi.stubEnv('AWS_EC2_METADATA_DISABLED', 'true');
});
afterEach(async () => {
  await stopServer?.();
  stopServer = undefined;
  vi.unstubAllEnvs();
});

it('keeps object storage optional and requires complete and safe endpoint configuration', async () => {
  expect(await configureProjectFileStorage({})).toBeUndefined();
  await expect(configureProjectFileStorage({ PROJECT_FILES_S3_REGION: 'us-east-1' })).rejects.toThrow('requires');
  const config = { PROJECT_FILES_S3_BUCKET: bucket, PROJECT_FILES_S3_REGION: 'us-east-1' };
  await expect(configureProjectFileStorage({
    ...config, NODE_ENV: 'production', PROJECT_FILES_S3_ENDPOINT: 'http://localhost:9000'
  })).rejects.toThrow('endpoint');
  for (const endpoint of ['http://remote.invalid', 'https://name:pass@example.invalid', 'https://example.invalid/?query=1']) {
    await expect(configureProjectFileStorage({ ...config, PROJECT_FILES_S3_ENDPOINT: endpoint })).rejects.toThrow('endpoint');
  }
  expect(await configureProjectFileStorage(config)).toBeDefined();
});

it('binds the upload signature to one key, size, digest, content type, pending tag and conditional creation', async () => {
  const { storage, endpoint } = await fixture();
  const prepared = await storage.prepareUpload({ ...revision, expiresIn: expiration });
  const url = new URL(prepared.url);
  expect(prepared.method).toBe('PUT');
  expect(url.origin).toBe(endpoint);
  expect(url.pathname).toBe(`/${bucket}/${key}`);
  expect(url.searchParams.get('X-Amz-Expires')).toBe(String(expiration));
  expect(url.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toEqual(
    expect.arrayContaining(['content-length', 'content-type', 'host', 'if-none-match', 'x-amz-checksum-sha256', 'x-amz-tagging'])
  );
  expect(prepared.headers).toEqual({
    'content-type': 'application/octet-stream', 'if-none-match': '*',
    'x-amz-checksum-sha256': checksum, 'x-amz-tagging': 'zana-state=pending'
  });
  const other = await storage.prepareUpload({ ...revision, byteCount: revision.byteCount + 1, expiresIn: expiration });
  expect(new URL(other.url).searchParams.get('X-Amz-Signature')).not.toBe(url.searchParams.get('X-Amz-Signature'));
  for (const input of [{ byteCount: -1 }, { sha256: '102' }, { key: 'artifacts/foreign' }, { expiresIn: 901 }]) {
    await expect(storage.prepareUpload({ ...revision, expiresIn: expiration, ...input })).rejects.toThrow('Invalid Project');
  }
});

it('uses the reservation clock for the signed expiry even when the URL is prepared later', async () => {
  const { storage } = await fixture();
  const signedAt = Date.UTC(2025, 0, 2, 3, 4, 5);
  const prepared = await storage.prepareUpload({ ...revision, expiresIn: expiration, signedAt });
  const query = new URL(prepared.url).searchParams;
  expect(query.get('X-Amz-Date')).toBe('20250102T030405Z');
  expect(query.get('X-Amz-Expires')).toBe(String(expiration));
  for (const invalid of [NaN, -1, 0.5, Number.MAX_SAFE_INTEGER]) {
    await expect(storage.prepareUpload({ ...revision, expiresIn: expiration, signedAt: invalid })).rejects.toThrow('signing time');
  }
});

it('verifies both head attributes, distinguishes absence from access failure, and streams matching bytes', async () => {
  let status = 200;
  const requests: IncomingMessage[] = [];
  const { storage } = await fixture((req, res) => {
    requests.push(req);
    if (status !== 200) {
      res.writeHead(status).end();
      return;
    }
    res.writeHead(200, { 'content-length': bytes.length, 'x-amz-checksum-sha256': checksum });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  });
  await expect(storage.verify(revision)).resolves.toBe(true);
  await expect(storage.verify({ ...revision, byteCount: bytes.length + 1 })).resolves.toBe(false);
  await expect(storage.verify({ ...revision, sha256: '0'.repeat(64) })).resolves.toBe(false);
  const stream = await storage.download(revision);
  expect(Buffer.from(await new Response(stream).arrayBuffer())).toEqual(bytes);
  await expect(storage.download({ ...revision, sha256: '0'.repeat(64) })).rejects.toMatchObject({ message: 'file_storage_unavailable', status: 503 });
  status = 404;
  await expect(storage.verify(revision)).resolves.toBe(false);
  status = 403;
  await expect(storage.verify(revision)).rejects.toMatchObject({ message: 'file_storage_unavailable', status: 503 });
  expect(requests.every(req => req.headers['x-amz-checksum-mode'] === 'ENABLED')).toBe(true);
  expect(requests.every(req => req.url?.split('?')[0] === `/${bucket}/${key}`)).toBe(true);
});

it('promotes the exact pending key to published and deletes only project-file objects during cleanup', async () => {
  const requests: { method?: string; path?: string; body: string }[] = [];
  const { storage } = await fixture(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ method: req.method, path: req.url, body: Buffer.concat(chunks).toString() });
    res.writeHead(req.method === 'DELETE' ? 204 : 200).end();
  });
  await storage.retain(key);
  await storage.remove(key);
  await expect(storage.retain('project-files/a/b')).rejects.toThrow('Invalid Project');
  await expect(storage.remove('artifacts/a/b')).rejects.toThrow('Invalid Project');
  expect(requests).toHaveLength(2);
  expect(requests[0].method).toBe('PUT');
  expect(requests[0].path).toContain(`/${bucket}/${key}?tagging`);
  expect(requests[0].body).toContain('<Key>zana-state</Key><Value>published</Value>');
  expect(requests[1].method).toBe('DELETE');
  expect(requests[1].path?.split('?')[0]).toBe(`/${bucket}/${key}`);
});

it.skipIf(!process.env.ZCC_PROJECT_FILE_TEST_S3_ENDPOINT)('uploads a real signed object, rejects altered bytes and replay, and retains the same version', async () => {
  const endpoint = new URL(process.env.ZCC_PROJECT_FILE_TEST_S3_ENDPOINT!);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname), 'use a local test S3 instance');
  const { S3Client, CreateBucketCommand, DeleteBucketCommand, GetObjectTaggingCommand } = await import('@aws-sdk/client-s3');
  const scratchBucket = 'project-file-test-' + randomUUID();
  const client = new S3Client({ endpoint: endpoint.origin, forcePathStyle: true, region: 'us-east-1' });
  const storage = await configureProjectFileStorage({
    PROJECT_FILES_S3_ENDPOINT: endpoint.origin, PROJECT_FILES_S3_BUCKET: scratchBucket, PROJECT_FILES_S3_REGION: 'us-east-1',
    NODE_ENV: 'test'
  });
  assert.ok(storage);
  const tag = async () => (await client.send(new GetObjectTaggingCommand({ Bucket: scratchBucket, Key: key }))).TagSet;
  await client.send(new CreateBucketCommand({ Bucket: scratchBucket }));
  try {
    const large = Buffer.alloc(6 * 1024 * 1024, 0x61);
    const descriptor = { key, byteCount: large.length, sha256: createHash('sha256').update(large).digest('hex') };
    const upload = await storage.prepareUpload({ ...descriptor, expiresIn: expiration });
    const put = (body: Buffer) => fetch(upload.url, { method: upload.method, headers: upload.headers, body: new Uint8Array(body) });
    expect((await put(Buffer.from('wrong size'))).ok).toBe(false);
    expect((await put(Buffer.alloc(large.length, 0x62))).ok).toBe(false);
    await expect(storage.verify(descriptor)).resolves.toBe(false);
    expect((await put(large)).ok).toBe(true);
    await expect(storage.verify(descriptor)).resolves.toBe(true);
    expect(await tag()).toEqual([{ Key: 'zana-state', Value: 'pending' }]);
    expect((await put(large)).status).toBe(412);
    await storage.retain(key);
    expect(await tag()).toEqual([{ Key: 'zana-state', Value: 'published' }]);
    const result = await new Response(await storage.download(descriptor)).arrayBuffer();
    expect(Buffer.from(result).equals(large)).toBe(true);
  } finally {
    await storage.remove(key);
    await client.send(new DeleteBucketCommand({ Bucket: scratchBucket }));
    client.destroy();
  }
});

it('uses the attached Bucketeer bucket and credentials only when enabled for Project files', async () => {
  const env = { BUCKETEER_BUCKET_NAME: 'project-bucket', BUCKETEER_AWS_REGION: 'us-east-1',
    BUCKETEER_AWS_ACCESS_KEY_ID: 'attached-key', BUCKETEER_AWS_SECRET_ACCESS_KEY: 'attached-secret' };
  expect(await configureProjectFileStorage(env)).toBeUndefined();
  await expect(configureProjectFileStorage({ ...env, PROJECT_FILES_USE_BUCKETEER: '1', BUCKETEER_AWS_SECRET_ACCESS_KEY: '' }))
    .rejects.toThrow('attached credentials');
  const store = await configureProjectFileStorage({ ...env, PROJECT_FILES_USE_BUCKETEER: '1',
    PROJECT_FILES_S3_ENDPOINT: 'https://unused.example' });
  const ticket = await store!.prepareUpload({ key, byteCount: 2, sha256: 'a'.repeat(64), expiresIn: 60 });
  const url = new URL(ticket.url);
  expect(url.hostname).toMatch(/^project-bucket\.s3[.-]/);
  expect(url.searchParams.get('X-Amz-Credential')).toMatch(/^attached-key\//);
});
