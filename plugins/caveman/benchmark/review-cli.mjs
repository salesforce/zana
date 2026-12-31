// Local operator utility, never loaded by the plugin. No provider requests.
import {
  constants,
  openSync,
  closeSync,
  readFileSync,
  fstatSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { prepareReview, finishReview } from './review.mjs';

function read(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > 64 * 1024 * 1024)
      throw Error('Expected a regular JSON file up to 64 MiB');
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}

function write(dir, name, value) {
  const tmp = join(dir, '.' + randomUUID());
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(tmp, join(dir, name));
  } finally {
    rmSync(tmp, { force: true });
  }
}

export async function runReview(args) {
  const [command, src, dest, deno, scope] = args;
  if (command === 'prepare' && args.length === 5 && ['smoke', 'full'].includes(scope)) {
    const packet = await prepareReview(read(src), { smoke: scope === 'smoke', deno });
    mkdirSync(dest, { mode: 0o700 });
    write(dest, 'private-key.json', packet.privateKey);
    write(dest, 'review.json', packet.sheets);
    return { status: 'awaiting review', cases: packet.sheets.length };
  }
  if (command === 'score' && args.length === 3) {
    return finishReview(read(src), read(dest));
  }
  throw Error('Use prepare CAPTURES NEW_DIRECTORY ABSOLUTE_DENO_PATH smoke|full or score PRIVATE_KEY REVIEW');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    console.log(JSON.stringify(await runReview(process.argv.slice(2)), null, 2));
  } catch (error) {
    // Syntax errors can include raw source fragments. Keep private files out of diagnostics.
    console.error(error instanceof SyntaxError ? 'Invalid JSON input' : error.message);
    process.exitCode = 1;
  }
}
