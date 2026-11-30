import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: spawnMock
}));

const { probeLaunch, spawnProbe } = await import('../probe-spawn.js');
const { discoverCodexModels } = await import('../codex-model-catalog.js');
const { discoverCursorModels } = await import('../cursor-model-catalog.js');
const { probeCodexHookTrust } = await import('../codex/hook-trust.js');
const { resetWindowsShimCacheForTests } = await import('../windows-command.js');

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'windows-shims');
const root = mkdtempSync(join(tmpdir(), 'zcc-probe-spawn-'));
const npmDir = join(root, 'npm bin');
const codexJs = join(npmDir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
mkdirSync(dirname(codexJs), { recursive: true });
writeFileSync(codexJs, '');
const codexCmd = join(npmDir, 'codex.cmd');
copyFileSync(join(fixtures, 'npm-codex.cmd'), codexCmd);
const nodeExe = join(npmDir, 'node.exe');
writeFileSync(nodeExe, 'MZ');
// cursor-agent.cmd runs PowerShell: no shim parser can unwrap it.
const cursorCmd = join(root, 'cursor agent', 'cursor-agent.cmd');
mkdirSync(dirname(cursorCmd), { recursive: true });
writeFileSync(cursorCmd, '@echo off\r\npowershell.exe -File "%~dp0cursor-agent.ps1" %*\r\n');

const env = { SystemRoot: String.raw`C:\Windows`, PATH: '' };

afterEach(() => {
  spawnMock.mockReset();
  resetWindowsShimCacheForTests();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('probeLaunch', () => {
  it('leaves the command alone off win32', () => {
    expect(probeLaunch('/usr/bin/codex', ['app-server'], 'linux', env)).toEqual({
      command: '/usr/bin/codex',
      args: ['app-server']
    });
  });

  it('runs an npm codex.cmd shim as node.exe plus its script, never the .cmd', () => {
    const launch = probeLaunch(codexCmd, ['app-server'], 'win32', env);
    expect(launch?.command).toBe(nodeExe);
    expect(launch?.args.at(-1)).toBe('app-server');
    expect(launch?.args.some((arg) => arg.endsWith('codex.js'))).toBe(true);
  });

  it('passes a plain exe through unchanged on win32', () => {
    expect(probeLaunch(String.raw`C:\bin\codex.exe`, ['app-server'], 'win32', env)).toEqual({
      command: String.raw`C:\bin\codex.exe`,
      args: ['app-server']
    });
  });

  it('routes a batch file nothing can unwrap through cmd.exe with vetted parts', () => {
    const launch = probeLaunch(cursorCmd, ['--list-models'], 'win32', env);
    expect(launch).toEqual({
      command: join(String.raw`C:\Windows`, 'System32', 'cmd.exe'),
      args: ['/d', '/s', '/c', `""${cursorCmd}" --list-models"`],
      windowsVerbatimArguments: true
    });
  });

  it('falls back to C:\\Windows when SystemRoot is unset', () => {
    expect(probeLaunch(cursorCmd, ['--list-models'], 'win32', {})?.command).toBe(
      join('C:\\Windows', 'System32', 'cmd.exe')
    );
  });

  it('refuses a batch path or argument cmd.exe would reinterpret', () => {
    expect(probeLaunch(String.raw`C:\a&b\x.cmd`, ['--list-models'], 'win32', env)).toBeUndefined();
    expect(probeLaunch(cursorCmd, ['--x&calc'], 'win32', env)).toBeUndefined();
  });
});

describe('spawnProbe', () => {
  const originalPlatform = process.platform;
  afterEach(() => Object.defineProperty(process, 'platform', { value: originalPlatform }));

  it('returns undefined instead of throwing when spawn throws EINVAL', () => {
    spawnMock.mockImplementation(() => {
      throw Object.assign(new Error('spawn EINVAL'), { code: 'EINVAL' });
    });
    expect(spawnProbe('/x/codex', ['app-server'], {})).toBeUndefined();
  });

  it('returns undefined when no safe launch exists', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    expect(spawnProbe(String.raw`C:\a&b\x.cmd`, ['--list-models'], {})).toBeUndefined();
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('spawns the unwrapped launch and merges shim env', () => {
    spawnMock.mockReturnValue({ pid: 1 });
    expect(spawnProbe('/x/codex', ['app-server'], { windowsHide: true })).toEqual({ pid: 1 });
    expect(spawnMock).toHaveBeenCalledWith('/x/codex', ['app-server'], {
      windowsHide: true,
      env: undefined,
      windowsVerbatimArguments: undefined
    });
  });
});

describe('probes survive a launcher that Node refuses to spawn (EINVAL)', () => {
  beforeEach(() => {
    spawnMock.mockImplementation(() => {
      throw Object.assign(new Error('spawn EINVAL'), { code: 'EINVAL' });
    });
  });

  it('codex model discovery resolves to an empty catalog', async () => {
    await expect(discoverCodexModels('codex-einval', 'k-codex-einval')).resolves.toEqual([]);
  });

  it('cursor model discovery resolves to an empty catalog', async () => {
    await expect(discoverCursorModels('cursor-einval', 'k-cursor-einval')).resolves.toEqual([]);
  });

  it('the codex hook-trust probe falls back to bypass', async () => {
    const result = await probeCodexHookTrust('codex-einval', 'k-hook-einval');
    expect(result.mode).toBe('bypass');
    expect(result.reason).toMatch(/spawn failed/);
  });
});
