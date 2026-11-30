import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { dirname } from 'node:path';
import { fsyncDirectory } from '../../fsync-directory.js';
import { renameWithRetry } from '../../rename-retry.js';

export interface DurableWriteFileSystem {
  readFile(path: string): Buffer;
  open(path: string, flags: string, mode?: number): number;
  writeFile(fd: number, bytes: Buffer): void;
  fsync(fd: number): void;
  close(fd: number): void;
  rename(from: string, to: string): void;
  unlink(path: string): void;
}

const nodeFileSystem: DurableWriteFileSystem = {
  readFile: (path) => readFileSync(path),
  open: (path, flags, mode) => openSync(path, flags, mode),
  writeFile: (fd, bytes) => writeFileSync(fd, bytes),
  fsync: (fd) => fsyncSync(fd),
  close: (fd) => closeSync(fd),
  rename: (from, to) => renameSync(from, to),
  unlink: (path) => unlinkSync(path)
};

export class MigrationCasError extends Error {
  constructor() {
    super('Migration write rejected: file changed outside serialized transaction');
    this.name = 'MigrationCasError';
  }
}

export function hashBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function currentHash(fs: DurableWriteFileSystem, target: string): string | null {
  try {
    return hashBytes(fs.readFile(target));
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

export function atomicDurableWrite(
  target: string,
  bytes: Buffer,
  options: {
    expectedHash?: string | null;
    fs?: DurableWriteFileSystem;
    uuid?: () => string;
    beforeRename?: () => void;
    /** Test seam for the rename retry wait. */
    sleep?: (ms: number) => void;
  } = {}
): void {
  const fs = options.fs ?? nodeFileSystem;
  const expectedHash = options.expectedHash;
  if (expectedHash !== undefined && currentHash(fs, target) !== expectedHash) {
    throw new MigrationCasError();
  }

  const temp = `${target}.tmp-${(options.uuid ?? randomUUID)()}`;
  let fd: number | undefined;
  try {
    fd = fs.open(temp, 'wx', 0o600);
    fs.writeFile(fd, bytes);
    fs.fsync(fd);
    fs.close(fd);
    fd = undefined;
    options.beforeRename?.();
    // Windows: a brief lock on the target (antivirus, indexer, another
    // process) fails the rename with EPERM/EBUSY/EACCES; retry, bounded.
    // The compare-and-swap check runs inside the retried step: another process
    // may change the target while bytes were being written or while we back
    // off, and a retry must never replace that external edit.
    renameWithRetry(() => {
      if (expectedHash !== undefined && currentHash(fs, target) !== expectedHash) {
        throw new MigrationCasError();
      }
      fs.rename(temp, target);
    }, { sleep: options.sleep });
    fsyncDirectory(fs, dirname(target));
  } catch (error) {
    if (fd !== undefined) {
      try { fs.close(fd); } catch { /* preserve original failure */ }
    }
    try { fs.unlink(temp); } catch { /* rename or absent temp */ }
    throw error;
  }
}

export function durableRemove(
  target: string,
  options: { expectedHash: string; fs?: DurableWriteFileSystem }
): void {
  const fs = options.fs ?? nodeFileSystem;
  if (currentHash(fs, target) !== options.expectedHash) throw new MigrationCasError();
  fs.unlink(target);
  fsyncDirectory(fs, dirname(target));
}

export function readRawFile(
  target: string,
  fs: DurableWriteFileSystem = nodeFileSystem
): Buffer | null {
  try {
    return fs.readFile(target);
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

export function createSerializedTransactionQueue(): {
  run<T>(task: () => Promise<T>): Promise<T>;
} {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      const result = tail.then(task, task);
      tail = result.then(() => undefined, () => undefined);
      return result;
    }
  };
}

const processTransactionQueue = createSerializedTransactionQueue();

export function runSerializedMigrationTransaction<T>(task: () => Promise<T>): Promise<T> {
  return processTransactionQueue.run(task);
}
