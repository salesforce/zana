import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { preparePluginRuntime } from '../../packages/plugin-build/src/prepare-plugin-runtime.js';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { expect, type launchApp } from '../fixtures/app.js';
import { captureElectronScreenshot } from '../fixtures/native-screenshot.js';

const exec = promisify(execFile);
const configText = [
  'onboarding = false', '[terminal]', 'default_shell = "/bin/sh"', 'shell_mode = "non_login"',
  '[update]', 'version_check = false', 'manifest_check = false', '[remote]', 'manage_ssh_config = false',
].join('\n');

export type App = Awaited<ReturnType<typeof launchApp>>;

export async function startFixture(home: string, cwd: string) {
  const binary = process.env.HERDR_E2E_BIN;
  if (!binary) throw new Error('Run the fixture through e2e/herdr/run.mjs.');
  // Keep both named and direct UNIX socket paths short even on macOS.
  const root = mkdtempSync('/tmp/herdr-e2e-');
  const config = join(root, 'demo.toml');
  const socket = join(root, 'demo.sock');
  writeFileSync(config, configText);
  const xdg = {
    XDG_CONFIG_HOME: join(root, 'config'), XDG_DATA_HOME: join(root, 'data'),
    XDG_STATE_HOME: join(root, 'state'), XDG_RUNTIME_DIR: root,
  };
  const personalDir = join(xdg.XDG_CONFIG_HOME, 'herdr');
  mkdirSync(personalDir, { recursive: true });
  writeFileSync(join(personalDir, 'config.toml'), configText.replace('onboarding = false', 'onboarding = true'));
  const env = { HOME: home, SHELL: '/bin/sh', TERM: 'xterm-256color', LANG: 'C', PATH: '/usr/bin:/bin', ...xdg };
  const demoEnv = { ...env, HERDR_SOCKET_PATH: socket, HERDR_CONFIG_PATH: config };
  const run = (...args: string[]) => exec(binary, args, { env: demoEnv, cwd, timeout: 5000, maxBuffer: 1024 * 1024 });
  const child = spawn(binary, ['server'], { env: demoEnv, cwd, stdio: 'ignore' });
  const stopped = new Promise<void>(resolve => {
    child.once('exit', () => resolve());
    child.once('error', () => resolve());
  });
  async function stop() {
    await run('server', 'stop').catch(() => {});
    child.kill();
    await Promise.race([stopped, new Promise<void>(resolve => setTimeout(resolve, 1500))]);
    rmSync(root, { recursive: true, force: true });
  }
  function named(projectId: string, projectPath: string, ...args: string[]) {
    const name = 'zcc-' + createHash('sha256').update(projectId + '\0' + realpathSync(projectPath)).digest('hex').slice(0, 16);
    return exec(binary, ['--session', name, ...args], { env, cwd: projectPath, timeout: 5000, maxBuffer: 1024 * 1024 });
  }
  try {
    await expect.poll(async () => {
      try { return JSON.parse((await run('workspace', 'list')).stdout).result.type; }
      catch { return ''; }
    }, { timeout: 10_000 }).toBe('workspace_list');
    const response = await run('workspace', 'create', '--cwd', cwd, '--label', 'Review project', '--focus');
    const paneId: string = JSON.parse(response.stdout).result.root_pane.pane_id;
    await run('pane', 'rename', paneId, 'Herdr shell');
    return { binary, socket, config, xdg, paneId, run, named, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

export async function installFixture(home: string, projectId: string, trial: { binary: string; socket: string; config: string }) {
  const source = process.env.HERDR_E2E_PLUGIN_DIR ?? fileURLToPath(new URL('../../plugins/herdr-preview/', import.meta.url));
  const rootDir = join(home, 'herdr-preview');
  const registry = join(home, '.zcc', 'plugins');
  mkdirSync(registry, { recursive: true });
  const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  await preparePluginRuntime(source, rootDir, version);
  const manifest = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  writeFileSync(join(rootDir, 'trial.json'), JSON.stringify({ binary: trial.binary, socket: trial.socket, config: trial.config, terminalProjectId: projectId }));
  const record = {
    id: 'herdr-preview', name: manifest.zcc.name, description: manifest.zcc.description, version: manifest.version,
    icon: 'Terminal', enabled: true, status: 'running', statusDetail: null, provenance: 'direct', sourceKind: 'path',
    source: 'path:' + rootDir, rootDir, serverEntry: './server.mjs', appEntry: './app.js', toolPolicy: 'false',
    npmResolvedVersion: null, npmIntegrity: null, gitResolvedCommit: null, catalogMarketplace: null,
    catalogEntryId: null, installedAt: Date.now(), updatedAt: Date.now(),
  };
  writeFileSync(join(registry, 'installed.json'), JSON.stringify({ version: 1, plugins: [record] }));
}

export async function typeCommand(win: Page, input: Locator, command: string) {
  await input.focus();
  await win.keyboard.type(command);
  await win.keyboard.press('Enter');
}

// The TUI paints all its controls as terminal cells, including box drawing and
// labels that can span multiple xterm runs. Measure the visible glyphs in CSS
// pixels so a real pointer can grab the same cell at any zoom or font size.
export async function terminalTextBounds(rows: Locator, marker: string, lineContaining = marker, last = false) {
  const row = rows.locator(':scope > div').filter({ hasText: lineContaining }).first();
  return terminalRowTextBounds(row, marker, last);
}

export async function terminalRowTextBounds(row: Locator, marker: string, last = false) {
  await expect(row).toContainText(marker);
  return row.evaluate((line, { marker, last }) => {
    const text = line.textContent ?? '';
    const index = last ? text.lastIndexOf(marker) : text.indexOf(marker);
    const range = line.ownerDocument.createRange();
    const walk = line.ownerDocument.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    let offset = 0;
    while (walk.nextNode()) {
      const node = walk.currentNode;
      const end = offset + (node.textContent?.length ?? 0);
      if (offset <= index && index < end) range.setStart(node, index - offset);
      if (offset < index + marker.length && index + marker.length <= end) {
        range.setEnd(node, index + marker.length - offset);
        const { x, y, width, height } = range.getBoundingClientRect();
        return { x, y, width, height };
      }
      offset = end;
    }
    throw new Error('Missing terminal text ' + marker);
  }, { marker, last });
}

type DragObservation = { afterPress?: () => Promise<void>; beforeRelease?: () => Promise<void> };

export async function dragPointer(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, observe: DragObservation = {}) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  try {
    await observe.afterPress?.();
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await observe.beforeRelease?.();
  }
  finally { await page.mouse.up(); }
}

export async function screenshot(app: App, info: TestInfo, name: string) {
  if (process.env.HERDR_E2E_SCREENSHOTS !== '1') return;
  await app.window.mouse.move(3, 3);
  await app.window.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
  const path = info.outputPath(name + '.png');
  await captureElectronScreenshot(app.electron, app.window, path);
  await info.attach(name, { path, contentType: 'image/png' });
}
