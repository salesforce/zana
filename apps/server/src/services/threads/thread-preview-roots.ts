import { join } from 'node:path';
import { projectAttachmentDir } from '../projects/attachments.js';

const UUID_FOLDER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** The folder that holds every thread's own storage folder and any shared folders. */
export function threadStorageParent(dataDir: string): string {
  return join(dataDir, 'thread-storage');
}

/**
 * Whether a top-level folder name under thread storage belongs to a thread.
 * The stricter of two tests wins: a UUID-shaped name is always a thread folder
 * (even for a deleted thread), and so is any name the thread registry knows.
 * Windows ignores trailing dots and spaces, so `<id>.` names the same folder.
 */
export function isThreadStorageFolderName(name: string, isRegisteredThread: (id: string) => boolean): boolean {
  const normalized = name.replace(/[. ]+$/u, '');
  if (!normalized || UUID_FOLDER.test(normalized)) return true;
  return isRegisteredThread(normalized) || isRegisteredThread(normalized.toLowerCase());
}

/** Server-owned preview roots; threadId must come from the registered thread row. */
export function threadLocalPreviewRoots(dataDir: string, projectId?: string | null, threadId?: string): string[] {
  return [
    ...(threadId ? [join(dataDir, 'thread-storage', threadId)] : []),
    ...(projectId ? [projectAttachmentDir(dataDir, projectId)] : []),
    join(dataDir, 'artifacts')
  ];
}
