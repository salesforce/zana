import { createHash } from 'node:crypto';
import { createReadStream, existsSync, linkSync, lstatSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { privatePath } from './private-path.js';
import { createSqliteDatabase } from '../../packages/db/src/sqlite.js';
import { atomicDurableWrite } from '../../apps/server/src/durable-store.js';

async function checksum(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function transfer(action: string, directory: string, archive: string, expected?: string) {
  const root = privatePath(directory, true);
  const backup = privatePath(archive, true);
  if (action !== 'export' && action !== 'restore') throw new Error('Choose export or restore');
  const exporting = action === 'export';
  const source = exporting ? join(root, 'worker.db') : join(backup, 'remote-v1.db');
  const destination = exporting ? join(backup, 'remote-v1.db') : join(root, 'worker.db');
  const info = lstatSync(source);
  if (!info.isFile() || info.uid !== process.getuid?.() || info.nlink !== 1 || (info.mode & 0o077)
    || existsSync(destination) || existsSync(destination + '-journal') || existsSync(destination + '-wal')) throw new Error('Unsafe transfer');
  if (!exporting && (!expected || await checksum(source) !== expected)) throw new Error('Digest mismatch');
  const db = createSqliteDatabase(source, { fileMustExist: true, timeout: 200, readonly: !exporting });
  const temp = destination + '.' + randomUUID();
  try {
    if (exporting) db.pragma('locking_mode = EXCLUSIVE');
    if (exporting) db.exec('BEGIN EXCLUSIVE; COMMIT;');
    if (db.pragma('quick_check', { simple: true }) !== 'ok' || db.prepare('SELECT frozen FROM control WHERE id=1').pluck().get() !== 1) throw new Error('Freeze and stop the source first');
    if (db.prepare(`SELECT 1 FROM runs WHERE json_extract(body,'$.phase') NOT IN ('failed','cancelled','succeeded','skipped')
      OR json_extract(body,'$.machine') IN ('ready','unknown') LIMIT 1`).get()) throw new Error('Drain active work first');
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_rooms'").get()
      && db.prepare("SELECT 1 FROM work_rooms WHERE json_extract(body,'$.queued') IS NOT NULL LIMIT 1").get()) throw new Error('Drain shared follow-ups first');
    atomicDurableWrite(temp, Buffer.alloc(0), { expectedHash: null });
    await db.backup(temp);
    const copy = createSqliteDatabase(temp, { fileMustExist: true });
    try {
      if (copy.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='devices'").get()) copy.exec('DELETE FROM devices');
    } finally { copy.close(); }
    const result = await checksum(temp);
    linkSync(temp, destination);
    return result;
  } finally {
    db.close();
    if (existsSync(temp)) unlinkSync(temp);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const [, , action, directory, archive, expected] = process.argv;
  console.log(await transfer(action, directory, archive, expected));
}
