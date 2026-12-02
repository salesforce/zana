/**
 * Best-effort removal of the throwaway session that ACP-native model discovery
 * creates. ACP `session/close` does not delete the session from every agent's
 * store, so agents that ship a delete command declare it on their profile
 * (`discoverySessionCleanup`) and the bridge runs it after discovery.
 *
 * Contract: never throws, never delays the caller, bounded concurrency and
 * runtime, stdio is `ignore` (no piped output; Electron once truncated piped
 * child stdout), and every in-flight child is reaped on bridge shutdown.
 */

import { spawn, type ChildProcess } from "node:child_process";

export const SESSION_ID_TOKEN = "{sessionId}";
export const DISCOVERY_CLEANUP_TIMEOUT_MS = 10_000;
export const DISCOVERY_CLEANUP_MAX_IN_FLIGHT = 2;
const DISCOVERY_CLEANUP_MAX_QUEUED = 8;

export interface DiscoverySessionCleanupCommand {
  command: string;
  args: string[];
}

export interface DiscoverySessionCleanupJob {
  cleanup: DiscoverySessionCleanupCommand;
  sessionId: string;
  cwd: string;
  env: Record<string, string | undefined>;
}

export function substituteSessionId(
  args: readonly string[],
  sessionId: string,
): string[] {
  return args.map((arg) => arg.split(SESSION_ID_TOKEN).join(sessionId));
}

const inFlight = new Set<ChildProcess>();
const queued: DiscoverySessionCleanupJob[] = [];
let stopped = false;

function log(message: string): void {
  process.stderr.write(`acp bridge: discovery session cleanup ${message}\n`);
}

function runJob(job: DiscoverySessionCleanupJob): void {
  let child: ChildProcess;
  try {
    child = spawn(
      job.cleanup.command,
      substituteSessionId(job.cleanup.args, job.sessionId),
      {
        cwd: job.cwd,
        env: job.env as NodeJS.ProcessEnv,
        stdio: "ignore",
        windowsHide: true,
      },
    );
  } catch (error) {
    log(
      `for "${job.cleanup.command}" could not start: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    drain();
    return;
  }
  inFlight.add(child);
  let finished = false;
  const finish = (reason?: string): void => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    inFlight.delete(child);
    if (reason !== undefined && !stopped) {
      log(`for "${job.cleanup.command}" ${reason}`);
    }
    drain();
  };
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    finish(`timed out after ${DISCOVERY_CLEANUP_TIMEOUT_MS}ms`);
  }, DISCOVERY_CLEANUP_TIMEOUT_MS);
  timer.unref();
  child.once("error", (error) => finish(`failed: ${error.message}`));
  child.once("exit", (code, signal) =>
    finish(
      code === 0
        ? undefined
        : `exited with ${code === null ? `signal ${String(signal)}` : `code ${code}`}`,
    ),
  );
}

function drain(): void {
  while (
    !stopped &&
    inFlight.size < DISCOVERY_CLEANUP_MAX_IN_FLIGHT &&
    queued.length > 0
  ) {
    runJob(queued.shift() as DiscoverySessionCleanupJob);
  }
}

/** Fire-and-forget. Extra jobs queue behind the in-flight cap, then drop. */
export function scheduleDiscoverySessionCleanup(
  job: DiscoverySessionCleanupJob,
): void {
  if (stopped) return;
  // The id comes from the agent; refuse anything an arg parser would take as
  // an option.
  if (job.sessionId.length === 0 || job.sessionId.startsWith("-")) {
    log(`skipped: unusable session id for "${job.cleanup.command}"`);
    return;
  }
  if (queued.length >= DISCOVERY_CLEANUP_MAX_QUEUED) {
    log(`dropped: queue full for "${job.cleanup.command}"`);
    return;
  }
  queued.push(job);
  drain();
}

/** Kill in-flight cleanups and refuse new ones. Called from bridge shutdown. */
export function stopDiscoverySessionCleanups(): void {
  stopped = true;
  queued.length = 0;
  for (const child of inFlight) {
    child.kill("SIGKILL");
  }
  inFlight.clear();
}

/** Test-only: re-arm after `stopDiscoverySessionCleanups`. */
export function resetDiscoverySessionCleanupsForTest(): void {
  stopped = false;
  queued.length = 0;
}
