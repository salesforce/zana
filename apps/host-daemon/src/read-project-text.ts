import { createHash } from 'node:crypto';
import { constants, promises as fs, type BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { homedir } from 'node:os';
import { posix } from 'node:path';
import {
  HostReadProjectTextCommandSchema,
  isProtectedHarnessRoot,
  HostReadProjectTextResultSchema,
  PROJECT_TEXT_MAX_BYTES,
  type HostReadProjectTextResult,
} from '@zana-ai/zcc-contracts/host-rpc';
import { HostCommandError } from './host-command-error.js';

// Darwin's <sys/fcntl.h> O_NOFOLLOW_ANY rejects links in *every* component.
// Node exposes only O_NOFOLLOW, which cannot be combined with this flag.
const DARWIN_NOFOLLOW_ANY = 0x20000000;
const refused = () => new HostCommandError('invalid_path', 'Project text is unavailable');
let active = 0;

function stable(expected: BigIntStats, actual: BigIntStats) {
  return (
    expected.dev === actual.dev &&
    expected.ino === actual.ino &&
    (expected.isDirectory()
      ? actual.isDirectory()
      : actual.isFile() &&
        actual.nlink === 1n &&
        expected.size === actual.size &&
        expected.mtimeNs === actual.mtimeNs &&
        expected.ctimeNs === actual.ctimeNs)
  );
}

/** The product server binds the root to the session's registered project owner.
 * Pin each directory on Linux, so a replaced parent can never redirect an open. */
export async function readProjectText(input: unknown): Promise<HostReadProjectTextResult> {
  if (active >= 8 || (process.platform !== 'darwin' && process.platform !== 'linux')) throw refused();
  active++;
  const handles: FileHandle[] = [];
  try {
    const { root, relPath, range } = HostReadProjectTextCommandSchema.parse(input);
    if (
      !posix.isAbsolute(root) ||
      root === '/' ||
      posix.resolve(root) !== root ||
      root === homedir() ||
      homedir().startsWith(root + '/') ||
      isProtectedHarnessRoot(root) ||
      /^\/(?:proc|sys|dev|etc|run)(?:\/|$)/.test(root)
    )
      throw refused();
    const path = root + '/' + relPath;
    const components = path.slice(1).split('/');
    if (components.length > 64 || (await fs.realpath(root)) !== root) throw refused();
    const deadline = Date.now() + 4000;
    const flags =
      constants.O_RDONLY |
      constants.O_NONBLOCK |
      (process.platform === 'darwin' ? DARWIN_NOFOLLOW_ANY : constants.O_NOFOLLOW);
    const chain: { path: string; stat: BigIntStats }[] = [];
    let prefix = '';
    for (const component of components) {
      if (Date.now() >= deadline) throw refused();
      prefix += '/' + component;
      const parent = handles.at(-1);
      const candidate =
        process.platform === 'linux' && parent ? `/proc/self/fd/${parent.fd}/${component}` : prefix;
      const final = prefix === path;
      const before = await fs.lstat(candidate, { bigint: true });
      if (
        final
          ? !before.isFile() ||
            before.nlink !== 1n ||
            before.size > BigInt(range ? 2097152 : PROJECT_TEXT_MAX_BYTES)
          : !before.isDirectory()
      )
        throw refused();
      const handle = await fs.open(candidate, flags | (final ? 0 : constants.O_DIRECTORY));
      handles.push(handle);
      if (!stable(before, await handle.stat({ bigint: true }))) throw refused();
      chain.push({ path: prefix, stat: before });
    }
    const file = handles.at(-1)!;
    const expected = chain.at(-1)!.stat;
    async function verify() {
      if (Date.now() >= deadline || !stable(expected, await file.stat({ bigint: true }))) throw refused();
      if (process.platform === 'linux' && (await fs.readlink('/proc/self/fd/' + file.fd)) !== path)
        throw refused();
      for (const entry of chain) {
        if (!stable(entry.stat, await fs.lstat(entry.path, { bigint: true }))) throw refused();
      }
    }
    await verify();
    const totalBytes = Number(expected.size);
    const revision = createHash('sha256')
      .update(
        [path, expected.dev, expected.ino, expected.size, expected.ctimeNs, expected.mtimeNs].join(':'),
      )
      .digest('hex');
    const offset = range?.offset ?? 0;
    if (offset > totalBytes || (range?.revision && range.revision !== revision)) throw refused();
    const limit = range?.maxBytes ?? PROJECT_TEXT_MAX_BYTES;
    // Validate the full bounded file on its first page. Later pages need only the requested range.
    const count = offset === 0 ? totalBytes : Math.min(limit, totalBytes - offset);
    const bytes = Buffer.alloc(count);
    let size = 0;
    while (size < count) {
      if (Date.now() >= deadline) throw refused();
      const { bytesRead } = await file.read(bytes, size, count - size, offset + size);
      if (!bytesRead) throw refused();
      size += bytesRead;
    }
    await verify();
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    if (!range) return HostReadProjectTextResultSchema.parse({ content: decoder.decode(bytes) });
    if (offset === 0 && /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(decoder.decode(bytes)))
      throw refused();
    const content = decoder.decode(bytes.subarray(0, limit), { stream: offset + limit < totalBytes });
    const returned = Buffer.byteLength(content);
    if (!returned && offset < totalBytes) throw refused();
    return HostReadProjectTextResultSchema.parse({
      content,
      range: {
        offset,
        bytes: returned,
        totalBytes,
        revision,
        nextOffset: offset + returned < totalBytes ? offset + returned : null,
        complete: offset === 0 && returned === totalBytes,
      },
    });
  } catch {
    throw refused();
  } finally {
    await Promise.allSettled(handles.map((handle) => handle.close()));
    active--;
  }
}
