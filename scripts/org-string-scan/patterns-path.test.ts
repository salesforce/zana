import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { isAbsolute } from 'node:path';
import { checkPermissions, isInside, isUnsafeDirectory, loadPatternFile, realpathLoose, resolvePatternsPath } from './patterns-path.mjs';

const dir = mkdtempSync(join(tmpdir(), 'org-scan-path-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const S1 = 'ZZ-FAKE-ORG-1';
const posixOnly = process.platform === 'win32' ? it.skip : it;

function file(name: string, content: string, mode = 0o600) {
  const path = join(dir, name);
  writeFileSync(path, content, { mode });
  chmodSync(path, mode);
  return path;
}

describe('resolvePatternsPath', () => {
  it('prefers env, then XDG, APPDATA on win32, then the home default', () => {
    expect(resolvePatternsPath({ env: { ZANA_ORG_SCAN_PATTERNS: '/x/p.txt', XDG_CONFIG_HOME: '/c' }, platform: 'linux', home: '/h' })).toEqual({ path: '/x/p.txt', source: 'env' });
    expect(resolvePatternsPath({ env: { XDG_CONFIG_HOME: '/c' }, platform: 'linux', home: '/h' }).source).toBe('xdg');
    expect(resolvePatternsPath({ env: { APPDATA: '/a' }, platform: 'win32', home: '/h' }).source).toBe('appdata');
    expect(resolvePatternsPath({ env: { APPDATA: '/a' }, platform: 'linux', home: '/h' }).source).toBe('default');
    expect(resolvePatternsPath({ env: {}, platform: 'linux', home: '/h' }).path.endsWith('org-scan-patterns.txt')).toBe(true);
    expect(resolvePatternsPath({ env: {} }).source).toBe('default');
  });
  it('always returns an absolute path, even for a relative XDG_CONFIG_HOME', () => {
    for (const env of [{ XDG_CONFIG_HOME: 'rel/cfg' }, { ZANA_ORG_SCAN_PATTERNS: 'rel/p.txt' }]) expect(isAbsolute(resolvePatternsPath({ env, platform: 'linux', home: '/h' }).path)).toBe(true);
    expect(isAbsolute(resolvePatternsPath({ env: { APPDATA: 'rel' }, platform: 'win32', home: '/h' }).path)).toBe(true);
    expect(isAbsolute(resolvePatternsPath({ env: {}, platform: 'linux', home: 'relhome' }).path)).toBe(true);
  });
});

describe('isInside', () => {
  it('is separator safe and optionally case-insensitive', () => {
    expect(isInside('/a/b/c', '/a/b')).toBe(true);
    expect(isInside('/a/b', '/a/b')).toBe(true);
    expect(isInside('/a/bc', '/a/b')).toBe(false);
    expect(isInside('/a/B/c', '/a/b')).toBe(false);
    expect(isInside('/a/B/c', '/a/b', { caseInsensitive: true })).toBe(true);
    expect(isInside('/x', '/a/b')).toBe(false);
  });
});

describe('realpathLoose', () => {
  it('resolves missing tails through the nearest parent', () => {
    expect(realpathLoose(join(dir, 'missing', 'f.txt'))).toBe(join(realpathLoose(dir), 'missing', 'f.txt'));
    expect(realpathLoose('/')).toBe('/');
    expect(realpathLoose('/nonexistent-zz', () => { throw new Error('x'); })).toBe('/nonexistent-zz');
  });
});

describe('checkPermissions', () => {
  it('applies POSIX rules only', () => {
    expect(checkPermissions({ uid: 1, mode: 0o600 }, { platform: 'linux', uid: 1 })).toEqual({ refuse: false, warn: false });
    expect(checkPermissions({ uid: 1, mode: 0o644 }, { platform: 'linux', uid: 1 })).toEqual({ refuse: false, warn: true });
    expect(checkPermissions({ uid: 1, mode: 0o620 }, { platform: 'linux', uid: 1 }).refuse).toBe(true);
    expect(checkPermissions({ uid: 2, mode: 0o600 }, { platform: 'linux', uid: 1 }).refuse).toBe(true);
    expect(checkPermissions({ uid: 2, mode: 0o666 }, { platform: 'win32' }).refuse).toBe(false);
  });
});

describe('loadPatternFile', () => {
  it('is absent without touching roots or git when the file is missing', async () => {
    const roots = vi.fn(async () => []);
    const isTracked = vi.fn(async () => false);
    const out = await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: join(dir, 'nope.txt') }, roots, isTracked });
    expect(out.state).toBe('absent');
    expect(roots).not.toHaveBeenCalled();
    expect(isTracked).not.toHaveBeenCalled();
    expect((await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: join(dir, 'a.txt', 'b') } })).state).toBe('absent');
  });

  it('loads a valid file, keeps raw text off enumerable output, and reports comment-only files as empty', async () => {
    const ok = await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: file('ok.txt', `${S1}\n`) } });
    expect(ok.state).toBe('ok');
    expect(ok.parsed.patterns).toHaveLength(1);
    expect(ok.text).toBe(`${S1}\n`);
    expect(JSON.stringify(ok).includes(S1)).toBe(false);
    expect(JSON.stringify({ ...ok }).includes(S1)).toBe(false);
    expect((await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: file('empty.txt', '# only\nallow-path:docs/**\n') } })).state).toBe('empty');
    expect((await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: file('blank.txt', '') } })).state).toBe('empty');
  });

  it('reports invalid files by line only and never the content', async () => {
    const out = await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: file('bad.txt', `${S1}\nre:(\n`) } });
    expect(out.state).toBe('invalid');
    expect(out.errors).toEqual([{ line: 2 }]);
    expect(JSON.stringify(out).includes(S1)).toBe(false);
    const big = await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: file('big.txt', 'a'.repeat(1024 * 1024 + 1)) } });
    expect(big).toMatchObject({ state: 'invalid', reason: 'too-large', errors: [] });
  });

  posixOnly('refuses unsafe permissions and warns on group-readable', async () => {
    const writable = await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: file('w.txt', `${S1}\n`, 0o666) } });
    expect(writable).toMatchObject({ state: 'refused', reason: 'unsafe-permissions' });
    const readable = await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: file('r.txt', `${S1}\n`, 0o644) } });
    expect(readable.state).toBe('ok');
    expect(readable.warnings).toEqual(['group-or-other-readable']);
  });

  posixOnly('refuses a file inside the checkout, via symlink too, and reports tracked', async () => {
    const repo = join(dir, 'repo');
    mkdirSync(repo, { recursive: true });
    const inRepo = join(repo, 'p.txt');
    writeFileSync(inRepo, `${S1}\n`, { mode: 0o600 });
    const roots = async () => [repo];
    expect(await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: inRepo }, roots })).toMatchObject({ state: 'refused', reason: 'in-repo' });
    expect(await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: inRepo }, roots, isTracked: async () => true })).toMatchObject({ reason: 'tracked' });
    const link = join(dir, 'link.txt');
    symlinkSync(inRepo, link);
    expect(await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: link }, roots })).toMatchObject({ reason: 'in-repo' });
    const outside = file('outside.txt', `${S1}\n`);
    expect((await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: outside }, roots })).state).toBe('ok');
    const dangling = join(dir, 'dangling.txt');
    symlinkSync(join(dir, 'gone'), dangling);
    expect(await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: dangling } })).toMatchObject({ state: 'refused', reason: 'unreadable' });
  });

  it('refuses when stat, open or read fail unexpectedly', async () => {
    const p = join(dir, 'x.txt');
    const stat = () => { throw Object.assign(new Error('boom'), { code: 'EACCES' }); };
    expect(await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: p }, stat })).toMatchObject({ state: 'refused', reason: 'unreadable' });
    const okPath = file('r2.txt', `${S1}\n`);
    const read = () => { throw new Error('boom'); };
    expect(await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: okPath }, read })).toMatchObject({ state: 'refused', reason: 'unreadable' });
    const open = () => { throw new Error('boom'); };
    expect(await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: okPath }, open })).toMatchObject({ state: 'refused', reason: 'unreadable' });
    const fstat = () => { throw new Error('boom'); };
    expect(await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: okPath }, fstat })).toMatchObject({ state: 'refused', reason: 'unreadable' });
  });

  posixOnly('refuses a symlink whose target has unsafe permissions', async () => {
    const target = file('unsafe-target.txt', `${S1}\n`, 0o666);
    const link = join(dir, 'unsafe-link.txt');
    symlinkSync(target, link);
    expect(await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: link } })).toMatchObject({ state: 'refused', reason: 'unsafe-permissions' });
    const safe = file('safe-target.txt', `${S1}\n`);
    const okLink = join(dir, 'safe-link.txt');
    symlinkSync(safe, okLink);
    expect((await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: okLink } })).state).toBe('ok');
  });

  posixOnly('refuses directories and FIFOs without reading them', async () => {
    const read = vi.fn(() => '');
    const open = vi.fn();
    const sub = join(dir, 'a-directory');
    mkdirSync(sub);
    expect(await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: sub }, read, open })).toMatchObject({ state: 'refused', reason: 'not-regular-file' });
    const fifo = join(dir, 'a-fifo');
    execFileSync('mkfifo', [fifo]);
    expect(await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: fifo }, read, open })).toMatchObject({ state: 'refused', reason: 'not-regular-file' });
    const fifoLink = join(dir, 'a-fifo-link');
    symlinkSync(fifo, fifoLink);
    expect(await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: fifoLink }, read, open })).toMatchObject({ reason: 'not-regular-file' });
    expect(read).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('re-checks type, mode and size on the opened descriptor', async () => {
    const path = file('race.txt', `${S1}\n`);
    const real = { isFile: () => true, uid: process.getuid?.() ?? 0, mode: 0o100600, size: 10 };
    const env = { ZANA_ORG_SCAN_PATTERNS: path };
    expect(await loadPatternFile({ env, fstat: () => ({ ...real, isFile: () => false }) })).toMatchObject({ reason: 'not-regular-file' });
    if (process.platform !== 'win32') {
      expect(await loadPatternFile({ env, fstat: () => ({ ...real, mode: 0o100666 }) })).toMatchObject({ reason: 'unsafe-permissions' });
      expect((await loadPatternFile({ env, fstat: () => ({ ...real, mode: 0o100644 }) })).warnings).toContain('group-or-other-readable');
    }
    expect(await loadPatternFile({ env, fstat: () => ({ ...real, size: 2 * 1024 * 1024 }) })).toMatchObject({ state: 'invalid', reason: 'too-large' });
  });

  posixOnly('warns with the directory path when the parent is group/other-writable and not sticky', async () => {
    const open = join(dir, 'open-dir');
    mkdirSync(open);
    writeFileSync(join(open, 'p.txt'), `${S1}\n`, { mode: 0o600 });
    chmodSync(open, 0o777);
    const out = await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: join(open, 'p.txt') } });
    expect(out.state).toBe('ok');
    expect(out.warnings).toEqual(['parent-dir-writable']);
    expect(out.parentDir).toBe(realpathLoose(open));
    const sticky = join(dir, 'sticky-dir');
    mkdirSync(sticky);
    writeFileSync(join(sticky, 'p.txt'), `${S1}\n`, { mode: 0o600 });
    chmodSync(sticky, 0o1777);
    expect((await loadPatternFile({ env: { ZANA_ORG_SCAN_PATTERNS: join(sticky, 'p.txt') } })).warnings).toEqual([]);
    expect(isUnsafeDirectory({ mode: 0o40777 }, { platform: 'linux' })).toBe(true);
    expect(isUnsafeDirectory({ mode: 0o41777 }, { platform: 'linux' })).toBe(false);
    expect(isUnsafeDirectory({ mode: 0o40777 }, { platform: 'win32' })).toBe(false);
  });
});
