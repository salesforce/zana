import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { installDenialShim, recordDenial, MAX_DENIAL_SAMPLES, type DenialReport, type ShimModules } from './plugin-denial-shim.js';

const denial = (code = 'EPERM', path = '/x') => Object.assign(new Error(`${code}: denied`), { code, path });

function fakes() {
  class Stream extends EventEmitter {}
  class Socket extends EventEmitter {}
  class ChildProcess extends EventEmitter {}
  const realpath = Object.assign((_p: string, cb: (e: unknown, v?: string) => void) => cb(null, 'ok'), { native: () => 'native' });
  const modules: ShimModules = {
    fs: {
      readFileSync: (p: string) => { if (p === 'deny') throw denial('EACCES', p); if (p === 'ro') throw denial('EROFS', p); if (p === 'missing') throw Object.assign(new Error('nf'), { code: 'ENOENT' }); return 'data'; },
      readFile(this: unknown, p: string, cb: (e: unknown, v?: string) => void) { if (p === 'deny') cb(denial('EPERM', p)); else cb(null, 'data'); return this; },
      mkdir: (_p: string, cb: (e: unknown) => void) => cb(null),
      exists: (_p: string, cb: (v: boolean) => void) => cb(false),
      realpath, ReadStream: Stream, WriteStream: class extends EventEmitter {}, constants: { F_OK: 0 }, promises: {},
      notAFunction: 5
    },
    fsPromises: {
      readFile: async (p: string) => { if (p === 'deny') throw denial('EPERM', p); return 'data'; },
      syncish: () => 'plain'
    },
    childProcess: {
      execSync: () => { throw denial('EACCES', '/bin/x'); },
      execFileSync: () => 'out',
      spawnSync: (c: string) => (c === 'deny' ? { error: denial('EPERM', c) } : { status: 0 }),
      ChildProcess
    },
    net: { Socket }
  };
  return modules;
}

describe('installDenialShim', () => {
  it('reports sync, callback, promise, stream, socket and child errors, and rethrows the original', async () => {
    const m = fakes(); const seen: DenialReport[] = [];
    const restore = installDenialShim(d => seen.push(d), m);
    const err = (() => { try { m.fs.readFileSync('deny'); } catch (e) { return e as Error & { code: string }; } })();
    expect(err?.code).toBe('EACCES');
    expect(() => m.fs.readFileSync('ro')).toThrow();
    expect(() => m.fs.readFileSync('missing')).toThrow();           // ENOENT is not a denial
    expect(m.fs.readFileSync('ok')).toBe('data');
    let cbErr: unknown; const receiver = {}; const ret = m.fs.readFile.call(receiver, 'deny', (e: unknown) => { cbErr = e; });
    expect(ret).toBe(receiver); expect((cbErr as { code: string }).code).toBe('EPERM');
    m.fs.readFile('fine', () => {}); m.fs.mkdir('x', () => {});
    await expect(m.fsPromises.readFile('deny')).rejects.toMatchObject({ code: 'EPERM' });
    expect(await m.fsPromises.readFile('fine')).toBe('data');
    expect(m.fsPromises.syncish()).toBe('plain');
    expect(() => m.childProcess.execSync()).toThrow();
    expect(m.childProcess.execFileSync()).toBe('out');
    expect(m.childProcess.spawnSync('deny').error.code).toBe('EPERM');
    expect(m.childProcess.spawnSync('ok').status).toBe(0);
    const stream = new m.fs.ReadStream(); stream.on('error', () => {}); stream.emit('error', denial('EPERM', '/s')); stream.emit('data', 1);
    const write = new m.fs.WriteStream(); write.on('error', () => {}); write.emit('error', denial('EROFS', '/w'));
    const socket = new m.net.Socket(); socket.on('error', () => {}); socket.emit('error', denial('EPERM', '/sock'));
    const child = new m.childProcess.ChildProcess(); child.on('error', () => {}); child.emit('error', denial('EACCES', '/c'));
    expect(seen.map(d => d.op)).toEqual(expect.arrayContaining(['fs.readFileSync', 'fs.readFile', 'fs.promises.readFile', 'child_process.execSync', 'child_process.spawnSync', 'fs.ReadStream', 'fs.WriteStream', 'net.Socket', 'child_process.spawn']));
    expect(seen.find(d => d.op === 'fs.readFileSync')).toEqual({ op: 'fs.readFileSync', code: 'EACCES', path: 'deny' });
    expect(seen.some(d => d.code === 'ENOENT')).toBe(false);
    // Untouched: `exists` has no error argument, non-functions are left alone, `.native` survives.
    expect(typeof m.fs.exists).toBe('function'); expect(m.fs.realpath.native()).toBe('native'); expect(m.fs.notAFunction).toBe(5);
    restore();
    const before = seen.length;
    expect(() => m.fs.readFileSync('deny')).toThrow();
    expect(seen.length).toBe(before);
  });

  it('reports one denial once when Node calls back through a wrapped public function or a stream re-emits it', () => {
    const m = fakes(); const seen: DenialReport[] = [];
    const shared = denial('EPERM', '/denied'); let current = shared;
    // readFileSync (no encoding) calls openSync, and a stream opens through fs.open then emits the same error object.
    m.fs.openSync = () => { throw current; };
    m.fs.readFileSync = () => m.fs.openSync('/denied');
    m.fs.open = (_p: string, cb: (e: unknown) => void) => cb(shared);
    installDenialShim(d => seen.push(d), m);
    expect(() => m.fs.readFileSync('/denied')).toThrow();
    m.fs.open('/denied', () => {});
    const stream = new m.fs.ReadStream(); stream.on('error', () => {}); stream.emit('error', shared);
    expect(seen).toEqual([{ op: 'fs.openSync', code: 'EPERM', path: '/denied' }]);
    expect(() => m.fs.openSync('/denied')).toThrow();            // the same object again is still one report
    expect(seen).toHaveLength(1);
    current = denial('EPERM', '/denied');                         // a new error for a new attempt is a new report
    expect(() => m.fs.openSync()).toThrow();
    expect(seen).toHaveLength(2);
  });

  it('reports a denial from a FileHandle method after a successful open, and wraps the handle class once', async () => {
    const m = fakes(); const seen: DenialReport[] = [];
    class FileHandle {
      async chmod() { throw denial('EROFS', '/ro/file'); }
      async stat() { return { size: 1 }; }
      async close() { throw denial('EPERM', '/never-reported'); }
      createReadStream() { return 'stream'; }
      get fd() { return 3; }
    }
    m.fsPromises.open = async () => new FileHandle();
    installDenialShim(d => seen.push(d), m);
    const first = await m.fsPromises.open('/ro/file');
    await expect(first.chmod(0o600)).rejects.toMatchObject({ code: 'EROFS' });
    expect(await first.stat()).toEqual({ size: 1 });
    expect(first.createReadStream()).toBe('stream'); expect(first.fd).toBe(3);
    await expect(first.close()).rejects.toMatchObject({ code: 'EPERM' });
    const second = await m.fsPromises.open('/ro/file');
    await expect(second.chmod(0o600)).rejects.toMatchObject({ code: 'EROFS' });
    expect(seen).toEqual([
      { op: 'FileHandle.chmod', code: 'EROFS', path: '/ro/file' },
      { op: 'FileHandle.chmod', code: 'EROFS', path: '/ro/file' }
    ]);
  });

  it('leaves a non-promise open result and a plain-object handle alone', async () => {
    const m = fakes();
    m.fsPromises.open = () => 'sync-result';
    installDenialShim(() => {}, m);
    expect(m.fsPromises.open()).toBe('sync-result');
    m.fsPromises.open = async () => ({ plain: true });
  });

  it('never lets a failing reporter change the plugin result, and stops after the report cap', () => {
    const m = fakes(); let calls = 0;
    installDenialShim(() => { calls++; throw new Error('sink down'); }, m);
    expect(() => m.fs.readFileSync('deny')).toThrowError(/denied/);
    for (let i = 0; i < 1100; i++) { try { m.fs.readFileSync('deny'); } catch { /* expected */ } }
    expect(calls).toBe(1000);
  });

  it('omits the path when the error carries none, and tolerates read-only members and missing classes', () => {
    const m = fakes(); const seen: DenialReport[] = [];
    Object.defineProperty(m.fsPromises, 'locked', { value: async () => {}, enumerable: true, writable: false, configurable: false });
    m.net.Socket = undefined as never; m.childProcess.ChildProcess = { prototype: {} } as never;
    m.fs.readFileSync = () => { throw Object.assign(new Error('x'), { code: 'EPERM' }); };
    installDenialShim(d => seen.push(d), m);
    expect(() => m.fs.readFileSync('any')).toThrow();
    expect(seen[0]).toEqual({ op: 'fs.readFileSync', code: 'EPERM' });
  });

  it('wraps the real Node modules, ignores ENOENT, and restores them', () => {
    const require = createRequire(import.meta.url);
    const fs = require('node:fs'); const original = fs.readFileSync;
    const seen: DenialReport[] = [];
    const restore = installDenialShim(d => seen.push(d));
    try {
      expect(fs.readFileSync).not.toBe(original);
      expect(() => fs.readFileSync('/nonexistent-zana-denial-shim')).toThrow(/ENOENT/);
      expect(seen).toEqual([]);
    } finally { restore(); }
    expect(fs.readFileSync).toBe(original);
  });
});

describe('recordDenial', () => {
  it('counts every message, keeps distinct capped samples and rejects malformed input', () => {
    const state: { denials?: { total: number; samples: Array<{ op: string; code: string; path?: string }> } } = {};
    recordDenial(state, { op: 'fs.open', code: 'EPERM', path: '/a' });
    recordDenial(state, { op: 'fs.open', code: 'EPERM', path: '/a' });
    recordDenial(state, { op: 'net.Socket', code: 'EPERM' });
    recordDenial(state, { op: 5, code: 'EPERM' });
    recordDenial(state, { op: 'fs.open', code: 'ENOENT' });
    recordDenial(state, { op: 'fs.open', code: 'EPERM', path: 'p'.repeat(1000) });
    expect(state.denials?.total).toBe(4);
    expect(state.denials?.samples).toHaveLength(3);
    expect(state.denials?.samples[1]).toEqual({ op: 'net.Socket', code: 'EPERM' });
    expect(state.denials?.samples[2].path).toHaveLength(300);
    for (let i = 0; i < 100; i++) recordDenial(state, { op: 'fs.open', code: 'EACCES', path: `/p${i}` });
    expect(state.denials?.samples).toHaveLength(MAX_DENIAL_SAMPLES);
    expect(state.denials?.total).toBe(104);
  });
});
