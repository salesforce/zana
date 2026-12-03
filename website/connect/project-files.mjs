import { createHash, randomUUID } from 'node:crypto';
import { collaborationTransaction, requireProjectAccess } from './organizations.mjs';
import { authorizeAssetKey } from './project-agent-keys.mjs';
import { ConnectError } from './registry.mjs';

export const MAX_PROJECT_FILE_BYTES = 4 * 1024 * 1024;
const MAX_PROJECT_BYTES = 64 * 1024 * 1024;
const DIRECT_FILE_BYTES = 100 * 1024 * 1024;
const DIRECT_PROJECT_BYTES = 1024 * 1024 * 1024;
const PUT_TTL = 15 * 60_000;
const RESERVATION_TTL = 24 * 60 * 60_000;
const CLEANUP_GRACE = 60_000;
const MAX_PENDING_UPLOADS = 16;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FILES = 256;
const MAX_VERSIONS = 32;
const MAX_COMMENTS = 100;
const MAX_PROJECT_COMMENTS = 1_000;

const currentFiles = `FROM connect_project_files f JOIN connect_project_file_versions v
  ON v.file_id=f.id AND v.version=f.latest_version`;
const unknownFile = () => new ConnectError('file_unavailable', 404);
const versionConflict = () => new ConnectError('file_version_conflict', 409);

function projectPath(value) {
  if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 1024 ||
      /[\\:\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\p{Surrogate}]/u.test(value)) {
    throw new ConnectError('invalid_file_path');
  }
  const normalized = value.normalize('NFC');
  const parts = normalized.split('/');
  if (parts.length > 32 || parts.some(part => !part || part === '.' || part === '..' ||
      part.trim() !== part || Buffer.byteLength(part) > 255)) throw new ConnectError('invalid_file_path');
  return normalized;
}

function previewLink(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 2048 || !URL.canParse(value)) throw new ConnectError('invalid_preview_url');
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new ConnectError('invalid_preview_url');
  return url.href;
}

function snapshotBytes(content) {
  if (typeof content !== 'string') throw new ConnectError('invalid_file_content');
  if (content.length > 4 * Math.ceil(MAX_PROJECT_FILE_BYTES / 3)) throw new ConnectError('file_too_large', 413);
  const bytes = Buffer.from(content, 'base64');
  if (bytes.length > MAX_PROJECT_FILE_BYTES) throw new ConnectError('file_too_large', 413);
  if (bytes.toString('base64') !== content) throw new ConnectError('invalid_file_content');
  return bytes;
}

function versionNumber(value, minimum) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new ConnectError('invalid_file_version');
  return value;
}

function summary(row) {
  return { id: row.id, path: row.path, version: row.latest_version, byteCount: row.byte_count, updatedAt: Number(row.created_at) };
}

async function locate(query, projectId, fileId, version) {
  const [file] = await query('SELECT id,path,latest_version FROM connect_project_files WHERE project_id=$1 AND id=$2', [projectId, fileId]);
  if (!file) throw unknownFile();
  const selected = version === undefined ? file.latest_version : versionNumber(version, 1);
  if (selected > file.latest_version) throw unknownFile();
  return { file, selected };
}

function revisionInput(input) {
  return {
    path: projectPath(input.path),
    expected: versionNumber(input.expectedVersion, 0),
    fileId: input.fileId ?? null,
    previewUrl: previewLink(input.previewUrl)
  };
}

async function currentFile(query, projectId, path) {
  const [file] = await query(`SELECT f.*,v.author_id,v.sha256,v.preview_url,v.byte_count,v.created_at
    ${currentFiles} WHERE f.project_id=$1 AND f.path=$2`, [projectId, path]);
  return file;
}

async function checkDestination(query, projectId, { path, fileId, expected }, current) {
  if ((current?.latest_version ?? 0) !== expected || (expected > 0 && fileId !== current.id)) throw versionConflict();
  if (expected >= MAX_VERSIONS) throw new ConnectError('file_version_limit', 409);
  if (current) return;
  const paths = await query('SELECT path FROM connect_project_files WHERE project_id=$1 LIMIT $2', [projectId, MAX_FILES]);
  if (paths.length >= MAX_FILES) throw new ConnectError('project_file_limit', 409);
  if (paths.some(item => path.startsWith(item.path + '/') || item.path.startsWith(path + '/'))) {
    throw new ConnectError('file_folder_conflict', 409);
  }
}

async function storeRevision(query, projectId, user, info, current, bytes, updatedAt) {
  const id = current?.id ?? randomUUID();
  const version = info.expected + 1;
  if (current) await query('UPDATE connect_project_files SET latest_version=$1 WHERE id=$2', [version, id]);
  else await query('INSERT INTO connect_project_files(id,project_id,path,latest_version) VALUES($1,$2,$3,$4)', [id, projectId, info.path, version]);
  await query(`INSERT INTO connect_project_file_versions(file_id,version,author_id,created_at,byte_count,sha256,preview_url,content)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [id, version, user, updatedAt, info.byteCount, info.sha256, info.previewUrl, bytes]);
  return { id, path: info.path, version, byteCount: info.byteCount, updatedAt };
}

const storageUnavailable = () => new ConnectError('file_storage_unavailable', 503);
const unknownUpload = () => new ConnectError('upload_unavailable', 404);
const uploadKey = row => `project-files/${row.project_id}/${row.id}`;
const objectDescriptor = row => ({ key: uploadKey(row), byteCount: Number(row.byte_count), sha256: row.sha256 });

async function ownedUpload(query, projectId, user, id) {
  if (typeof id !== 'string' || !uuid.test(id)) throw unknownUpload();
  const [row] = await query('SELECT * FROM connect_project_file_uploads WHERE id=$1 AND project_id=$2 AND author_id=$3', [id, projectId, user]);
  if (!row) throw unknownUpload();
  return row;
}

async function publishedUpload(query, row) {
  if (row.committed_version === null) return null;
  if (!row.committed_file_id) throw unknownFile();
  const [meta] = await query('SELECT created_at FROM connect_project_file_versions WHERE file_id=$1 AND version=$2',
    [row.committed_file_id, row.committed_version]);
  if (!meta) throw unknownFile();
  return { id: row.committed_file_id, path: row.path, version: row.committed_version, byteCount: Number(row.byte_count), updatedAt: Number(meta.created_at) };
}

function assertPending(row, now) {
  if (row.cancelled || Number(row.expires_at) <= now) throw new ConnectError('upload_expired', 410);
}

/** Each operation checks project membership under the same transaction lock used for revocation. */
export function createProjectFiles({ db, storage, maxFileBytes = DIRECT_FILE_BYTES, maxProjectBytes = DIRECT_PROJECT_BYTES, now = Date.now }) {
  const fileCap = storage ? maxFileBytes : MAX_PROJECT_FILE_BYTES;
  const projectCap = storage ? maxProjectBytes : MAX_PROJECT_BYTES;
  if (!Number.isSafeInteger(fileCap) || fileCap < 1 || fileCap > 2147483647 ||
      !Number.isSafeInteger(projectCap) || projectCap < fileCap) throw new Error('Invalid Project file storage limits');
  const authorize = (actor, projectId, permission, operation) => collaborationTransaction(db, async query => {
    if (typeof actor === 'string') {
      await requireProjectAccess(query, actor, projectId, permission);
      return operation(query, actor);
    }
    const { authorId } = await authorizeAssetKey(query, actor.keyHash, projectId, permission, now());
    return operation(query, authorId);
  });

  async function checkQuota(query, projectId, byteCount, excluding = '', newReservation = false) {
    const [usage] = await query(`SELECT SUM(v.byte_count) AS used FROM connect_project_file_versions v
      JOIN connect_project_files f ON f.id=v.file_id WHERE f.project_id=$1`, [projectId]);
    // Cancelled reservations stay charged until the signed PUT expires. Charge
    // detached committed objects until deletion succeeds, too: repeated publish
    // and remove operations must not accumulate unbounded retained objects.
    const [pending] = await query(`SELECT COUNT(*) AS count,
      COUNT(CASE WHEN committed_version IS NULL AND expires_at>$2 THEN 1 END) AS active,
      SUM(CASE WHEN committed_version IS NOT NULL OR expires_at>$2 THEN byte_count ELSE 0 END) AS used
      FROM connect_project_file_uploads WHERE project_id=$1 AND committed_file_id IS NULL AND id<>$3`,
      [projectId, now(), excluding]);
    if (newReservation && (Number(pending.active) >= MAX_PENDING_UPLOADS || Number(pending.count) >= MAX_FILES)) {
      throw new ConnectError('upload_limit', 429);
    }
    if (Number(usage.used) + Number(pending.used) + byteCount > projectCap) throw new ConnectError('project_storage_limit', 409);
  }

  return {
    list(user, projectId, directory = '') {
      return authorize(user, projectId, 'read', async query => {
        const path = directory === '' ? '' : projectPath(directory);
        const prefix = path ? path + '/' : '';
        const rows = await query(`SELECT f.*,v.byte_count,v.created_at ${currentFiles} WHERE f.project_id=$1 ORDER BY f.path LIMIT $2`, [projectId, MAX_FILES]);
        const folders = new Set();
        const files = [];
        for (const row of rows) {
          if (!row.path.startsWith(prefix)) continue;
          const relative = row.path.slice(prefix.length);
          const slash = relative.indexOf('/');
          if (slash >= 0) folders.add(relative.slice(0, slash));
          else files.push(summary(row));
        }
        if (path && !folders.size && !files.length) throw new ConnectError('folder_unavailable', 404);
        return { directory: path, folders: Array.from(folders, name => ({ name, path: prefix + name })), files };
      });
    },

    limits() {
      return { inlineBytes: Math.min(MAX_PROJECT_FILE_BYTES, fileCap), maxFileBytes: fileCap, maxProjectBytes: projectCap, directUpload: Boolean(storage) };
    },

    publish(actor, projectId, input) {
      return authorize(actor, projectId, 'write', async (query, user) => {
        const info = revisionInput(input);
        const bytes = snapshotBytes(input.contentBase64);
        if (bytes.length > fileCap) throw new ConnectError('file_too_large', 413);
        info.byteCount = bytes.length;
        info.sha256 = createHash('sha256').update(bytes).digest('hex');
        const current = await currentFile(query, projectId, info.path);
        if (info.expected > 0 && (!current || info.fileId !== current.id)) throw versionConflict();
        if (current && current.latest_version === info.expected + 1 && current.author_id === user &&
            current.sha256 === info.sha256 && current.preview_url === info.previewUrl) return summary(current);
        await checkDestination(query, projectId, info, current);
        await checkQuota(query, projectId, info.byteCount);
        return storeRevision(query, projectId, user, info, current, bytes, now());
      });
    },

    async beginUpload(actor, projectId, input) {
      const reserved = await authorize(actor, projectId, 'write', async (query, user) => {
        if (!storage) throw storageUnavailable();
        const info = revisionInput(input);
        if (typeof input.requestId !== 'string' || !uuid.test(input.requestId) ||
            (info.fileId !== null && (typeof info.fileId !== 'string' || !uuid.test(info.fileId))) ||
            !Number.isSafeInteger(input.byteCount) || input.byteCount < 1 ||
            typeof input.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(input.sha256)) throw new ConnectError('invalid_upload');
        if (input.byteCount > fileCap) throw new ConnectError('file_too_large', 413);
        const [existing] = await query('SELECT * FROM connect_project_file_uploads WHERE project_id=$1 AND author_id=$2 AND request_id=$3',
          [projectId, user, input.requestId]);
        if (existing) {
          if (existing.path !== info.path || existing.expected_file_id !== info.fileId || existing.expected_version !== info.expected ||
              existing.preview_url !== info.previewUrl || Number(existing.byte_count) !== input.byteCount || existing.sha256 !== input.sha256) {
            throw new ConnectError('upload_request_conflict', 409);
          }
          const published = await publishedUpload(query, existing);
          if (published) return { uploadId: existing.id, published };
          assertPending(existing, now());
          return existing;
        }
        await checkDestination(query, projectId, info, await currentFile(query, projectId, info.path));
        await checkQuota(query, projectId, input.byteCount, '', true);
        const id = randomUUID();
        const expires = now() + RESERVATION_TTL;
        const [row] = await query(`INSERT INTO connect_project_file_uploads
          (id,project_id,author_id,request_id,path,expected_file_id,expected_version,byte_count,sha256,preview_url,expires_at,cleanup_after)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
          [id, projectId, user, input.requestId, info.path, info.fileId, info.expected, input.byteCount, input.sha256, info.previewUrl, expires, expires + CLEANUP_GRACE]);
        return row;
      });
      if (reserved.published) return reserved;
      const finalizeBy = Number(reserved.expires_at);
      // SigV4 dates have whole-second precision. Pin the signing instant even
      // if the credential provider needs time to resolve before signing.
      const signedAt = Math.floor(now() / 1000) * 1000;
      const expiresIn = Math.floor(Math.min(PUT_TTL, finalizeBy - signedAt) / 1000);
      if (expiresIn < 1) throw new ConnectError('upload_expired', 410);
      const expiresAt = signedAt + expiresIn * 1000;
      const upload = await storage.prepareUpload({ ...objectDescriptor(reserved), expiresIn, signedAt });
      return authorize(actor, projectId, 'write', async (query, user) => {
        const row = await ownedUpload(query, projectId, user, reserved.id);
        const published = await publishedUpload(query, row);
        if (published) return { uploadId: row.id, published };
        const checkedAt = now();
        assertPending(row, checkedAt);
        if (expiresAt <= checkedAt) throw new ConnectError('upload_expired', 410);
        return { uploadId: row.id, expiresAt, finalizeBy, upload };
      });
    },

    async completeUpload(actor, projectId, { uploadId }) {
      const status = () => authorize(actor, projectId, 'write', async (query, user) => {
        const row = await ownedUpload(query, projectId, user, uploadId);
        const published = await publishedUpload(query, row);
        if (published) return { published };
        if (!storage) throw storageUnavailable();
        assertPending(row, now());
        return row;
      });
      const reserved = await status();
      if (reserved.published) return reserved.published;
      if (!await storage.verify(objectDescriptor(reserved))) throw new ConnectError('upload_not_ready', 409);
      // Verification can overlap cancellation, expiry or another completion.
      // Keep the pending lifecycle tag until the still-authorized retain starts.
      const verified = await status();
      if (verified.published) return verified.published;
      await storage.retain(uploadKey(reserved));
      return authorize(actor, projectId, 'write', async (query, user) => {
        const row = await ownedUpload(query, projectId, user, uploadId);
        const published = await publishedUpload(query, row);
        if (published) return published;
        assertPending(row, now());
        const info = { path: row.path, expected: row.expected_version, fileId: row.expected_file_id,
          byteCount: Number(row.byte_count), sha256: row.sha256, previewUrl: row.preview_url };
        const current = await currentFile(query, projectId, info.path);
        await checkDestination(query, projectId, info, current);
        if (info.byteCount > fileCap) throw new ConnectError('file_too_large', 413);
        await checkQuota(query, projectId, info.byteCount, row.id);
        // Keep the original non-null BYTEA column for previous inline revisions.
        // The accompanying object row identifies a remote revision, including on read.
        const result = await storeRevision(query, projectId, user, info, current, Buffer.alloc(0), now());
        // If the file is deleted, preserve the locator past every issued PUT.
        const cleanupAfter = Math.min(Number(row.expires_at), now() + PUT_TTL) + CLEANUP_GRACE;
        await query('UPDATE connect_project_file_uploads SET committed_file_id=$1,committed_version=$2,cleanup_after=$3 WHERE id=$4',
          [result.id, result.version, cleanupAfter, row.id]);
        return result;
      });
    },

    cancelUpload(actor, projectId, { uploadId }) {
      return authorize(actor, projectId, 'write', async (query, user) => {
        const row = await ownedUpload(query, projectId, user, uploadId);
        if (row.committed_version !== null) throw versionConflict();
        const time = now();
        if (!row.cancelled && Number(row.expires_at) > time) {
          // No further PUT can be issued. Hold quota through the latest possible
          // signature expiry, then allow another minute before deletion.
          const holdUntil = Math.min(Number(row.expires_at), time + PUT_TTL);
          await query('UPDATE connect_project_file_uploads SET cancelled=1,expires_at=$1,cleanup_after=$2 WHERE id=$3',
            [holdUntil, holdUntil + CLEANUP_GRACE, row.id]);
        }
        return { removed: true };
      });
    },

    async cleanupUploads() {
      if (!storage) return { removed: 0, failed: 0 };
      const rows = await collaborationTransaction(db, async query => {
        const time = now();
        const batch = await query(`SELECT id,project_id FROM connect_project_file_uploads WHERE committed_file_id IS NULL
          AND cleanup_after<=$1 ORDER BY cleanup_after,id LIMIT 16`, [time]);
        for (const row of batch) {
          await query('UPDATE connect_project_file_uploads SET cleanup_after=$1 WHERE id=$2', [time + 60_000, row.id]);
        }
        return batch;
      });
      let removed = 0;
      for (const row of rows) {
        try {
          await storage.remove(uploadKey(row));
          await collaborationTransaction(db, query => query('DELETE FROM connect_project_file_uploads WHERE id=$1 AND committed_file_id IS NULL', [row.id]));
          removed++;
        } catch {
          // Keep the locator for the next sweep, including after a restart.
        }
      }
      return { removed, failed: rows.length - removed };
    },

    history(user, projectId, fileId) {
      return authorize(user, projectId, 'read', async query => {
        const { file } = await locate(query, projectId, fileId);
        const rows = await query(`SELECT version,author_id,created_at,byte_count,sha256 FROM connect_project_file_versions
          WHERE file_id=$1 ORDER BY version DESC LIMIT $2`, [fileId, MAX_VERSIONS]);
        return { id: file.id, path: file.path, versions: rows.map(row => ({
          version: row.version, authorId: row.author_id, updatedAt: Number(row.created_at),
          byteCount: row.byte_count, sha256: row.sha256
        })) };
      });
    },

    details(user, projectId, fileId, version) {
      return authorize(user, projectId, 'read', async query => {
        const { file, selected } = await locate(query, projectId, fileId, version);
        const [row] = await query(`SELECT author_id,created_at,byte_count,sha256,preview_url FROM connect_project_file_versions
          WHERE file_id=$1 AND version=$2`, [fileId, selected]);
        const versions = await query('SELECT version FROM connect_project_file_versions WHERE file_id=$1 ORDER BY version DESC LIMIT $2', [fileId, MAX_VERSIONS]);
        const comments = await query(`SELECT id,author_id,body,created_at FROM connect_project_file_comments
          WHERE file_id=$1 AND version=$2 ORDER BY created_at,id LIMIT $3`, [fileId, selected, MAX_COMMENTS]);
        return {
          id: file.id, path: file.path, version: selected, latestVersion: file.latest_version, byteCount: row.byte_count,
          sha256: row.sha256, authorId: row.author_id, updatedAt: Number(row.created_at), previewUrl: row.preview_url,
          versions: versions.map(item => item.version),
          comments: comments.map(item => ({ id: item.id, authorId: item.author_id, body: item.body, createdAt: Number(item.created_at) }))
        };
      });
    },

    async download(user, projectId, fileId, version) {
      const resolved = await authorize(user, projectId, 'read', async query => {
        const { file, selected } = await locate(query, projectId, fileId, version);
        const fileName = file.path.split('/').at(-1);
        const [stored] = await query(`SELECT id,project_id,byte_count,sha256 FROM connect_project_file_uploads
          WHERE committed_file_id=$1 AND committed_version=$2`, [file.id, selected]);
        if (stored) return { fileName, selected, stored };
        const [row] = await query('SELECT content FROM connect_project_file_versions WHERE file_id=$1 AND version=$2', [fileId, selected]);
        return { fileName, bytes: Buffer.from(row.content) };
      });
      if (!resolved.stored) return resolved;
      if (!storage) throw storageUnavailable();
      const stream = await storage.download(objectDescriptor(resolved.stored));
      try {
        await authorize(user, projectId, 'read', query => locate(query, projectId, fileId, resolved.selected));
        return { fileName: resolved.fileName, byteCount: Number(resolved.stored.byte_count), stream };
      } catch (error) {
        await stream.cancel().catch(() => {});
        throw error;
      }
    },

    comment(actor, projectId, fileId, input) {
      return authorize(actor, projectId, 'write', async (query, user) => {
        const version = versionNumber(input.version, 1);
        await locate(query, projectId, fileId, version);
        if (typeof input.body !== 'string' || !input.body.trim() || input.body.length > 2_000 || input.body.includes('\0')) {
          throw new ConnectError('invalid_file_comment');
        }
        const [count] = await query(`SELECT COUNT(*) AS total,
          COUNT(CASE WHEN c.file_id=$1 AND c.version=$2 THEN 1 END) AS revision
          FROM connect_project_file_comments c JOIN connect_project_files f ON f.id=c.file_id WHERE f.project_id=$3`,
          [fileId, version, projectId]);
        if (Number(count.revision) >= MAX_COMMENTS || Number(count.total) >= MAX_PROJECT_COMMENTS) throw new ConnectError('file_comment_limit', 409);
        const comment = { id: randomUUID(), authorId: user, body: input.body.trim(), createdAt: now() };
        await query('INSERT INTO connect_project_file_comments(id,file_id,version,author_id,body,created_at) VALUES($1,$2,$3,$4,$5,$6)',
          [comment.id, fileId, version, user, comment.body, comment.createdAt]);
        return comment;
      });
    },

    remove(user, projectId, fileId, input) {
      return authorize(user, projectId, 'manage', async query => {
        const { file } = await locate(query, projectId, fileId);
        if (versionNumber(input.expectedVersion, 1) !== file.latest_version) throw versionConflict();
        await query('DELETE FROM connect_project_files WHERE id=$1', [fileId]);
        return { removed: true };
      });
    }
  };
}
