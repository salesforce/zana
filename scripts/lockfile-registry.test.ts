import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without type declarations
import * as registry from './lockfile-registry.mjs';

const PRIVATE = 'https://registry.example.invalid/mirror/npm-all/';
const lock = () => ({
  packages: {
    '': { name: 'site' },
    'node_modules/left-pad': { resolved: 'https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz', integrity: 'sha512-a' },
    'node_modules/@scope/pkg': { resolved: `${PRIVATE}@scope/pkg/-/pkg-2.0.0.tgz`, integrity: 'sha512-b' },
    'node_modules/a/node_modules/dep': { resolved: `${PRIVATE}dep/-/dep-3.0.0.tgz`, integrity: 'sha512-c' },
    'node_modules/gitdep': { resolved: 'git+https://github.com/o/r.git#abc' },
    'node_modules/linked': { resolved: '../linked', link: true },
    'node_modules/odd': { resolved: `${PRIVATE}odd/download` }
  }
});

describe('lockfile registry', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true })));

  it('accepts public hosts, git and non-URL resolved values', () => {
    for (const ok of ['https://registry.npmjs.org/x/-/x-1.tgz', 'git+https://github.com/o/r.git#a', 'https://codeload.github.com/o/r/tar.gz/a', '../x', undefined]) {
      expect(registry.isAllowedResolved(ok)).toBe(true);
    }
    expect(registry.isAllowedResolved(`${PRIVATE}x/-/x-1.tgz`)).toBe(false);
    expect(registry.isAllowedResolved('https://not a url')).toBe(false);
  });

  it('reports offending package keys without the host', () => {
    const bad = registry.findNonPublicResolved(lock());
    expect(bad).toEqual(['node_modules/@scope/pkg', 'node_modules/a/node_modules/dep', 'node_modules/odd']);
    expect(JSON.stringify(bad)).not.toContain('example.invalid');
    expect(registry.findNonPublicResolved({})).toEqual([]);
  });

  it('rewrites to the public registry, keeps integrity, and leaves underivable URLs for the guard', () => {
    const l = lock();
    expect(registry.normalizeLockResolved(l)).toBe(2);
    expect(l.packages['node_modules/@scope/pkg'].resolved).toBe('https://registry.npmjs.org/@scope/pkg/-/pkg-2.0.0.tgz');
    expect(l.packages['node_modules/a/node_modules/dep'].resolved).toBe('https://registry.npmjs.org/dep/-/dep-3.0.0.tgz');
    expect(l.packages['node_modules/@scope/pkg'].integrity).toBe('sha512-b');
    expect(registry.findNonPublicResolved(l)).toEqual(['node_modules/odd']);
    expect(registry.publicTarballUrl({ resolved: 'x.tgz' })).toBeNull();
    expect(registry.publicTarballUrl({ resolved: `${PRIVATE}x/download` })).toBeNull();
  });

  it('derives the package from the tarball URL, so an npm alias key is not used', () => {
    const l = { packages: { 'node_modules/string-width-cjs': { resolved: `${PRIVATE}string-width/-/string-width-4.2.3.tgz`, integrity: 'sha512-d' } } };
    registry.normalizeLockResolved(l);
    expect(l.packages['node_modules/string-width-cjs'].resolved).toBe('https://registry.npmjs.org/string-width/-/string-width-4.2.3.tgz');
  });

  it('checks decoded pnpm tarballs, including values that were quoted in the YAML', () => {
    const lock = {
      packages: {
        'ok@1.0.0': { resolution: { integrity: 'sha512-e' } },
        'pub@1.0.0': { resolution: { tarball: 'https://registry.npmjs.org/pub/-/pub-1.0.0.tgz' } },
        'priv@1.0.0': { resolution: { tarball: `${PRIVATE}priv/-/priv-1.0.0.tgz` } }
      }
    };
    expect(registry.findNonPublicPnpmTarballs(lock)).toEqual(['priv@1.0.0']);
    expect(registry.findNonPublicPnpmTarballs({})).toEqual([]);
  });

  it('normalizes a file in place, preserving format, and ignores a missing file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lockreg-'));
    dirs.push(dir);
    const path = join(dir, 'package-lock.json');
    writeFileSync(path, `${JSON.stringify(lock(), null, 2)}\n`);
    expect(registry.normalizeLockfileRegistry(path)).toBe(2);
    const raw = readFileSync(path, 'utf8');
    expect(raw.endsWith('}\n')).toBe(true);
    expect(raw).toContain('  "packages"');
    expect(registry.normalizeLockfileRegistry(path)).toBe(0);
    expect(registry.normalizeLockfileRegistry(join(dir, 'missing.json'))).toBe(0);
  });

  it('builds a registry env that ignores user and global npmrc', () => {
    const env = registry.publicRegistryEnv({ KEEP: '1', npm_config_registry: PRIVATE });
    expect(env.KEEP).toBe('1');
    expect(env.npm_config_registry).toBe('https://registry.npmjs.org/');
    expect(env.npm_config_userconfig).toBeTruthy();
    expect(env.npm_config_globalconfig).toBeTruthy();
    // npm errors with "double-loading config" when both point at the same file.
    expect(env.npm_config_globalconfig).not.toBe(env.npm_config_userconfig);
  });

  it('keeps the missing global config in a private directory that is removed afterwards', () => {
    let seen = '';
    registry.withPublicRegistryEnv({}, env => {
      seen = env.npm_config_globalconfig;
      const parent = dirname(seen);
      expect(parent).not.toBe(tmpdir());
      expect(statSync(parent).mode & 0o077).toBe(0);
      expect(existsSync(seen)).toBe(false);
    });
    expect(existsSync(dirname(seen))).toBe(false);
    expect(() => registry.withPublicRegistryEnv({}, () => { throw new Error('boom'); })).toThrow('boom');
  });

  it('lets real npm load the config without the double-loading error', () => {
    const result = registry.withPublicRegistryEnv(process.env, env =>
      spawnSync('npm', ['config', 'get', 'registry'], { env, encoding: 'utf8' }));
    expect(result.stderr).not.toContain('double-loading');
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('https://registry.npmjs.org/');
  });
});
