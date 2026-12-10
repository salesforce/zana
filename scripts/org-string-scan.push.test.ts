/**
 * Real-boundary check: a temp repo with the hook installed pushes to a local
 * bare remote through `git push`, so stdin tuples, argv, cwd and exit status
 * are the ones Git really provides. Fake patterns only.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const S1 = 'ZZ-FAKE-ORG-1';
const here = dirname(fileURLToPath(import.meta.url));
const hookTarget = join(here, 'pre-push-verification.mjs');
const root = mkdtempSync(join(tmpdir(), 'org-scan-push-'));
const posix = process.platform === 'win32' ? describe.skip : describe;
let counter = 0;

const baseEnv = () => {
  const env: Record<string, string> = { ...(process.env as Record<string, string>) };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete env[key];
  return { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', TINYNOD_SKIP_HOOK: '1', ZANA_TINYNOD_REVIEW: '' };
};
const env = baseEnv();
const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
};

function setup() {
  const id = counter += 1;
  const bare = join(root, `bare${id}.git`);
  const work = join(root, `work${id}`);
  mkdirSync(work);
  git(root, 'init', '-q', '--bare', bare);
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'remote', 'add', 'origin', bare);
  writeFileSync(join(work, 'a.txt'), 'base\n');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'base');
  git(work, 'push', '-q', 'origin', 'main'); // before the hook is installed
  const hook = join(work, '.git', 'hooks', 'pre-push');
  writeFileSync(hook, `#!/bin/sh\nexec node "${hookTarget}" "$@"\n`, { mode: 0o755 });
  chmodSync(hook, 0o755);
  const commit = (file: string, content: string, message = 'change') => {
    writeFileSync(join(work, file), content);
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', message);
  };
  const remoteRefs = () => git(bare, 'for-each-ref', '--format=%(refname)').out.split('\n').filter(Boolean);
  return { bare, work, commit, remoteRefs };
}

function patterns(content: string, mode = 0o600) {
  const path = join(root, `patterns${counter += 1}.txt`);
  writeFileSync(path, content, { mode });
  chmodSync(path, mode);
  return path;
}
const push = (cwd: string, patternFile: string | undefined, ...args: string[]) => {
  const run = spawnSync('git', ['push', ...args], { cwd, encoding: 'utf8', env: { ...env, ZANA_ORG_SCAN_PATTERNS: patternFile ?? join(root, 'no-such-patterns.txt') } });
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
};

beforeAll(() => mkdirSync(root, { recursive: true }));
afterAll(() => rmSync(root, { recursive: true, force: true }));

posix('git push through the pre-push hook', () => {
  it('blocks a new branch containing a match, naming file and line only', () => {
    const r = setup();
    r.commit('b.txt', `ok\n${S1}\n`);
    const out = push(r.work, patterns(`${S1}\n`), 'origin', 'HEAD:refs/heads/feature');
    expect(out.status).not.toBe(0);
    expect(out.out).toMatch(/[0-9a-f]{12} b\.txt:2/);
    expect(out.out).toContain('push blocked');
    expect(out.out.includes(S1)).toBe(false);
    expect(r.remoteRefs()).toEqual(['refs/heads/main']);
  });

  it('lets a clean push past the scan to the existing policy', () => {
    const r = setup();
    r.commit('b.txt', 'clean\n');
    const out = push(r.work, patterns(`${S1}\n`), 'origin', 'HEAD:refs/heads/feature');
    expect(out.out).toContain('pre-push:');
    expect(out.out).not.toContain('push blocked');
    expect(out.out).toContain('0 matches in 1 commits');
  });

  it('proceeds with a notice when there is no pattern file', () => {
    const r = setup();
    r.commit('b.txt', `${S1}\n`);
    const out = push(r.work, undefined, 'origin', 'HEAD:refs/heads/feature');
    expect(out.out).toContain('no pattern file; scan not performed');
    expect(out.out).not.toContain('push blocked');
    expect(out.out).toContain('pre-push:');
  });

  it('does not scan a deletion-only push', () => {
    const r = setup();
    git(r.work, 'push', '-q', '--no-verify', 'origin', 'HEAD:refs/heads/gone');
    const out = push(r.work, patterns(`${S1}\n`), 'origin', '--delete', 'gone');
    expect(out.out).not.toContain('org-string-scan');
  });

  it('blocks an annotated tag whose message matches', () => {
    const r = setup();
    git(r.work, 'tag', '-a', 'v1', '-m', `release ${S1}`);
    const out = push(r.work, patterns(`${S1}\n`), 'origin', 'v1');
    expect(out.status).not.toBe(0);
    expect(out.out).toMatch(/[0-9a-f]{12} \(tag message\)/);
    expect(out.out.includes(S1)).toBe(false);
  });

  it('blocks a force push whose remote object is unknown locally', () => {
    const r = setup();
    const other = join(root, `other${counter += 1}`);
    git(root, 'clone', '-q', r.bare, other);
    writeFileSync(join(other, 'x.txt'), 'remote only\n');
    git(other, 'add', '-A');
    git(other, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'remote side');
    git(other, 'push', '-q', 'origin', 'main');
    r.commit('b.txt', `${S1}\n`);
    const out = push(r.work, patterns(`${S1}\n`), '--force', 'origin', 'main');
    expect(out.status).not.toBe(0);
    expect(out.out).toMatch(/[0-9a-f]{12} b\.txt:1/);
  });

  it('fails closed on an unsafe pattern file and on an invalid one', () => {
    const r = setup();
    r.commit('b.txt', 'clean\n');
    const writable = push(r.work, patterns(`${S1}\n`, 0o666), 'origin', 'HEAD:refs/heads/feature');
    expect(writable.status).not.toBe(0);
    expect(writable.out).toContain('failing closed');
    const invalid = push(r.work, patterns(`${S1}\nre:(\n`), 'origin', 'HEAD:refs/heads/feature');
    expect(invalid.status).not.toBe(0);
    expect(invalid.out).toContain('invalid at line 2');
    expect(invalid.out.includes(S1)).toBe(false);
  });

  it('is skipped by --no-verify, which also skips every other gate', () => {
    const r = setup();
    r.commit('b.txt', `${S1}\n`);
    const out = push(r.work, patterns(`${S1}\n`), '--no-verify', 'origin', 'HEAD:refs/heads/feature');
    expect(out.status).toBe(0);
    expect(r.remoteRefs()).toContain('refs/heads/feature');
  });
});
