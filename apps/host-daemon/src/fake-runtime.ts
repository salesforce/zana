import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRuntime, AgentRuntimeOptions } from '@zana-ai/zcc-agent-runtime';
import {
  createAgentRuntimeWithAdapters,
  createFakeAdapter,
  fakeProviderScriptPath
} from '@zana-ai/zcc-agent-runtime/test';
import { HostCommandError } from './host-command-error.js';

export function fakeProviderEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ZCC_FAKE_PROVIDER === '1' || env.ZCC_AGENT_RUNTIME_ADAPTER === 'fake';
}

/**
 * Scenario for the fake provider's answer to `thread/settings` (zana#772).
 *
 * The built-Electron E2E writes this JSON to `$HOME/.zcc/fake-thread-settings.json`
 * and the fake re-reads it on every call, so a spec switches outcomes mid-test. With no
 * file the fake answers like a provider that never advertised `threadSettings`
 * (`unsupported`), exactly as before.
 */
export interface FakeThreadSettingsScenario {
  outcome:
    | 'applied'
    | 'applied-next-turn'
    | 'unsupported'
    | 'failed'
    | 'offline'
    | 'restart-required'
    | 'blocked-by-ceiling'
    /** An old host: the command itself is unknown. */
    | 'unknown-command'
    /** Spawn a real child (the restart path) and answer from how it exited. */
    | 'restart-child';
  /** Permission approvals the bridge reports it cancelled (R5). */
  cancelledRequestIds?: string[];
  /** The active turn was stopped before the answer (R6). */
  interrupted?: boolean;
  reason?: string;
  ceiling?: 'accept-edits' | 'auto' | 'full';
  /** Fixed delay before answering. */
  delayMs?: number;
  /** Do not answer until this file exists (a deterministic `applying` window). */
  holdUntilFile?: string;
  /** `restart-child`: cwd, exit code and stdout size of the real child. */
  child?: { cwd: string; exitCode: number; stdoutBytes: number };
}

const SCENARIO_FILE = 'fake-thread-settings.json';
const LOG_FILE = 'fake-thread-settings.log.jsonl';
const CHILD_STDOUT_CAP = 1024 * 1024;
const CHILD_TIMEOUT_MS = 10_000;

function zccDir(): string {
  return join(process.env.HOME ?? homedir(), '.zcc');
}

function readScenario(): FakeThreadSettingsScenario | null {
  try {
    return JSON.parse(readFileSync(join(zccDir(), SCENARIO_FILE), 'utf8')) as FakeThreadSettingsScenario;
  } catch {
    return null;
  }
}

function recordSettingsEvent(entry: Record<string, unknown>): void {
  try {
    mkdirSync(zccDir(), { recursive: true });
    appendFileSync(join(zccDir(), LOG_FILE), `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
  } catch {
    // The log is a test probe only; never fail the provider call for it.
  }
}

async function waitFor(file: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(file) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * The restart-class path: run a real child the way the production bridges are spawned.
 * Stdout goes to a uniquely named 0600 temp file with a size cap, a timeout and cleanup on
 * every path (AGENTS.md: never trust a pipe for this under Electron main). The child reports
 * the cwd and HOME it actually saw, padded past 8192 bytes to catch pipe truncation.
 */
async function runRestartChild(child: NonNullable<FakeThreadSettingsScenario['child']>, threadId: string): Promise<{
  exitCode: number | null;
  error: string | null;
  bytes: number;
  report: { cwd?: string; home?: string; marker?: string } | null;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'zcc-fake-settings-'));
  const outFile = join(dir, 'stdout.txt');
  writeFileSync(outFile, '', { mode: 0o600 });
  const fd = openSync(outFile, 'w', 0o600);
  const script = [
    'const pad = "x".repeat(Math.max(0, Number(process.argv[1])));',
    'process.stdout.write(JSON.stringify({ cwd: process.cwd(), home: process.env.HOME, marker: process.env.ZCC_FAKE_RESTART_MARKER }) + "\\n" + pad + "\\n");',
    'process.exitCode = Number(process.argv[2]);'
  ].join('');
  try {
    return await new Promise((resolve) => {
      let settled = false;
      const done = (exitCode: number | null, error: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        let bytes = 0;
        let report: { cwd?: string; home?: string; marker?: string } | null = null;
        try {
          bytes = Math.min(statSync(outFile).size, CHILD_STDOUT_CAP);
          report = JSON.parse(readFileSync(outFile, 'utf8').split('\n', 1)[0] ?? '') as typeof report;
        } catch {
          // Missing or unreadable output is reported as zero bytes.
        }
        resolve({ exitCode, error, bytes, report });
      };
      const proc = spawn(process.execPath, ['-e', script, String(child.stdoutBytes), String(child.exitCode)], {
        cwd: child.cwd,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ZCC_FAKE_RESTART_MARKER: threadId },
        stdio: ['ignore', fd, 'ignore'],
        windowsHide: true
      });
      const timer = setTimeout(() => { proc.kill('SIGKILL'); done(null, 'timeout'); }, CHILD_TIMEOUT_MS);
      proc.once('error', (error) => done(null, error.message));
      proc.once('close', (code) => done(code, null));
    });
  } finally {
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}

type UpdateArgs = Parameters<AgentRuntime['updateThreadSettings']>[0];
type UpdateResult = Awaited<ReturnType<AgentRuntime['updateThreadSettings']>>;

async function answerFromScenario(scenario: FakeThreadSettingsScenario, args: UpdateArgs): Promise<UpdateResult | 'delegate'> {
  const { revision } = args;
  if (scenario.holdUntilFile) await waitFor(scenario.holdUntilFile, 30_000);
  if (scenario.delayMs) await new Promise((resolve) => setTimeout(resolve, scenario.delayMs));
  const reason = scenario.reason ?? 'fake provider failure';
  switch (scenario.outcome) {
    case 'applied':
      return {
        status: 'applied', revision, effective: args.options,
        interrupted: scenario.interrupted ?? false, cancelledRequestIds: scenario.cancelledRequestIds ?? []
      };
    case 'applied-next-turn':
      return { status: 'applied-next-turn', revision, effective: args.options };
    case 'unsupported':
      return { status: 'unsupported', reason };
    case 'failed':
      return { status: 'failed', revision, reason };
    case 'offline':
      return { status: 'offline', revision };
    case 'restart-required':
      return { status: 'restart-required', revision, reason };
    case 'blocked-by-ceiling':
      return { status: 'blocked-by-ceiling', revision, ceiling: scenario.ceiling ?? 'accept-edits' };
    case 'unknown-command':
      throw new HostCommandError('unknown_command', 'unsupported command thread.settings.update');
    case 'restart-child': {
      const child = scenario.child ?? { cwd: process.cwd(), exitCode: 0, stdoutBytes: 0 };
      const run = await runRestartChild(child, args.threadId);
      recordSettingsEvent({
        event: 'restart-child', threadId: args.threadId, revision, requestedCwd: child.cwd,
        exitCode: run.exitCode, error: run.error, bytes: run.bytes, childCwd: run.report?.cwd,
        childHome: run.report?.home, childMarker: run.report?.marker
      });
      if (run.error || run.exitCode !== 0) {
        return { status: 'failed', revision, reason: run.error ? `restart child error: ${run.error}` : `restart child exited ${String(run.exitCode)}` };
      }
      return { status: 'applied', revision, effective: args.options, interrupted: true, cancelledRequestIds: scenario.cancelledRequestIds ?? [] };
    }
    default:
      return 'delegate';
  }
}

export function createFakeAgentRuntime(options: AgentRuntimeOptions): AgentRuntime {
  const runtime = createAgentRuntimeWithAdapters({
    ...options,
    adapterFactory: (_providerId, adapterOptions) => {
      const adapter = createFakeAdapter({ scriptPath: fakeProviderScriptPath });
      // Run the script with the runtime's own Node, like real bridges: a
      // packaged app has no `node` on PATH (spawn node ENOENT on Windows).
      const command = adapterOptions.bridgeNodeExecutablePath ?? adapter.process.command;
      const env = adapterOptions.bridgeNodeEnv;
      return {
        ...adapter,
        process: { ...adapter.process, command, ...(env ? { env: { ...adapter.process.env, ...env } } : {}) },
        capabilities: { ...adapter.capabilities, supportsServiceTier: true }
      };
    }
  });
  // The fake script never advertises `threadSettings`. A scenario file lets the E2E script the
  // provider's answer; without one the call falls through to the real (unsupported) path.
  const delegate = runtime.updateThreadSettings.bind(runtime);
  runtime.updateThreadSettings = async (args) => {
    const scenario = readScenario();
    recordSettingsEvent({
      event: 'settings', threadId: args.threadId, revision: args.revision, fromMode: args.fromMode ?? null,
      mode: args.options.permissionMode, outcome: scenario?.outcome ?? 'delegate'
    });
    if (!scenario) return delegate(args);
    const answered = await answerFromScenario(scenario, args);
    return answered === 'delegate' ? delegate(args) : answered;
  };
  return runtime;
}
