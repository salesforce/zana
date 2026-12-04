import { ConnectError } from './registry.mjs';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const projectObjectKey = new RegExp(`^project-files/${uuid}/${uuid}$`);
const uploadType = 'application/octet-stream';
const pendingTag = 'zana-state=pending';
const unavailable = () => new ConnectError('file_storage_unavailable', 503);
const signedUploadHeaders = ['content-length', 'content-type', 'if-none-match', 'x-amz-checksum-sha256', 'x-amz-tagging'];

function validateKey(key) {
  if (typeof key !== 'string' || !projectObjectKey.test(key)) throw new Error('Invalid Project file object key');
}

function checksumFor({ key, byteCount, sha256 }) {
  validateKey(key);
  if (!Number.isSafeInteger(byteCount) || byteCount < 1 || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('Invalid Project file metadata');
  }
  return Buffer.from(sha256, 'hex').toString('base64');
}

function matchesRevision(response, byteCount, checksum) {
  return response.ContentLength === byteCount && response.ChecksumSHA256 === checksum;
}

function checkEndpoint(endpoint, production) {
  const url = new URL(endpoint);
  const localHttp = !production && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !localHttp) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid Project file storage endpoint');
  }
}

export async function configureProjectFileStorage(env) {
  const bucketeer = env.PROJECT_FILES_USE_BUCKETEER === '1';
  const bucket = bucketeer ? env.BUCKETEER_BUCKET_NAME : env.PROJECT_FILES_S3_BUCKET;
  const region = bucketeer ? env.BUCKETEER_AWS_REGION : env.PROJECT_FILES_S3_REGION;
  const endpoint = bucketeer ? undefined : env.PROJECT_FILES_S3_ENDPOINT;
  if (!bucketeer && !bucket && !region && !endpoint) return undefined;
  if (!bucket || !region) throw new Error('Project file storage requires an S3 bucket and region');
  if (endpoint) checkEndpoint(endpoint, env.NODE_ENV === 'production');

  const credentials = bucketeer ? {
    accessKeyId: env.BUCKETEER_AWS_ACCESS_KEY_ID,
    secretAccessKey: env.BUCKETEER_AWS_SECRET_ACCESS_KEY
  } : undefined;
  if (bucketeer && (!credentials.accessKeyId || !credentials.secretAccessKey)) throw new Error('Bucketeer Project storage requires its attached credentials');

  const [{ S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand, DeleteObjectCommand, PutObjectTaggingCommand }, { getSignedUrl }] =
    await Promise.all([import('@aws-sdk/client-s3'), import('@aws-sdk/s3-request-presigner')]);
  const client = new S3Client({
    region,
    endpoint,
    credentials,
    forcePathStyle: Boolean(endpoint),
    requestChecksumCalculation: 'WHEN_REQUIRED',
    maxAttempts: 2
  });

  // Bound the wait for response headers. A slow download can continue streaming
  // to the reader after the headers have been verified.
  async function send(command, { missingIsNull = false } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      return await client.send(command, { abortSignal: controller.signal });
    } catch (error) {
      if (missingIsNull && error?.$metadata?.httpStatusCode === 404) return null;
      throw unavailable();
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async prepareUpload({ key, byteCount, sha256, expiresIn, signedAt = Date.now() }) {
      const checksum = checksumFor({ key, byteCount, sha256 });
      if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > 900) throw new Error('Invalid Project upload expiration');
      if (!Number.isSafeInteger(signedAt) || signedAt < 0 || !Number.isFinite(new Date(signedAt).getTime())) {
        throw new Error('Invalid Project upload signing time');
      }
      const headers = {
        'content-type': uploadType,
        'if-none-match': '*',
        'x-amz-checksum-sha256': checksum,
        'x-amz-tagging': pendingTag
      };
      const command = new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentLength: byteCount,
        ContentType: uploadType,
        ChecksumSHA256: checksum,
        IfNoneMatch: '*',
        Tagging: pendingTag
      });
      const url = await getSignedUrl(client, command, {
        expiresIn,
        signingDate: new Date(signedAt),
        signableHeaders: new Set(signedUploadHeaders),
        unhoistableHeaders: new Set(['x-amz-checksum-sha256', 'x-amz-tagging'])
      }).catch(() => { throw unavailable(); });
      // Fail closed if a signer change drops a constraint. The browser sets
      // content-length itself when it uploads the File as the HTTP body.
      const signed = new Set(new URL(url).searchParams.get('X-Amz-SignedHeaders')?.split(';'));
      if (!signedUploadHeaders.every(header => signed.has(header))) throw unavailable();
      return { method: 'PUT', url, headers };
    },
    async verify({ key, byteCount, sha256 }) {
      const checksum = checksumFor({ key, byteCount, sha256 });
      const result = await send(new HeadObjectCommand({ Bucket: bucket, Key: key, ChecksumMode: 'ENABLED' }), { missingIsNull: true });
      return result !== null && matchesRevision(result, byteCount, checksum);
    },
    async retain(key) {
      validateKey(key);
      await send(new PutObjectTaggingCommand({
        Bucket: bucket, Key: key, Tagging: { TagSet: [{ Key: 'zana-state', Value: 'published' }] }
      }));
    },
    async download({ key, byteCount, sha256 }) {
      const checksum = checksumFor({ key, byteCount, sha256 });
      const result = await send(new GetObjectCommand({ Bucket: bucket, Key: key, ChecksumMode: 'ENABLED' }));
      if (!result.Body || !matchesRevision(result, byteCount, checksum)) {
        result.Body?.destroy();
        throw unavailable();
      }
      return result.Body.transformToWebStream();
    },
    async remove(key) {
      validateKey(key);
      await send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    }
  };
}
