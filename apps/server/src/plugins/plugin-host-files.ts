import { constants as fsConstants, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { PluginSandboxHostFile } from '@zana-ai/zcc-domain';

/** Folder inside the server data directory that the desktop writes host files into. Nothing else lives here. */
export const PLUGIN_HOST_FILES_DIR = 'plugin-host-files';
const MAX_FILE_BYTES = 4096;

export type PluginHostFileValue = string | number | boolean;
export type PluginHostFileReader = (name: string) => Promise<Record<string, PluginHostFileValue> | null>;

/**
 * Host-side read of a file a bundled plugin declared in `zcc.sandbox.hostFiles`. The worker never opens the file, so
 * the sandbox needs no grant for the data directory.
 *
 * - The frozen entry list is bound when the worker starts; the caller supplies only a name, and the file name used is
 *   the declared one, never caller text.
 * - `null` means the file does not exist (the source is not running). A thrown error means the file exists but is not
 *   usable, so a caller can tell "disconnected" from "unavailable".
 * - Open with `O_NOFOLLOW | O_NONBLOCK`, then check the same descriptor (regular file, one link, owned by this user,
 *   at most 4 KB) and read from it, so a swap between check and read changes nothing.
 * - Only declared keys come back, and only strings, numbers and booleans.
 */
export function createPluginHostFileReader(dataDir: string, entries: readonly PluginSandboxHostFile[]): PluginHostFileReader {
  const frozen = new Map(entries.map((entry) => [entry.name, Object.freeze({ file: entry.file, keys: [...entry.keys] })]));
  // Resolved once it exists, then fixed. A missing folder is not cached: the desktop may create it after the server asks.
  let realDir: string | undefined;
  const resolveDir = (): string | null => {
    if (realDir) return realDir;
    try { realDir = realpathSync(join(dataDir, PLUGIN_HOST_FILES_DIR)); } catch (error) {
      // Only a missing folder means "not running"; EACCES, ENOTDIR and the rest mean the bridge is unusable.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error('Host file is unavailable');
    }
    return realDir;
  };
  return async (name) => {
    const entry = typeof name === 'string' ? frozen.get(name) : undefined;
    if (!entry) throw new Error('Host file is not declared by this plugin');
    const dir = resolveDir();
    if (!dir) return null;
    // `O_NOFOLLOW` is undefined on Windows, which has no sandbox backend; the ownership checks below still apply.
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
    let handle;
    try { handle = await open(join(dir, entry.file), flags); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error('Host file is unavailable');
    }
    try {
      const info = await handle.stat();
      const owner = typeof process.getuid === 'function' ? process.getuid() : undefined;
      if (!info.isFile() || info.nlink !== 1 || info.size > MAX_FILE_BYTES || (owner !== undefined && info.uid !== owner)) throw new Error('Host file is not usable');
      const { bytesRead, buffer } = await handle.read(Buffer.alloc(MAX_FILE_BYTES + 1), 0, MAX_FILE_BYTES + 1, 0);
      if (bytesRead > MAX_FILE_BYTES) throw new Error('Host file is too large');
      const parsed: unknown = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Host file is not an object');
      const out: Record<string, PluginHostFileValue> = {};
      for (const key of entry.keys) {
        const value = (parsed as Record<string, unknown>)[key];
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw new Error('Host file is missing a declared key');
        out[key] = value;
      }
      return out;
    } catch (error) {
      throw new Error(error instanceof Error && error.message.startsWith('Host file') ? error.message : 'Host file is unavailable');
    } finally {
      await handle.close().catch(() => {});
    }
  };
}

/** The worker's own data folder must be a direct child of the plugin storage root, so it can never be (or hold) the host-files folder. */
export function assertWorkerDirDisjoint(workerDir: string, dataDir: string): void {
  const hostDir = resolve(dataDir, PLUGIN_HOST_FILES_DIR);
  const worker = resolve(workerDir);
  const rel = (from: string, to: string) => relative(from, to);
  const inside = (outer: string, inner: string) => { const r = rel(outer, inner); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
  if (inside(worker, hostDir) || inside(hostDir, worker)) throw new Error('Plugin data folder overlaps the host files folder');
}
