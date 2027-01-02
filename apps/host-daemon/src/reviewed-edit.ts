import { randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { HostHarnessEditCommandSchema, isProtectedHarnessRoot } from '@zana-ai/zcc-contracts/host-rpc';
import { readProjectText } from './read-project-text.js';
import { HostCommandError } from './host-command-error.js';
const lanes = new Map<string, Promise<void>>();
const conflict = () =>
  new HostCommandError(
    'invalid_path',
    'File unavailable or changed. Read it again before requesting a new edit.',
  );
export function serializeDestination<T>(path: string, action: () => Promise<T>) {
  if (lanes.size >= 64) throw conflict();
  const work = (lanes.get(path) ?? Promise.resolve()).then(action);
  const pending = work.then(
    () => {},
    () => {},
  );
  lanes.set(path, pending);
  return work.finally(() => {
    if (lanes.get(path) === pending) lanes.delete(path);
  });
}

export async function publishFile(
  root: string,
  relPath: string,
  bytes: Buffer,
  replace?: () => Promise<void>,
) {
  if (
    !['darwin', 'linux'].includes(process.platform) ||
    root === '/' ||
    root !== resolve(root) ||
    root === homedir() ||
    homedir().startsWith(root + '/') ||
    isProtectedHarnessRoot(root) ||
    /^\/(proc|sys|dev|run|etc)(\/|$)/.test(root)
  )
    throw conflict();
  const path = join(root, relPath),
    dir = dirname(path);
  if (!path.startsWith(root + '/') || (await fs.realpath(dir)) !== dir) throw conflict();
  const parent = await fs.open(dir, constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY);
  try {
    const pinned = await parent.stat();
    const folder = process.platform === 'linux' ? '/proc/self/fd/' + parent.fd : dir;
    const target = join(folder, basename(path));
    const verify = async () => {
      const current = await fs.lstat(dir);
      if (
        !current.isDirectory() ||
        current.dev !== pinned.dev ||
        current.ino !== pinned.ino ||
        (await fs.realpath(dir)) !== dir
      )
        throw conflict();
    };
    await verify();
    const temp = join(folder, '.zana-' + randomUUID() + '.tmp');
    const file = await fs.open(temp, 'wx', 0o600);
    try {
      await file.writeFile(bytes);
      await file.sync();
      const identity = await file.stat();
      if (replace) {
        const stat = await fs.lstat(target);
        if (!stat.isFile() || stat.nlink !== 1) throw conflict();
        await file.chmod(stat.mode & 0o777);
        await replace();
      }
      await verify();
      const check = await fs.lstat(temp);
      if (check.ino !== identity.ino || check.dev !== identity.dev || check.nlink !== 1) throw conflict();
      if (replace) await fs.rename(temp, target);
      else await fs.link(temp, target);
    } finally {
      await file.close();
      await verify();
      await fs.unlink(temp).catch(() => {});
    }
  } finally {
    await parent.close();
  }
}

export async function applyReviewedEdit(input: unknown) {
  const {
    root,
    request: { path, change },
  } = HostHarnessEditCommandSchema.parse(input);
  return serializeDestination(join(root, path), async () => {
    const read = () =>
      readProjectText({ type: 'host.read_project_text', root, relPath: path, range: { offset: 0 } });
    const before = change.operation === 'create' ? undefined : await read();
    if (
      change.operation !== 'create' &&
      (!before?.range?.complete || before.range.revision !== change.revision)
    )
      throw conflict();
    let text: string;
    if (change.operation === 'edit') {
      const content = before!.content;
      const pos = content.indexOf(change.before);
      if (pos < 0 || content.lastIndexOf(change.before) !== pos) throw conflict();
      text = content.slice(0, pos) + change.after + content.slice(pos + change.before.length);
    } else text = change.content;
    if (Buffer.byteLength(text) > 32768) throw conflict();
    await publishFile(
      root,
      path,
      Buffer.from(text),
      before
        ? async () => {
            if ((await read()).range?.revision !== before.range?.revision) throw conflict();
          }
        : undefined,
    );
    const next = await read();
    if (!next.range?.complete || next.content !== text) throw conflict();
    return { revision: next.range.revision, bytes: next.range.bytes };
  });
}
