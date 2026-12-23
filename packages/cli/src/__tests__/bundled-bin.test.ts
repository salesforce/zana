import { execFile } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const bundledBin = join(repoRoot, 'packages', 'cli', 'dist', 'bin', 'zcc.js');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('bundled zcc bin', () => {
  it('ships one CLI bundle and runs it through the bare launcher with the same arguments and exit codes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zcc packaged launcher-'));
    dirs.push(root);
    const dist = join(root, 'zcc-cli');
    const bin = join(dist, 'bin');
    const launcher = join(bin, 'zcc');
    for (const file of ['package.json', 'bin/zcc', 'bin/zcc.js']) {
      cpSync(join(repoRoot, 'packages/cli/dist', file), join(dist, file));
    }
    expect(statSync(launcher).size).toBeLessThan(256);
    const options = {
      cwd: root,
      env: { ...process.env, HOME: root, USERPROFILE: root, ZCC_DATA_DIR: join(root, 'data'),
        PATH: [bin, dirname(process.execPath)].join(delimiter) }
    };
    // POSIX shells invoke the executable directly. Windows callers use Node.
    const bare = (args: string[]) => process.platform === 'win32'
      ? execFileAsync(process.execPath, [launcher, ...args], options)
      : execFileAsync('zcc', args, options);
    const args = ['guide', 'plugins', '--json'];
    const direct = await execFileAsync(process.execPath, [join(bin, 'zcc.js'), ...args], options);
    expect(JSON.parse(direct.stdout).id).toBe('plugins');
    expect((await bare(args)).stdout).toEqual(direct.stdout);
    await expect(bare(['guide', 'missing chapter'])).rejects.toMatchObject({
      code: 2, stdout: '', stderr: expect.stringContaining("Unknown guide chapter 'missing chapter'")
    });
  });

  it('scaffolds and builds outside the checkout using only packaged CLI files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zcc-packaged-authoring-'));
    dirs.push(root);
    const copied = join(root, 'cli');
    cpSync(join(repoRoot, 'packages/cli/dist'), copied, { recursive: true, dereference: true });
    const bin = join(copied, 'bin/zcc');
    const env = { ...process.env, HOME: root, USERPROFILE: root, ZCC_DATA_DIR: join(root, 'data'),
      npm_config_registry: 'https://registry.npmjs.org/', ZCC_SKIP_PLUGIN_NPM: '1', NODE_PATH: '', ESBUILD_BINARY_PATH: '' };
    await execFileAsync(process.execPath, [bin, 'plugin', 'new', 'portable', '--app'], { cwd: root, env });
    const plugin = join(root, 'zcc-plugin-portable');
    const manifest = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'));
    appendFileSync(join(plugin, manifest.zcc.app), "\nexport { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';\n");
    const { stdout } = await execFileAsync(process.execPath, [bin, 'plugin', 'build'], { cwd: plugin, env });
    expect(stdout).toContain('Built');
    const app = readFileSync(join(plugin, 'app.js'), 'utf8');
    expect(app).toContain('__ZCC_HOST_REACT__');
    expect(app).toContain('__ZCC_HOST_REACT_DOM__');
    expect(app).toContain('aria-activedescendant');
    expect(app).not.toContain(repoRoot);
    expect(app).not.toMatch(/from\s*["'](?:react|@zana-ai)/);
    expect(readFileSync(join(plugin, 'server.mjs'), 'utf8')).toContain('todos');
    expect(readFileSync(join(plugin, 'types/zcc-plugin-sdk.d.ts'), 'utf8')).toBe(
      readFileSync(join(repoRoot, 'packages/plugin-sdk/bundled-types/zcc-plugin-sdk.d.ts'), 'utf8')
    );
    expect(readFileSync(join(plugin, 'AGENTS.md'), 'utf8')).toContain('LIVE_TEST.md');
    const offline = await execFileAsync(process.execPath, [bin, 'plugin', 'build'], {
      cwd: plugin, env: { ...env, npm_config_registry: 'http://127.0.0.1:9', npm_config_fetch_retries: '0' }
    });
    expect(offline.stdout).toContain('Built');
    expect(offline.stderr).not.toContain('Downloading');
    expect(existsSync(join(copied, 'node_modules/esbuild'))).toBe(false);
    expect(existsSync(join(copied, 'runtime/pnpm/bin/pnpm.mjs'))).toBe(true);
    expect(existsSync(join(copied, 'runtime/npm'))).toBe(false);
  }, 150_000);

  it('loads plugin ls under plain Node without walking TypeScript sources', async () => {
    expect(existsSync(bundledBin)).toBe(true);
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-bundled-plugin-ls-'));
    dirs.push(dataDir);
    const { stdout, stderr } = await execFileAsync(process.execPath, [
      bundledBin,
      'plugin',
      'ls',
      '--data-dir',
      dataDir
    ]);
    expect(stderr).not.toMatch(/plugin-id\.js/);
    expect(stderr).not.toMatch(/ERR_MODULE_NOT_FOUND/);
    expect(stdout).toMatch(/No plugins installed/);
  });
});
