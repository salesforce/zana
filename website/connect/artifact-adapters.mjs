import { createArtifactSharing } from './artifact-sharing.mjs';

export async function configureArtifactSharing(db, env) {
  if (env.CONNECT_ARTIFACTS !== '1') return undefined;
  const bucket = env.ARTIFACT_S3_BUCKET;
  const region = env.ARTIFACT_S3_REGION;
  const endpoint = env.ARTIFACT_S3_ENDPOINT;
  const host = env.ARTIFACT_SMTP_HOST;
  const port = Number(env.ARTIFACT_SMTP_PORT || '587');
  const from = env.ARTIFACT_SMTP_FROM;
  const user = env.ARTIFACT_SMTP_USER;
  const pass = env.ARTIFACT_SMTP_PASSWORD;
  if (!bucket || !region || !host || !from || !user || !pass || !env.SESSION_SECRET
    || !Number.isInteger(port) || port < 1 || port > 65_535
    || (endpoint && new URL(endpoint).protocol !== 'https:')) throw new Error('Incomplete Connect Artifacts configuration');
  const [{ S3Client, PutObjectCommand, GetObjectCommand }, { default: nodemailer }] = await Promise.all([
    import('@aws-sdk/client-s3'), import('nodemailer')
  ]);
  const s3 = new S3Client({ region, endpoint, forcePathStyle: Boolean(endpoint), maxAttempts: 2 });
  const smtp = nodemailer.createTransport({ host, port, secure: port === 465, requireTLS: port !== 465,
    auth: { user, pass }, disableFileAccess: true, disableUrlAccess: true, maxRecipients: 1,
    connectionTimeout: 8_000, greetingTimeout: 8_000, socketTimeout: 12_000 });
  const objects = {
    async put(key, bytes) {
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: 'application/octet-stream' }), { abortSignal: AbortSignal.timeout(12_000) });
    },
    async get(key, expectedSize) {
      const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(12_000) });
      const chunks = [];
      let size = 0;
      if (!response.Body) throw new Error('Artifact snapshot is empty');
      try {
        if (response.ContentLength !== expectedSize) throw new Error('Artifact snapshot has an unexpected size');
        for await (const chunk of response.Body) {
          size += chunk.length;
          if (size > expectedSize) throw new Error('Artifact snapshot exceeds its recorded size');
          chunks.push(chunk);
        }
        return Buffer.concat(chunks, size);
      } finally { response.Body.destroy(); }
    }
  };
  const mail = { async sendCode(to, code) {
    await smtp.sendMail({ from, to, subject: 'Your Zana artifact code', text: `Enter ${code} to view the shared artifact. The code expires in 10 minutes.` });
  } };
  return createArtifactSharing({ db, objects, mail, secret: env.SESSION_SECRET });
}
