export * from "./plugin-process-paths.js";
export {
  removeTreeWithoutFollowingLinks,
  removeTreeWithoutFollowingLinksAsync,
  removeUnlessRealDirectory,
} from "./remove-tree.js";
export * from "./temp-dir-sweep.js";
import { spawn as nodeSpawn, type ChildProcess, type StdioOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { lstat, readFile, readdir, readlink, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import type { Readable, Writable } from "node:stream";
import crossSpawn from "cross-spawn";

export interface PortableSpawnRequest {
  command: string;
  args: string[];
  cwd?: string;
  detached?: boolean;
  env?: NodeJS.ProcessEnv;
  stdio?: StdioOptions;
}

export type PortableChildProcess = ChildProcess;

export interface PortablePipedSpawnRequest {
  command: string;
  args: string[];
  cwd?: string;
  detached?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface PortablePipedChildProcess extends PortableChildProcess {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
}

export interface PortableOutputChildProcess extends PortableChildProcess {
  stdin: null;
  stdout: Readable;
  stderr: Readable;
}

export interface ResolveContainedPathArgs {
  rootPath: string;
  candidatePath: string;
}

export interface SanitizeInheritedChildProcessEnvArgs {
  env: NodeJS.ProcessEnv;
  /**
   * The user's login-shell PATH, substituted for the inherited one. Omit to
   * keep the parent's PATH: that is a real distinction, not a default. A
   * daemon started by launchd or systemd inherits a minimal PATH that finds
   * none of the user's tools, so anything spawning user-facing executables
   * (plugin hosts, provider bridges) passes the resolved shell PATH, while a
   * child that must run exactly what the parent runs must not.
   */
  shellPath?: string;
}

export type SafeProcessDiagnosticKind =
  | "startupFailure"
  | "uncaughtException";

export interface SafeProcessDiagnosticsOptions {
  logsDir: string;
  processName: string;
}

export interface WriteSafeProcessDiagnosticReportArgs
  extends SafeProcessDiagnosticsOptions {
  kind: SafeProcessDiagnosticKind;
  error: unknown;
  now?: () => Date;
  createReportId?: () => string;
}

const MAX_DIAGNOSTIC_ERROR_CAUSE_DEPTH = 8;
const MAX_DIAGNOSTIC_AGGREGATE_ERRORS = 8;

interface SafeProcessDiagnosticError {
  name: string;
  message: string;
  stack?: string;
  code?: string;
  cause?: SafeProcessDiagnosticError;
  errors?: SafeProcessDiagnosticError[];
  errorsTruncated?: number;
  truncationReason?: "cycle" | "depth";
}

interface SafeProcessDiagnosticReport {
  diagnosticVersion: 1;
  kind: SafeProcessDiagnosticKind;
  processName: string;
  occurredAt: string;
  pid: number;
  runtime: {
    nodeVersion: string;
    platform: NodeJS.Platform;
    arch: string;
    execPath: string;
  };
  error: SafeProcessDiagnosticError;
}

type UncaughtExceptionMonitorHandler = (
  error: Error,
  origin: NodeJS.UncaughtExceptionOrigin,
) => void;

export function spawnPortableProcess(
  request: PortableSpawnRequest,
): PortableChildProcess {
  const child = crossSpawn(request.command, request.args, {
    cwd: request.cwd,
    // Windows has no process groups to kill (see supportsProcessGroups), and
    // DETACHED_PROCESS leaves the child with no console, so the cmd.exe that
    // wraps a `.cmd` shim starts its console program in a new visible window.
    detached: request.detached && supportsProcessGroups(),
    env: request.env,
    stdio: request.stdio,
    // Electron is a GUI process, so on Windows each console child (and the
    // cmd.exe cross-spawn wraps `.cmd` shims in) would open its own visible
    // console window. No effect on macOS or Linux.
    windowsHide: true,
  });
  installWindowsProcessTreeKill(child);
  return child;
}

/** What a Windows tree kill reads from its host; injectable so tests run on every OS. */
export interface ProcessTreeKillHost {
  platform: NodeJS.Platform;
  execPath: string;
  spawnTaskkill: (args: readonly string[]) => ChildProcess;
  /** Reports a tree that could not be stopped. */
  warn: (message: string) => void;
}

/**
 * Roots this process spawned itself and has not seen exit. Under a test
 * runner, the real taskkill runs only for these: unit tests drive close paths
 * with fake handles whose made-up PIDs can belong to live processes, and
 * `/T /F` would end them and their trees.
 */
const spawnedTreeRoots = new Set<number>();

function underTestRunner(): boolean {
  return !!process.env.VITEST;
}

/**
 * Mark `pid` as a root this process spawned itself, so the real taskkill may
 * stop it under a test runner. Returns the release. Production code never
 * needs to call it: the guard applies only under a test runner.
 */
export function registerSpawnedTreeRoot(pid: number): () => void {
  spawnedTreeRoots.add(pid);
  return () => { spawnedTreeRoots.delete(pid); };
}

/** The error the default host throws for a PID a test did not spawn. */
export class TaskkillRefusedUnderTestError extends Error {
  constructor(pid: string) {
    super(`refusing taskkill under a test runner for PID ${pid}, which this process did not spawn`);
    this.name = "TaskkillRefusedUnderTestError";
  }
}

const defaultProcessTreeKillHost: ProcessTreeKillHost = {
  get platform() { return process.platform; },
  get execPath() { return process.execPath; },
  // An argument array and no shell: the PID is the only input, and nothing
  // parses it but taskkill itself.
  spawnTaskkill: (args) => {
    const pid = Number(args[args.indexOf("/PID") + 1]);
    if (underTestRunner() && !spawnedTreeRoots.has(pid)) {
      throw new TaskkillRefusedUnderTestError(String(pid));
    }
    return nodeSpawn(windowsTaskkillPath(), [...args], {
      shell: false,
      stdio: "ignore",
      windowsHide: true,
    });
  },
  warn: console.warn.bind(console),
};

/** Comma-separated PIDs of Zana's sibling processes; the desktop appends each child it forks. */
export const PROTECTED_PIDS_ENV = "ZANA_PROTECTED_PIDS";
/** File that receives one synchronous line per tree-kill decision, so it survives a crash. */
export const TREE_KILL_AUDIT_ENV = "ZANA_TREE_KILL_AUDIT";

/** Add `pid` to the protected list that this process's children inherit. */
export function exportProtectedPid(pid: number, env: NodeJS.ProcessEnv = process.env): void {
  const known = new Set((env[PROTECTED_PIDS_ENV] ?? "").split(",").filter(Boolean));
  known.add(String(pid));
  env[PROTECTED_PIDS_ENV] = [...known].join(",");
}

function envProtectedPids(env: NodeJS.ProcessEnv = process.env): number[] {
  return (env[PROTECTED_PIDS_ENV] ?? "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
}

let auditFailureReported = false;

function auditTreeKill(line: string, env: NodeJS.ProcessEnv = process.env): void {
  const file = env[TREE_KILL_AUDIT_ENV];
  if (!file) return;
  // Synchronous on purpose: the next thing a bad kill does is end this process.
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${new Date().toISOString()} ${process.pid} ${line}
`);
  } catch (error) {
    // Never stop a kill over its log, but say once that the trail is broken.
    if (!auditFailureReported) {
      auditFailureReported = true;
      console.warn(`[agent-process-utils] tree-kill audit file ${file} is not writable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** Why a tree kill of `pid` is refused, or undefined when it may run. */
export function treeKillRefusal(
  pid: number,
  protectedPids: Iterable<number> = [],
): string | undefined {
  if (!Number.isInteger(pid) || pid <= 0) return "not a valid process id";
  if (pid === process.pid) return "it is this process";
  if (pid === process.ppid) return "it is the parent of this process";
  for (const guarded of protectedPids) {
    if (guarded === pid) return "it is a protected Zana process";
  }
  if (envProtectedPids().includes(pid)) return "it is a Zana process listed in the environment";
  return undefined;
}

const WINDOWS_TASKKILL_TIMEOUT_MS = 10_000;

/**
 * Tree kills that have started and not finished. A process that exits while
 * one is running takes taskkill down mid-walk and leaves the descendants it
 * had not reached (the orphaned node/powershell of a `.cmd` agent shim).
 */
const pendingTreeKills = new Set<Promise<void>>();

/**
 * Resolve once every tree kill started so far has finished, or after
 * `timeoutMs`, whichever is first. Resolves to the number still running.
 * Call it before a process exits on purpose.
 */
export async function waitForProcessTreeKills(timeoutMs: number): Promise<number> {
  if (pendingTreeKills.size === 0) return 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<void>((resolveExpired) => {
    timer = setTimeout(resolveExpired, timeoutMs);
    timer.unref?.();
  });
  await Promise.race([Promise.all([...pendingTreeKills]).then(() => undefined), expired]);
  clearTimeout(timer);
  return pendingTreeKills.size;
}
/** taskkill's exit code when the root PID is not running. */
export const TASKKILL_NOT_FOUND = 128;

/**
 * Absolute System32 taskkill, so a `taskkill` earlier on PATH is never run.
 * With neither SystemRoot nor windir set, the default Windows location.
 */
export function windowsTaskkillPath(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot ?? env.windir ?? "C:\\Windows";
  return win32.join(root, "System32", "taskkill.exe");
}

/**
 * Run `taskkill /PID <pid> /T /F`, which ends the process and every
 * descendant it can find by parentage. `onDone` gets taskkill's exit code
 * (0 stopped, 128 not running), or null when taskkill could not start or hung
 * and was stopped. A spawn failure calls `onDone` before this returns.
 */
export function stopWindowsProcessTree(
  pid: number,
  onDone: (code: number | null) => void = () => {},
  host: Pick<ProcessTreeKillHost, "spawnTaskkill"> & {
    /** Receives each tree-kill decision; defaults to console.warn so the runtime log file keeps it. */
    log?: (message: string) => void;
    /** Extra PIDs that must never be tree-killed, on top of the environment list. */
    protectedPids?: () => Iterable<number>;
  } = defaultProcessTreeKillHost,
): void {
  const log = host.log ?? console.warn;
  // Every decision leaves a line, so a silent exit of Zana names the PID that
  // was targeted and what this process's own identity was at the time.
  const identity = `self=${process.pid} parent=${process.ppid}`;
  const refusal = treeKillRefusal(pid, host.protectedPids?.());
  if (refusal) {
    const line = `[agent-process-utils] refusing taskkill /T /F for PID ${pid} (${identity}): ${refusal}`;
    auditTreeKill(line);
    log(line);
    onDone(null);
    return;
  }
  const startLine = `[agent-process-utils] taskkill /T /F PID ${pid} (${identity})`;
  auditTreeKill(startLine);
  log(startLine);
  let settled = false;
  let release: () => void = () => {};
  const inFlight = new Promise<void>((resolveInFlight) => { release = resolveInFlight; });
  pendingTreeKills.add(inFlight);
  const finish = (code: number | null): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    pendingTreeKills.delete(inFlight);
    release();
    const doneLine = `[agent-process-utils] taskkill /T /F PID ${pid} finished: ${code === null ? "did not run or timed out" : `exit ${code}`}`;
    auditTreeKill(doneLine);
    log(doneLine);
    onDone(code);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let taskkill: ChildProcess;
  try {
    taskkill = host.spawnTaskkill(["/PID", String(pid), "/T", "/F"]);
  } catch {
    finish(null);
    return;
  }
  timer = setTimeout(() => {
    try { taskkill.kill(); } catch { /* Already gone. */ }
    finish(null);
  }, WINDOWS_TASKKILL_TIMEOUT_MS);
  timer.unref?.();
  taskkill.once("error", () => finish(null));
  taskkill.once("exit", (code) => finish(code));
}

function sameExecutable(file: string | undefined, execPath: string): boolean {
  return !!file && resolve(file).toLowerCase() === resolve(execPath).toLowerCase();
}

/**
 * Make `child.kill()` stop the child's whole process tree on Windows.
 *
 * Windows has no process groups, and `kill()` ends only the root. For an agent
 * CLI installed as a `.cmd` shim that root is the cmd.exe cross-spawn wraps it
 * in, so node.exe and the CLI kept running (and holding memory) until the
 * process that spawned them exited. `taskkill /T /F` ends the tree; it walks
 * descendants from the root PID, so the root is left to it and killed only
 * when taskkill fails. Every signal is a hard stop there, as `kill()` already
 * is on Windows.
 *
 * A root running this runtime's own executable keeps the plain kill: libuv
 * puts each child of a Node process in a kill-on-close job, so its own
 * descendants end with it. Signal 0 stays an existence probe. POSIX is
 * unchanged.
 */
export function installWindowsProcessTreeKill(
  child: ChildProcess,
  host: ProcessTreeKillHost = defaultProcessTreeKillHost,
): void {
  if (host.platform !== "win32" || sameExecutable(child.spawnfile, host.execPath)) return;
  // A real child of this process: its tree is safe to stop, test runner or not.
  if (host === defaultProcessTreeKillHost && child.pid !== undefined) {
    const release = registerSpawnedTreeRoot(child.pid);
    child.once("exit", release);
  }
  const killRoot = child.kill.bind(child);
  child.kill = (signal?: NodeJS.Signals | number): boolean => {
    // A reaped child's PID is free for reuse; never hand it to taskkill.
    if (signal === 0 || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      return killRoot(signal);
    }
    const pid = child.pid;
    stopWindowsProcessTree(pid, (code) => {
      if (code === 0) return;
      // The root taskkill could not reach (or a taskkill that never ran).
      // 128 means it had already exited, and the plain kill is a no-op.
      let stopped = false;
      try { stopped = killRoot(signal); } catch { /* Reported below. */ }
      if (!stopped && code !== TASKKILL_NOT_FOUND && child.exitCode === null && child.signalCode === null) {
        host.warn(`[agent-process-utils] could not stop process ${pid}: taskkill ${code === null ? "did not run" : `exited ${code}`} and the plain kill failed`);
      }
    }, host);
    // The stop was sent, as `kill()` reports for a delivered signal; a failure
    // is reported through host.warn once taskkill has finished.
    (child as { killed: boolean }).killed = true;
    return true;
  };
}

function assertPortablePipedProcess(
  child: PortableChildProcess,
): asserts child is PortablePipedChildProcess {
  if (!child.stdin || !child.stdout || !child.stderr) {
    throw new Error("Portable child process did not attach piped stdio");
  }
}

function assertPortableOutputProcess(
  child: PortableChildProcess,
): asserts child is PortableOutputChildProcess {
  if (child.stdin || !child.stdout || !child.stderr) {
    throw new Error("Portable child process did not attach output-only stdio");
  }
}

export function spawnPortablePipedProcess(
  request: PortablePipedSpawnRequest,
): PortablePipedChildProcess {
  const child = spawnPortableProcess({
    ...request,
    stdio: ["pipe", "pipe", "pipe"],
  });
  assertPortablePipedProcess(child);
  return child;
}

export function spawnPortableOutputProcess(
  request: PortablePipedSpawnRequest,
): PortableOutputChildProcess {
  const child = spawnPortableProcess({
    ...request,
    stdio: ["ignore", "pipe", "pipe"],
  });
  assertPortableOutputProcess(child);
  return child;
}

interface PortableCommandCleanupState {
  children: Set<PortableChildProcess>;
  aborters: Map<PortableChildProcess, (error: Error) => void>;
  closed: boolean;
}

// A plugin artifact may bundle another copy of this module. One process-wide
// registry keeps one exit subscription and only commands this helper owns.
const portableCommandCleanupKey = Symbol.for("zcc.portable-command-cleanup.v1");
const portableCommandGlobal = globalThis as typeof globalThis & {
  [portableCommandCleanupKey]?: PortableCommandCleanupState;
};
const portableCommandCleanup = portableCommandGlobal[portableCommandCleanupKey] ?? (() => {
  const state: PortableCommandCleanupState = { children: new Set(), aborters: new Map(), closed: false };
  portableCommandGlobal[portableCommandCleanupKey] = state;
  const cleanup = () => {
    for (const child of state.children) terminatePortableCommandTree(child);
    state.children.clear();
  };
  process.once("exit", cleanup);
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    const onSignal = () => {
      // The default signal action skips Node's exit event. Reap our detached
      // probes, then retain either the owner's handler or its default action.
      const hasOwnerHandler = process.listeners(signal).some((listener) => listener !== onSignal);
      cleanup();
      if (!hasOwnerHandler) {
        process.removeListener(signal, onSignal);
        process.kill(process.pid, signal);
      }
    };
    // Run before an owner's once handler can remove itself or exit the process.
    process.prependListener(signal, onSignal);
  }
  return state;
})();

function terminatePortableCommandTree(child: PortableChildProcess): void {
  try { killProcessGroup({ child, signal: "SIGKILL" }); } catch { /* Already gone. */ }
}

/** Final owner shutdown: reap current probes and deny work resumed during teardown. */
export function shutdownPortableCommands(): void {
  portableCommandCleanup.closed = true;
  for (const abort of portableCommandCleanup.aborters.values()) abort(new Error("Portable commands are shutting down"));
  portableCommandCleanup.aborters.clear();
  portableCommandCleanup.children.clear();
}

/** Bounded, owned CLI probes, including npm .cmd shims on Windows. */
export function runPortableCommand(
  command: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer?: number; env?: NodeJS.ProcessEnv; cwd?: string },
): Promise<{ stdout: string; stderr: string }> {
  if (portableCommandCleanup.closed) return Promise.reject(new Error("Portable commands are shutting down"));
  return new Promise((resolve, reject) => {
    const child = spawnPortableOutputProcess({ command, args: [...args], env: options.env, cwd: options.cwd, detached: supportsProcessGroups() });
    portableCommandCleanup.children.add(child);
    let stdout = "";
    let stderr = "";
    let bytes = 0;
    let done = false;
    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve({ stdout, stderr });
    };
    const abort = (error: Error) => {
      terminatePortableCommandTree(child);
      child.stdout.destroy();
      child.stderr.destroy();
      finish(error);
    };
    portableCommandCleanup.aborters.set(child, abort);
    const timer = setTimeout(() => {
      abort(Object.assign(new Error(`Command timed out after ${options.timeout}ms`), { killed: true }));
    }, options.timeout);
    const collect = (stream: "stdout" | "stderr", text: string) => {
      if (done) return;
      bytes += Buffer.byteLength(text);
      if (bytes > (options.maxBuffer ?? 1024 * 1024)) {
        abort(new Error("Command output exceeded its byte limit"));
        return;
      }
      if (stream === "stdout") stdout += text;
      else stderr += text;
    };
    child.stdout.setEncoding("utf8").on("data", (text: string) => collect("stdout", text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => collect("stderr", text));
    child.on("error", abort);
    // A successful wrapper may exit while its child still holds our pipes.
    // Kill that owned group now so close can drain and no descendant survives.
    child.once("exit", () => terminatePortableCommandTree(child));
    child.on("close", (code, signal) => {
      portableCommandCleanup.children.delete(child);
      portableCommandCleanup.aborters.delete(child);
      finish(code === 0 ? undefined : Object.assign(
        new Error(stderr.trim() || `Command exited with code ${code}, signal ${signal}`), { code, signal, stdout, stderr },
      ));
    });
  });
}

export function supportsProcessGroups(): boolean {
  return process.platform !== "win32";
}

export function killProcessGroup(args: {
  child: {
    pid?: number | undefined;
    kill: (signal: NodeJS.Signals) => unknown;
  };
  signal: NodeJS.Signals;
}): void {
  if (supportsProcessGroups() && args.child.pid !== undefined) {
    try {
      process.kill(-args.child.pid, args.signal);
      return;
    } catch {}
  }
  args.child.kill(args.signal);
}

export function isProcessGroupAlive(child: {
  pid?: number | undefined;
}): boolean {
  if (!supportsProcessGroups() || child.pid === undefined) {
    return false;
  }
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch {
    return false;
  }
}

function hasChildExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

const PROCESS_GROUP_EXIT_POLL_MS = 100;

export function stopProcessGroupLeaderFirst(args: {
  child: ChildProcess;
  timeoutMs: number;
  killGraceMs: number;
}): Promise<void> {
  const { child, timeoutMs, killGraceMs } = args;
  if (hasChildExited(child) && !isProcessGroupAlive(child)) {
    return Promise.resolve();
  }
  return new Promise<void>((resolveStop) => {
    let settled = false;
    let hardTimer: NodeJS.Timeout | undefined;
    let poll: NodeJS.Timeout | undefined;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(softTimer);
      if (hardTimer !== undefined) clearTimeout(hardTimer);
      if (poll !== undefined) clearInterval(poll);
      resolveStop();
    };
    const groupGone = (): boolean =>
      hasChildExited(child) && !isProcessGroupAlive(child);
    const softTimer = setTimeout(() => {
      if (groupGone()) {
        finish();
        return;
      }
      killProcessGroup({ child, signal: "SIGKILL" });
      if (killGraceMs <= 0) {
        finish();
        return;
      }
      hardTimer = setTimeout(finish, killGraceMs);
    }, timeoutMs);

    const stopSurvivingMembers = (): void => {
      if (!isProcessGroupAlive(child)) {
        finish();
        return;
      }
      killProcessGroup({ child, signal: "SIGTERM" });
      poll = setInterval(() => {
        if (!isProcessGroupAlive(child)) finish();
      }, PROCESS_GROUP_EXIT_POLL_MS);
    };

    if (hasChildExited(child)) {
      stopSurvivingMembers();
      return;
    }
    child.once("exit", stopSurvivingMembers);
    child.kill("SIGTERM");
  });
}

export const WORKSPACE_PROCESS_LIST_CAP = 200;
export const WORKSPACE_PROCESS_COMMAND_MAX = 200;

export interface ProcessWithCwd {
  pid: number;
  cwd: string;
  command: string;
}

export function isPathUnderDirectory(candidate: string, directory: string): boolean {
  const normalized = candidate.endsWith(" (deleted)")
    ? candidate.slice(0, -" (deleted)".length)
    : candidate;
  return (
    normalized === directory || normalized.startsWith(`${directory}${sep}`)
  );
}

function truncateCommand(command: string): string {
  return command.trim().slice(0, WORKSPACE_PROCESS_COMMAND_MAX);
}

async function readLinuxCommand(pid: number): Promise<string> {
  try {
    const cmdline = await readFile(`/proc/${pid}/cmdline`);
    const text = cmdline.toString("utf8").replace(/\0/g, " ").trim();
    if (text) return truncateCommand(text);
  } catch {}
  try {
    return truncateCommand(await readFile(`/proc/${pid}/comm`, "utf8"));
  } catch {
    return "";
  }
}

async function listLinuxProcessCwds(): Promise<ProcessWithCwd[]> {
  const entries = await readdir("/proc");
  const results: ProcessWithCwd[] = [];
  await Promise.all(
    entries.map(async (entry) => {
      if (!/^\d+$/.test(entry)) return;
      try {
        const cwd = await readlink(`/proc/${entry}/cwd`);
        const pid = Number(entry);
        results.push({ pid, cwd, command: await readLinuxCommand(pid) });
      } catch {}
    }),
  );
  return results;
}

async function listLsofProcessCwds(): Promise<ProcessWithCwd[]> {
  const child = spawnPortableOutputProcess({
    command: "lsof",
    args: ["-a", "-d", "cwd", "-F", "pcn", "-w", "-n"],
  });
  const chunks: Buffer[] = [];
  child.stdout.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
  child.stderr.resume();
  await new Promise<void>((resolveExit) => {
    child.once("error", () => resolveExit());
    child.once("exit", () => resolveExit());
  });
  const results: ProcessWithCwd[] = [];
  let pid: number | null = null;
  let command = "";
  for (const line of Buffer.concat(chunks).toString("utf8").split("\n")) {
    if (line.startsWith("p")) {
      pid = Number(line.slice(1));
      command = "";
    } else if (line.startsWith("c") && pid !== null) {
      command = truncateCommand(line.slice(1));
    } else if (line.startsWith("n") && pid !== null) {
      results.push({ pid, cwd: line.slice(1), command });
    }
  }
  return results;
}

async function resolveSweepDirectory(directory: string): Promise<string | null> {
  const resolved = resolve(directory);
  let parent = dirname(resolved);
  try {
    parent = await realpath(parent);
  } catch {}
  const canonical = join(parent, basename(resolved));
  try {
    if ((await lstat(canonical)).isSymbolicLink()) return null;
  } catch {}
  return canonical;
}

export async function listProcessesWithCwdUnder(args: {
  directory: string;
}): Promise<ProcessWithCwd[]> {
  if (process.platform === "win32") return [];
  const directory = await resolveSweepDirectory(args.directory);
  if (directory === null) return [];
  const all =
    process.platform === "linux"
      ? await listLinuxProcessCwds()
      : await listLsofProcessCwds();
  return all.filter(
    (entry) =>
      entry.pid !== process.pid && isPathUnderDirectory(entry.cwd, directory),
  );
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

const MAX_CWD_SWEEP_ROUNDS = 5;

function signalProcesses(
  targets: ProcessWithCwd[],
  signal: NodeJS.Signals,
  signalled: Map<number, ProcessWithCwd>,
): void {
  for (const target of targets) {
    try {
      process.kill(target.pid, signal);
      signalled.set(target.pid, target);
    } catch {}
  }
}

function filterTargetsByPid(
  targets: ProcessWithCwd[],
  pids: readonly number[] | undefined,
): ProcessWithCwd[] {
  if (!pids) return targets;
  const wanted = new Set(pids);
  return targets.filter((target) => wanted.has(target.pid));
}

export async function killProcessesWithCwdUnder(args: {
  directory: string;
  graceMs?: number;
  pids?: readonly number[];
}): Promise<ProcessWithCwd[]> {
  const graceMs = args.graceMs ?? 2000;
  const signalled = new Map<number, ProcessWithCwd>();
  for (let round = 0; round < MAX_CWD_SWEEP_ROUNDS; round += 1) {
    const targets = filterTargetsByPid(
      await listProcessesWithCwdUnder({
        directory: args.directory,
      }),
      args.pids,
    );
    if (targets.length === 0) break;
    signalProcesses(targets, "SIGTERM", signalled);
    const deadline = Date.now() + graceMs;
    while (
      Date.now() < deadline &&
      targets.some((target) => isProcessAlive(target.pid))
    ) {
      await delay(50);
    }
    const survivors = filterTargetsByPid(
      await listProcessesWithCwdUnder({
        directory: args.directory,
      }),
      args.pids,
    );
    if (survivors.length === 0) break;
    signalProcesses(survivors, "SIGKILL", signalled);
    await delay(50);
  }
  return Array.from(signalled.values());
}

const NPM_SCRIPT_POLICY_ENV_KEYS: ReadonlySet<string> = new Set([
  "npm_config_allow_scripts",
  "npm_config_ignore_scripts",
  "npm_config_foreground_scripts",
]);

export function omitNpmScriptPolicyEnv(
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (NPM_SCRIPT_POLICY_ENV_KEYS.has(key.toLowerCase())) continue;
    childEnv[key] = value;
  }
  return childEnv;
}

export function resolveContainedPath(
  args: ResolveContainedPathArgs,
): string | null {
  const resolvedRootPath = resolve(args.rootPath);
  const resolvedCandidatePath = resolve(args.candidatePath);
  const relativePath = relative(resolvedRootPath, resolvedCandidatePath);

  if (relativePath === "") {
    return null;
  }

  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    return null;
  }

  return resolvedCandidatePath;
}

/**
 * The one answer to "what does a bb-spawned child process inherit": the
 * parent's env minus bb runtime-owned variables (`BB_*`) and `NODE_ENV`,
 * optionally with the user's login-shell PATH substituted. Callers overlay
 * only the child-specific bb env they intentionally expose afterward.
 */
export function sanitizeInheritedChildProcessEnv(
  args: SanitizeInheritedChildProcessEnvArgs,
): NodeJS.ProcessEnv {
  const sanitizedEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(args.env)) {
    if (value === undefined) {
      continue;
    }
    if (key === "NODE_ENV" || key.startsWith("BB_") || key.startsWith("ZCC_")) {
      continue;
    }
    sanitizedEnv[key] = value;
  }
  if (args.shellPath !== undefined) {
    sanitizedEnv.PATH = args.shellPath;
  }
  return sanitizedEnv;
}

function createCurrentDiagnosticDate(): Date {
  return new Date();
}

function sanitizeDiagnosticFilenamePart(value: string): string {
  const sanitized = value.replace(/[^a-zA-Z0-9_-]+/g, "-");
  return sanitized.length > 0 ? sanitized : "process";
}

function formatDiagnosticTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-");
}

function createTruncatedDiagnosticError(
  truncationReason: "cycle" | "depth",
): SafeProcessDiagnosticError {
  return {
    name: "TruncatedErrorCause",
    message:
      truncationReason === "cycle"
        ? "Error cause serialization stopped because the cause chain contains a cycle"
        : `Error cause serialization stopped at the maximum depth of ${MAX_DIAGNOSTIC_ERROR_CAUSE_DEPTH}`,
    truncationReason,
  };
}

function serializeDiagnosticError(
  error: unknown,
  seenErrors: Set<Error> = new Set(),
  depth = 0,
): SafeProcessDiagnosticError {
  if (error instanceof Error) {
    if (seenErrors.has(error)) {
      return createTruncatedDiagnosticError("cycle");
    }
    if (depth >= MAX_DIAGNOSTIC_ERROR_CAUSE_DEPTH) {
      return createTruncatedDiagnosticError("depth");
    }
    seenErrors.add(error);

    const serialized: SafeProcessDiagnosticError = {
      name: error.name,
      message: error.message,
    };
    if (error.stack !== undefined) {
      serialized.stack = error.stack;
    }
    if ("code" in error && typeof error.code === "string") {
      serialized.code = error.code;
    }
    if (error.cause !== undefined) {
      serialized.cause = serializeDiagnosticError(
        error.cause,
        seenErrors,
        depth + 1,
      );
    }
    if (error instanceof AggregateError) {
      const aggregateErrors = error.errors.slice(
        0,
        MAX_DIAGNOSTIC_AGGREGATE_ERRORS,
      );
      serialized.errors = aggregateErrors.map((aggregateError) =>
        serializeDiagnosticError(aggregateError, seenErrors, depth + 1),
      );
      const errorsTruncated = error.errors.length - aggregateErrors.length;
      if (errorsTruncated > 0) {
        serialized.errorsTruncated = errorsTruncated;
      }
    }
    seenErrors.delete(error);
    return serialized;
  }

  return {
    name: "NonError",
    message: String(error),
  };
}

export function writeSafeProcessDiagnosticReport(
  args: WriteSafeProcessDiagnosticReportArgs,
): string {
  mkdirSync(args.logsDir, { recursive: true });
  const occurredAt = (args.now ?? createCurrentDiagnosticDate)();
  const reportId = sanitizeDiagnosticFilenamePart(
    (args.createReportId ?? randomUUID)(),
  );
  const processName = sanitizeDiagnosticFilenamePart(args.processName);
  const reportPath = join(
    args.logsDir,
    `process-${processName}-${args.kind}-${formatDiagnosticTimestamp(
      occurredAt,
    )}-${reportId}.json`,
  );
  const report: SafeProcessDiagnosticReport = {
    diagnosticVersion: 1,
    kind: args.kind,
    processName: args.processName,
    occurredAt: occurredAt.toISOString(),
    pid: process.pid,
    runtime: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      execPath: process.execPath,
    },
    error: serializeDiagnosticError(args.error),
  };

  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, {
    encoding: "utf8",
  });
  return reportPath;
}

/**
 * Installs env-safe JS failure diagnostics. This intentionally avoids Node
 * process.report on supported runtimes because diagnostic reports can include
 * inherited environment secrets. It observes uncaught JS exceptions only;
 * native SIGSEGV/SIGABRT failures may terminate before JS can write anything.
 */
export function installSafeProcessDiagnostics(
  options: SafeProcessDiagnosticsOptions,
): () => void {
  mkdirSync(options.logsDir, { recursive: true });
  const handleUncaughtExceptionMonitor: UncaughtExceptionMonitorHandler = (
    error,
  ) => {
    try {
      writeSafeProcessDiagnosticReport({
        ...options,
        kind: "uncaughtException",
        error,
      });
    } catch {
      // Preserve Node's original uncaught-exception behavior if logging fails.
    }
  };

  process.on("uncaughtExceptionMonitor", handleUncaughtExceptionMonitor);

  return () => {
    process.off("uncaughtExceptionMonitor", handleUncaughtExceptionMonitor);
  };
}
