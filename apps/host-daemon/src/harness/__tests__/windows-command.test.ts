import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CMD_COMMAND_LINE_LIMIT,
  CREATE_PROCESS_COMMAND_LINE_LIMIT,
  SHIM_READ_CAP,
  assertWindowsCommandLineFits,
  forwardingShimTarget,
  parseForwardingShim,
  resetWindowsShimCacheForTests,
  windowsCommandLineLength,
  windowsDirectLaunch
} from '../windows-command.js';

const root = mkdtempSync(join(tmpdir(), 'windows-command-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// A folder with a space and an apostrophe, like a real user profile path.
const binDir = join(root, "real bin o'brien");
mkdirSync(binDir);
const exe = join(binDir, 'claude.exe');
writeFileSync(exe, 'MZ');
const shimDir = join(root, 'shims');
mkdirSync(shimDir);

let shimCount = 0;
function shim(text: string, name = `s${shimCount++}.cmd`): string {
  const path = join(shimDir, name);
  writeFileSync(path, text, { mode: 0o700 });
  return path;
}

beforeEach(() => resetWindowsShimCacheForTests());

describe('parseForwardingShim', () => {
  const at = join(shimDir, 'x.cmd');

  it.each([
    ['launcher one-liner', `@"${exe}" %*`],
    ['echo off + quoted target', `@echo off\r\n"${exe}" %*\r\n`],
    ['rem and :: comments and blank lines', `@ECHO OFF\r\nrem launcher\r\n:: note\r\n\r\n"${exe}" %*\r\n`]
  ])('unwraps %s', (_name, text) => {
    expect(parseForwardingShim(text, at)).toEqual({ command: exe, leadingArgs: [] });
  });

  it('keeps literal leading arguments and resolves %~dp0 against the shim folder', () => {
    const local = join(shimDir, 'node_modules', 'tool');
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, 'tool.exe'), 'MZ');
    // The platform separator, so the folder also resolves on the Linux CI runner.
    const text = `@ECHO off\r\n"%~dp0node_modules${sep}tool${sep}tool.exe" --flag "two words" %*\r\n`;
    expect(parseForwardingShim(text, at)).toEqual({
      command: join(local, 'tool.exe'),
      leadingArgs: ['--flag', 'two words']
    });
  });

  it('accepts cmd syntax characters inside quotes, like a "Program Files (x86)" target', () => {
    const x86 = join(root, 'Program Files (x86)', 'Tool');
    mkdirSync(x86, { recursive: true });
    const tool = join(x86, 'claude.exe');
    writeFileSync(tool, 'MZ');
    expect(parseForwardingShim(`@"${tool}" "a & b | (c)" %*`, at)).toEqual({
      command: tool,
      leadingArgs: ['a & b | (c)']
    });
  });

  it('resolves an extensionless target to its .exe, as cmd.exe does through PATHEXT', () => {
    // The real shape: `@"…\claude-code\2.1.291\claude" %*`, with a version folder containing dots.
    const versioned = join(root, 'pkgs', '2.1.291');
    mkdirSync(versioned, { recursive: true });
    writeFileSync(join(versioned, 'claude'), 'MZ');
    writeFileSync(join(versioned, 'claude.exe'), 'MZ');
    expect(parseForwardingShim(`@"${join(versioned, 'claude')}" %*`, at)).toEqual({
      command: join(versioned, 'claude.exe'),
      leadingArgs: []
    });
  });

  it('leaves an extensionless target without an .exe sibling, or with another extension, alone', () => {
    const lone = join(root, 'lone');
    mkdirSync(lone, { recursive: true });
    writeFileSync(join(lone, 'claude'), 'MZ');
    writeFileSync(join(lone, 'cli.js'), '');
    expect(parseForwardingShim(`@"${join(lone, 'claude')}" %*`, at)).toBeNull();
    expect(parseForwardingShim(`@"${join(lone, 'cli.js')}" %*`, at)).toBeNull();
  });

  it('rejects the same characters outside quotes', () => {
    // No space in the folder, so the target can be a bare token.
    const bare = join(root, 'paren(x86)');
    mkdirSync(bare, { recursive: true });
    const tool = join(bare, 'claude.exe');
    writeFileSync(tool, 'MZ');
    expect(parseForwardingShim(`@${tool} %*`, at)).toBeNull();
    expect(parseForwardingShim(`@"${tool}" %*`, at)).toEqual({ command: tool, leadingArgs: [] });
  });

  it.each([
    ['an environment variable inside quotes', `@"${exe}" "%USERPROFILE%" %*`],
    ['delayed expansion inside quotes', `@"${exe}" "!X!" %*`],
    ['no %* forwarding', `@"${exe}"`],
    ['two commands', `@echo off\r\nset X=1\r\n"${exe}" %*`],
    ['an environment variable in an argument', `@"${exe}" --home %USERPROFILE% %*`],
    ['delayed expansion', `@"${exe}" !X! %*`],
    ['a pipe', `@"${exe}" %* | more`],
    ['a redirect before %*', `@"${exe}" > log %*`],
    ['an unbalanced quote', `@"${exe} %*`],
    ['a node script target (not an exe)', `@"node" "cli.js" %*`],
    ['a relative exe', `@claude.exe %*`],
    ['a missing exe', `@"${join(binDir, 'gone.exe')}" %*`],
    ['an empty file', ''],
    ['a bare %~dp0', `@%~dp0 %*`]
  ])('leaves a shim with %s alone', (_name, text) => {
    expect(parseForwardingShim(text, at)).toBeNull();
  });
});

describe('windowsDirectLaunch', () => {
  it('swaps a forwarding .cmd for its exe on win32 and keeps every argument verbatim', () => {
    const path = shim(`@"${exe}" %*`);
    const args = ['--append-system-prompt', 'a & b | c %PATH% ^ "quoted" \u2019x\u2019', '--settings', '{"a":1}'];
    expect(windowsDirectLaunch(path, args, 'win32')).toEqual({ command: exe, args });
  });

  it('matches .bat and upper-case extensions', () => {
    const path = shim(`@"${exe}" %*`, 'UPPER.BAT');
    expect(windowsDirectLaunch(path, ['-p'], 'win32')).toEqual({ command: exe, args: ['-p'] });
  });

  it('prepends the shim literal args', () => {
    const path = shim(`@"${exe}" --native %*`);
    expect(windowsDirectLaunch(path, ['-p'], 'win32').args).toEqual(['--native', '-p']);
  });

  it.each(['darwin', 'linux'] as const)('is identity on %s', (platform) => {
    const path = shim(`@"${exe}" %*`);
    expect(windowsDirectLaunch(path, ['-p'], platform)).toEqual({ command: path, args: ['-p'] });
  });

  it('is identity for an exe, an unparseable shim, a missing shim and an oversized shim', () => {
    const complex = shim(`@echo off\r\nsetlocal\r\n"${exe}" %*`);
    const big = shim(`@"${exe}" %*\r\n${'rem x\r\n'.repeat(SHIM_READ_CAP)}`);
    for (const command of [exe, complex, join(shimDir, 'missing.cmd'), big, shimDir + '.cmd']) {
      expect(windowsDirectLaunch(command, ['-p'], 'win32')).toEqual({ command, args: ['-p'] });
    }
  });
});

describe('windowsDirectLaunch with package-manager shims', () => {
  const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'windows-shims');
  // A global npm folder like %APPDATA%\npm, with codex installed under it.
  const npmDir = join(root, "npm o'brien");
  const codexJs = join(npmDir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  mkdirSync(dirname(codexJs), { recursive: true });
  writeFileSync(codexJs, '');
  const codexCmd = join(npmDir, 'codex.cmd');
  copyFileSync(join(fixtures, 'npm-codex.cmd'), codexCmd);
  const nodeDir = join(root, 'nodejs');
  mkdirSync(nodeDir);
  const node = join(nodeDir, 'node.exe');
  writeFileSync(node, 'MZ');
  const env = { PATH: `${npmDir};${nodeDir}`, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  const args = ['-c', 'developer_instructions="a & b | c %PATH% ^ \u2019x\u2019"', 'say hi'];

  it('runs the real npm codex.cmd as node.exe <codex.js> with every argument verbatim', () => {
    expect(windowsDirectLaunch(codexCmd, args, 'win32', env)).toEqual({ command: node, args: [codexJs, ...args] });
  });

  it('prefers node.exe next to the shim, as the shim does', () => {
    const local = join(npmDir, 'node.exe');
    writeFileSync(local, 'MZ');
    try {
      expect(windowsDirectLaunch(codexCmd, ['x'], 'win32', env)).toEqual({ command: local, args: [codexJs, 'x'] });
    } finally {
      rmSync(local);
    }
  });

  it('carries the pnpm NODE_PATH in env', () => {
    const pnpmBin = join(root, 'proj', 'node_modules', '.bin');
    const cli = join(pnpmBin, '..', '@fixture', 'echo-cli', 'bin', 'echo-cli.js');
    mkdirSync(dirname(cli), { recursive: true });
    mkdirSync(pnpmBin, { recursive: true });
    writeFileSync(cli, '');
    const shimPath = join(pnpmBin, 'echo-cli.CMD');
    copyFileSync(join(fixtures, 'pnpm-node-path.cmd'), shimPath);
    const launch = windowsDirectLaunch(shimPath, ['x'], 'win32', env);
    expect(launch).toMatchObject({ command: node, args: [cli, 'x'] });
    expect(launch.env?.NODE_PATH).toMatch(/^C:\\proj\\node_modules\\\.pnpm\\@fixture\+echo-cli@file/);
  });

  it('keeps the shim when node can only be found as a node.cmd, or not at all, or the script is gone', () => {
    const nvm = join(root, 'nvm');
    mkdirSync(nvm);
    writeFileSync(join(nvm, 'node.cmd'), '@echo off');
    expect(windowsDirectLaunch(codexCmd, ['x'], 'win32', { PATH: `${nvm};${nodeDir}` })).toEqual({ command: codexCmd, args: ['x'] });
    expect(windowsDirectLaunch(codexCmd, ['x'], 'win32', { PATH: npmDir })).toEqual({ command: codexCmd, args: ['x'] });
    const orphan = join(root, 'orphan', 'codex.cmd');
    mkdirSync(dirname(orphan));
    copyFileSync(join(fixtures, 'npm-codex.cmd'), orphan);
    expect(windowsDirectLaunch(orphan, ['x'], 'win32', env)).toEqual({ command: orphan, args: ['x'] });
  });

  it('keeps a /bin/sh shim on cmd.exe', () => {
    const sh = join(npmDir, 'run.cmd');
    copyFileSync(join(fixtures, 'npm-sh.cmd'), sh);
    expect(windowsDirectLaunch(sh, ['x'], 'win32', env)).toEqual({ command: sh, args: ['x'] });
  });

  it.each(['darwin', 'linux'] as const)('is identity on %s', (platform) => {
    expect(windowsDirectLaunch(codexCmd, ['x'], platform, env)).toEqual({ command: codexCmd, args: ['x'] });
  });
});

describe('forwardingShimTarget cache', () => {
  it('returns null for a package-manager shim', () => {
    const path = shim(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'windows-shims', 'npm-exe.cmd'), 'utf8'));
    expect(forwardingShimTarget(path)).toBeNull();
  });

  it('re-reads a shim after it changes and caches a miss', () => {
    const path = shim('@echo off\r\nsetlocal\r\n');
    expect(forwardingShimTarget(path)).toBeNull();
    expect(forwardingShimTarget(path)).toBeNull();
    writeFileSync(path, `@"${exe}" %*`);
    const later = new Date(Date.now() + 5_000);
    utimesSync(path, later, later);
    expect(forwardingShimTarget(path)).toEqual({ command: exe, leadingArgs: [] });
  });

  it('falls back to the shim when its target is removed after a cached hit', () => {
    const target = join(binDir, 'removed.exe');
    writeFileSync(target, 'MZ');
    const path = shim(`@"${target}" %*`);
    expect(forwardingShimTarget(path)).toEqual({ command: target, leadingArgs: [] });
    rmSync(target);
    expect(forwardingShimTarget(path)).toBeNull();
    expect(windowsDirectLaunch(path, ['-p'], 'win32')).toEqual({ command: path, args: ['-p'] });
  });

  it('unwraps a shim once its target is installed after a cached miss', () => {
    const target = join(binDir, 'later.exe');
    const path = shim(`@"${target}" %*`);
    expect(forwardingShimTarget(path)).toBeNull();
    writeFileSync(target, 'MZ');
    expect(forwardingShimTarget(path)).toEqual({ command: target, leadingArgs: [] });
  });

  it('stays bounded when many shims are seen', () => {
    const first = shim(`@"${exe}" %*`);
    expect(forwardingShimTarget(first)).not.toBeNull();
    for (let i = 0; i < 70; i++) forwardingShimTarget(shim(`@"${exe}" %*`));
    // The first entry was evicted; re-parsing it still works.
    expect(forwardingShimTarget(first)).toEqual({ command: exe, leadingArgs: [] });
  });
});

describe('windowsCommandLineLength', () => {
  // node-pty's own builder: the exact string handed to CreateProcess.
  const { argsToCommandLine } = createRequire(import.meta.url)('node-pty/lib/windowsPtyAgent.js') as {
    argsToCommandLine: (file: string, args: string[]) => string;
  };

  it.each([
    [[]],
    [['plain', 'two words', '', 'tab\there']],
    [['"already quoted"', '"lopsided', 'ends"', 'a"b', 'trail\\', 'sp ace\\', 'x\\\\"y', '{"k":"v w"}']],
    [['--append-system-prompt', 'You are running inside Zana.\nUse "inbox_push".\\n C:\\Users\\x y\\']],
    // Astral characters are surrogate pairs: two UTF-16 units each.
    [['x\u{1F600}y', 'emoji \u{1F600} "\u{1F680}"\\', '\u{1F600}']]
  ])('matches node-pty argsToCommandLine for %j', (args) => {
    const file = 'C:\\Program Files\\Claude\\claude.exe';
    expect(windowsCommandLineLength(file, args)).toBe(argsToCommandLine(file, args).length);
  });
});

describe('assertWindowsCommandLineFits', () => {
  const pad = (n: number) => 'x'.repeat(n);

  it('allows a batch file up to 8191 characters and rejects one past it', () => {
    const cmd = 'C:\\bin\\claude.cmd';
    const fits = pad(CMD_COMMAND_LINE_LIMIT - cmd.length - 1);
    expect(() => assertWindowsCommandLineFits(cmd, [fits], 'win32')).not.toThrow();
    expect(() => assertWindowsCommandLineFits(cmd, [fits + 'x'], 'win32')).toThrow(
      `Cannot start ${cmd}: its command line is 8192 characters, over the Windows limit of 8191. It is a batch file, so it runs through cmd.exe. Set the harness binary to the program's .exe instead. For an npm, pnpm or yarn shim, putting node.exe ahead of any node.cmd or node.bat on PATH also works.`
    );
  });

  it('allows an exe up to 32766 characters and rejects one past it, without the batch hint', () => {
    const exePath = 'C:\\bin\\claude.exe';
    const fits = pad(CREATE_PROCESS_COMMAND_LINE_LIMIT - exePath.length - 1);
    expect(() => assertWindowsCommandLineFits(exePath, [fits], 'win32')).not.toThrow();
    expect(() => assertWindowsCommandLineFits(exePath, [fits + 'x'], 'win32')).toThrow(
      /^Cannot start C:\\bin\\claude\.exe: its command line is 32767 characters, over the Windows limit of 32766\.$/
    );
  });

  it('counts an emoji as two characters at the batch limit', () => {
    const cmd = 'C:\\bin\\claude.cmd';
    // 8190 UTF-16 units: one under the limit, so one emoji (two units) goes over.
    const almost = pad(CMD_COMMAND_LINE_LIMIT - cmd.length - 2);
    expect(() => assertWindowsCommandLineFits(cmd, [almost + 'x'], 'win32')).not.toThrow();
    expect(() => assertWindowsCommandLineFits(cmd, [almost + '\u{1F600}'], 'win32')).toThrow(
      /its command line is 8192 characters, over the Windows limit of 8191/
    );
  });

  it.each(['darwin', 'linux'] as const)('never throws on %s', (platform) => {
    expect(() => assertWindowsCommandLineFits('claude.cmd', [pad(100_000)], platform)).not.toThrow();
  });
});
