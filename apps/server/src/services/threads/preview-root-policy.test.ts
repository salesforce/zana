import { openContainedFile } from '@zana-ai/zcc-path-confine';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const primary = vi.hoisted(() => ({ id: 'host-local' as string | null, registered: new Set<string>() }));
vi.mock('@zana-ai/zcc-db', () => ({
  getPrimaryHost: () => (primary.id ? { id: primary.id } : undefined),
  getConversationThread: (_db: unknown, id: string) => (primary.registered.has(id) ? { id } : null)
}));

import {
  effectivePreviewRoots,
  effectivePreviewRootsFor,
  isLocalDesktopHost,
  matchPreviewRoots, matchPreviewRootsAsync,
  openLocalPreviewFile,
  trustedFoldersForTarget
} from './preview-root-policy.js';

const db = {} as never;
let base: string;
let trusted: string;
let outside: string;

beforeEach(() => {
  primary.id = 'host-local';
  primary.registered.clear();
  base = realpathSync(mkdtempSync(join(tmpdir(), 'trusted-policy-')));
  trusted = join(base, 'trusted');
  outside = join(base, 'outside');
  mkdirSync(trusted);
  mkdirSync(outside);
  writeFileSync(join(trusted, 'a.md'), '# a');
  writeFileSync(join(outside, 'secret.md'), 'secret');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const ctx = (folders: string[], projects: unknown[] = []) => ({
  db,
  config: { getConfig: () => ({ trustedPreviewFolders: folders }) },
  toProjects: () => projects as never
});

describe('thread storage roots', () => {
  it('opens storage belonging to the registered thread even when its host is remote', async () => {
    const dataDir = join(base, 'data');
    const storage = join(dataDir, 'thread-storage', 't1');
    mkdirSync(storage, { recursive: true });
    const report = join(storage, 'index.html');
    writeFileSync(report, '<h1>Recording and results</h1>');
    const roots = effectivePreviewRootsFor(
      { ...ctx([trusted]), dataDir },
      { thread: { id: 't1', hostId: 'remote-host' }, projectId: null }
    );
    expect(roots).toContainEqual({ path: storage, trusted: false });
    expect(roots.some((root) => root.trusted)).toBe(false);
    const result = await openLocalPreviewFile(roots, report);
    expect(result.kind).toBe('opened');
    if (result.kind === 'opened') {
      expect(await result.file.handle.readFile('utf8')).toContain('Recording and results');
      await result.file.handle.close();
    }
    expect(matchPreviewRoots(roots, join(dataDir, 'thread-storage', 't2', 'index.html'))).toEqual([]);
    expect(matchPreviewRoots(roots, `${storage}-other/index.html`)).toEqual([]);
    const threadless = effectivePreviewRootsFor({ ...ctx([]), dataDir }, { thread: null, projectId: null });
    expect(matchPreviewRoots(threadless, report)).toEqual([]);
  });
});

describe('trustedFoldersForTarget', () => {
  it('returns folders for a local desktop thread', () => {
    expect(trustedFoldersForTarget(ctx(['/x'], [{ id: 'p', remote: false }]), { thread: { hostId: 'host-local' }, projectId: 'p' })).toEqual(['/x']);
    expect(trustedFoldersForTarget(ctx(['/x']), { thread: { hostId: 'host-local' }, projectId: null })).toEqual(['/x']);
  });
  it('omits folders for threads in SSH-remote or unknown projects even on the primary host', () => {
    expect(trustedFoldersForTarget(ctx(['/x'], [{ id: 'p', remote: true }]), { thread: { hostId: 'host-local' }, projectId: 'p' })).toEqual([]);
    expect(trustedFoldersForTarget(ctx(['/x'], []), { thread: { hostId: 'host-local' }, projectId: 'p' })).toEqual([]);
  });
  it('omits folders for remote threads and hostless threads', () => {
    expect(trustedFoldersForTarget(ctx(['/x']), { thread: { hostId: 'other' }, projectId: 'p' })).toEqual([]);
    expect(trustedFoldersForTarget(ctx(['/x']), { thread: { hostId: null }, projectId: 'p' })).toEqual([]);
  });
  it('omits folders when nothing is configured', () => {
    expect(trustedFoldersForTarget(ctx([]), { thread: { hostId: 'host-local' }, projectId: 'p' })).toEqual([]);
  });
  it('uses the project for threadless owners and never for remote projects', () => {
    const local = { id: 'p', remote: false };
    expect(trustedFoldersForTarget(ctx(['/x'], [local]), { thread: null, projectId: 'p' })).toEqual(['/x']);
    expect(trustedFoldersForTarget(ctx(['/x'], [{ ...local, hostId: 'host-local' }]), { thread: null, projectId: 'p' })).toEqual(['/x']);
    expect(trustedFoldersForTarget(ctx(['/x'], [{ ...local, remote: true }]), { thread: null, projectId: 'p' })).toEqual([]);
    expect(trustedFoldersForTarget(ctx(['/x'], [{ ...local, hostId: 'other' }]), { thread: null, projectId: 'p' })).toEqual([]);
    expect(trustedFoldersForTarget(ctx(['/x'], [local]), { thread: null, projectId: 'missing' })).toEqual([]);
  });
});

describe('isLocalDesktopHost', () => {
  it('requires a matching primary host', () => {
    expect(isLocalDesktopHost(db, 'host-local')).toBe(true);
    expect(isLocalDesktopHost(db, null)).toBe(false);
    primary.id = null;
    expect(isLocalDesktopHost(db, 'host-local')).toBe(false);
  });
});

describe('openLocalPreviewFile', () => {
  const roots = () => effectivePreviewRoots(join(base, 'data'), null, [trusted]);

  it('opens a regular file under a trusted root', async () => {
    const result = await openLocalPreviewFile(roots(), join(trusted, 'a.md'));
    expect(result.kind).toBe('opened');
    if (result.kind === 'opened') {
      expect((await result.file.handle.readFile('utf8'))).toBe('# a');
      await result.file.handle.close();
    }
  });
  it('reports paths outside every root', async () => {
    expect((await openLocalPreviewFile(roots(), join(outside, 'secret.md'))).kind).toBe('outside');
    expect((await openLocalPreviewFile(roots(), `${trusted}-evil/a.md`)).kind).toBe('outside');
  });
  it('reports missing files and directories under a root', async () => {
    mkdirSync(join(trusted, 'dir'));
    expect((await openLocalPreviewFile(roots(), join(trusted, 'nope.md'))).kind).toBe('missing');
    expect((await openLocalPreviewFile(roots(), join(trusted, 'dir'))).kind).toBe('missing');
  });
  it('refuses a symlink that escapes the root', async () => {
    symlinkSync(join(outside, 'secret.md'), join(trusted, 'link.md'));
    expect((await openLocalPreviewFile(roots(), join(trusted, 'link.md'))).kind).toBe('missing');
  });
  it('denies a removed root', async () => {
    expect((await openLocalPreviewFile(effectivePreviewRoots(join(base, 'data'), null, []), join(trusted, 'a.md'))).kind).toBe('outside');
  });
  it('refuses when the trusted root no longer exists', async () => {
    rmSync(trusted, { recursive: true });
    expect((await openLocalPreviewFile(roots(), join(trusted, 'a.md'))).kind).toBe('outside');
  });
  it('stops honoring a trusted root that was swapped for a symlink', () => {
    const elsewhere = join(base, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'a.md'), 'x');
    rmSync(trusted, { recursive: true });
    symlinkSync(elsewhere, trusted);
    expect(matchPreviewRoots(roots(), join(trusted, 'a.md'))).toEqual([]);
  });
  it('agrees with the sync matcher, including symlinked directories and swapped roots', async () => {
    const alias = join(base, 'alias-async');
    symlinkSync(trusted, alias);
    const candidates = [join(trusted, 'a.md'), join(alias, 'a.md'), join(base, 'nope', 'a.md')];
    for (const candidate of candidates) {
      expect(await matchPreviewRootsAsync(roots(), candidate)).toEqual(matchPreviewRoots(roots(), candidate));
    }
    const elsewhere = join(base, 'elsewhere-async');
    mkdirSync(elsewhere);
    rmSync(trusted, { recursive: true });
    symlinkSync(elsewhere, trusted);
    expect(await matchPreviewRootsAsync(roots(), join(trusted, 'a.md'))).toEqual([]);
  });

  it('matches a file reached through a symlinked directory on the resolved form', () => {
    const alias = join(base, 'alias');
    symlinkSync(trusted, alias);
    expect(matchPreviewRoots(roots(), join(alias, 'a.md'))).toEqual([{ root: trusted, rel: 'a.md', trusted: true }]);
  });
  it('denies a swap of the file for an escaping symlink after the match', async () => {
    const target = join(trusted, 'swap.md');
    writeFileSync(target, 'ok');
    const matched = matchPreviewRoots(roots(), target);
    expect(matched).toHaveLength(1);
    rmSync(target);
    symlinkSync(join(outside, 'secret.md'), target);
    expect((await openLocalPreviewFile(roots(), target)).kind).toBe('missing');
  });
  it('refuses a trusted root swapped for a symlink after the match, before the open', async () => {
    const elsewhere = join(base, 'elsewhere-open');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'a.md'), 'SECRET');
    const matched = await matchPreviewRootsAsync(roots(), join(trusted, 'a.md'));
    expect(matched).toHaveLength(1);
    rmSync(trusted, { recursive: true });
    symlinkSync(elsewhere, trusted);
    // Matching already ran; the open itself must still refuse the swapped root.
    const result = await openContainedFile(trusted, 'a.md', { expectedRoot: trusted });
    expect(result).toBeNull();
    expect((await openLocalPreviewFile(roots(), join(trusted, 'a.md'))).kind).toBe('outside');
  });
});

describe('shared folders under thread storage', () => {
  const OWN = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
  const OTHER = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
  let dataDir: string;
  let parent: string;

  const rootsFor = () => effectivePreviewRootsFor(
    { ...ctx([]), dataDir },
    { thread: { id: OWN, hostId: 'host-local' }, projectId: null }
  );
  const put = (...parts: string[]) => {
    const file = join(dataDir, 'thread-storage', ...parts);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, 'content');
    return file;
  };
  const open = async (path: string) => {
    const result = await openLocalPreviewFile(rootsFor(), path);
    if (result.kind === 'opened') await result.file.handle.close();
    return result.kind;
  };

  beforeEach(() => {
    dataDir = join(base, 'data');
    parent = join(dataDir, 'thread-storage');
    mkdirSync(join(parent, OWN), { recursive: true });
  });

  it('opens a file in a shared non-thread folder, with both matchers', async () => {
    const file = put('chrome-tabs', 'notes', 'restore.md');
    expect(await open(file)).toBe('opened');
    const sync = matchPreviewRoots(rootsFor(), file);
    expect(sync).toEqual([{ root: join(parent, 'chrome-tabs'), rel: 'notes/restore.md', trusted: false, verifyRoot: true }]);
    expect(await matchPreviewRootsAsync(rootsFor(), file)).toEqual(sync);
  });

  it('keeps the thread own folder first and does not list the parent as a plain root', () => {
    const roots = rootsFor();
    expect(roots[0]).toEqual({ path: join(parent, OWN), trusted: false });
    const own = put(OWN, 'a.md');
    expect(matchPreviewRoots(roots, own)).toEqual([{ root: join(parent, OWN), rel: 'a.md', trusted: false }]);
  });

  it('refuses another thread folder: UUID-shaped, upper-case, registered, or aliased with a trailing dot', async () => {
    primary.registered.add('thread-2');
    for (const name of [OTHER, OTHER.toUpperCase(), 'thread-2', `${OTHER}.`, `${OTHER} `]) {
      expect(await open(put(name, 'secret.md')), name).toBe('outside');
    }
  });

  it('refuses a file directly in the thread-storage parent', async () => {
    expect(await open(put('loose.md'))).toBe('outside');
    expect(matchPreviewRoots(rootsFor(), join(parent, 'chrome-tabs'))).toEqual([]);
    expect(matchPreviewRoots(rootsFor(), `${join(parent, 'chrome-tabs')}/`)).toEqual([]);
  });

  it('refuses traversal out of a shared folder into another thread', async () => {
    put('chrome-tabs', 'a.md');
    put(OTHER, 'secret.md');
    expect(await open(join(parent, 'chrome-tabs', '..', OTHER, 'secret.md'))).toBe('outside');
  });

  it('refuses a shared folder that is a link to another thread or outside the parent', async () => {
    put(OTHER, 'secret.md');
    symlinkSync(join(parent, OTHER), join(parent, 'alias'), 'junction');
    symlinkSync(outside, join(parent, 'leak'), 'junction');
    expect(await open(join(parent, 'alias', 'secret.md'))).toBe('outside');
    expect(await open(join(parent, 'leak', 'secret.md'))).toBe('outside');
    expect(matchPreviewRoots(rootsFor(), join(parent, 'alias', 'secret.md'))).toEqual([]);
  });

  it('refuses a thread-named link that points at a non-thread sibling', async () => {
    put('chrome-tabs', 'a.md');
    primary.registered.add('thread-2');
    for (const name of [OTHER, 'thread-2']) {
      symlinkSync(join(parent, 'chrome-tabs'), join(parent, name), 'junction');
      const candidate = join(parent, name, 'a.md');
      expect(await open(candidate), name).toBe('outside');
      expect(matchPreviewRoots(rootsFor(), candidate), name).toEqual([]);
      expect(await matchPreviewRootsAsync(rootsFor(), candidate), name).toEqual([]);
    }
  });

  it.runIf(process.platform === 'win32')('refuses another thread folder named by its 8.3 short name', async () => {
    const secret = put(OTHER, 'secret.md');
    const short = spawnSync(
      'powershell',
      ['-NoProfile', '-Command', `(New-Object -ComObject Scripting.FileSystemObject).GetFolder("${join(parent, OTHER)}").ShortPath`],
      { encoding: 'utf8' }
    ).stdout.trim();
    // Short names can be disabled on the volume; there is then nothing to alias.
    if (!short || short.toLowerCase() === join(parent, OTHER).toLowerCase()) return;
    // Only the folder is aliased; the parent keeps its long name, as in a real link.
    expect(basename(short)).toContain('~');
    const aliased = join(parent, basename(short), 'secret.md');
    expect(await open(aliased)).toBe('outside');
    expect(matchPreviewRoots(rootsFor(), aliased)).toEqual([]);
    expect(await open(secret)).toBe('outside');
  });

  it('refuses a file link inside a shared folder that points at another thread', async () => {
    const secret = put(OTHER, 'secret.md');
    put('chrome-tabs', 'a.md');
    symlinkSync(secret, join(parent, 'chrome-tabs', 'peek.md'));
    expect(await open(join(parent, 'chrome-tabs', 'peek.md'))).toBe('missing');
  });

  it('reports a missing file in a shared folder as missing', async () => {
    put('chrome-tabs', 'a.md');
    expect(await open(join(parent, 'chrome-tabs', 'gone.md'))).toBe('missing');
  });

  it('offers no shared folders without a thread or a thread-folder test', () => {
    expect(effectivePreviewRoots(dataDir, null, [], OWN).some((root) => root.sharedFolders)).toBe(false);
    expect(effectivePreviewRootsFor({ ...ctx([]), dataDir }, { thread: null, projectId: null })
      .some((root) => root.sharedFolders)).toBe(false);
  });
});
