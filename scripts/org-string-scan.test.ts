import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatMatch, runCli, runHook } from './org-string-scan.mjs';
import { runInline, runInWorker } from './org-string-scan/scanner.mjs';

const S1 = 'ZZ-FAKE-ORG-1';
const S2 = 'ZZ-FAKE-HOST-2';
const ZERO = '0'.repeat(40);
const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'org-scan-cli-'));
let counter = 0;
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeAll(() => {
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete process.env[key];
  process.env.GIT_CONFIG_GLOBAL = '/dev/null';
});

function patternFile(content: string, mode = 0o600) {
  const path = join(root, `p${counter += 1}.txt`);
  writeFileSync(path, content, { mode });
  chmodSync(path, mode);
  return path;
}
function repo(files: Record<string, string>) {
  const dir = join(root, `r${counter += 1}`);
  mkdirSync(dir);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q');
  for (const [path, content] of Object.entries(files)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), content); }
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  return { dir, git };
}
function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
}
const leaked = (lines: string[]) => lines.join('\n').includes(S1) || lines.join('\n').includes(S2);
const env = (file: string) => ({ ZANA_ORG_SCAN_PATTERNS: file });
const inline = (task: Parameters<typeof runInline>[0]) => runInline(task);

describe('formatMatch', () => {
  it('prints locations only and strips control characters', () => {
    expect(formatMatch({ sha: 'abc', kind: 'content', path: 'a/b.ts', line: 3 }, true)).toBe('abc a/b.ts:3');
    expect(formatMatch({ kind: 'content', path: 'a\nb', line: 3 }, false)).toBe('a?b:3');
    expect(formatMatch({ sha: 'abc', kind: 'path', path: S1 }, true)).toBe('abc (path)');
    expect(formatMatch({ kind: 'path', path: S1 }, false)).toBe('(path)');
    expect(formatMatch({ sha: 'abc', kind: 'content', path: S1, line: 4, pathMatched: true }, true)).toBe('abc (path matched):4');
    expect(formatMatch({ kind: 'content', path: S1, line: 4, pathMatched: true }, false)).toBe('(path matched):4');
    for (const m of [{ sha: 'abc', kind: 'path', path: S1 }, { sha: 'abc', kind: 'content', path: S1, line: 1, pathMatched: true }]) expect(formatMatch(m, true).includes(S1)).toBe(false);
    expect(formatMatch({ sha: 'abc', kind: 'tag-message' }, true)).toBe('abc (tag message)');
    expect(formatMatch({ sha: 'abc', kind: 'path', path: S1, pathOrdinal: 7 }, true)).toBe('abc (path #7)');
    expect(formatMatch({ kind: 'path', path: S1, pathOrdinal: 12 }, false)).toBe('(path #12)');
    expect(formatMatch({ sha: 'abc', kind: 'content', path: S1, line: 4, pathMatched: true, pathOrdinal: 3 }, true)).toBe('abc (path matched #3):4');
    expect(formatMatch({ kind: 'content', path: S1, line: 4, pathMatched: true, pathOrdinal: 3 }, false)).toBe('(path matched #3):4');
    expect(formatMatch({ kind: 'path', path: S1, pathOrdinal: 0 }, false)).toBe('(path)');
    expect(formatMatch({ kind: 'path', path: S1, pathOrdinal: 7 }, false).includes(S1)).toBe(false);
    // C1, bidi, and line/paragraph separators are neutralised too.
    expect(formatMatch({ kind: 'content', path: 'a\u0085b\u202ec\u2066d\u2028e\u200ff\u009fg\u007fh', line: 1 }, false)).toBe('a?b?c?d?e?f?g?h:1');
    expect(formatMatch({ sha: 'abc', kind: 'message' }, true)).toBe('abc (message)');
    expect(formatMatch({ sha: 'abc', kind: 'tag-message' }, true)).toBe('abc (tag message)');
  });
});

describe('runCli --tree / --worktree / --range', () => {
  it('reports matches by path and line, exits 1, and never prints values', async () => {
    const r = repo({ 'a.txt': `ok\n${S1}\n`, 'b.txt': 'clean\n' });
    const c = capture();
    const code = await runCli(['--tree'], { cwd: r.dir, env: env(patternFile(`${S1}\n`)), io: c.io, runner: inline });
    expect(code).toBe(1);
    expect(c.out).toEqual(['a.txt:2']);
    expect(c.err.at(-1)).toBe('org-string-scan: 1 matches in 2 files');
    expect(leaked([...c.out, ...c.err])).toBe(false);
  });

  it('exits 0 when clean, 3 when files were skipped, 2 with no pattern file', async () => {
    const clean = repo({ 'a.txt': 'ok\n' });
    const file = patternFile(`${S1}\n`);
    expect(await runCli(['--tree'], { cwd: clean.dir, env: env(file), io: capture().io, runner: inline })).toBe(0);
    const skipped = repo({ 'a.txt': `${'x'.repeat(500)}\n` });
    const c = capture();
    expect(await runCli(['--tree'], { cwd: skipped.dir, env: { ...env(file), ZANA_ORG_SCAN_MAX_FILE_BYTES: '100' }, io: c.io, runner: inline })).toBe(3);
    expect(c.err.join('\n')).toContain('skipped a.txt (too-large)');
    const none = capture();
    expect(await runCli(['--tree'], { cwd: clean.dir, env: env(join(root, 'missing.txt')), io: none.io, runner: inline })).toBe(2);
    expect(none.err[0]).toContain('NOTHING SCANNED');
    expect(none.err[0].includes(root)).toBe(false);
  });

  it('exits 1, not 3, when there is both a match and a skipped file', async () => {
    const r = repo({ 'a.txt': `${S1}\n`, 'big.txt': 'x'.repeat(500) });
    const c = capture();
    expect(await runCli(['--tree'], { cwd: r.dir, env: { ...env(patternFile(`${S1}\n`)), ZANA_ORG_SCAN_MAX_FILE_BYTES: '100' }, io: c.io, runner: inline })).toBe(1);
    expect(c.out).toEqual(['a.txt:1']);
    expect(c.err.join('\n')).toContain('skipped big.txt (too-large)');
  });

  it('never prints a matching path, in match lines or in the skipped list', async () => {
    const r = repo({ [`${S2}-big.txt`]: 'x'.repeat(500), [`${S2}-ok.txt`]: `${S1}\n`, 'plain.txt': 'fine\n' });
    const c = capture();
    const code = await runCli(['--tree'], { cwd: r.dir, env: { ...env(patternFile(`${S1}\n${S2}\n`)), ZANA_ORG_SCAN_MAX_FILE_BYTES: '100' }, io: c.io, runner: inline });
    expect(code).toBe(1);
    expect([...c.out].sort()).toEqual(['(path #1)', '(path #2)', '(path matched #2):1']);
    expect(c.err.join('\n')).toContain('skipped (path matched #1) (too-large)');
    expect(leaked([...c.out, ...c.err])).toBe(false);
  });

  it('caps the skipped-file listing but still exits 3', async () => {
    const files = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`big${i}.txt`, 'x'.repeat(300)]));
    const r = repo(files);
    const c = capture();
    expect(await runCli(['--tree'], { cwd: r.dir, env: { ...env(patternFile(`${S1}\n`)), ZANA_ORG_SCAN_MAX_FILE_BYTES: '100' }, io: c.io, runner: inline })).toBe(3);
    expect(c.err.filter((l) => l.startsWith('org-string-scan: skipped big'))).toHaveLength(50);
    expect(c.err).toContain('org-string-scan: ... and 10 more skipped');
  });

  it('scans subdirectories from the repo top and the worktree with a notice', async () => {
    const r = repo({ 'sub/a.txt': `${S2}\n` });
    const c = capture();
    expect(await runCli(['--worktree'], { cwd: join(r.dir, 'sub'), env: env(patternFile(`${S2}\n`)), io: c.io, runner: inline })).toBe(1);
    expect(c.out).toEqual(['sub/a.txt:1']);
    expect(c.err.join('\n')).toContain('NOTICE: this mode reads uncommitted content');
  });

  it('strict mode fails an incomplete range scan; default mode still passes it', async () => {
    const r = repo({ 'a.txt': 'clean\n' });
    r.git('commit', '-q', '--allow-empty', '-m', 'two');
    r.git('commit', '-q', '--allow-empty', '-m', 'three');
    const base = { ...env(patternFile(`${S1}\n`)), ZANA_ORG_SCAN_MAX_COMMITS: '1' };
    const lax = capture();
    expect(await runCli(['--range', 'HEAD~2..HEAD'], { cwd: r.dir, env: base, io: lax.io, runner: inline })).toBe(0);
    expect(lax.err.join('\n')).toContain('SCAN INCOMPLETE');
    const strict = capture();
    expect(await runCli(['--range', 'HEAD~2..HEAD'], { cwd: r.dir, env: { ...base, ZANA_ORG_SCAN_STRICT: '1' }, io: strict.io, runner: inline })).toBe(1);
    expect(strict.err.join('\n')).toContain('strict mode');
  });

  it('scans a range with sha-prefixed output', async () => {
    const r = repo({ 'a.txt': 'x\n' });
    writeFileSync(join(r.dir, 'b.txt'), `${S1}\n`);
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'next');
    const c = capture();
    expect(await runCli(['--range', 'HEAD~1..HEAD'], { cwd: r.dir, env: env(patternFile(`${S1}\n`)), io: c.io, runner: inline })).toBe(1);
    expect(c.out[0]).toMatch(/^[0-9a-f]{12} b\.txt:1$/);
    expect(c.err.at(-1)).toBe('org-string-scan: 1 matches in 1 commits');
  });

  it('fails closed on refused, invalid and failing runs, and reports usage', async () => {
    const r = repo({ 'a.txt': 'x\n' });
    const run = (e: Record<string, string>, runner = inline, argv = ['--tree']) => { const c = capture(); return runCli(argv, { cwd: r.dir, env: e, io: c.io, runner }).then((code) => ({ code, err: c.err.join('\n') })); };
    const writable = await run(env(patternFile(`${S1}\n`, 0o666)));
    expect(writable.code).toBe(1);
    expect(writable.err).toContain('writable by others');
    const invalid = await run(env(patternFile(`${S1}\nre:(\n`)));
    expect(invalid).toMatchObject({ code: 1 });
    expect(invalid.err).toContain('invalid at line 2');
    expect(invalid.err.includes(S1)).toBe(false);
    const many = await run(env(patternFile(Array.from({ length: 25 }, () => 're:(').join('\n'))));
    expect(many.err).toContain('invalid at line 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20 and 5 more;');
    const huge = await run(env(patternFile('a'.repeat(1024 * 1024 + 1))));
    expect(huge.code).toBe(1);
    expect(huge.err).toContain('too large');
    expect(huge.err).not.toContain('invalid at line');
    const notFile = await run(env(root));
    expect(notFile.err).toContain('not a regular file');
    const failing = await run(env(patternFile(`${S1}\n`)), async () => ({ failure: 'timeout' }));
    expect(failing.err).toContain('failing closed');
    expect((await run(env(patternFile(`${S1}\n`)), async () => ({ failure: 'weird' }))).err).toContain('unexpected scanner error');
    const usage = await run(env(patternFile(`${S1}\n`)), inline, ['--nope']);
    expect(usage.code).toBe(1);
    expect((await run(env(patternFile(`${S1}\n`)), inline, ['--range'])).code).toBe(1);
    const c = capture();
    expect(await runCli(['--tree'], { cwd: root, env: env(patternFile(`${S1}\n`)), io: c.io, runner: inline })).toBe(1);
    expect(c.err.join('\n')).toContain('not inside a git repository');
    const shared = patternFile(`${S1}\n`, 0o644);
    expect((await run(env(shared))).err).toContain('chmod 600');
  });

  it('reports an empty pattern file distinctly: exit 2 for scans, 0 for the hook', async () => {
    const r = repo({ 'a.txt': 'x\n' });
    const file = patternFile('# only comments\nallow-path:docs/**\n');
    const c = capture();
    expect(await runCli(['--tree'], { cwd: r.dir, env: env(file), io: c.io, runner: inline })).toBe(2);
    expect(c.err[0]).toContain('pattern file has no patterns');
    const runner = vi.fn();
    const h = capture();
    expect(await runHook({ tuples: [{ localRef: 'r', localOid: 'a'.repeat(40), remoteRef: 'r', remoteOid: ZERO }], cwd: r.dir, env: env(file), io: h.io, runner })).toBe(0);
    expect(h.err[0]).toContain('pattern file has no patterns; scan not performed');
    expect(runner).not.toHaveBeenCalled();
  });

  it('warns once when the pattern file directory is writable by others', async () => {
    if (process.platform === 'win32') return;
    const open = join(root, `open${counter += 1}`);
    mkdirSync(open);
    const file = join(open, 'p.txt');
    writeFileSync(file, `${S1}\n`, { mode: 0o600 });
    chmodSync(open, 0o777);
    const r = repo({ 'a.txt': 'x\n' });
    const c = capture();
    expect(await runCli(['--tree'], { cwd: r.dir, env: env(file), io: c.io, runner: inline })).toBe(0);
    expect(c.err.filter((l) => l.includes('writable by others'))).toHaveLength(1);
    expect(leaked(c.err)).toBe(false);
  });

  it('refuses a pattern file inside the checkout', async () => {
    const r = repo({ 'a.txt': 'x\n' });
    const inside = join(r.dir, 'patterns.txt');
    writeFileSync(inside, `${S1}\n`, { mode: 0o600 });
    const c = capture();
    expect(await runCli(['--tree'], { cwd: r.dir, env: env(inside), io: c.io, runner: inline })).toBe(1);
    expect(c.err[0]).toContain('inside the checkout');
  });
});

describe('runHook / --hook', () => {
  const tuple = (oid: string, remoteOid = ZERO) => ({ localRef: 'refs/heads/f', localOid: oid, remoteRef: 'refs/heads/f', remoteOid });

  it('blocks a push containing a match, naming the location only', async () => {
    const r = repo({ 'a.txt': 'x\n' });
    const base = r.git('rev-parse', 'HEAD');
    writeFileSync(join(r.dir, 'b.txt'), `${S1}\n`);
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'bad');
    const c = capture();
    const code = await runHook({ tuples: [tuple(r.git('rev-parse', 'HEAD'), base)], cwd: r.dir, env: env(patternFile(`${S1}\n`)), io: c.io, runner: inline });
    expect(code).toBe(1);
    expect(c.out).toEqual([]);
    expect(c.err[0]).toMatch(/^[0-9a-f]{12} b\.txt:1$/);
    expect(c.err.join('\n')).toContain('--no-verify');
    expect(leaked(c.err)).toBe(false);
  });

  it('proceeds with a notice when there is no pattern file, and skips deletions', async () => {
    const c = capture();
    expect(await runHook({ tuples: [tuple('a'.repeat(40))], cwd: root, env: env(join(root, 'nope.txt')), io: c.io, runner: inline })).toBe(0);
    expect(c.err).toEqual(['org-string-scan: no pattern file; scan not performed (docs/org-string-scan.md)']);
    const d = capture();
    expect(await runHook({ tuples: [tuple(ZERO, 'b'.repeat(40))], cwd: root, env: env(patternFile(`${S1}\n`)), io: d.io, runner: inline })).toBe(0);
    expect(d.err).toEqual([]);
    expect(await runHook({ tuples: null, io: d.io })).toBe(0);
  });

  it('reads tuples for the --hook CLI form and fails closed on unreadable input', async () => {
    const r = repo({ 'a.txt': `${S1}\n` });
    const oid = r.git('rev-parse', 'HEAD');
    const file = patternFile(`${S1}\n`);
    const c = capture();
    expect(await runCli(['--hook', 'origin'], { cwd: r.dir, env: env(file), input: `refs/heads/f ${oid} refs/heads/f ${ZERO}\n\n`, io: c.io, runner: inline })).toBe(1);
    const bad = capture();
    expect(await runCli(['--hook'], { cwd: r.dir, env: env(file), input: 'garbage', io: bad.io, runner: inline })).toBe(1);
    expect(bad.err[0]).toContain('unreadable push input');
    expect(await runCli(['--hook'], { cwd: r.dir, env: env(file), io: bad.io, runner: inline })).toBe(0);
  });

  it('exits 1 with a fixed message when the loader, runner or io throws', async () => {
    const r = repo({ 'a.txt': 'x\n' });
    const file = patternFile(`${S1}\n`);
    const fixed = 'org-string-scan: scan failed (internal); failing closed';
    const secret = new Error(`${S1} /secret/path`);
    const tuples = [{ localRef: 'r', localOid: 'a'.repeat(40), remoteRef: 'r', remoteOid: ZERO }];
    for (const argv of [['--tree'], ['--worktree'], ['--range', 'HEAD']]) {
      const a = capture();
      expect(await runCli(argv, { cwd: r.dir, env: env(file), io: a.io, runner: async () => { throw secret; } })).toBe(1);
      expect(a.err).toEqual([fixed]);
      const b = capture();
      expect(await runCli(argv, { cwd: r.dir, env: env(file), io: b.io, loader: async () => { throw secret; }, runner: inline })).toBe(1);
      expect(b.err).toEqual([fixed]);
    }
    const h = capture();
    expect(await runHook({ tuples, cwd: r.dir, env: env(file), io: h.io, runner: async () => { throw secret; } })).toBe(1);
    expect(h.err).toEqual([fixed]);
    const result = capture();
    expect(await runCli(['--tree'], { cwd: r.dir, env: env(file), io: result.io, runner: async () => ({ result: { matches: [{ kind: 'content', path: 'x', line: 1 }], get warnings() { throw secret; } } }) })).toBe(1);
    expect(result.err.at(-1)).toBe(fixed);
    expect(leaked(result.err)).toBe(false);
    const throwingIo = { out() { throw secret; }, err() { throw secret; } };
    await expect(runCli(['--tree'], { cwd: r.dir, env: env(file), io: throwingIo, runner: inline })).rejects.toBe(secret);
  });

  it('never calls the runner or git when the hook has no pattern file', async () => {
    const runner = vi.fn();
    const loader = vi.fn(async () => ({ state: 'absent', source: 'env', warnings: [] }));
    const c = capture();
    const tuples = [{ localRef: 'r', localOid: 'a'.repeat(40), remoteRef: 'r', remoteOid: ZERO }];
    expect(await runHook({ tuples, cwd: root, env: env(join(root, 'gone.txt')), io: c.io, runner, loader })).toBe(0);
    expect(await runCli(['--hook'], { cwd: root, env: env(join(root, 'gone.txt')), input: `r ${'a'.repeat(40)} r ${ZERO}\n`, io: c.io, runner })).toBe(0);
    expect(runner).not.toHaveBeenCalled();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('works through a real worker thread', async () => {
    const r = repo({ 'a.txt': `${S2}\n` });
    const c = capture();
    expect(await runCli(['--tree'], { cwd: r.dir, env: env(patternFile(`${S2}\n`)), io: c.io, runner: runInWorker })).toBe(1);
    expect(c.out).toEqual(['a.txt:1']);
  });
});

describe('process boundary', () => {
  const posix = process.platform === 'win32' ? it.skip : it;
  posix('makes zero git calls when the hook has no pattern file', () => {
    const bin = join(root, 'fakebin');
    mkdirSync(bin, { recursive: true });
    const marker = join(root, 'git-was-called');
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ntouch "${marker}"\nexit 1\n`, { mode: 0o755 });
    const result = spawnSync(process.execPath, [join(here, 'org-string-scan.mjs'), '--hook', 'origin', 'x'], {
      cwd: root, input: `refs/heads/f ${'a'.repeat(40)} refs/heads/f ${ZERO}\n`, encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, ZANA_ORG_SCAN_PATTERNS: join(root, 'absent.txt'), HOME: root },
    });
    expect(result.status).toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(result.stderr).toContain('no pattern file');
    expect(result.stdout).toBe('');
  });

  posix('runs --tree as a real process and sets the exit code', () => {
    const r = repo({ 'a.txt': `${S1}\n` });
    const result = spawnSync(process.execPath, [join(here, 'org-string-scan.mjs'), '--tree'], { cwd: r.dir, encoding: 'utf8', env: { ...process.env, ZANA_ORG_SCAN_PATTERNS: patternFile(`${S1}\n`) } });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('a.txt:1\n');
    expect(result.stdout.includes(S1)).toBe(false);
    const hook = spawnSync(process.execPath, [join(here, 'org-string-scan.mjs'), '--hook'], { cwd: r.dir, encoding: 'utf8', input: 'bad', env: { ...process.env, ZANA_ORG_SCAN_PATTERNS: patternFile(`${S1}\n`) } });
    expect(hook.status).toBe(1);
    expect(hook.stderr).toContain('unreadable push input');
    expect(hook.stdout).toBe('');
  });

  posix('does not fail open when invoked through a symlinked scripts path', () => {
    const r = repo({ 'a.txt': `${S1}\n` });
    const link = join(root, `scripts-link${counter += 1}`);
    symlinkSync(here, link, 'dir');
    const runEnv = { ...process.env, ZANA_ORG_SCAN_PATTERNS: patternFile(`${S1}\n`) };
    const tree = spawnSync(process.execPath, [join(link, 'org-string-scan.mjs'), '--tree'], { cwd: r.dir, encoding: 'utf8', env: runEnv });
    expect(tree.status).toBe(1);
    expect(tree.stdout).toBe('a.txt:1\n');
    expect(`${tree.stdout}${tree.stderr}`.includes(S1)).toBe(false);
    const bogus = spawnSync(process.execPath, [join(link, 'org-string-scan.mjs'), '--bogus'], { cwd: r.dir, encoding: 'utf8', env: runEnv });
    expect(bogus.status).toBe(1);
    expect(bogus.stderr).toContain('usage:');
  });

  posix('prints only the fixed message when startup throws', () => {
    const result = spawnSync(process.execPath, [join(here, 'org-string-scan.mjs'), '--tree'], { cwd: root, encoding: 'utf8', env: { ...process.env, ZANA_ORG_SCAN_PATTERNS: patternFile(`${S1}\n`), PATH: '/nonexistent' } });
    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`.includes(S1)).toBe(false);
    expect(result.stderr).not.toContain('at ');
  });
});

const posixOnly = process.platform === 'win32' ? describe.skip : describe;
posixOnly('path ordinals resolve to the matching path with the documented commands', () => {
  const resolveWith = (dir: string, listing: string, n: number) => execFileSync('sh', ['-c', `${listing} | tr '\\0' '\\n' | sed -n '${n}p'`], { cwd: dir, encoding: 'utf8' }).trim();
  const ordinalOf = (line: string) => Number(/#(\d+)/.exec(line)?.[1]);

  it('--tree: #N is the ls-tree -r -z HEAD position', async () => {
    const r = repo({ 'a.txt': 'x\n', [`d/${S2}-b.txt`]: 'y\n', 'z.txt': `${S1}\n`, [`${S2}-top.txt`]: `${S1}\n` });
    const c = capture();
    expect(await runCli(['--tree'], { cwd: r.dir, env: env(patternFile(`${S1}\n${S2}\n`)), io: c.io, runner: inline })).toBe(1);
    expect(leaked([...c.out, ...c.err])).toBe(false);
    const pathLines = c.out.filter((l) => l.startsWith('(path #'));
    expect(pathLines.length).toBe(2);
    const resolved = pathLines.map((l) => resolveWith(r.dir, 'git ls-tree -r -z --name-only HEAD', ordinalOf(l)));
    expect(resolved.sort()).toEqual([`${S2}-top.txt`, `d/${S2}-b.txt`].sort());
    const content = c.out.find((l) => l.startsWith('(path matched #'))!;
    expect(resolveWith(r.dir, 'git ls-tree -r -z --name-only HEAD', ordinalOf(content))).toBe(`${S2}-top.txt`);
    expect(c.out.some((l) => /^z\.txt:1$/.test(l))).toBe(true);
  });

  it('--worktree: #N is the ls-files -z position', async () => {
    const r = repo({ 'a.txt': 'x\n', [`${S2}-w.txt`]: 'y\n', 'b/c.txt': 'z\n' });
    const c = capture();
    expect(await runCli(['--worktree'], { cwd: r.dir, env: env(patternFile(`${S2}\n`)), io: c.io, runner: inline })).toBe(1);
    const line = c.out.find((l) => l.startsWith('(path #'))!;
    expect(leaked([...c.out, ...c.err])).toBe(false);
    expect(resolveWith(r.dir, 'git ls-files -z', ordinalOf(line))).toBe(`${S2}-w.txt`);
  });

  it('--range: <sha12> (path #N) matches the diff-tree changed-path list', async () => {
    const r = repo({ 'a.txt': 'x\n', 'keep.txt': 'k\n' });
    const base = r.git('rev-parse', 'HEAD');
    writeFileSync(join(r.dir, 'a0.txt'), 'new\n');
    mkdirSync(join(r.dir, 'm'));
    writeFileSync(join(r.dir, 'm', `${S2}-p.txt`), `${S1}\n`);
    writeFileSync(join(r.dir, 'zz.txt'), 'q\n');
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'many');
    const head = r.git('rev-parse', 'HEAD');
    const c = capture();
    expect(await runCli(['--range', `${base}..${head}`], { cwd: r.dir, env: env(patternFile(`${S1}\n${S2}\n`)), io: c.io, runner: inline })).toBe(1);
    expect(leaked([...c.out, ...c.err])).toBe(false);
    const sha = head.slice(0, 12);
    const pathLine = c.out.find((l) => l.startsWith(`${sha} (path #`))!;
    const contentLine = c.out.find((l) => l.startsWith(`${sha} (path matched #`))!;
    const cmd = `git diff-tree --no-commit-id --name-only -r -z --root -c -M ${sha}`;
    expect(resolveWith(r.dir, cmd, ordinalOf(pathLine))).toBe(`m/${S2}-p.txt`);
    expect(ordinalOf(contentLine)).toBe(ordinalOf(pathLine));
    expect(ordinalOf(pathLine)).toBe(2);
  });

  it('--range: evil-merge (path #N) resolves via diff-tree -c to the combined-changed path', async () => {
    const hot = `m/${S2}-p.txt`;
    const r = repo({ 'a-first.txt': 'base\n', [hot]: 'base\n', 'keep.txt': 'k\n' });
    const base = r.git('rev-parse', 'HEAD');
    const branch = r.git('rev-parse', '--abbrev-ref', 'HEAD');
    const edit = (tag: string, msg: string) => {
      writeFileSync(join(r.dir, 'a-first.txt'), `${tag}\n`);
      writeFileSync(join(r.dir, hot), `${tag}\n`);
      r.git('add', '-A');
      r.git('commit', '-q', '-m', msg);
    };
    r.git('checkout', '-q', '-b', 'side');
    edit('side', 'side');
    r.git('checkout', '-q', branch);
    edit('main', 'main');
    expect(() => r.git('merge', '-q', 'side')).toThrow();
    writeFileSync(join(r.dir, 'a-first.txt'), 'resolved clean\n');
    writeFileSync(join(r.dir, hot), `resolved ${S1}\n`);
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'merge');
    const head = r.git('rev-parse', 'HEAD');
    expect(r.git('rev-list', '--parents', '-n1', head).split(' ').length).toBe(3);
    const sha = head.slice(0, 12);
    const cmd = `git diff-tree --no-commit-id --name-only -r -z --root -c -M ${sha}`;
    const c = capture();
    expect(await runCli(['--range', `${base}..${head}`], { cwd: r.dir, env: env(patternFile(`${S1}\n${S2}\n`)), io: c.io, runner: inline })).toBe(1);
    expect(leaked([...c.out, ...c.err])).toBe(false);
    expect(c.out.join('\n').includes('m/')).toBe(false);
    const pathLine = c.out.find((l) => l.startsWith(`${sha} (path #`))!;
    const contentLine = c.out.find((l) => l.startsWith(`${sha} (path matched #`))!;
    expect(pathLine).toBeDefined();
    expect(contentLine).toBeDefined();
    expect(ordinalOf(pathLine)).toBe(2);
    expect(resolveWith(r.dir, cmd, ordinalOf(pathLine))).toBe(hot);
    expect(ordinalOf(contentLine)).toBe(ordinalOf(pathLine));
  });
});
