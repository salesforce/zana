/**
 * Fake harness binaries for isolated / PATH-prepared live tests.
 *
 * Attach-mode (`Zcc.connect()`) cannot rewrite Electron's PATH after boot.
 * Point a launch profile's binary config key at one of these stubs, or start
 * the app with them already on PATH. `provider: "fake"` + `connect()` throws.
 *
 * Job Team coordinator fixtures stay in `e2e/sdk/harness.ts`.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type HarnessProfile = 'claude' | 'generic';

export type HarnessSequence =
  | 'working-hold'
  | 'work-then-idle'
  | 'work-then-exit'
  | 'plain-hold'
  | 'plain-exit';

export interface FakeAgentOptions {
  profile?: HarnessProfile;
  sequence?: HarnessSequence;
  /** Legacy POSIX `sh` body. Wins over `nodeScript`; not runnable on Windows. */
  script?: string;
  /** CommonJS body run by Node (`args` is `process.argv.slice(2)`); also runs on Windows. */
  nodeScript?: string;
  exitCode?: number;
  idleTitle?: string;
  workingTitle?: string;
}

export interface FakeAgentBinary {
  path: string;
  dir: string;
  cleanup(): void;
}

const BRAILLE_WORKING = '\u2809';
const IDLE_MARK = '\u2733';
const VERSION_INTERCEPT = 'if (args[0] === "--version") { console.log("2.1.220 (Claude Code)"); process.exit(0); }';
const HOLD = 'process.stdin.pipe(process.stdout); process.stdin.resume();';

/** A JS string literal safe to embed in generated source: JSON plus the characters JSON leaves raw. */
function jsLiteral(value: string): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function oscTitle(title: string): string {
  return `process.stdout.write(${jsLiteral(`\u001b]2;${title}\u0007`)});`;
}

function presetBody(opts: FakeAgentOptions): string {
  const profile = opts.profile ?? 'claude';
  const seq = opts.sequence ?? (profile === 'claude' ? 'working-hold' : 'plain-hold');
  const working = opts.workingTitle ?? 'Cooking';
  const idle = opts.idleTitle ?? 'ready';
  const code = Number.isInteger(opts.exitCode) ? (opts.exitCode as number) : 0;
  const generic = 'console.log("generic agent running");';

  switch (seq) {
    case 'working-hold':
      return [VERSION_INTERCEPT, oscTitle(`${BRAILLE_WORKING} ${working}`), HOLD].join('\n');
    case 'work-then-idle':
      return [
        VERSION_INTERCEPT,
        oscTitle(`${BRAILLE_WORKING} ${working}`),
        `setTimeout(() => { ${oscTitle(`${IDLE_MARK} ${idle}`)} ${HOLD} }, 1000);`
      ].join('\n');
    case 'work-then-exit':
      return [VERSION_INTERCEPT, oscTitle(`${BRAILLE_WORKING} ${working}`), `setTimeout(() => process.exit(${code}), 1000);`].join('\n');
    case 'plain-hold':
      return [VERSION_INTERCEPT, generic, HOLD].join('\n');
    case 'plain-exit':
      return [VERSION_INTERCEPT, generic, `setTimeout(() => process.exit(${code}), 1000);`].join('\n');
    default:
      return [VERSION_INTERCEPT, HOLD].join('\n');
  }
}

/**
 * Writes a stub. `script` keeps its original meaning (a POSIX `sh` body). Presets and `nodeScript`
 * write a Node stub (no `sh`, so it also runs on Windows); `args` is `process.argv.slice(2)`.
 * Returns the launcher: the shebang script on POSIX, a `.cmd` shim on Windows.
 */
export function makeFakeAgentBinary(opts: FakeAgentOptions = {}, platform: NodeJS.Platform = process.platform): FakeAgentBinary {
  const profile = opts.profile ?? 'claude';
  const dir = mkdtempSync(join(tmpdir(), 'zcc-fake-agent-'));
  if (opts.script !== undefined) {
    const shPath = join(dir, `${profile}-stub.sh`);
    writeFileSync(shPath, `#!/bin/sh\n${opts.script}\n`);
    chmodSync(shPath, 0o755);
    return fakeBinary(shPath, dir);
  }
  const body = opts.nodeScript ?? presetBody(opts);
  const scriptPath = join(dir, `${profile}-stub.cjs`);
  writeFileSync(scriptPath, `#!/usr/bin/env node\nconst args = process.argv.slice(2);\n${body}\n`);
  let path = scriptPath;
  if (platform === 'win32') {
    path = join(dir, `${profile}-stub.cmd`);
    writeFileSync(path, `@echo off\r\n"${process.execPath}" "%~dp0${profile}-stub.cjs" %*\r\n`);
  } else {
    chmodSync(scriptPath, 0o755);
  }
  return fakeBinary(path, dir);
}

function fakeBinary(path: string, dir: string): FakeAgentBinary {
  return {
    path,
    dir,
    cleanup() {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
  };
}

/**
 * Hold-forever stub for Cursor/Codex/Pi/OpenCode CLI Agent launches.
 * Answers `--version` and catalog probes, then holds.
 */
export function makeFakeGenericHoldBinary(version = '2026.09.02'): FakeAgentBinary {
  return makeFakeAgentBinary({
    profile: 'generic',
    nodeScript: `
const [a, b, c] = args;
if (a === '--version') { console.log(${JSON.stringify(version)}); process.exit(0); }
if (a === 'agent' && b === 'list') { console.log('build (primary)'); console.log('plan (primary)'); process.exit(0); }
if (a === 'debug' && b === 'agent') { console.log(JSON.stringify({ name: c, permission: { read: true }, tools: { bash: true } })); process.exit(0); }
if (a === '--list-models' || a === 'app-server' || a === 'agent' || a === 'acp') process.exit(0);
console.log('generic agent running');
${HOLD}`
  });
}

/**
 * OpenCode catalog fixture. Unexpected spawn (including `--model` riding with
 * `--agent`) exits 64 — the nativeRolePinsModel regression contract.
 */
export function makeFakeOpenCodeBinary(): FakeAgentBinary {
  return makeFakeAgentBinary({
    profile: 'generic',
    nodeScript: `
const [a, b, c] = args;
if (a === '--version') { console.log('1.18.10'); process.exit(0); }
if (a === 'agent' && b === 'list') {
  for (const l of ['build (primary)', 'plan (primary)', 'hidden-system (primary)', 'worker (subagent)']) console.log(l);
  process.exit(0);
}
if (a === 'debug' && b === 'agent') {
  const base = { name: c, permission: { read: true } };
  console.log(JSON.stringify(c === 'hidden-system' ? { ...base, hidden: true } : { ...base, tools: { bash: true } }));
  process.exit(0);
}
const note = args.includes('--agent') && args.includes('--model') ? ' (role XOR model)' : '';
console.error('unexpected fake OpenCode invocation: ' + args.join(' ') + note);
process.exit(64);`
  });
}
