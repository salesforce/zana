import { join } from 'node:path';
import { mkdir, opendir, realpath } from 'node:fs/promises';
import { openContainedFile } from '@zana-ai/zcc-path-confine';
import { getConversationThread } from '@zana-ai/zcc-db';
import type { ProductHttpContext } from '../../http/product-context.js';
import { ThreadCreateError } from '../../http/thread-create.js';
import { ProjectFsError } from '../../http/project-fs-via-host.js';
import { isSafeRelPath } from '../../http/library-via-host.js';
import { confinePathToRoot } from './thread-path-confine.js';
import { IMAGE_READ_MAX_BYTES, previewContentType } from './thread-host-file.js';

const STORAGE_WALK_CAP = 500;
const STORAGE_ENTRY_CAP = 4_000;
const STORAGE_FILE_BYTE_CAP = 2_000_000;
const THREAD_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

export function threadStorageRoot(dataDir: string, threadId: string): string {
  return join(dataDir, 'thread-storage', threadId);
}

function assertThreadId(threadId: string): void {
  if (!THREAD_ID_PATTERN.test(threadId) || threadId === '.' || threadId === '..') {
    throw new ThreadCreateError(400, 'invalid-thread-id', 'thread id is not valid');
  }
}

export async function listThreadStorageFiles(
  ctx: ProductHttpContext,
  threadId: string
): Promise<{ files: Array<{ path: string; name: string }>; truncated: boolean; storageRootPath: string }> {
  assertThreadId(threadId);
  const thread = getConversationThread(ctx.db, threadId);
  if (!thread) {
    throw new ThreadCreateError(404, 'unknown-thread', 'thread is not registered');
  }
  const base = threadStorageRoot(await realpath(ctx.dataDir), '');
  await mkdir(base, { recursive: true, mode: 0o700 });
  if (await realpath(base) !== base) throw new ProjectFsError(403, 'path-escape', 'invalid thread storage directory');
  const root = join(base, threadId);
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (await realpath(root) !== root) throw new ProjectFsError(403, 'path-escape', 'invalid thread storage directory');
  const files: Array<{ path: string; name: string }> = [];
  const truncated = await walkStorageFiles(root, files);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, truncated, storageRootPath: threadStorageRoot(ctx.dataDir, threadId) };
}

async function walkStorageFiles(
  root: string,
  files: Array<{ path: string; name: string }>
): Promise<boolean> {
  const dirs = [''];
  let visited = 0;
  while (dirs.length) {
    const prefix = dirs.pop()!;
    const dir = join(root, prefix);
    if (await realpath(dir).catch(() => null) !== dir) continue;
    const entries = await opendir(dir).catch(() => null);
    if (!entries) continue;
    for await (const entry of entries) {
      if (++visited > STORAGE_ENTRY_CAP) return true;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (!isSafeRelPath(rel)) continue;
      if (entry.isDirectory()) dirs.push(rel);
      if (entry.isFile()) {
        if (files.length === STORAGE_WALK_CAP) return true;
        files.push({ path: rel, name: entry.name });
      }
    }
  }
  return false;
}

export async function readThreadStorageFile(
  ctx: ProductHttpContext,
  threadId: string,
  candidate: string
): Promise<{ path: string; relPath: string; content: string; encoding: 'utf8' | 'base64'; contentType: string | null }> {
  assertThreadId(threadId);
  const thread = getConversationThread(ctx.db, threadId);
  if (!thread) {
    throw new ThreadCreateError(404, 'unknown-thread', 'thread is not registered');
  }
  const root = threadStorageRoot(ctx.dataDir, threadId);
  const relPath = confinePathToRoot(root, candidate);
  if (!relPath || !isSafeRelPath(relPath)) {
    throw new ProjectFsError(403, 'path-escape', 'path is not inside thread storage');
  }
  const expectedRoot = threadStorageRoot(await realpath(ctx.dataDir), threadId);
  const file = await openContainedFile(root, relPath, { expectedRoot });
  if (!file) throw new ProjectFsError(404, 'path_not_found', 'file not found');
  try {
    const contentType = previewContentType(relPath);
    const cap = contentType?.startsWith('image/') ? IMAGE_READ_MAX_BYTES : STORAGE_FILE_BYTE_CAP;
    if (file.size > cap) {
      throw new ProjectFsError(413, 'too_large', 'file exceeds the read cap');
    }
    const buffer = Buffer.alloc(file.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const encoding = contentType ? 'base64' : 'utf8';
    return {
      path: candidate,
      relPath,
      content: buffer.subarray(0, offset).toString(encoding),
      encoding,
      contentType
    };
  } catch (error) {
    if (error instanceof ProjectFsError) throw error;
    throw new ProjectFsError(404, 'path_not_found', 'file not found');
  } finally {
    await file.handle.close();
  }
}
