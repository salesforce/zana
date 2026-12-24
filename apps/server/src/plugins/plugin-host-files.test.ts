import { chmodSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertWorkerDirDisjoint, createPluginHostFileReader, PLUGIN_HOST_FILES_DIR } from './plugin-host-files.js';

const entries = [{ name: 'bridge', file: 'bridge.json', keys: ['port', 'token'] }];
let dataDir: string;
let dir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'host-files-'));
  dir = join(dataDir, PLUGIN_HOST_FILES_DIR);
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

describe('createPluginHostFileReader', () => {
  it('rejects, not null, when the folder cannot be resolved for a reason other than missing', async () => {
    const blocker = join(dataDir, 'blocker');
    writeFileSync(blocker, 'x');
    await expect(createPluginHostFileReader(blocker, entries)('bridge')).rejects.toThrow('Host file is unavailable');
  });

  it('returns only the declared keys', async () => {
    mkdirSync(dir);
    writeFileSync(join(dir, 'bridge.json'), JSON.stringify({ port: 4000, token: 'abc', extra: 'secret' }));
    await expect(createPluginHostFileReader(dataDir, entries)('bridge')).resolves.toEqual({ port: 4000, token: 'abc' });
  });

  it('resolves null when the folder or file is missing', async () => {
    const read = createPluginHostFileReader(dataDir, entries);
    await expect(read('bridge')).resolves.toBeNull();
    mkdirSync(dir);
    await expect(read('bridge')).resolves.toBeNull();
    writeFileSync(join(dir, 'bridge.json'), JSON.stringify({ port: 1, token: 't' }));
    await expect(read('bridge')).resolves.toEqual({ port: 1, token: 't' });
  });

  it('rejects an undeclared name, including path-like and non-string names', async () => {
    mkdirSync(dir);
    const read = createPluginHostFileReader(dataDir, entries);
    await expect(read('auth')).rejects.toThrow('not declared');
    await expect(read('../auth')).rejects.toThrow('not declared');
    await expect(read({} as unknown as string)).rejects.toThrow('not declared');
  });

  it('rejects bad content: not JSON, not an object, missing key, non-primitive key, oversize', async () => {
    mkdirSync(dir);
    const read = createPluginHostFileReader(dataDir, entries);
    const file = join(dir, 'bridge.json');
    for (const body of ['nope', '[1]', 'null', JSON.stringify({ port: 1 }), JSON.stringify({ port: 1, token: { a: 1 } }), JSON.stringify({ port: 1, token: 'x'.repeat(5000) })]) {
      writeFileSync(file, body);
      await expect(read('bridge')).rejects.toThrow();
    }
  });

  it('rejects a symlink, a hard link and a directory', async () => {
    mkdirSync(dir);
    const target = join(dataDir, 'auth.json');
    writeFileSync(target, JSON.stringify({ port: 1, token: 'stolen' }));
    const file = join(dir, 'bridge.json');
    symlinkSync(target, file);
    const read = createPluginHostFileReader(dataDir, entries);
    await expect(read('bridge')).rejects.toThrow('unavailable');
    rmSync(file);
    linkSync(target, file);
    await expect(read('bridge')).rejects.toThrow('not usable');
    rmSync(file);
    mkdirSync(file);
    await expect(read('bridge')).rejects.toThrow();
  });

  it('rejects an unreadable file', async () => {
    mkdirSync(dir);
    const file = join(dir, 'bridge.json');
    writeFileSync(file, '{}');
    chmodSync(file, 0);
    if (process.getuid?.() === 0) return;
    await expect(createPluginHostFileReader(dataDir, entries)('bridge')).rejects.toThrow('unavailable');
  });

  it('uses the frozen file name even when the entry list is mutated afterwards', async () => {
    mkdirSync(dir);
    writeFileSync(join(dir, 'bridge.json'), JSON.stringify({ port: 1, token: 't' }));
    const list = [{ name: 'bridge', file: 'bridge.json', keys: ['port', 'token'] }];
    const read = createPluginHostFileReader(dataDir, list);
    list[0]!.file = '../auth.json';
    await expect(read('bridge')).resolves.toEqual({ port: 1, token: 't' });
  });
});

describe('assertWorkerDirDisjoint', () => {
  it('accepts a plugin folder under plugins/ and refuses one that is, holds or sits inside the host files folder', () => {
    expect(() => assertWorkerDirDisjoint(join('/data', 'plugins', 'docs'), '/data')).not.toThrow();
    expect(() => assertWorkerDirDisjoint(join('/data', 'plugin-host-files'), '/data')).toThrow('overlaps');
    expect(() => assertWorkerDirDisjoint(join('/data', 'plugin-host-files', 'x'), '/data')).toThrow('overlaps');
    expect(() => assertWorkerDirDisjoint('/data', '/data')).toThrow('overlaps');
    expect(() => assertWorkerDirDisjoint(join('/data', 'plugins', '..', 'plugin-host-files'), '/data')).toThrow('overlaps');
  });
});
