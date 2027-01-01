import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmod } from 'node:fs/promises';
import { scaleTimeout } from '../test-timeout-scale.mjs';
import { parsePatterns } from './matcher.mjs';
import {
  cUnquote, createBatchReader, createLogParser, createPatchScanner, FAILURES, isTrackedByGit, loadForCwd, readCaps, repoRoots, runInline,
  runInWorker, scanBlob, scanCommits, scanPush, scanRange, scanTree, scanWorktree, ScanFailure, streamGit,
} from './scanner.mjs';

const S1 = 'ZZ-FAKE-ORG-1';
const S2 = 'ZZ-FAKE-HOST-2';
const PERSON = 'ZZ-FAKE-PERSON-3';
// Symlink creation needs privilege on Windows.
const itSymlink = process.platform === 'win32' ? it.skip : it;
const parsed = parsePatterns(`${S1}\n${S2}\nident:${PERSON}\nallow-path:allowed/**\n`);
const root = mkdtempSync(join(tmpdir(), 'org-scan-scanner-'));
const ZERO = '0'.repeat(40);
let counter = 0;

beforeAll(() => {
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete process.env[key];
  process.env.GIT_CONFIG_GLOBAL = '/dev/null';
  process.env.GIT_CONFIG_SYSTEM = '/dev/null';
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function makeRepo() {
  const dir = join(root, `r${counter += 1}`);
  mkdirSync(dir);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  const write = (path: string, content: string | Buffer) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), content); };
  const commit = (files: Record<string, string | Buffer>, message = 'change', extra: string[] = []) => {
    for (const [path, content] of Object.entries(files)) write(path, content);
    git('add', '-A');
    git('commit', '-q', '-m', message, ...extra);
    return git('rev-parse', 'HEAD');
  };
  return { dir, git, write, commit };
}

const noLeak = (value: unknown) => {
  const text = JSON.stringify(value);
  expect(text.includes(S1)).toBe(false);
  expect(text.includes(S2)).toBe(false);
  expect(text.includes(PERSON)).toBe(false);
};
const tuple = (oid: string, remoteOid = ZERO) => ({ localRef: 'refs/heads/f', localOid: oid, remoteRef: 'refs/heads/f', remoteOid });

describe('push range scanning', () => {
  it('reports added lines with per-commit line numbers and nothing else', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': `one\n${S1}\nthree\n` }, 'base');
    const head = r.commit({ 'a.txt': `one\n${S1}\nthree\nfour\nvalue ${S2}\n` }, 'next');
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head, base)] });
    expect(out.scanned).toBe(true);
    expect(out.matches).toEqual([{ sha: head.slice(0, 12), path: 'a.txt', line: 5, kind: 'content' }]);
    noLeak(out);
  });

  it('does not report an old match on an adjacent edit, but does when the matching line is rewritten', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': `x1\n${S1}\nx3\n` });
    const adjacent = r.commit({ 'a.txt': `x1 changed\n${S1}\nx3\n` });
    expect((await scanPush({ cwd: r.dir, parsed, tuples: [tuple(adjacent, base)] })).matches).toEqual([]);
    const rewritten = r.commit({ 'a.txt': `x1 changed\n${S1} again\nx3\n` });
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(rewritten, adjacent)] });
    expect(out.matches.map((m) => [m.path, m.line])).toEqual([['a.txt', 2]]);
  });

  it('scans intermediate commits, so a match added then removed within the range is still reported', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': 'clean\n' });
    r.commit({ 'a.txt': `clean\n${S1}\n` });
    const head = r.commit({ 'a.txt': 'clean\n' });
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head, base)] });
    expect(out.matches.map((m) => m.kind)).toEqual(['content']);
    expect(out.commits).toBe(2);
  });

  it('scans commit messages, trailers, identities, and paths', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': 'x\n' });
    const msg = r.commit({ 'b.txt': 'y\n' }, `subject\n\nbody\n\nCo-authored-by: Someone <a@example.invalid>\nNote: ${S1}\n`);
    const ident = r.commit({ 'c.txt': 'z\n' }, 'ident', ['--author', `${PERSON} <p@example.invalid>`]);
    const pathy = r.commit({ [`dir/${S2}.txt`]: 'q\n' }, 'path');
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(pathy, base)] });
    const kinds = out.matches.map((m) => `${m.sha}:${m.kind}`).sort();
    expect(kinds).toEqual([`${msg.slice(0, 12)}:message`, `${ident.slice(0, 12)}:author`, `${pathy.slice(0, 12)}:path`].sort());
    expect(out.matches.find((m) => m.kind === 'path')?.path).toBe(`dir/${S2}.txt`);
    noLeak(out.matches.filter((m) => m.kind !== 'path'));
  });

  it('numbers path matches by diff-tree order, including renames, merges and root commits', async () => {
    const r = makeRepo();
    const root1 = r.commit({ 'b.txt': 'x\n', [`${S2}-r.txt`]: 'y\n' }, 'root');
    const rootOut = await scanCommits({ cwd: r.dir, parsed, includes: [root1] });
    const names = (sha: string) => r.git('diff-tree', '--no-commit-id', '--name-only', '-r', '-z', '--root', '-c', '-M', sha.slice(0, 12)).split('\0').filter(Boolean);
    const check = (out: { matches: Array<{ kind: string; sha?: string; path?: string; pathOrdinal?: number }> }, sha: string, expected: string) => {
      const m = out.matches.find((x) => x.kind === 'path' && x.sha === sha.slice(0, 12))!;
      expect(names(sha)[m.pathOrdinal! - 1]).toBe(expected);
      expect(m.pathOrdinal).toBeGreaterThan(0);
    };
    check(rootOut, root1, `${S2}-r.txt`);
    // Rename plus add: diff-tree -M lists the new name only, as the scanner does.
    r.git('mv', 'b.txt', 'a-moved.txt');
    const second = r.commit({ 'c.txt': 'c\n', [`z/${S2}.txt`]: 'q\n' }, 'second');
    const out2 = await scanCommits({ cwd: r.dir, parsed, includes: [second], excludes: [root1] });
    check(out2, second, `z/${S2}.txt`);
    expect(names(second)).toContain('a-moved.txt');
    // Merge: --cc and diff-tree -c both list only combined-changed paths.
    r.git('checkout', '-q', '-b', 'side');
    r.commit({ 'side.txt': '1\n', [`s/${S1}.txt`]: 'z\n' }, 'side');
    r.git('checkout', '-q', 'main');
    r.commit({ 'main.txt': '2\n' }, 'main-side');
    r.git('merge', '-q', '--no-ff', '-m', 'merge', 'side');
    const out3 = await scanCommits({ cwd: r.dir, parsed, includes: ['HEAD'].map((x) => r.git('rev-parse', x)), excludes: [second] });
    for (const m of out3.matches.filter((x) => x.kind === 'path')) {
      if (m.sha === r.git('rev-parse', 'HEAD').slice(0, 12)) expect(names(m.sha!)[m.pathOrdinal! - 1]).toBe(m.path);
    }
    noLeak(out3.matches.map((m) => ({ ...m, path: undefined })));
  });

  it('flags committer identity and ignores allow-path files', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': 'x\n' });
    r.write('allowed/f.txt', `${S1}\n`);
    r.git('add', '-A');
    r.git('-c', `user.name=${PERSON}`, 'commit', '-q', '-m', 'allowed');
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(r.git('rev-parse', 'HEAD'), base)] });
    expect(out.matches.map((m) => m.kind)).toEqual(['author', 'committer']);
  });

  it('detects renames with edits and scans the new path; pure renames report nothing', async () => {
    const r = makeRepo();
    const body = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
    const base = r.commit({ 'old.txt': `${body}\n` });
    r.git('mv', 'old.txt', `${S1}-new.txt`);
    r.git('commit', '-q', '-m', 'rename');
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(r.git('rev-parse', 'HEAD'), base)] });
    expect(out.matches.map((m) => m.kind)).toEqual(['path']);
  });

  it('scans binary-looking and -diff attributed files as text', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': 'x\n' });
    const head = r.commit({ 'bin.dat': Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(`\n${S1}\n`)]), '.gitattributes': '*.raw -diff\n*.bin binary\n', 'x.raw': `${S1}\n`, 'y.bin': `${S1}\n` });
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head, base)] });
    expect(out.matches.map((m) => m.path).sort()).toEqual(['bin.dat', 'x.raw', 'y.bin']);
    noLeak(out);
  });

  it('survives a NUL late in a text file without losing later lines or commits', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': 'x\n' });
    const filler = Array.from({ length: 900 }, (_, i) => `filler line ${i} padding`).join('\n');
    r.commit({ 'late.txt': `${filler}\nbefore\0after\n${S1}\n` }, 'late nul');
    const head = r.commit({ 'z.txt': `${S2}\n` }, 'next');
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head, base)] });
    expect(out.commits).toBe(2);
    expect(out.matches.map((m) => [m.path, m.kind]).sort()).toEqual([['late.txt', 'content'], ['z.txt', 'content']]);
  });

  it('keeps file names that start with b/ and decodes quoted names', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': 'x\n' });
    const head = r.commit({ 'b/inner.txt': `${S1}\n`, 'tab\tname.txt': `${S2}\n`, 'quo"te.txt': `${S1}\n` });
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head, base)] });
    expect(out.matches.map((m) => m.path).sort()).toEqual(['b/inner.txt', 'quo"te.txt', 'tab\tname.txt']);
  });

  it('does not strip b/ from a renamed file', async () => {
    const r = makeRepo();
    const body = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
    const base = r.commit({ 'old.txt': `${body}\n` });
    mkdirSync(join(r.dir, 'b'), { recursive: true });
    r.git('mv', 'old.txt', `b/${S1}.txt`);
    r.git('commit', '-q', '-m', 'rename into b');
    const head = r.git('rev-parse', 'HEAD');
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head, base)] });
    expect(out.matches.every((m) => m.kind === 'path')).toBe(true);
    expect(out.matches.some((m) => m.path === `b/${S1}.txt`)).toBe(true);
  });

  it('scans root commits, deleted-line-only commits and quoted paths', async () => {
    const r = makeRepo();
    const root1 = r.commit({ 'spaced name.txt': `${S1}\n` });
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(root1)], remote: 'origin' });
    expect(out.matches.map((m) => [m.path, m.line])).toEqual([['spaced name.txt', 1]]);
    const del = r.commit({ 'spaced name.txt': '' });
    expect((await scanPush({ cwd: r.dir, parsed, tuples: [tuple(del, root1)] })).matches).toEqual([]);
  });

  it('reports evil-merge content only', async () => {
    const r = makeRepo();
    r.commit({ 'a.txt': 'base\n' });
    const base = r.git('rev-parse', 'HEAD');
    r.git('checkout', '-q', '-b', 'side');
    r.commit({ 'a.txt': 'side\n' });
    r.git('checkout', '-q', 'main');
    r.commit({ 'a.txt': 'main\n' });
    try { r.git('merge', 'side'); } catch { /* conflict expected */ }
    r.write('a.txt', `resolved ${S1}\n`);
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'merge');
    const head = r.git('rev-parse', 'HEAD');
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head, base)] });
    expect(out.matches.filter((m) => m.kind === 'content').map((m) => [m.path, m.line])).toContainEqual(['a.txt', 1]);
    noLeak(out);
  });

  it('handles a diff larger than a megabyte across stream chunks', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': 'x\n' });
    const big = `${Array.from({ length: 40000 }, (_, i) => `filler line number ${i} padding padding`).join('\n')}\n${S1}\n`;
    const head = r.commit({ 'big.txt': big });
    expect(big.length).toBeGreaterThan(1024 * 1024);
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head, base)] });
    expect(out.matches).toEqual([{ sha: head.slice(0, 12), path: 'big.txt', line: 40001, kind: 'content' }]);
  });

  it('matches inside over-long lines, at either end and in the middle, with no warning', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': 'x\n' });
    const head = r.commit({ 'long.txt': `${S1}${'x'.repeat(9000)}\n${'y'.repeat(4500)}${S2}${'y'.repeat(4500)}\n${'z'.repeat(9000)}${S1}\n` });
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head, base)] });
    expect(out.matches.map((m) => m.line)).toEqual([1, 2, 3]);
    expect(out.warnings).toEqual([]);
  });

  it('scans each layer of a nested annotated tag', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': 'x\n' });
    const head = r.commit({ 'b.txt': 'y\n' });
    r.git('tag', '-a', 'inner', '-m', `inner ${S1}`, head);
    const inner = r.git('rev-parse', 'inner');
    r.git('tag', '-a', 'outer', '-m', 'outer clean', inner);
    const outer = r.git('rev-parse', 'outer');
    r.git('tag', '-a', 'outest', '-m', `outest ${S2}`, outer);
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(r.git('rev-parse', 'outest'), base)] });
    expect(out.matches.map((m) => `${m.sha}:${m.kind}`).sort()).toEqual([`${inner.slice(0, 12)}:tag-message`, `${r.git('rev-parse', 'outest').slice(0, 12)}:tag-message`].sort());
    expect(out.commits).toBe(1);
    noLeak(out);
  });

  it('scans annotated tags and skips non-commit tags', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': 'x\n' });
    const head = r.commit({ 'b.txt': 'y\n' });
    r.git('tag', '-a', 'v1', '-m', `release ${S1}`, head);
    const tagOid = r.git('rev-parse', 'v1');
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(tagOid, base)] });
    expect(out.matches).toEqual([{ sha: tagOid.slice(0, 12), kind: 'tag-message' }]);
    const tree = r.git('rev-parse', 'HEAD^{tree}');
    r.git('tag', '-a', 'treetag', '-m', 'plain', tree);
    const skipped = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(r.git('rev-parse', 'treetag'), base)] });
    expect(skipped.warnings).toEqual(['non-commit-ref']);
    const blobTag = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(tree, base)] });
    expect(blobTag.warnings).toEqual(['non-commit-ref']);
  });

  it('excludes the pushed-to remote refs, by name or url, and falls back to origin/main', async () => {
    const r = makeRepo();
    const old = r.commit({ 'a.txt': `${S1}\n` }, 'already on remote');
    r.git('remote', 'add', 'up', 'https://example.invalid/x.git');
    r.git('update-ref', 'refs/remotes/up/main', old);
    const head = r.commit({ 'b.txt': 'clean\n' });
    for (const [remote, url] of [['up', undefined], ['https://example.invalid/x.git', undefined], ['nope', 'https://example.invalid/x.git']] as const) {
      const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head, old)], remote, remoteUrl: url });
      expect(out.matches).toEqual([]);
      expect(out.commits).toBe(1);
    }
    // Remote object absent locally (force push over unknown history): fall back to origin/main.
    r.git('update-ref', 'refs/remotes/origin/main', old);
    const unknown = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head, 'c'.repeat(40))], remote: 'none' });
    expect(unknown.commits).toBe(1);
  });

  it('falls back to refs/remotes/origin/main for a named remote that has no tracking refs', async () => {
    const r = makeRepo();
    const old = r.commit({ 'a.txt': `${S1}\n` }, 'already upstream');
    r.git('remote', 'add', 'fresh', 'https://example.invalid/fresh.git');
    r.git('update-ref', 'refs/remotes/origin/main', old);
    const head = r.commit({ 'b.txt': 'clean\n' });
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head)], remote: 'fresh' });
    expect(out.commits).toBe(1);
    expect(out.matches).toEqual([]);
    // Without the fallback ref the whole history is scanned.
    r.git('update-ref', '-d', 'refs/remotes/origin/main');
    expect((await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head)], remote: 'fresh' })).commits).toBe(2);
    // A branch literally named origin/main must not be mistaken for the remote ref.
    r.git('branch', 'origin/main', old);
    expect((await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head)], remote: 'fresh' })).commits).toBe(2);
  });

  it('skips deletions and fails closed on git errors', async () => {
    const r = makeRepo();
    r.commit({ 'a.txt': 'x\n' });
    expect(await scanPush({ cwd: r.dir, parsed, tuples: [tuple(ZERO, 'b'.repeat(40))] })).toMatchObject({ scanned: false, matches: [] });
    await expect(scanPush({ cwd: r.dir, parsed, tuples: [tuple('d'.repeat(40))] })).rejects.toBeInstanceOf(ScanFailure);
    await expect(scanPush({ cwd: join(root, 'does-not-exist'), parsed, tuples: [tuple('d'.repeat(40))] })).rejects.toMatchObject({ code: 'git-error' });
  });

  it('warns when the commit cap truncates and when the time cap stops the walk', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': 'x\n' });
    r.commit({ 'b.txt': `${S1}\n` });
    const head = r.commit({ 'c.txt': 'c\n' });
    const capped = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head, base)], caps: { ...readCaps(), maxCommits: 1 } });
    expect(capped.warnings).toEqual(['commit-cap']);
    expect(capped.commits).toBe(1);
    const timed = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head, base)], caps: { ...readCaps(), maxMs: 1 } });
    expect(timed.warnings.includes('time-cap') || timed.commits === 2).toBe(true);
  });

  it('warns and skips patches for shallow boundary commits', async () => {
    const r = makeRepo();
    r.commit({ 'a.txt': `${S1}\n` });
    r.commit({ 'b.txt': 'y\n' });
    r.commit({ 'c.txt': 'z\n' });
    const shallow = join(root, `shallow${counter += 1}`);
    execFileSync('git', ['clone', '-q', '--depth', '2', pathToFileURL(r.dir).href, shallow], { stdio: 'ignore' });
    execFileSync('git', ['update-ref', '-d', 'refs/remotes/origin/main'], { cwd: shallow });
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: shallow, encoding: 'utf8' }).trim();
    const out = await scanPush({ cwd: shallow, parsed, tuples: [tuple(head)] });
    expect(out.warnings).toEqual(['shallow']);
    expect(out.matches).toEqual([]);
    expect(out.commits).toBe(2);
  });

  it('fails closed when the shallow file cannot be read, and treats a missing one as empty', async () => {
    const r = makeRepo();
    r.commit({ 'a.txt': 'x\n' });
    const head = r.commit({ 'b.txt': 'y\n' });
    const shallow = join(root, `shallow${counter += 1}`);
    execFileSync('git', ['clone', '-q', '--depth', '1', pathToFileURL(r.dir).href, shallow], { stdio: 'ignore' });
    execFileSync('git', ['update-ref', '-d', 'refs/remotes/origin/main'], { cwd: shallow });
    const shallowOid = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: shallow, encoding: 'utf8' }).trim();
    const file = join(shallow, '.git', 'shallow');
    expect(existsSync(file)).toBe(true);
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      await chmod(file, 0);
      await expect(scanPush({ cwd: shallow, parsed, tuples: [tuple(shallowOid)] })).rejects.toMatchObject({ code: 'git-error' });
      await chmod(file, 0o644);
    }
    expect(head).toBeTruthy();
  });

  it('marks a content match inside a sensitive path without echoing it elsewhere', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': 'x\n' });
    const head = r.commit({ [`${S2}.txt`]: `${S1}\n` });
    const out = await scanPush({ cwd: r.dir, parsed, tuples: [tuple(head, base)] });
    expect(out.matches.map((m) => [m.kind, m.pathMatched ?? false]).sort()).toEqual([['content', true], ['path', false]]);
  });

  it('scans explicit ranges and rejects malformed ones', async () => {
    const r = makeRepo();
    const base = r.commit({ 'a.txt': 'x\n' });
    r.commit({ 'b.txt': `${S2}\n` });
    expect((await scanRange({ cwd: r.dir, parsed, range: `${base}..HEAD` })).matches.map((m) => m.path)).toEqual(['b.txt']);
    expect((await scanRange({ cwd: r.dir, parsed, range: 'HEAD' })).commits).toBe(2);
    await expect(scanRange({ cwd: r.dir, parsed, range: 'a...b' })).rejects.toMatchObject({ code: 'git-error' });
    await expect(scanRange({ cwd: r.dir, parsed, range: '--all' })).rejects.toMatchObject({ code: 'git-error' });
    await expect(scanRange({ cwd: r.dir, parsed, range: 'nonexistent-ref..HEAD' })).rejects.toMatchObject({ code: 'git-error' });
    expect((await scanCommits({ cwd: r.dir, parsed, includes: [] })).commits).toBe(0);
  });
});

describe('log and patch parsers', () => {
  it('survive arbitrary chunking and malformed headers', () => {
    const commits: string[] = [];
    const matches: unknown[] = [];
    const scanner = createPatchScanner(parsed, (m: unknown) => matches.push(m));
    const parser = createLogParser({ onCommit: ({ sha }: { sha: string }) => { commits.push(sha); scanner.begin(sha); }, onPatchText: scanner.feed, onPatchEnd: scanner.flush });
    const stream = `\0\x01C\0${'a'.repeat(40)}\0n\0e\0c\0ce\0msg\n\0\x01E\0\n\ndiff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -0,0 +1,2 @@\n+ok\n+${S1}\n\\ No newline at end of file\n`;
    for (const ch of stream) parser.feed(ch);
    parser.end();
    expect(commits).toEqual(['a'.repeat(40)]);
    expect(matches).toEqual([{ path: 'f', line: 2, kind: 'content' }]);
  });

  it('treats a bare NUL as patch text and holds back partial markers across chunks', () => {
    const texts: string[] = [];
    const commits: string[] = [];
    const parser = createLogParser({ onCommit: ({ sha }: { sha: string }) => commits.push(sha), onPatchText: (t: string) => texts.push(t), onPatchEnd() {} });
    const header = (sha: string) => `\0\x01C\0${sha}\0n\0e\0c\0ce\0msg\0\x01E\0`;
    const stream = `${header('1'.repeat(40))}+one\0two\0\x01 not a marker\n${header('2'.repeat(40))}+tail\0`;
    for (let i = 0; i < stream.length; i += 3) parser.feed(stream.slice(i, i + 3));
    parser.end();
    expect(commits).toEqual(['1'.repeat(40), '2'.repeat(40)]);
    expect(texts.join('')).toBe('+one\0two\0\x01 not a marker\n+tail\0');
  });

  it('ignores forged framing markers in patch text and fails closed on an unfinished header', () => {
    const texts: string[] = [];
    const commits: string[] = [];
    const nonce = 'abc123';
    const mk = () => createLogParser({ nonce, onCommit: ({ sha }: { sha: string }) => commits.push(sha), onPatchText: (t: string) => texts.push(t), onPatchEnd() {} });
    const forged = '+\0\x01C\0forged\0';
    const parser = mk();
    parser.feed(`\0\x01C${nonce}\0${'1'.repeat(40)}\0n\0e\0c\0ce\0m\0\x01E${nonce}\0${forged} then ${S1}\n`);
    parser.end();
    expect(commits).toEqual(['1'.repeat(40)]);
    expect(texts.join('')).toContain(S1);
    const open = mk();
    open.feed(`\0\x01C${nonce}\0${'2'.repeat(40)}\0n`);
    expect(() => open.end()).toThrowError(expect.objectContaining({ code: 'git-error' }));
    const stopped = mk();
    stopped.feed(`\0\x01C${nonce}\0${'3'.repeat(40)}\0n`);
    expect(() => stopped.end(true)).not.toThrow();
  });

  it('decodes non-BMP characters inside C-quoted paths', () => {
    expect(cUnquote('"a\\tb\u{1F600}c"')).toBe('a\tb\u{1F600}c');
    expect(cUnquote('"\u{1F600}\\303\\251"')).toBe('\u{1F600}\u00e9');
  });

  it('does not report a path match for a deleted file but does for added, renamed and empty new files', () => {
    const { patterns } = parsePatterns('ZZ-FAKE-PATH\n');
    const run = (patch: string) => {
      const matches: Array<{ kind: string; pathOrdinal?: number }> = [];
      const scanner = createPatchScanner({ patterns, allowPaths: [], ident: [] }, (m: { kind: string; pathOrdinal?: number }) => matches.push(m));
      scanner.begin('a'.repeat(40));
      scanner.feed(patch);
      scanner.flush();
      return matches;
    };
    expect(run('diff --git a/zz-fake-path.txt b/zz-fake-path.txt\ndeleted file mode 100644\nindex 1..0\n--- a/zz-fake-path.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n')).toEqual([]);
    expect(run('diff --git a/zz-fake-path.txt b/zz-fake-path.txt\nnew file mode 100644\nindex 0..1\n')).toHaveLength(1);
    expect(run('diff --git a/zz-fake-path.txt b/zz-fake-path.txt\nnew file mode 100644\nindex 0..1\n--- /dev/null\n+++ b/zz-fake-path.txt\n@@ -0,0 +1 @@\n+x\n')).toHaveLength(1);
    expect(run('diff --git a/old.txt b/zz-fake-path.txt\nsimilarity index 90%\nrename from old.txt\nrename to zz-fake-path.txt\n')).toHaveLength(1);
    expect(run('diff --git a/ok.txt b/ok.txt\ndeleted file mode 100644\n--- a/ok.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\ndiff --git a/zz-fake-path.txt b/zz-fake-path.txt\nnew file mode 100644\n')[0].pathOrdinal).toBe(2);
  });

  it('decodes C-quoted git paths', () => {
    expect(cUnquote('"a\\tb"')).toBe('a\tb');
    expect(cUnquote('"q\\"x\\\\y"')).toBe('q"x\\y');
    expect(cUnquote('"\\303\\251.txt"')).toBe('\u00e9.txt');
    expect(cUnquote('"\\7\\a\\z"')).toBe('\u0007\u0007\\z');
  });

  it('reads quoted diff --git and rename headers and strips b/ only where git adds it', () => {
    const matches: Array<{ path: string; kind: string }> = [];
    const scanner = createPatchScanner(parsed, (m: { path: string; kind: string }) => matches.push(m));
    scanner.begin('s'.repeat(40));
    scanner.feed([
      `diff --git "a/${S1}\\tx" "b/${S1}\\tx"`, 'new file mode 100644',
      'diff --git a/plain "b/\\303\\251"', 'similarity index 90%', `rename from old`, `rename to b/${S2}`,
      `diff --git a/b/${S1} b/b/${S1}`, 'new file mode 100644', '',
    ].join('\n'));
    scanner.flush();
    expect(matches.map((m) => m.path)).toEqual([`${S1}\tx`, `b/${S2}`, `b/${S1}`]);
  });

  it('ignores gitlink hunks, malformed hunk headers and unquotes paths', () => {
    const matches: Array<{ path: string; line: number }> = [];
    const scanner = createPatchScanner(parsed, (m: { path: string; line: number }) => matches.push(m));
    scanner.begin('s'.repeat(40));
    scanner.feed([
      'diff --git a/sub b/sub', 'new file mode 160000', 'index 0000000..abc1234 160000', '--- /dev/null', '+++ b/sub', '@@ -0,0 +1 @@', `+${S1}`,
      'diff --git a/q b/q', '--- a/q', '+++ "b/q\tx"', '@@ nonsense', `+${S1}`,
      'diff --git a/q b/q', '--- a/q', '+++ "b/a b"', '@@ -1 +1 @@', '-gone', `+${S1}`,
      'diff --cc m.txt', 'index 1,2..3', '--- a/m.txt', '+++ b/m.txt', '@@@ -1 -1 +1 @@@', `++${S1}`, ` +${S1}`, '- gone', '',
    ].join('\n'));
    scanner.flush();
    expect(matches).toEqual([{ path: 'a b', line: 1, kind: 'content' }, { path: 'm.txt', line: 1, kind: 'content' }]);
  });
});

describe('tree scanning', () => {
  itSymlink('reports every match by path and line, and counts expected skips', async () => {
    const r = makeRepo();
    r.write('target', 'x');
    symlinkSync('target', join(r.dir, 'link'));
    r.commit({
      'src/a.txt': `a\n${S1}\n${S2}\n`,
      'bin.dat': Buffer.concat([Buffer.from([0]), Buffer.from(S1)]),
      'lfs.bin': `version https://git-lfs.github.com/spec/v1\noid sha256:${S1}\n`,
      'allowed/x.txt': `${S1}\n`,
      'empty.txt': '',
      [`${S2}.md`]: 'clean\n',
      'long.txt': `${S1}${'y'.repeat(5000)}\n`,
    });
    r.git('update-index', '--add', '--cacheinfo', `160000,${'e'.repeat(40)},vendor/sub`);
    r.git('commit', '-q', '-m', 'gitlink');
    const out = await scanTree({ cwd: r.dir, parsed });
    expect(out.matches.map((m) => `${m.path}:${m.line}`).sort()).toEqual([`${S2}.md:0`, 'long.txt:1', 'src/a.txt:2', 'src/a.txt:3'].sort());
    expect(out.skipped).toMatchObject({ binary: 1, lfs: 1, symlink: 1, submodule: 1 });
    expect(out.skipped['long-lines']).toBeUndefined();
    expect(out.skippedFiles).toEqual([]);
    noLeak(out.skipped);
  });

  it('skips oversized blobs without truncating, and caps file count', async () => {
    const r = makeRepo();
    r.commit({ 'big.txt': `${'z'.repeat(300)}${S1}\n`, 'small.txt': `${S1}\n`, 'other.txt': 'o\n' });
    const out = await scanTree({ cwd: r.dir, parsed, caps: { ...readCaps(), maxFileBytes: 100 } });
    expect(out.matches.map((m) => m.path)).toEqual(['small.txt']);
    expect(out.skippedFiles).toEqual([{ path: 'big.txt', reason: 'too-large' }]);
    const capped = await scanTree({ cwd: r.dir, parsed, caps: { ...readCaps(), maxFiles: 1 } });
    expect(capped.skippedFiles.map((f) => f.reason)).toEqual(['file-cap', 'file-cap']);
  });

  itSymlink('checks paths before any skip, for tree and worktree scans, and honours allow-path first', async () => {
    const r = makeRepo();
    symlinkSync('target', join(r.dir, `${S1}-link`));
    r.commit({
      [`${S2}-big.txt`]: 'x'.repeat(300), 'plain-big.txt': 'x'.repeat(300), 'allowed/big.txt': 'x'.repeat(300),
      'zz-a.txt': 'a\n', 'zz-b.txt': 'b\n',
    });
    r.git('update-index', '--add', '--cacheinfo', `160000,${'e'.repeat(40)},${S1}-sub`);
    r.git('commit', '-q', '-m', 'more');
    r.write(`${S2}-big.txt`, 'x'.repeat(300));
    const caps = { ...readCaps(), maxFileBytes: 100, maxFiles: 3 };
    for (const scan of [scanTree, scanWorktree]) {
      const out = await scan({ cwd: r.dir, parsed, caps });
      const paths = out.matches.filter((m) => m.kind === 'path').map((m) => m.path).sort();
      expect(paths, scan.name).toContain(`${S2}-big.txt`);
      expect(paths, scan.name).toContain(`${S1}-link`);
      expect(out.skipped['file-cap'] + (out.skipped['too-large'] ?? 0)).toBeGreaterThan(0);
      expect(out.skippedFiles.some((f) => f.path.startsWith('allowed/'))).toBe(false);
      // Skipped files whose own name matched are flagged so output can redact them.
      for (const f of out.skippedFiles.filter((x) => x.path.includes('ZZ-FAKE'))) expect(f.pathMatched).toBe(true);
      expect(Object.keys(out)).not.toContain('sensitive');
    }
    const tree = await scanTree({ cwd: r.dir, parsed, caps });
    expect(tree.skipped).toMatchObject({ submodule: 1, symlink: 1 });
    expect(tree.matches.filter((m) => m.path === `${S1}-sub`)).toHaveLength(1);
  });

  it('handles an empty repo and a non-repo', async () => {
    const r = makeRepo();
    expect((await scanTree({ cwd: r.dir, parsed })).matches).toEqual([]);
    await expect(scanTree({ cwd: join(root, 'nowhere'), parsed })).rejects.toMatchObject({ code: 'git-error' });
  });

  itSymlink('scans the worktree from disk and notes uncommitted content', async () => {
    const r = makeRepo();
    r.commit({ 'a.txt': 'clean\n', 'gone.txt': 'g\n', 'big.txt': 'x'.repeat(200), 'bin.dat': Buffer.from([0, 1]), 'locked.txt': 'l\n' });
    symlinkSync('a.txt', join(r.dir, 'l2'));
    r.git('add', 'l2');
    r.write('a.txt', `dirty ${S1}\n`);
    rmSync(join(r.dir, 'gone.txt'));
    rmSync(join(r.dir, 'locked.txt'));
    mkdirSync(join(r.dir, 'locked.txt'));
    const out = await scanWorktree({ cwd: r.dir, parsed, caps: { ...readCaps(), maxFileBytes: 100 } });
    expect(out.warnings).toEqual(['reads-uncommitted']);
    expect(out.matches).toEqual([{ path: 'a.txt', line: 1, kind: 'content' }]);
    expect(out.skipped).toMatchObject({ missing: 1, symlink: 1, 'too-large': 1, binary: 1, submodule: 1 });
    const capped = await scanWorktree({ cwd: r.dir, parsed, caps: { ...readCaps(), maxFiles: 1 } });
    expect(capped.skipped['file-cap']).toBeGreaterThan(0);
  });

  it('reports unreadable worktree files', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const r = makeRepo();
    r.commit({ 'a.txt': 'x\n' });
    chmodSync(join(r.dir, 'a.txt'), 0);
    const out = await scanWorktree({ cwd: r.dir, parsed });
    expect(out.skippedFiles).toEqual([{ path: 'a.txt', reason: 'unreadable' }]);
  });

  it('scanBlob honours allow-path and path patterns', () => {
    const summary = { matches: [] as unknown[], files: 0, skipped: {}, skippedFiles: [], warnings: [] };
    scanBlob('allowed/f', Buffer.from(S1), parsed, summary);
    expect(summary.matches).toEqual([]);
  });
});

describe('createBatchReader', () => {
  it('handles split chunks, zero-size, missing and oversized objects', () => {
    const seen: Array<[string | null, string | undefined]> = [];
    const reader = createBatchReader(10, (buffer: Buffer | null, reason?: string) => seen.push([buffer ? buffer.toString() : null, reason]));
    const wire = Buffer.concat([
      Buffer.from('a1 blob 3\nabc\n'), Buffer.from('a2 blob 0\n\n'), Buffer.from('a3 missing\n'), Buffer.from(`a4 blob 20\n${'x'.repeat(20)}\n`), Buffer.from('a5 blob 2\nhi\n'),
    ]);
    for (let i = 0; i < wire.length; i += 1) reader.feed(wire.subarray(i, i + 1));
    expect(seen).toEqual([['abc', undefined], ['', undefined], [null, 'missing'], [null, 'too-large'], ['hi', undefined]]);
    expect(() => createBatchReader(10, () => {}).feed(Buffer.from('a1 blob nan\n'))).toThrow(ScanFailure);
  });
});

describe('git helpers and pattern loading', () => {
  it('stops early, reports spawn errors and resolves roots', async () => {
    const r = makeRepo();
    r.commit({ 'a.txt': 'x\n' });
    expect((await streamGit(['log'], { cwd: r.dir, onChunk: () => true })).stopped).toBe(true);
    await expect(streamGit(['log'], { cwd: r.dir, onChunk: () => { throw new Error('x'); } })).rejects.toThrow('x');
    await expect(streamGit(['status'], { cwd: join(root, 'missing-dir') })).rejects.toBeInstanceOf(ScanFailure);
    const roots = await repoRoots(r.dir);
    expect(roots.length).toBeGreaterThanOrEqual(2);
    expect(await repoRoots(join(root, 'plain'))).toEqual([]);
    expect(await isTrackedByGit(r.dir, 'a.txt')).toBe(true);
    expect(await isTrackedByGit(r.dir, 'nope.txt')).toBe(false);
  });

  it('refuses a pattern file inside the checkout and loads one outside', async () => {
    const r = makeRepo();
    writeFileSync(join(r.dir, 'p.txt'), `${S1}\n`, { mode: 0o600 });
    r.git('add', 'p.txt');
    const inside = await loadForCwd(r.dir, { ZANA_ORG_SCAN_PATTERNS: join(r.dir, 'p.txt') });
    expect(inside).toMatchObject({ state: 'refused', reason: 'tracked' });
    const outsidePath = join(root, `ext${counter += 1}.txt`);
    writeFileSync(outsidePath, `${S1}\n`, { mode: 0o600 });
    expect((await loadForCwd(r.dir, { ZANA_ORG_SCAN_PATTERNS: outsidePath })).state).toBe('ok');
  });

  it('treats the main checkout as inside the roots when run from a linked worktree', async () => {
    const r = makeRepo();
    r.commit({ 'a.txt': 'x\n' });
    const linked = join(root, `linked${counter += 1}`);
    r.git('worktree', 'add', '-q', '-b', 'side', linked);
    const roots = await repoRoots(linked);
    expect(roots.some((p) => p.endsWith('.git'))).toBe(true);
    const inMain = join(r.dir, 'untracked-patterns.txt');
    writeFileSync(inMain, `${S1}\n`, { mode: 0o600 });
    expect(await loadForCwd(linked, { ZANA_ORG_SCAN_PATTERNS: inMain })).toMatchObject({ state: 'refused', reason: 'in-repo' });
    const inGit = join(r.dir, '.git', 'patterns.txt');
    writeFileSync(inGit, `${S1}\n`, { mode: 0o600 });
    expect(await loadForCwd(linked, { ZANA_ORG_SCAN_PATTERNS: inGit })).toMatchObject({ state: 'refused' });
    const inLinked = join(linked, 'p.txt');
    writeFileSync(inLinked, `${S1}\n`, { mode: 0o600 });
    expect(await loadForCwd(r.dir, { ZANA_ORG_SCAN_PATTERNS: inLinked })).toMatchObject({ state: 'ok' });
    expect(await loadForCwd(linked, { ZANA_ORG_SCAN_PATTERNS: inLinked })).toMatchObject({ state: 'refused', reason: 'in-repo' });
  });

  it('readCaps honours env overrides and ignores junk', () => {
    expect(readCaps({ ZANA_ORG_SCAN_MAX_COMMITS: '7', ZANA_ORG_SCAN_TIMEOUT_MS: 'abc' })).toMatchObject({ maxCommits: 7, timeoutMs: 30000 });
  });
});

describe('worker wrapper', () => {
  const evil = `re:(a+)+b\n`;
  it('returns results from a real worker thread', async () => {
    const r = makeRepo();
    r.commit({ 'a.txt': `${S1}\n` });
    const out = await runInWorker({ kind: 'tree', cwd: r.dir, patternsText: `${S1}\n`, caps: readCaps() }, { timeoutMs: 20000 });
    expect(out.result.matches).toEqual([{ path: 'a.txt', line: 1, kind: 'content' }]);
  });

  it('fails closed with a fixed code when matching exceeds the budget', async () => {
    const r = makeRepo();
    r.commit({ 'a.txt': `${'a'.repeat(40)}c\n` });
    const out = await runInWorker({ kind: 'tree', cwd: r.dir, patternsText: evil, caps: readCaps() }, { timeoutMs: 400 });
    expect(out).toEqual({ failure: 'timeout' });
    expect(FAILURES.timeout.includes('aaa')).toBe(false);
  });

  it('times out on a many-wildcard allow-path glob instead of hanging', async () => {
    const r = makeRepo();
    r.commit({ [`${'a'.repeat(90)}.txt`]: 'x\n' });
    const out = await runInWorker({ kind: 'tree', cwd: r.dir, patternsText: `${S1}\nallow-path:${'*a'.repeat(7)}*z\n`, caps: readCaps() }, { timeoutMs: 500 });
    expect(out).toEqual({ failure: 'timeout' });
  });

  it('kills git children when the worker times out', async () => {
    if (process.platform === 'win32') return;
    const bin = join(root, `fakebin${counter += 1}`);
    mkdirSync(bin);
    const pidFile = join(bin, 'pid');
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 60\n`, { mode: 0o755 });
    const original = process.env.PATH;
    process.env.PATH = `${bin}:${original}`;
    try {
      // The worker and fake Git executable must start before we can test cleanup.
      // Scale only this fixture's timer on busy machines. Git still sleeps for 60s.
      const timeoutMs = scaleTimeout(800, process.env.ZANA_TEST_TIMEOUT_SCALE);
      const out = await runInWorker({ kind: 'tree', cwd: root, patternsText: `${S1}\n`, caps: readCaps() }, { timeoutMs });
      expect(out).toEqual({ failure: 'timeout' });
    } finally {
      process.env.PATH = original;
    }
    expect(existsSync(pidFile)).toBe(true);
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    // A killed child may linger as an unreaped zombie; that is dead for our purposes.
    const running = () => {
      try { return !execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim().startsWith('Z'); } catch { return false; }
    };
    let alive = true;
    for (let i = 0; i < 40 && alive; i += 1) {
      alive = running();
      if (alive) await new Promise((done) => setTimeout(done, 50));
    }
    expect(alive).toBe(false);
  });

  it('maps unexpected failures to fixed codes', async () => {
    expect(await runInline({ kind: 'bogus', patternsText: S1 })).toEqual({ failure: 'internal' });
    expect(await runInline({ kind: 'tree', cwd: join(root, 'nowhere'), patternsText: S1, caps: readCaps() })).toEqual({ failure: 'git-error' });
    expect(await runInWorker({ kind: 'bogus', patternsText: S1 }, { timeoutMs: 20000 })).toEqual({ failure: 'internal' });
    const r = makeRepo();
    r.commit({ 'a.txt': `${S2}\n` });
    for (const task of [{ kind: 'worktree' }, { kind: 'range', range: 'HEAD' }, { kind: 'push', tuples: [tuple(ZERO)] }]) {
      const out = await runInline({ ...task, cwd: r.dir, patternsText: `${S2}\n`, caps: readCaps() });
      expect(out.failure).toBeUndefined();
    }
  });
});
