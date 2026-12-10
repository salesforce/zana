import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain .mjs script without type declarations
import { checkWebsiteLockfiles, main, npmWebsiteSpecifiers, overrideValues, pnpmWebsiteSpecifiers, syncWebsiteLockfiles } from './deps-sync.mjs';

const roots: string[] = [];

function fixture(opts: { manifest?: object; pnpm?: string | null; npm?: object | null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'deps-sync-'));
  roots.push(root);
  mkdirSync(join(root, 'website'));
  const manifest = opts.manifest ?? { dependencies: { ws: '^8.23.0' }, devDependencies: { vitest: '^4.0.0' } };
  writeFileSync(join(root, 'website', 'package.json'), JSON.stringify(manifest));
  const pnpm = opts.pnpm === undefined
    ? 'importers:\n  website:\n    dependencies:\n      ws:\n        specifier: ^8.23.0\n        version: 8.23.1\n    devDependencies:\n      vitest:\n        specifier: ^4.0.0\n        version: 4.0.1\n'
    : opts.pnpm;
  if (pnpm !== null) writeFileSync(join(root, 'pnpm-lock.yaml'), pnpm);
  const npm = opts.npm === undefined
    ? { packages: { '': { dependencies: { ws: '^8.23.0' }, devDependencies: { vitest: '^4.0.0' } } } }
    : opts.npm;
  if (npm !== null) writeFileSync(join(root, 'website', 'package-lock.json'), JSON.stringify(npm));
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('checkWebsiteLockfiles', () => {
  it('accepts lockfiles that match the manifest', () => {
    expect(checkWebsiteLockfiles(fixture())).toEqual([]);
  });

  it('reports a stale pnpm-lock.yaml (the Dependabot failure)', () => {
    const root = fixture({ pnpm: 'importers:\n  website:\n    dependencies:\n      ws:\n        specifier: ^8.21.3\n        version: 8.21.3\n    devDependencies:\n      vitest:\n        specifier: ^4.0.0\n        version: 4.0.1\n' });
    expect(checkWebsiteLockfiles(root)).toEqual(['pnpm-lock.yaml: ws is ^8.21.3, website/package.json says ^8.23.0']);
  });

  it('reports a stale website/package-lock.json', () => {
    const root = fixture({ npm: { packages: { '': { dependencies: { ws: '^8.21.3' }, devDependencies: { vitest: '^4.0.0' } } } } });
    expect(checkWebsiteLockfiles(root)).toEqual(['website/package-lock.json: ws is ^8.21.3, website/package.json says ^8.23.0']);
  });

  it('reports missing and removed dependencies in both lockfiles', () => {
    const root = fixture({
      manifest: { dependencies: { ws: '^8.23.0', zod: '^4.0.0' } },
      pnpm: 'importers:\n  website:\n    dependencies:\n      ws:\n        specifier: ^8.23.0\n        version: 8.23.1\n    devDependencies:\n      vitest:\n        specifier: ^4.0.0\n        version: 4.0.1\n',
      npm: { packages: { '': { dependencies: { ws: '^8.23.0' } } } }
    });
    expect(checkWebsiteLockfiles(root)).toEqual([
      'pnpm-lock.yaml: missing zod@^4.0.0',
      'pnpm-lock.yaml: vitest is no longer in website/package.json',
      'website/package-lock.json: missing zod@^4.0.0'
    ]);
  });

  it('accepts the override value pnpm records for an overridden direct dependency', () => {
    const root = fixture({ pnpm: 'importers:\n  website:\n    dependencies:\n      ws:\n        specifier: 8.23.1\n        version: 8.23.1\n    devDependencies:\n      vitest:\n        specifier: ^4.0.0\n        version: 4.0.1\n' });
    writeFileSync(join(root, 'pnpm-workspace.yaml'), "overrides:\n  'ws@8': 8.23.1\n");
    expect(checkWebsiteLockfiles(root)).toEqual([]);
  });

  it('still reports drift when the recorded specifier is not an override value', () => {
    const root = fixture({ pnpm: 'importers:\n  website:\n    dependencies:\n      ws:\n        specifier: 8.20.0\n        version: 8.20.0\n    devDependencies:\n      vitest:\n        specifier: ^4.0.0\n        version: 4.0.1\n' });
    writeFileSync(join(root, 'pnpm-workspace.yaml'), "overrides:\n  'ws@8': 8.23.1\n");
    expect(checkWebsiteLockfiles(root)).toHaveLength(1);
  });

  it('reports drift when the dependency moved outside the range the override applies to', () => {
    const stale = 'importers:\n  website:\n    dependencies:\n      ws:\n        specifier: 8.23.1\n        version: 8.23.1\n    devDependencies:\n      vitest:\n        specifier: ^4.0.0\n        version: 4.0.1\n';
    const root = fixture({
      manifest: { dependencies: { ws: '^9.0.0' }, devDependencies: { vitest: '^4.0.0' } },
      pnpm: stale,
      npm: { packages: { '': { dependencies: { ws: '^9.0.0' }, devDependencies: { vitest: '^4.0.0' } } } }
    });
    writeFileSync(join(root, 'pnpm-workspace.yaml'), "overrides:\n  'ws@8': 8.23.1\n");
    expect(checkWebsiteLockfiles(root)).toEqual(['pnpm-lock.yaml: ws is 8.23.1, website/package.json says ^9.0.0']);
  });

  it('accepts an unranged override for any requested range, but not a range that cannot be parsed', () => {
    const recorded = 'importers:\n  website:\n    dependencies:\n      ws:\n        specifier: 8.23.1\n        version: 8.23.1\n';
    const manifest = (spec: string) => ({ dependencies: { ws: spec } });
    const npm = (spec: string) => ({ packages: { '': { dependencies: { ws: spec } } } });
    const bare = fixture({ manifest: manifest('^9.0.0'), pnpm: recorded, npm: npm('^9.0.0') });
    writeFileSync(join(bare, 'pnpm-workspace.yaml'), 'overrides:\n  ws: 8.23.1\n');
    expect(checkWebsiteLockfiles(bare)).toEqual([]);
    const tagged = fixture({ manifest: manifest('latest'), pnpm: recorded, npm: npm('latest') });
    writeFileSync(join(tagged, 'pnpm-workspace.yaml'), "overrides:\n  'ws@8': 8.23.1\n");
    expect(checkWebsiteLockfiles(tagged)).toEqual(['pnpm-lock.yaml: ws is 8.23.1, website/package.json says latest']);
  });

  it('reports missing lockfiles', () => {
    expect(checkWebsiteLockfiles(fixture({ pnpm: null, npm: null }))).toEqual([
      'pnpm-lock.yaml: file is missing',
      'website/package-lock.json: file is missing'
    ]);
  });

  it('tolerates a website importer or root package with no dependency fields', () => {
    expect(pnpmWebsiteSpecifiers({}).size).toBe(0);
    expect(npmWebsiteSpecifiers({}).size).toBe(0);
  });
});

describe('overrideValues', () => {
  it('maps plain, ranged and scoped override keys to package names', () => {
    const map = overrideValues({ overrides: { dompurify: '3.4.17', 'ws@8': '8.23.1', '@hono/node-server@2': '2.1.6', 'a>b': '1' } });
    expect(map.get('dompurify')).toEqual([{ selector: null, value: '3.4.17' }]);
    expect(map.get('ws')).toEqual([{ selector: '8', value: '8.23.1' }]);
    expect(map.get('@hono/node-server')).toEqual([{ selector: '2', value: '2.1.6' }]);
  });

  it('handles a workspace with no overrides', () => {
    expect(overrideValues({}).size).toBe(0);
    expect(overrideValues(null).size).toBe(0);
  });
});

describe('main Node guard', () => {
  it('refuses to regenerate under a different Node major, so a newer npm cannot rewrite the lockfile', () => {
    const run = vi.fn(() => ({ status: 0 }));
    const error = vi.fn();
    expect(main([], { root: '/repo', run, error, log: vi.fn(), nodeMismatch: () => 'Node 24.0.0 is running but this repo pins Node 22.x' })).toBe(1);
    expect(run).not.toHaveBeenCalled();
    expect(error.mock.calls[0][0]).toContain('pins Node 22.x');
    expect(error.mock.calls[0][0]).toContain('rewrites it wholesale');
  });

  it('does not require the pinned Node for a read-only --check', () => {
    const run = vi.fn(() => ({ status: 0 }));
    const nodeMismatch = vi.fn(() => 'mismatch');
    expect(main(['--check'], { root: fixture(), run, error: vi.fn(), log: vi.fn(), nodeMismatch })).toBe(0);
    expect(nodeMismatch).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });
});

describe('syncWebsiteLockfiles', () => {
  it('regenerates the pnpm lockfile, then the npm lockfile, against the public registry', () => {
    const calls: Array<{ command: string; args: string[]; cwd: string; registry: string }> = [];
    const run = vi.fn((command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => {
      calls.push({ command, args, cwd: options.cwd, registry: String(options.env.npm_config_registry) });
      return { status: 0 };
    });
    expect(syncWebsiteLockfiles({ root: '/repo', run })).toBe(0);
    expect(calls.map(c => [c.command, c.cwd])).toEqual([['pnpm', '/repo'], ['npm', join('/repo', 'website')]]);
    expect(calls[0].args).toEqual(['install', '--lockfile-only', '--ignore-scripts']);
    expect(calls[1].args).toContain('--package-lock-only');
    expect(calls.every(c => c.registry === 'https://registry.npmjs.org/')).toBe(true);
  });

  it('rewrites private-mirror resolved URLs left in the npm lockfile after the steps run', () => {
    const root = mkdtempSync(join(tmpdir(), 'depssync-'));
    try {
      mkdirSync(join(root, 'website'));
      const lockPath = join(root, 'website', 'package-lock.json');
      const lock = { packages: { 'node_modules/x': { resolved: 'https://registry.example.invalid/m/x/-/x-1.0.0.tgz', integrity: 'sha512-z' } } };
      writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
      expect(syncWebsiteLockfiles({ root, run: () => ({ status: 0 }) })).toBe(0);
      expect(JSON.parse(readFileSync(lockPath, 'utf8')).packages['node_modules/x']).toEqual({
        resolved: 'https://registry.npmjs.org/x/-/x-1.0.0.tgz',
        integrity: 'sha512-z'
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('stops at the first failing step and returns its status', () => {
    const run = vi.fn(() => ({ status: 7 }));
    expect(syncWebsiteLockfiles({ root: '/repo', run })).toBe(7);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('treats a missing exit status as failure', () => {
    expect(syncWebsiteLockfiles({ root: '/repo', run: () => ({ status: null }) })).toBe(1);
  });
});

describe('main', () => {
  it('--check never runs installs and reports drift with the fix command', () => {
    const run = vi.fn();
    const error = vi.fn();
    const root = fixture({ npm: { packages: { '': {} } } });
    expect(main(['--check'], { root, run, log: vi.fn(), error })).toBe(1);
    expect(run).not.toHaveBeenCalled();
    expect(error.mock.calls.flat().join('\n')).toContain('pnpm deps:sync');
  });

  it('--check succeeds when the lockfiles agree', () => {
    const log = vi.fn();
    expect(main(['--check'], { root: fixture(), run: vi.fn(), log, error: vi.fn() })).toBe(0);
    expect(log).toHaveBeenCalled();
  });

  it('sync runs the installs then verifies', () => {
    const run = vi.fn(() => ({ status: 0 }));
    expect(main([], { root: fixture(), run, log: vi.fn(), error: vi.fn() })).toBe(0);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('sync returns the install failure without verifying', () => {
    const error = vi.fn();
    expect(main([], { root: fixture(), run: () => ({ status: 3 }), log: vi.fn(), error })).toBe(3);
    expect(error).not.toHaveBeenCalled();
  });
});
