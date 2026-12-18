import { scaleTimeout } from '../../scripts/test-timeout-scale.mjs';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished } from 'vitest';
import { applyCheckpoint, checkoutArtifact, runCheckoutHook } from './adapters/checkout.js';
import type { MachineTransport } from './adapters/machine-transport.js';

const execute = promisify(execFile);
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'remote-git-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "checkout '$(touch injected)' ;");
  const temp = join(root, 'temp');
  mkdirSync(cwd);
  mkdirSync(temp);
  const env = { HOME: root, PATH: process.env.PATH, TMPDIR: temp, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env });
  const commit = () => git('-c', 'user.name=fixture', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture');
  const output: string[] = [];
  const transport: Pick<MachineTransport, 'exec'> = {
    async exec(id, [program, ...args], stdin, signal) {
      expect(id).toBe('fixture');
      const result = execute(program, args, { cwd: root, signal, maxBuffer: 3_000_000, timeout: scaleTimeout(5000, process.env.ZANA_TEST_TIMEOUT_SCALE),
        env: { ...env, DAEMON_SECRET: 'not-for-hooks', BASH_ENV: join(root, 'startup') } });
      result.child.stdin!.end(stdin);
      const { stdout, stderr } = await result;
      output.push(stdout, stderr);
      return stdout;
    }
  };
  const signal = AbortSignal.timeout(scaleTimeout(15000, process.env.ZANA_TEST_TIMEOUT_SCALE));
  const artifact = (kind: 'patch' | 'preview', baseline?: string) => checkoutArtifact(transport, 'fixture', cwd, kind, signal, baseline);
  const hook = (kind: 'setup' | 'teardown', pin: string) => runCheckoutHook(transport, 'fixture', cwd, kind, pin, signal);
  const apply = (path: string, patch: Uint8Array) => applyCheckpoint(transport, 'fixture', path, patch, signal);
  return { root, cwd, temp, git, commit, artifact, apply, hook, output };
}

function repository() {
  const setup = fixture();
  const { cwd, git } = setup;
  git('init', '-q');
  writeFileSync(join(cwd, '.gitignore'), '*.ignored\n');
  writeFileSync(join(cwd, 'notes'), 'original\n');
  writeFileSync(join(cwd, 'removed'), 'tracked\n');
  git('add', '-A');
  setup.commit();
  return setup;
}

describe.skipIf(process.platform === 'win32')('checkout artifacts on a local machine', () => {
  it('restores agent commits and later uncommitted changes together on the pinned baseline', async () => {
    const { cwd, root, git, commit, artifact, apply } = repository();
    const baseline = git('rev-parse', 'HEAD').toString().trim();
    const fork = join(root, 'fork');
    git('clone', '-q', '--local', '.', fork);
    writeFileSync(join(cwd, 'notes'), 'committed\n');
    writeFileSync(join(cwd, 'tracked.ignored'), 'force added');
    git('add', '-f', 'notes', 'tracked.ignored');
    git('rm', '-q', 'removed');
    commit();
    expect(await artifact('patch')).toHaveLength(0);
    writeFileSync(join(cwd, 'more'), 'uncommitted');
    await apply(fork, await artifact('patch', baseline));
    expect(readFileSync(join(fork, 'notes'), 'utf8')).toBe('committed\n');
    expect(readFileSync(join(fork, 'tracked.ignored'), 'utf8')).toBe('force added');
    expect(existsSync(join(fork, 'removed'))).toBe(false);
    expect(readFileSync(join(fork, 'more'), 'utf8')).toBe('uncommitted');
  });

  it('never falls back to HEAD for a missing or non-commit baseline', async () => {
    const { git, artifact, temp } = repository();
    await expect(artifact('patch', '0'.repeat(40))).rejects.toThrow();
    await expect(artifact('patch', git('rev-parse', 'HEAD^{tree}').toString().trim())).rejects.toThrow();
    expect(readdirSync(temp)).toEqual([]);
  });

  it('runs only reviewed committed hook bytes in the checkout without daemon settings or logs', async () => {
    const { cwd, git, root, temp, hook, commit, output } = repository();
    const setup = '[[ -z ${DAEMON_SECRET+x} && ! -e "$HOME/startup" ]]\necho private\necho quiet >&2\necho ready > result\n';
    const teardown = '[[ $(cat result) == ready ]]\necho cleaned > result\n';
    writeFileSync(join(root, 'startup'), 'exit 77\n');
    writeFileSync(join(cwd, '.zana-remote-setup.sh'), setup);
    writeFileSync(join(cwd, '.zana-remote-teardown.sh'), teardown, { mode: 0o755 });
    git('add', '-A');
    commit();
    writeFileSync(join(cwd, '.zana-remote-setup.sh'), 'exit 1\n');
    await hook('setup', digest(setup));
    expect(readFileSync(join(cwd, 'result'), 'utf8')).toBe('ready\n');
    writeFileSync(join(cwd, '.zana-remote-teardown.sh'), 'exit 1\n');
    git('add', '.zana-remote-teardown.sh');
    await hook('teardown', digest(teardown));
    expect(readFileSync(join(cwd, 'result'), 'utf8')).toBe('cleaned\n');
    expect(output.join('')).toBe('');
    expect(readdirSync(temp)).toEqual([]);
  });

  it('rejects untracked, linked, oversized and hash-mismatched scripts and propagates bash failures', async () => {
    const { cwd, git, hook, commit, temp } = repository();
    const file = join(cwd, '.zana-remote-setup.sh');
    const script = 'touch executed\n';
    const run = (content: string) => expect(hook('setup', digest(content))).rejects.toThrow(/^Checkout setup hook failed$/);
    writeFileSync(file, script);
    await run(script);
    rmSync(file);
    symlinkSync(script, file);
    git('add', '-A');
    commit();
    await run(script);
    rmSync(file);
    const oversized = script.padEnd(65_537, ' ');
    writeFileSync(file, oversized);
    git('add', '-A');
    commit();
    await run(oversized);
    const failing = 'echo private >&2\nfalse\ntouch executed\n';
    writeFileSync(file, failing);
    writeFileSync(join(cwd, '.zana-remote-teardown.sh'), script);
    git('add', '-A');
    commit();
    await expect(hook('teardown', digest('different'))).rejects.toThrow(/^Checkout teardown hook failed$/);
    await run(failing);
    expect(existsSync(join(cwd, 'executed'))).toBe(false);
    expect(readdirSync(temp)).toEqual([]);
  });

  it('forks the complete working tree against HEAD without changing the source index', async () => {
    const { cwd, root, temp, git, artifact, apply } = repository();
    expect(await artifact('patch')).toHaveLength(0);
    writeFileSync(join(cwd, 'notes'), 'staged only\n');
    git('add', 'notes');
    const index = readFileSync(join(cwd, '.git/index'));
    const text = Buffer.from([0x61, 0xff, 0x0a]);
    writeFileSync(join(cwd, 'notes'), text);
    rmSync(join(cwd, 'removed'));
    const binary = Buffer.from([0, 0xff, 1, 0, 2]);
    const name = 'new $(touch injected).bin';
    writeFileSync(join(cwd, name), binary);
    writeFileSync(join(cwd, 'private.ignored'), 'secret');
    const [patch, concurrent] = await Promise.all([artifact('patch'), artifact('patch')]);
    expect(concurrent).toEqual(patch);
    expect(readFileSync(join(cwd, '.git/index'))).toEqual(index);
    expect(readdirSync(temp)).toEqual([]);
    for (const fork of ['left', 'right']) {
      const path = join(root, fork);
      git('clone', '-q', '--local', '.', path);
      await apply(path, patch);
      expect(readFileSync(join(path, 'notes'))).toEqual(text);
      expect(readFileSync(join(path, name))).toEqual(binary);
      expect(existsSync(join(path, 'removed'))).toBe(false);
      expect(existsSync(join(path, 'private.ignored'))).toBe(false);
      writeFileSync(join(path, 'notes'), fork);
    }
    expect(readFileSync(join(root, 'left/notes'), 'utf8')).toBe('left');
    expect(readFileSync(join(cwd, 'notes'))).toEqual(text);
    expect(existsSync(join(root, 'injected'))).toBe(false);
  });

  it('refuses invalid, conflicting and escaping checkpoints without partial writes', async () => {
    const { cwd, root, artifact, apply } = repository();
    writeFileSync(join(cwd, 'addition'), 'new file');
    writeFileSync(join(cwd, 'notes'), 'change\n');
    const patch = await artifact('patch');
    rmSync(join(cwd, 'addition'));
    writeFileSync(join(cwd, 'notes'), 'conflict\n');
    await expect(apply(cwd, patch)).rejects.toThrow();
    expect(readFileSync(join(cwd, 'notes'), 'utf8')).toBe('conflict\n');
    expect(existsSync(join(cwd, 'addition'))).toBe(false);
    await expect(apply(cwd, Buffer.from('not a diff'))).rejects.toThrow();
    const escape = 'diff --git a/../escape b/../escape\nnew file mode 100644\n--- /dev/null\n+++ b/../escape\n@@ -0,0 +1 @@\n+bad\n';
    await expect(apply(cwd, Buffer.from(escape))).rejects.toThrow();
    expect(existsSync(join(root, 'escape'))).toBe(false);
  });

  it('does not run checkout hooks or configured diff commands when exporting and applying', async () => {
    const { cwd, root, git, artifact, apply } = repository();
    const fork = join(root, 'fork');
    git('clone', '-q', '--local', '.', fork);
    for (const checkout of [cwd, fork]) {
      mkdirSync(join(checkout, '.git/hooks'), { recursive: true });
      writeFileSync(join(checkout, '.git/hooks/post-index-change'), '#!/bin/sh\ntouch invoked\n', { mode: 0o700 });
    }
    git('config', 'diff.external', 'touch invoked; exit 1');
    writeFileSync(join(cwd, 'notes'), 'updated\n');
    await apply(fork, await artifact('patch'));
    expect(git('-C', fork, 'show', ':notes').toString()).toBe('updated\n');
    expect(existsSync(join(cwd, 'invoked'))).toBe(false);
    expect(existsSync(join(fork, 'invoked'))).toBe(false);
  });

  it('fails closed on oversized diffs and missing HEAD, cleaning temporary indexes', async () => {
    const { cwd, temp, artifact } = repository();
    writeFileSync(join(cwd, 'huge'), 'x'.repeat(2_000_001));
    await expect(artifact('patch')).rejects.toThrow();
    rmSync(join(cwd, '.git/HEAD'));
    await expect(artifact('patch')).rejects.toThrow();
    expect(readdirSync(temp)).toEqual([]);
  });

  it('reads only the static regular index.html up to the exact byte limit', async () => {
    const { cwd, root, artifact } = fixture();
    const file = join(cwd, 'index.html');
    const outside = join(root, 'private');
    writeFileSync(outside, 'secret');
    await expect(artifact('preview')).rejects.toThrow();
    symlinkSync(outside, file);
    await expect(artifact('preview')).rejects.toThrow();
    rmSync(file);
    linkSync(outside, file);
    await expect(artifact('preview')).rejects.toThrow();
    rmSync(file);
    mkdirSync(file);
    await expect(artifact('preview')).rejects.toThrow();
    rmSync(file, { recursive: true });
    const html = Buffer.alloc(2_000_000, '<p>✓</p>');
    writeFileSync(file, html);
    expect(Buffer.from(await artifact('preview')).equals(html)).toBe(true);
    writeFileSync(file, Buffer.alloc(2_000_001));
    await expect(artifact('preview')).rejects.toThrow();
  });
});
