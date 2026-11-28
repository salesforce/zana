/**
 * Per-phase timing for the Squad launch path. Logs only the phase name and the
 * elapsed milliseconds, never prompts, ids or paths.
 *
 * It uses `console.warn` on purpose: the runtime log sink installs wrappers for
 * `console.warn` and `console.error` only (`packages/process-utils/src/runtime-log.ts`,
 * `installRuntimeLog`, the `wrappers` object at lines 64-69), so `console.info` or
 * `console.log` would never reach `server.log` or `desktop.log` and a launch
 * could not be measured from them.
 *
 * Timing never changes the result of the wrapped phase: a clock or log failure is
 * swallowed, so the phase's value or its original error is always what the caller sees.
 */
export type SquadLaunchTimingLog = (message: string) => void;

export interface SquadLaunchTimingOptions {
  now?: () => number;
  log?: SquadLaunchTimingLog;
}

const PHASE_NAME = /^[a-z0-9-]{1,48}$/;

/** Runs one phase and logs its duration, also when it throws. */
export async function timeSquadLaunchPhase<T>(
  phase: string, run: () => Promise<T>, options: SquadLaunchTimingOptions = {}
): Promise<T> {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message) => console.warn(message));
  let startedAt = 0;
  try { startedAt = now(); } catch { /* timing must not change the phase */ }
  try {
    return await run();
  } finally {
    try {
      const label = PHASE_NAME.test(phase) ? phase : 'invalid-phase';
      log(`[squad-launch] ${label} took ${Math.max(0, Math.round(now() - startedAt))}ms`);
    } catch { /* a clock or log failure must not replace the phase's result or error */ }
  }
}
