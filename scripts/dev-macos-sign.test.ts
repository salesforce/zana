import { afterEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { developmentIdentity, prepareSignedDevElectron } from './dev-macos-sign.mjs';
import { devLaunchEnv } from './dev-local.mjs';

const hash = 'A'.repeat(40);
const name = 'Apple Development: Example (TEAM)';
const list = `  1) ${hash} "${name}"\n  2) ${'B'.repeat(40)} "Developer ID Application: Example (TEAM)"`;
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

it('only selects a unique Apple Development certificate', () => {
  for (const selection of ['auto', name, hash.toLowerCase()]) expect(developmentIdentity(list, selection)).toBe(hash);
  for (const selection of ['B'.repeat(40), '-', 'unknown']) expect(() => developmentIdentity(list, selection)).toThrow(/Apple Development/);
  expect(() => developmentIdentity(list + '\n' + list, 'auto')).toThrow(/Select one/);
  expect(() => developmentIdentity('', 'auto')).toThrow(/Select one/);
});

it('requires an opted-in Mac desktop launch and respects custom runtimes', () => {
  const sign = vi.fn(() => '/signed');
  const env = { ZCC_DEV_SIGN_IDENTITY: 'auto' };
  expect(devLaunchEnv(env, 'linux', sign).ELECTRON_EXEC_PATH).toBeUndefined();
  for (const overrides of [{ ZCC_SKIP_DESKTOP: '1' }, { ZCC_E2E_HOME: '/test' }, { ZCC_DEV_SIGN_IDENTITY: 'off' }, { ZCC_DEV_SIGN_IDENTITY: '' }]) {
    expect(devLaunchEnv({ ...env, ...overrides }, 'darwin', sign).ELECTRON_EXEC_PATH).toBeUndefined();
  }
  expect(devLaunchEnv({ ...env, ELECTRON_EXEC_PATH: '/mine' }, 'darwin', sign).ELECTRON_EXEC_PATH).toBe('/mine');
  expect(sign).not.toHaveBeenCalled();
  expect(devLaunchEnv(env, 'darwin', sign)).toEqual({ ...env, ELECTRON_EXEC_PATH: '/signed' });
  expect(env).not.toHaveProperty('ELECTRON_EXEC_PATH');
  expect(sign).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'auto');
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dev-sign-test-'));
  roots.push(root);
  const cacheRoot = join(root, 'cache');
  const write = (path: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, 'sample'); };
  write(join(root, 'node_modules/electron/dist/version'));
  write(join(root, 'resources/icon.icns'));
  const execute = vi.fn((tool: string, args: string[]) => {
    if (tool.endsWith('/security')) return list;
    if (tool.endsWith('/ditto')) {
      const contents = join(args.at(-1)!, 'Contents');
      write(join(contents, 'Resources/electron.icns'));
      write(join(contents, 'MacOS/Electron'));
      write(join(contents, 'Frameworks/Electron Helper.app/Contents/Info.plist'));
      write(join(contents, 'Frameworks/Electron Framework.framework/Versions/A/Libraries/library.dylib'));
      write(join(contents, 'Frameworks/Electron Framework.framework/Versions/A/Libraries/config.json'));
    }
    return '';
  });
  return { root, execute, cacheRoot, prepare: () => prepareSignedDevElectron(root, 'auto', { execute, cacheRoot }) };
}

it('signs nested code before the app and verifies the exact identity on every cache hit', () => {
  const { prepare, execute } = fixture();
  const path = prepare();
  expect(existsSync(path)).toBe(true);
  const calls = execute.mock.calls.map(([, args]) => args);
  const signed = calls.filter(args => args.includes('--sign')).map(args => args.at(-1));
  expect(signed[0]).toMatch(/library.dylib$/);
  expect(signed.at(-1)).toMatch(/Zana Dev.app$/);
  expect(signed.every(path => !path?.includes('node_modules') && !path?.endsWith('config.json'))).toBe(true);
  expect(calls.at(-1)).toEqual(expect.arrayContaining(['--verify', '--strict', '--deep', expect.stringContaining(hash)]));
  execute.mockClear();
  expect(prepare()).toBe(path);
  expect(execute.mock.calls.map(([, args]) => args[0])).toEqual(['find-identity', '--verify']);
  execute.mockImplementation((tool) => { if (tool.endsWith('/security')) return list; throw new Error('invalid signature'); });
  expect(prepare).toThrow('invalid signature');
});

it('removes staging on failure without publishing an unsigned fallback', () => {
  const { execute, prepare, cacheRoot } = fixture();
  execute.mockImplementationOnce(() => list).mockImplementationOnce(() => { throw new Error('copy failed'); });
  expect(prepare).toThrow('copy failed');
  expect(readdirSync(cacheRoot)).toEqual([]);
});
