/**
 * Packaging-size guard — root production deps and electron-builder filters
 * decide what lands in app.asar / extraResources. Renderer-only libraries
 * (monaco, mermaid, lucide, xterm, …) and the Pi LLM SDK are bundled into
 * `out/renderer` or `host-bridge/zcc-pi-bridge.mjs`; they must not reappear as
 * root `dependencies` or they pack ~150–250 MB of unused node_modules.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = join(here, '../../../..');
const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
const builderYml = readFileSync(join(repoRoot, 'apps/desktop/electron-builder.yml'), 'utf8');
const desktopPkg = JSON.parse(
  readFileSync(join(repoRoot, 'apps/desktop/package.json'), 'utf8')
);

/** Main actually `import`s these; they must stay asar-packed. */
const MAIN_PRODUCTION_DEPS = [
  '@modelcontextprotocol/sdk',
  'better-sqlite3',
  'croner',
  'electron-updater',
  'jiti',
  'node-pty',
  'smol-toml',
  'ws',
  'zod'
] as const;

/** Bundled into the renderer or Pi bridge — must not be root production deps. */
const RENDERER_OR_BRIDGE_ONLY_DEPS = [
  '@dnd-kit/core',
  '@dnd-kit/sortable',
  '@dnd-kit/utilities',
  '@earendil-works/pi-ai',
  '@monaco-editor/react',
  '@xterm/addon-fit',
  '@xterm/addon-search',
  '@xterm/addon-web-links',
  '@xterm/addon-webgl',
  '@xterm/xterm',
  'highlight.js',
  'lucide-react',
  'mermaid',
  'monaco-editor',
  'react',
  'react-diff-viewer-continued',
  'react-dom',
  'react-markdown',
  'rehype-highlight',
  'remark-gfm',
  'zustand'
] as const;

const ASAR_EXCLUDES = [
  'node_modules/monaco-editor/**',
  'node_modules/@monaco-editor/**',
  'node_modules/mermaid/**',
  'node_modules/lucide-react/**',
  'node_modules/highlight.js/**',
  'node_modules/@xterm/**',
  'node_modules/@earendil-works/**'
] as const;

describe('packaged app size policy', () => {
  it('ships every join companion needed by enrolled machines', () => {
    const bridge = builderYml.slice(builderYml.indexOf('to: host-bridge'), builderYml.indexOf('- from: out/packaged-plugins'));
    for (const file of ['join.mjs', 'zcc-provider-bridge-worker.mjs', 'zcc-pi-bridge.mjs', 'zcc-plugin-host-worker.mjs']) expect(bridge).toContain(`- ${file}`);
  });
  it('keeps the main-process production deps on the root package', () => {
    for (const name of MAIN_PRODUCTION_DEPS) {
      expect(pkg.dependencies, `missing root dep ${name}`).toHaveProperty(name);
    }
    expect(pkg.optionalDependencies).toHaveProperty('microsandbox');
  });

  it('does not list renderer-only or Pi-bridge packages as root production deps', () => {
    const listed = Object.keys(pkg.dependencies ?? {});
    const offenders = listed.filter((name) =>
      (RENDERER_OR_BRIDGE_ONLY_DEPS as readonly string[]).includes(name)
    );
    expect(offenders).toEqual([]);
  });

  it('asar files denylist excludes renderer-only packages', () => {
    for (const glob of ASAR_EXCLUDES) {
      expect(builderYml).toContain(`"!${glob}"`);
    }
  });

  it('trims the unused OpenCode arch after extraResources copy', () => {
    expect(builderYml).toMatch(/afterPack:\s*scripts\/after-pack-trim-opencode\.mjs/);
    expect(builderYml).toMatch(/from:\s*vendor\/opencode/);
    expect(builderYml).toMatch(/to:\s*opencode/);
  });

  it('does not pack plugin or CLI source maps', () => {
    expect(builderYml).toContain('to: zcc-cli');
    expect(builderYml).toContain('to: plugins');
    expect((builderYml.match(/"!\*\*\/\*\.map"/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it('packs only prepared plugin runtimes, without duplicating them in asar', () => {
    expect(builderYml).toContain('from: out/packaged-plugins');
    expect(builderYml).toContain('"!out/packaged-plugins/**"');
  });

  it('wipes previous dist output before packaging', () => {
    expect(pkg.scripts['clean:dist']).toBe('node scripts/clean-dist.mjs');
    expect(desktopPkg.scripts.package).toContain('run clean:dist');
    expect(desktopPkg.scripts['release:mac']).toContain('run clean:dist');
  });
});

// Exercise the pinned builder rather than matching YAML text. For pnpm it
// filters by the destination path, even when a module lives in .pnpm on disk.
describe.each([
  ['mac', 'darwin'],
  ['win', 'win32'],
  ['linux', 'linux']
] as const)('packaged runtime files on %s', (target, platform) => {
  const require = createRequire(import.meta.url);
  const { load } = require('js-yaml');
  const builder = createRequire(require.resolve('electron-builder'));
  const { doMergeConfigs } = builder('app-builder-lib/out/util/config/config.js');
  const config = doMergeConfigs([load(builderYml)]);
  const { AppFileWalker } = builder('app-builder-lib/out/util/AppFileWalker.js');
  const { getMainFileMatchers, getNodeModuleFileMatcher } = builder('app-builder-lib/out/fileMatcher.js');
  const filter = getNodeModuleFileMatcher(repoRoot, join(repoRoot, 'out'), (value: string) => value,
    config[target], { config, debugLogger: { isEnabled: false } }).createFilter();
  const ships = (file: string) => filter(join(repoRoot, '.pnpm', file), {
    moduleFullFilePath: join('node_modules', file), isDirectory: () => false
  });

  it('keeps the application allowlist when combining global and platform filters', () => {
    const info = { config, projectDir: repoRoot, buildResourcesDir: 'resources', debugLogger: { isEnabled: false } };
    const matchers = getMainFileMatchers(repoRoot, join(repoRoot, 'app'), (s: string) => s,
      config[target], { info }, join(repoRoot, 'dist'), false);
    // The walker expands negative-only sets with an implicit **/*.
    const walkers = matchers.map((matcher: unknown) => new AppFileWalker(matcher, info));
    const includes = (file: string) => walkers.some((walker: { filter: (path: string, stat: unknown) => boolean }) =>
      walker.filter(join(repoRoot, file), { isDirectory: () => false }));
    expect(includes('package.json')).toBe(true);
    expect(includes('out/main/index.js')).toBe(true);
    for (const file of ['vendor/opencode/x64/opencode', 'apps/app/src/App.tsx',
      'out/packaged-plugins/fixture/server.mjs', 'packages/cli/dist/bin/zcc', '.env']) {
      expect(includes(file), file).toBe(false);
    }
  });

  it('excludes native compilation inputs and TypeScript development files', () => {
    for (const file of [
      'better-sqlite3/deps/sqlite3/sqlite3.c',
      'better-sqlite3/src/better_sqlite3.cpp',
      'better-sqlite3/build/Release/obj/gen/sqlite3/sqlite3.h',
      'better-sqlite3/build/Release/test_extension.node',
      'zod/src/v4/core/tests/index.test.ts', 'ajv/lib/compile/index.ts',
      'node-addon-api/napi.h', 'zod/index.d.cts', 'zod/v4/core/index.d.mts', 'jiti/dist/jiti.cjs.map'
    ]) expect(ships(file), file).toBe(false);
  });

  it('keeps native bindings, JS entry points, runtime assets, and notices', () => {
    for (const file of [
      'better-sqlite3/package.json', 'better-sqlite3/lib/database.js', 'better-sqlite3/LICENSE',
      'better-sqlite3/build/Release/better_sqlite3.node', 'node-pty/build/Release/pty.node',
      'node-pty/build/Release/spawn-helper', 'node-pty/lib/index.js', 'node-pty/LICENSE',
      'zod/index.cjs', 'zod/v4/core/index.js', 'zod/locales/index.js', 'zod/LICENSE',
      'ajv/dist/compile/index.js', 'ajv/lib/refs/json-schema-draft-07.json', 'jiti/dist/jiti.cjs',
      '@superradcompany/microsandbox-darwin-arm64/bin/msb'
    ]) expect(ships(file), file).toBe(true);
  });

  it('retains PTY fallback binaries for the target OS on both architectures', () => {
    for (const os of ['win32', 'darwin', 'linux']) {
      for (const arch of ['arm64', 'x64']) {
        const dir = 'node-pty/prebuilds/' + os + '-' + arch;
        expect(ships(dir + '/pty.node'), dir).toBe(os === platform);
        expect(ships(dir + '/spawn-helper'), dir).toBe(os === platform);
      }
    }
  });
});
