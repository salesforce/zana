import { existsSync, mkdirSync, readFileSync, realpathSync, watch } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { PLUGIN_SDK_VERSION, derivePluginId } from '@zana-ai/zcc-plugin-sdk';
import { clampPluginStarterKind, scaffoldPlugin } from '@zana-ai/zcc-plugin-templates';
import {
  buildPlugin,
  buildPluginApp,
  buildPluginServer,
  buildPluginHost,
  getPluginBuildToolchain,
  createPluginDevLoop,
  syncPluginTypes
} from '@zana-ai/zcc-plugin-build';
import { jsonResult, textResult, type CliResult } from './cli-result.js';
import { callControlPlane, isAppRunning } from './control-client.js';
import { productRequest, type ProductHttpDeps } from './product-http.js';

interface InstalledFile {
  version: 1;
  plugins: Array<{
    id: string;
    name: string;
    version: string;
    enabled: boolean;
    status: string;
    source: string;
  }>;
}

function findInstalledPathPluginId(dataDir: string, dir: string): string | undefined {
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    real = resolve(dir);
  }
  for (const plugin of readInstalled(dataDir).plugins) {
    const source = plugin.source.startsWith('path:') ? plugin.source.slice('path:'.length) : plugin.source;
    try {
      if (realpathSync(source) === real) return plugin.id;
    } catch {
      if (resolve(source) === real) return plugin.id;
    }
  }
  return undefined;
}

async function readLogTail(dataDir: string, pluginId: string, tail: number): Promise<string[]> {
  const files = [
    join(dataDir, 'plugins', pluginId, 'logs', 'plugin.log.1'),
    join(dataDir, 'plugins', pluginId, 'logs', 'plugin.log')
  ];
  const lines: string[] = [];
  for (const file of files) {
    if (!existsSync(file)) continue;
    try {
      lines.push(...readFileSync(file, 'utf8').split('\n').filter((line) => line.length > 0));
    } catch {
      // ignore unreadable rotated files
    }
  }
  return tail <= 0 ? [] : lines.slice(-tail);
}

function err(message: string, exitCode: number): CliResult {
  return { exitCode, stdout: '', stderr: `Error: ${message}\n` };
}

function cliBuildToolchain(dataDir: string) {
  return getPluginBuildToolchain(dataDir, {
    onFetchStart: () => process.stderr.write('Downloading the plugin build toolchain (one time)…\n'),
    onFetchDone: () => process.stderr.write('Plugin build toolchain ready.\n')
  });
}

function installScaffoldDeps(dest: string): string {
  if (process.env.VITEST || process.env.ZCC_SKIP_PLUGIN_NPM === '1') return '';
  const result = spawnSync('npm', ['install', '--include=dev', '--no-fund', '--no-audit'], {
    cwd: dest,
    encoding: 'utf8',
    timeout: 60_000
  });
  if (result.status === 0) return '';
  return `npm install skipped: ${result.stderr?.trim() || result.error?.message || 'failed'}\n`;
}

function readInstalled(dataDir: string): InstalledFile {
  const file = join(dataDir, 'plugins', 'installed.json');
  if (!existsSync(file)) return { version: 1, plugins: [] };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as InstalledFile;
    return Array.isArray(parsed.plugins) ? parsed : { version: 1, plugins: [] };
  } catch {
    return { version: 1, plugins: [] };
  }
}

async function live(
  dataDir: string,
  op: string,
  args: Record<string, unknown>,
  jsonOutput: boolean
): Promise<CliResult> {
  if (!isAppRunning(dataDir)) {
    return err('APP_NOT_RUNNING: start Zana Command Center to mutate plugins', 1);
  }
  const result = await callControlPlane({ dataDir, op, args,
    ...(['plugin.install', 'plugin.update', 'plugin.outdated'].includes(op) ? { timeoutMs: 300_000 } : {}) });
  if (!result.ok) return err(result.message ?? result.code ?? 'control plane error', 1);
  const exitCode = op === 'plugin.update' && Array.isArray((result.value as { failed?: unknown })?.failed) && (result.value as { failed: unknown[] }).failed.length > 0 ? 1 : 0;
  if (jsonOutput) return { exitCode, stdout: `${JSON.stringify(result.value, null, 2)}\n` };
  return { exitCode, stdout: `${typeof result.value === 'string' ? result.value : JSON.stringify(result.value, null, 2)}\n` };
}

/** Product HTTP — same route the renderer uses. Does not need control.sock. */
async function reloadPluginViaHttp(
  id: string,
  jsonOutput: boolean,
  httpDeps?: ProductHttpDeps
): Promise<CliResult> {
  const result = await productRequest<{ ok?: boolean; value?: unknown }>(
    'POST',
    `/api/v1/plugin-apps/${encodeURIComponent(id)}/reload`,
    { body: {}, deps: httpDeps }
  );
  if (!result.ok) return result.result;
  // The reload endpoint acknowledges the request even when the host retains a
  // previous generation after a failed factory. Verify the authoritative state.
  const snapshot = await productRequest<{
    apps: Array<{ id: string; status: string; statusDetail?: string | null }>;
  }>('GET', '/api/v1/plugin-apps', { deps: httpDeps });
  if (!snapshot.ok) return snapshot.result;
  const plugin = snapshot.data.apps?.find((entry) => entry.id === id);
  if (!plugin) return err(`Reload could not be verified: plugin ${id} is not listed`, 1);
  if (plugin.status !== 'running' || plugin.statusDetail?.startsWith('reload failed:')) {
    return err(`Plugin ${id}: ${plugin.statusDetail || plugin.status}`, 1);
  }
  if (jsonOutput) return jsonResult(result.data);
  return textResult(`Reloaded ${id}`);
}

export async function runPluginCommand(
  dataDir: string,
  subcommand: string | undefined,
  rest: string[],
  jsonOutput: boolean,
  httpDeps?: ProductHttpDeps
): Promise<CliResult> {
  if (!subcommand || subcommand === 'ls' || subcommand === 'list') {
    const file = readInstalled(dataDir);
    if (jsonOutput) return { exitCode: 0, stdout: `${JSON.stringify(file.plugins, null, 2)}\n` };
    if (file.plugins.length === 0) return { exitCode: 0, stdout: 'No plugins installed.\n' };
    const lines = file.plugins.map(
      (p) => `${p.enabled ? '*' : ' '} ${p.id.padEnd(16)} ${p.status.padEnd(12)} ${p.version}  ${p.source}`
    );
    return { exitCode: 0, stdout: `${lines.join('\n')}\n` };
  }
  if (subcommand === 'install') {
    let source = rest[0];
    if (!source) return err('plugin install requires a source (path: | git: | npm: | builtin:)', 2);
    const localPath = source.startsWith('path:') ? source.slice(5)
      : source.startsWith('.') || isAbsolute(source) || existsSync(source) ? source : null;
    if (localPath !== null) {
      if (!localPath) return err('path source requires a directory', 2);
      if (!isAppRunning(dataDir)) return err('APP_NOT_RUNNING: start Zana Command Center to mutate plugins', 1);
      const rootDir = resolve(localPath);
      try {
        // Resolve in the caller's cwd, not the desktop's. Compile before install
        // so a new UI plugin cannot silently appear as a background-only plugin.
        const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
        if (pkg.zcc?.app || pkg.zcc?.host) {
          const toolchain = await cliBuildToolchain(dataDir);
          if (pkg.zcc?.app) await buildPluginApp(rootDir, '1.0.0', { toolchain });
          if (pkg.zcc?.host) await buildPluginHost(rootDir, '1.0.0', toolchain);
        }
      } catch (error) {
        return err(`Plugin preparation failed: ${error instanceof Error ? error.message : String(error)}`, 1);
      }
      source = `path:${rootDir}`;
    }
    return live(dataDir, 'plugin.install', { source }, jsonOutput);
  }
  if (subcommand === 'reload') {
    const id = rest[0];
    if (!id) return err('plugin reload requires a <pluginId>', 2);
    return reloadPluginViaHttp(id, jsonOutput, httpDeps);
  }
  if (subcommand === 'enable' || subcommand === 'disable' || subcommand === 'remove') {
    const id = rest[0];
    if (!id) return err(`plugin ${subcommand} requires a <pluginId>`, 2);
    return live(dataDir, `plugin.${subcommand}`, { id }, jsonOutput);
  }
  if (subcommand === 'new') {
    const name = rest[0];
    if (!name) return err('plugin new requires a <name>', 2);
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'plugin';
    const id = derivePluginId(`zcc-plugin-${slug}`);
    const dest = rest.includes('--dir')
      ? rest[rest.indexOf('--dir') + 1]
      : join(process.cwd(), `zcc-plugin-${id}`);
    if (!dest) return err('plugin new --dir requires a path', 2);
    const kindFlag = rest.includes('--kind') ? rest[rest.indexOf('--kind') + 1] : undefined;
    const kind = kindFlag
      ? clampPluginStarterKind(kindFlag)
      : rest.includes('--app')
        ? 'main-panel'
        : 'agent-preset';
    mkdirSync(dest, { recursive: true });
    await scaffoldPlugin({
      targetDir: dest,
      id,
      name,
      kind,
      pluginSdkVersion: PLUGIN_SDK_VERSION
    });
    await syncPluginTypes(dest).catch(() => undefined);
    const npmNote = installScaffoldDeps(dest);
    return {
      exitCode: 0,
      stdout: `${npmNote}Created plugin scaffold in ${dest}\nNext: cd ${dest} && zcc plugin install .\n(Folder installs need Settings → Experimental → Install plugins from a local folder.)\n`
    };
  }
  if (subcommand === 'types') {
    const dir = resolve(rest[0] ?? process.cwd());
    if (!existsSync(join(dir, 'package.json'))) {
      return err('plugin types requires a package.json in the directory', 2);
    }
    const written = await syncPluginTypes(dir, { check: rest.includes('--check') });
    if (jsonOutput) return { exitCode: 0, stdout: `${JSON.stringify(written, null, 2)}\n` };
    const stale = written.filter((row) => row.outcome === 'stale');
    if (rest.includes('--check') && stale.length > 0) {
      return err(`stale types: ${stale.map((row) => row.path).join(', ')}`, 1);
    }
    return {
      exitCode: 0,
      stdout: `${written.map((row) => `${row.outcome} ${row.path}`).join('\n')}\n`
    };
  }
  if (subcommand === 'build') {
    const dir = resolve(rest[0] ?? process.cwd());
    if (!existsSync(join(dir, 'package.json'))) {
      return err('plugin build requires a package.json in the directory', 2);
    }
    const built = await buildPlugin(dir, '1.0.0', { toolchain: await cliBuildToolchain(dataDir) });
    return {
      exitCode: 0,
      stdout: `Built ${[built.server?.jsPath, built.app?.jsPath, built.host?.jsPath].filter(Boolean).join(' ') || dir}\n`
    };
  }
  if (subcommand === 'dev') {
    const paths = rest.filter((arg) => arg !== '--once');
    if (paths.length > 1 || paths.some((arg) => arg.startsWith('-'))) {
      return err('Usage: zcc plugin dev [dir] [--once]', 2);
    }
    const dir = resolve(paths[0] ?? process.cwd());
    if (!existsSync(join(dir, 'package.json'))) {
      return err('plugin dev requires a package.json in the directory', 2);
    }
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      name?: string;
      zcc?: { server?: string; app?: string; host?: string };
    };
    const id = findInstalledPathPluginId(dataDir, dir) ?? derivePluginId(pkg.name ?? `zcc-plugin-${dir}`);
    if (!findInstalledPathPluginId(dataDir, dir)) {
      return err(
        `This directory is not installed as a plugin — run \`zcc plugin install ${paths[0] ?? '.'}\` first, then re-run \`zcc plugin dev\`.`,
        2
      );
    }
    const hasApp = Boolean(pkg.zcc?.app);
    const hasServer = Boolean(pkg.zcc?.server) && !/\.tsx?$/.test(pkg.zcc?.server ?? '');
    await syncPluginTypes(dir).catch(() => undefined);
    const loop = createPluginDevLoop({
      pluginId: id,
      hasApp,
      hasServer,
      targets: async () => {
        const current = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
        return {
          hasApp: Boolean(current.zcc?.app),
          hasServer: Boolean(current.zcc?.server) && !/\.tsx?$/.test(current.zcc?.server ?? ''),
          hasHost: Boolean(current.zcc?.host)
        };
      },
      buildApp: async () => {
        await buildPluginApp(dir, '1.0.0', { minify: false, sourcemap: true, toolchain: await cliBuildToolchain(dataDir) });
      },
      buildServer: async () => {
        await buildPluginServer(dir, '1.0.0', { minify: false, sourcemap: true, toolchain: await cliBuildToolchain(dataDir) });
      },
      buildHost: async () => { await buildPluginHost(dir, '1.0.0', await cliBuildToolchain(dataDir)); },
      reloadPlugin: async () => {
        const reloaded = await reloadPluginViaHttp(id, false, httpDeps);
        if (reloaded.exitCode !== 0) {
          throw new Error((reloaded.stderr ?? reloaded.stdout).trim() || 'reload failed');
        }
      },
      log: (line) => {
        process.stderr.write(`${line}\n`);
      }
    });
    if (rest.includes('--once')) {
      loop.handleChange('package.json');
      try {
        const result = await loop.flushNow();
        if (!result) return err(`No reload was performed for ${id}`, 1);
        if (!result.ok) return err(`${result.stage} failed: ${result.message}`, 1);
        return jsonOutput
          ? jsonResult({ pluginId: id, reloaded: true })
          : textResult(`Reloaded ${id}`);
      } finally {
        loop.dispose();
      }
    }
    const rebuild = [hasApp ? 'frontend' : null, hasServer ? 'server' : null].filter(Boolean).join(' + ');
    process.stderr.write(
      `Watching ${dir} for plugin "${id}"${rebuild ? ` (${rebuild} rebuild + reload on change)` : ' (reload on change)'} — Ctrl+C to stop.\n`
    );
    const watcher = watch(dir, { recursive: true }, (_event, filename) => {
      if (typeof filename === 'string') loop.handleChange(relative(dir, join(dir, filename)));
    });
    await new Promise<void>((resolveWait) => {
      const stop = () => {
        loop.dispose();
        watcher.close();
        resolveWait();
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return { exitCode: 0, stdout: `Stopped watching ${dir}\n` };
  }
  if (subcommand === 'logs') {
    const id = rest[0];
    if (!id) return err('plugin logs requires a <pluginId>', 2);
    let n = 100;
    const nFlag = rest.indexOf('-n');
    if (nFlag >= 0) n = Number(rest[nFlag + 1]) || 100;
    const follow = rest.includes('-f') || rest.includes('--follow');
    const fetchLines = async (): Promise<string[] | CliResult> => {
      if (isAppRunning(dataDir)) {
        const result = await callControlPlane({ dataDir, op: 'plugin.logs', args: { id, n } });
        if (!result.ok) return err(result.message ?? result.code ?? 'control plane error', 1);
        return Array.isArray(result.value) ? result.value.map((row) => String(row)) : [];
      }
      return readLogTail(dataDir, id, n);
    };
    const format = (lines: string[], asJson: boolean) =>
      asJson ? `${JSON.stringify(lines, null, 2)}\n` : lines.length === 0 ? '' : `${lines.join('\n')}\n`;
    const first = await fetchLines();
    if (!Array.isArray(first)) return first;
    if (!follow) return { exitCode: 0, stdout: format(first, jsonOutput) };
    process.stdout.write(format(first, false));
    let seen = first.length;
    await new Promise<void>((resolveWait) => {
      const tick = async () => {
        const next = await fetchLines();
        if (!Array.isArray(next)) return;
        if (next.length < seen) seen = 0;
        const extra = next.slice(seen);
        seen = next.length;
        if (extra.length > 0) process.stdout.write(`${extra.join('\n')}\n`);
      };
      const timer = setInterval(() => {
        void tick();
      }, 500);
      const stop = () => {
        clearInterval(timer);
        resolveWait();
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return { exitCode: 0, stdout: '' };
  }
  if (subcommand === 'search') {
    const query = rest.join(' ').trim();
    return live(dataDir, 'plugin.search', { query }, jsonOutput);
  }
  if (subcommand === 'outdated') {
    return live(dataDir, 'plugin.outdated', {}, jsonOutput);
  }
  if (subcommand === 'update') {
    if (rest.includes('--all')) {
      if (rest.length !== 1) return err('Use plugin update <pluginId> or plugin update --all', 2);
      return live(dataDir, 'plugin.update', { all: true }, jsonOutput);
    }
    const id = rest[0];
    if (!id || rest.length !== 1 || id.startsWith('-')) return err('plugin update requires <pluginId> or --all', 2);
    return live(dataDir, 'plugin.update', { id }, jsonOutput);
  }
  if (subcommand === 'run') {
    const id = rest[0];
    if (!id) return err('plugin run requires a <pluginId>', 2);
    const { runExplicitPluginCli } = await import('./plugin-cli-proxy.js');
    return runExplicitPluginCli(dataDir, id, rest.slice(1), jsonOutput);
  }
  return err(`unknown plugin command '${subcommand}'`, 2);
}

export async function runMarketplaceCommand(
  dataDir: string,
  subcommand: string | undefined,
  rest: string[],
  jsonOutput: boolean
): Promise<CliResult> {
  if (!subcommand || subcommand === 'ls' || subcommand === 'list') {
    return live(dataDir, 'marketplace.list', {}, jsonOutput);
  }
  if (subcommand === 'add') {
    const url = rest[0];
    if (!url) return err('marketplace add requires a <manifest-url | https-repository-url | git:url[@ref] | git@host:owner/repository.git | path:dir>', 2);
    return live(dataDir, 'marketplace.add', { url }, jsonOutput);
  }
  if (subcommand === 'refresh') {
    const url = rest[0];
    if (!url) return err('marketplace refresh requires a source', 2);
    return live(dataDir, 'marketplace.refresh', { url }, jsonOutput);
  }
  if (subcommand === 'remove' || subcommand === 'rm') {
    const url = rest[0];
    if (!url) return err('marketplace remove requires a source', 2);
    return live(dataDir, 'marketplace.remove', { url }, jsonOutput);
  }
  if (subcommand === 'install') {
    const spec = rest[0];
    if (!spec) return err('marketplace install requires <id@marketplace>', 2);
    return live(dataDir, 'plugin.install', { source: spec }, jsonOutput);
  }
  return err(`unknown marketplace command '${subcommand}'`, 2);
}
