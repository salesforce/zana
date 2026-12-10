import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { resolveBundledPnpmCli } from './pnpm-cli.js';

const { exists } = vi.hoisted(() => ({ exists: vi.fn() }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  exists.mockImplementation(fs.existsSync);
  return { ...fs, existsSync: exists };
});

it('falls back to the workspace pnpm package when no runtime has been built', () => {
  exists.mockReturnValue(false);
  try {
    expect(resolveBundledPnpmCli().replaceAll('\\', '/')).toMatch(/node_modules\/.*pnpm\/bin\/pnpm\.mjs$/);
  } finally { exists.mockReset(); }
});

it('locates bundled pnpm in the packaged desktop resources', async () => {
  exists.mockImplementation((await vi.importActual<typeof import('node:fs')>('node:fs')).existsSync);
  const resources = await mkdtemp(join(tmpdir(), 'zcc-pnpm-resources-'));
  const file = join(resources, 'zcc-cli/runtime/pnpm/bin/pnpm.mjs');
  const runtime = process as NodeJS.Process & { resourcesPath?: string };
  const previous = runtime.resourcesPath;
  try {
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, '// bundled pnpm');
    runtime.resourcesPath = resources;
    expect(resolveBundledPnpmCli()).toBe(file);
  } finally {
    if (previous === undefined) delete runtime.resourcesPath; else runtime.resourcesPath = previous;
    await rm(resources, { recursive: true, force: true });
  }
});

it('forwards npm connection settings to pnpm and leaves everything else alone', async () => {
  const { pnpmConfigEnvFromNpm } = await import('./pnpm-cli.js');
  expect(pnpmConfigEnvFromNpm({
    npm_config_registry: 'https://registry.example.test/', NPM_CONFIG_HTTPS_PROXY: 'http://proxy:1', 'npm_config_strict-ssl': 'false',
    npm_config_allow_scripts: 'x', npm_config_ignore_scripts: 'false', 'npm_config_@scope:registry': 'https://scoped.test/', PATH: '/bin'
  })).toEqual({
    pnpm_config_registry: 'https://registry.example.test/', pnpm_config_https_proxy: 'http://proxy:1', pnpm_config_strict_ssl: 'false'
  });
});

it('keeps an explicit pnpm_config value over the npm spelling', async () => {
  const { pnpmConfigEnvFromNpm } = await import('./pnpm-cli.js');
  expect(pnpmConfigEnvFromNpm({ npm_config_registry: 'https://npm.test/', PNPM_CONFIG_REGISTRY: 'https://pnpm.test/' })).toEqual({});
});
