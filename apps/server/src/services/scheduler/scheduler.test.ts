import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// scheduler.ts -> scheduler-store.ts -> electron. Same mock pattern as
// scheduler-store.test.ts so import-time `app.getPath('home')` doesn't blow up.
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/cc-test-home' }
}));

// Save / delete to disk are not under test here — stub them out so the manager
// doesn't try to write to /tmp/cc-test-home.
vi.mock('./scheduler-store.js', () => ({
  readSchedule: vi.fn((task) => structuredClone(task)), saveSchedule: vi.fn(),
  deleteSchedule: vi.fn(() => true),
  listAllSchedules: vi.fn(() => []),
  globalDir: () => '/tmp/cc-test-home/.zcc/schedules',
  projectDir: (project: { path: string }) => `${project.path}/.zcc/schedules`
}));

// claude.ts touches `app.getPath('home')` at import time; the electron mock
// above satisfies it. listClaudeSessions isn't called from scheduler.ts but
// keeping a stub here means the module's tree-shake doesn't bring electron
// into the test in unexpected ways.
vi.mock('../claude.js', () => ({
  listClaudeSessions: vi.fn(() => [])
}));

import {
  parseEvery,
  formatInterval,
  MIN_INTERVAL_MS,
  MAX_INTERVAL_MS
} from '@zana-ai/zcc-domain/parse-every';
import { EventEmitter } from 'node:events';
import { REPORTED_IDLE_CLOSE_GRACE_MS, SchedulerManager } from './scheduler.js';
import type { PtyManager } from '@zana-ai/zcc-host-daemon/pty';
import type { Project } from '@zana-ai/zcc-domain/product';

describe('parseEvery', () => {
  it('parses simple units', async () => {
    expect(parseEvery('5m')).toBe(5 * 60_000);
    expect(parseEvery('1h')).toBe(3_600_000);
    expect(parseEvery('24h')).toBe(24 * 3_600_000);
  });

  it('parses mixed units', async () => {
    expect(parseEvery('1h30m')).toBe(60 * 60_000 + 30 * 60_000);
    expect(parseEvery('  2h 0m  ')).toBeNull(); // whitespace inside isn't allowed
    expect(parseEvery('2h0m')).toBe(2 * 3_600_000);
  });

  it('floors below the minimum', async () => {
    // "10s" is shorter than the floor — it gets rounded up rather than rejected
    // so a hand-edited typo doesn't fork-bomb the laptop.
    expect(parseEvery('10s')).toBe(MIN_INTERVAL_MS);
    expect(parseEvery('30s')).toBe(MIN_INTERVAL_MS);
  });

  it('caps at the 24-day maximum', async () => {
    // Node's setTimeout clamps delays > ~24.85d to 1ms; cap defensively below that.
    expect(parseEvery('30d')).toBe(MAX_INTERVAL_MS);
    expect(parseEvery('100d')).toBe(MAX_INTERVAL_MS);
  });

  it('returns null for garbage', async () => {
    expect(parseEvery('1 hour')).toBeNull();
    expect(parseEvery('1hr')).toBeNull();
    expect(parseEvery('60')).toBeNull();
    expect(parseEvery('')).toBeNull();
    expect(parseEvery('abc')).toBeNull();
  });
});

describe('formatInterval', () => {
  it('formats common values', async () => {
    expect(formatInterval(5 * 60_000)).toBe('5m');
    expect(formatInterval(60 * 60_000)).toBe('1h');
    expect(formatInterval(60 * 60_000 + 30 * 60_000)).toBe('1h 30m');
    expect(formatInterval(24 * 60 * 60_000)).toBe('1d');
    expect(formatInterval(25 * 60 * 60_000)).toBe('1d 1h');
  });
});

/**
 * Minimal PtyManager double — only what `SchedulerManager.fire()` actually
 * touches. Records `create()` calls so tests can assert the argv that would
 * be handed to node-pty. Extends EventEmitter because the scheduler subscribes
 * to `data` / `exit` events on the manager.
 */
class FakePtyManager extends EventEmitter {
  createCalls: Array<Record<string, unknown>> = [];
  /** All sessions ever spawned; `status` flips on simulateExit. The overlap
   *  check in SchedulerManager filters by `status === 'running'`. */
  sessions: Array<{
    id: string;
    projectId: string;
    title: string;
    profile: string;
    cwd: string;
    status: 'running' | 'exited';
    createdAt: number;
    scheduled?: boolean;
    headless?: boolean;
    lastKeyInputAt?: number;
    draftPending?: boolean;
  }> = [];
  list(projectId: string) {
    return this.sessions.filter((s) => s.projectId === projectId);
  }
  getRememberedSession(id: string) {
    return this.sessions.find((s) => s.id === id) ?? null;
  }
  getSession(id: string) {
    const session = this.getRememberedSession(id);
    return session?.status === 'running' ? session : null;
  }
  /** Reap sessions flagged dead via {@link killProcess} — emits `exit` and flips
   *  status, mirroring the real manager's pid-probe sweep. The scheduler calls
   *  this before its overlap/concurrency guards on every auto fire. */
  reapDeadSessions(): string[] {
    const reaped: string[] = [];
    for (const s of this.sessions) {
      if (s.status === 'running' && this.deadPids.has(s.id)) {
        s.status = 'exited';
        reaped.push(s.id);
        this.emit('exit', s.id, -1);
      }
    }
    return reaped;
  }
  /** Test hook: mark a session's underlying process as gone WITHOUT emitting
   *  exit — simulates the lost-onExit zombie that only reapDeadSessions clears. */
  deadPids = new Set<string>();
  killProcess(id: string) {
    this.deadPids.add(id);
  }
  create(opts: Record<string, unknown>) {
    this.createCalls.push(opts);
    const session = {
      id: opts.preallocatedSessionId as string ?? `pty-${this.createCalls.length}`,
      projectId: opts.projectId as string,
      title: 'x',
      profile: opts.profile as string,
      cwd: opts.cwd as string,
      status: 'running' as 'running' | 'exited',
      createdAt: Date.now(),
      scheduled: opts.scheduled === true,
      headless: opts.headless === true
    };
    this.sessions.push(session);
    return session;
  }
  write() {
    /* no-op */
  }
  /** Ids passed to closeExpected — lets tests assert auto-close behavior. */
  closeExpectedCalls: string[] = [];
  closeExpected(id: string) {
    this.closeExpectedCalls.push(id);
    return true;
  }
  /** Mark a previously-spawned session as exited. */
  simulateExit(id: string, code = 0) {
    const session = this.sessions.find((s) => s.id === id);
    if (session) session.status = 'exited';
    this.emit('exit', id, code);
  }
}

async function makeManager(
  extraTaskFields?: Record<string, unknown>,
  inbox?: { append: (entry: unknown) => Promise<void> }
): Promise<{
  manager: SchedulerManager;
  ptys: FakePtyManager;
  task: Awaited<ReturnType<SchedulerManager['create']>>;
  pendingSubagents: { count: number };
  agent: { idle: boolean };
}> {
  const ptys = new FakePtyManager();
  const pendingSubagents = { count: 0 };
  const agent = { idle: false };
  const project: Project = {
    id: 'proj-1',
    name: 'P',
    path: '/tmp/proj',
    createdAt: 0,
    lastActiveAt: 0
  };
  const fakeStore = {
    listProjects: () => [project],
    getConfig: () => ({})
  };
  const manager = new SchedulerManager();
  // The Deps type wants the real PtyManager + Store shapes. The fakes have a
  // strict subset of methods that fire() needs; cast away the rest.
  manager.setDeps({
    ptys: ptys as unknown as PtyManager,
    launchTerminal: (opts) => ptys.create(opts as unknown as Record<string, unknown>) as never,
    store: fakeStore as unknown as Parameters<SchedulerManager['setDeps']>[0]['store'],
    getPendingSubagentCount: () => pendingSubagents.count,
    isLocallyIdle: () => agent.idle,
    ...(inbox ? { inbox: inbox as unknown as Parameters<SchedulerManager['setDeps']>[0]['inbox'] } : {})
  });
  const task = await manager.create({
    name: 't',
    projectId: 'proj-1',
    profile: 'claude',
    every: '5m',
    enabled: false,
    ...extraTaskFields
  });
  return { manager, ptys, task, pendingSubagents, agent };
}

describe('SchedulerManager.fire — headless spawn', () => {
  it('appends the prompt as a positional argv element for claude', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'say hello' });
    await manager.runNow(task.id);
    expect(ptys.createCalls).toHaveLength(1);
    const call = ptys.createCalls[0];
    expect(call.profile).toBe('claude-yolo');
    expect(call.extraArgs).toEqual(['say hello']);
  });

  it('stamps a stable schedule principal at the launch seam', async () => {
    const ptys = new FakePtyManager();
    const principals: Array<{ kind: string; id: string }> = [];
    const manager = new SchedulerManager();
    manager.setDeps({
      ptys: ptys as unknown as PtyManager,
      launchTerminal: (opts, principal) => {
        principals.push(principal);
        return ptys.create(opts as unknown as Record<string, unknown>) as never;
      },
      store: {
        listProjects: () => [{ id: 'proj-1', name: 'P', path: '/tmp/proj', createdAt: 0, lastActiveAt: 0 }],
        getConfig: () => ({})
      } as unknown as Parameters<SchedulerManager['setDeps']>[0]['store']
    });
    const task = await manager.create({ name: 't', projectId: 'proj-1', profile: 'claude', every: '5m', enabled: false });
    await manager.runNow(task.id);
    expect(principals).toEqual([{ kind: 'schedule', id: `schedule:${task.id}` }]);
  });

  it('keeps the prompt after the user extraArgs', async () => {
    const { manager, ptys, task } = await makeManager({
      prompt: 'hi',
      extraArgs: ['--model', 'sonnet']
    });
    await manager.runNow(task.id);
    expect(ptys.createCalls[0].extraArgs).toEqual(['--model', 'sonnet', 'hi']);
  });

  it('preserves multi-line prompts as one argv element', async () => {
    const body = 'line one\nline two';
    const { manager, ptys, task } = await makeManager({ prompt: body });
    await manager.runNow(task.id);
    const args = ptys.createCalls[0].extraArgs as string[];
    expect(args[args.length - 1]).toBe(body);
  });

  it('omits the prompt arg when no prompt is set', async () => {
    const { manager, ptys, task } = await makeManager(/* no prompt */);
    await manager.runNow(task.id);
    expect(ptys.createCalls[0].extraArgs).toEqual([]);
  });

  it('does not append the prompt for a shell profile (no positional prompt)', async () => {
    const { manager, ptys, task } = await makeManager({ profile: 'shell', prompt: 'hi' });
    await manager.runNow(task.id);
    expect(ptys.createCalls[0].extraArgs).toEqual([]);
  });

  it('appends the prompt for codex + cursor (acceptsPromptArgv), not just claude', async () => {
    // Regression: this gate used to be isClaudeProfile, silently dropping the
    // scheduled prompt for the two new agent CLIs that also take `[prompt]`.
    for (const profile of ['codex', 'cursor'] as const) {
      const { manager, ptys, task } = await makeManager({ profile, prompt: 'hi' });
      await manager.runNow(task.id);
      expect(ptys.createCalls[0].extraArgs, profile).toEqual(['hi']);
    }
  });

  it('delivers the prompt via --prompt for OpenCode (positional is a project dir)', async () => {
    // Regression for the `Failed to change directory to …/<prompt>` bug: a bare
    // positional prompt makes OpenCode cd into a bogus path and exit.
    for (const profile of ['opencode', 'opencode-resume', 'opencode-yolo'] as const) {
      const { manager, ptys, task } = await makeManager({ profile, prompt: 'hi' });
      await manager.runNow(task.id);
      expect(ptys.createCalls[0].extraArgs, profile).toEqual(['--prompt', 'hi']);
    }
  });

  it('keeps the claude-resume profile (no print-mode normalisation)', async () => {
    const { manager, ptys, task } = await makeManager({ profile: 'claude-resume', prompt: 'hi' });
    await manager.runNow(task.id);
    expect(ptys.createCalls[0].profile).toBe('claude-resume');
    expect(ptys.createCalls[0].extraArgs).toEqual(['hi']);
  });

  it('spawns headless — background run stays out of the tab strip', async () => {
    // Scheduled fires are background work, surfaced via the inbox rather than
    // a tab the user opened. The pty still runs (and stays replyable); the
    // inbox "Open in session" deep-link promotes it to a visible tab on
    // demand. logPath remains unused — runs are tracked via run history.
    const { manager, ptys, task } = await makeManager({ prompt: 'hi' });
    await manager.runNow(task.id);
    const call = ptys.createCalls[0];
    expect(call.headless).toBe(true);
    expect(call.logPath).toBeUndefined();
  });

  it('forces unattended yolo/autonomous execution so the fire cannot prompt', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'hi' });
    await manager.runNow(task.id);
    const call = ptys.createCalls[0];
    expect(call.scheduled).toBe(true);
    expect(call.profile).toBe('claude-yolo');
  });

  it('remaps grok onto grok-yolo (no autonomous execution mapping)', async () => {
    const { manager, ptys, task } = await makeManager({ profile: 'grok', prompt: 'hi' });
    await manager.runNow(task.id);
    expect(ptys.createCalls[0].profile).toBe('grok-yolo');
    expect(ptys.createCalls[0].harnessRouting).toBeUndefined();
  });

  it('does not register a data listener (no TUI keystroke driving)', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'hi' });
    expect(ptys.listenerCount('data')).toBe(0);
    await manager.runNow(task.id);
    expect(ptys.listenerCount('data')).toBe(0);
  });
});

/**
 * Trigger an *auto* fire by calling the private `fire(id, { manual: false })`
 * directly. `runNow` always passes `manual: true`, which bypasses the overlap
 * guard — exactly what the user wants for an explicit click, but not what we
 * need to exercise the timer-driven overlap path.
 */
function autoFire(manager: SchedulerManager, taskId: string) {
  return (manager as unknown as {
    fire: (id: string, opts: { manual: boolean }) => Promise<void>;
  }).fire(taskId, { manual: false });
}

describe('SchedulerManager.fire — overlap guard', () => {
  it('skips the next auto fire while a prior auto run is still alive', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'work' });
    await autoFire(manager, task.id);
    expect(ptys.createCalls).toHaveLength(1);
    await autoFire(manager, task.id);
    expect(ptys.createCalls).toHaveLength(1);
    // The skipped run should be recorded with result 'skipped'.
    const runs = manager.list().find((t) => t.id === task.id)!.status.runs;
    expect(runs[0].result).toBe('skipped');
  });

  it('skips the next auto fire while a prior MANUAL run is still alive', async () => {
    // Regression: previously the overlap check only consulted
    // lastAutoSessionId, so a long-running manual fire would let the next
    // interval-driven fire stack on top of it.
    const { manager, ptys, task } = await makeManager({ prompt: 'work' });
    await manager.runNow(task.id); // manual
    expect(ptys.createCalls).toHaveLength(1);
    await autoFire(manager, task.id);
    expect(ptys.createCalls).toHaveLength(1);
    const runs = manager.list().find((t) => t.id === task.id)!.status.runs;
    expect(runs[0].result).toBe('skipped');
  });

  it('proceeds once the prior session has exited', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'work' });
    await autoFire(manager, task.id);
    const firstId = ptys.sessions[0].id;
    ptys.simulateExit(firstId, 0);
    await manager.attachReport('no-such-session', 'drain');
    await autoFire(manager, task.id);
    expect(ptys.createCalls).toHaveLength(2);
  });

  it('manual "Run now" still spawns even when an auto run is alive', async () => {
    // Manual fires are an explicit user choice — don't block them on
    // overlap.
    const { manager, ptys, task } = await makeManager({ prompt: 'work' });
    await autoFire(manager, task.id);
    await manager.runNow(task.id);
    expect(ptys.createCalls).toHaveLength(2);
  });
});

/**
 * Build a manager with N independent schedules on one project, so we can drive
 * a global concurrency scenario (each schedule fires its own session — the
 * per-schedule overlap guard never trips, only the GLOBAL cap can). Returns the
 * manager, the shared fake pty, and the created tasks.
 */
async function makeMultiScheduleManager(count: number): Promise<{
  manager: SchedulerManager;
  ptys: FakePtyManager;
  tasks: Array<Awaited<ReturnType<SchedulerManager['create']>>>;
}> {
  const ptys = new FakePtyManager();
  const project: Project = {
    id: 'proj-1',
    name: 'P',
    path: '/tmp/proj',
    createdAt: 0,
    lastActiveAt: 0
  };
  const fakeStore = {
    listProjects: () => [project],
    getConfig: () => ({})
  };
  const manager = new SchedulerManager();
  manager.setDeps({
    ptys: ptys as unknown as PtyManager,
    launchTerminal: (opts) => ptys.create(opts as unknown as Record<string, unknown>) as never,
    store: fakeStore as unknown as Parameters<SchedulerManager['setDeps']>[0]['store']
  });
  const tasks = await Promise.all(Array.from({ length: count }, (_, i) =>
    manager.create({
      name: `t${i}`,
      projectId: 'proj-1',
      profile: 'claude',
      every: '5m',
      enabled: false,
      prompt: 'work',
      catchUp: null // Classic: a fire over the limit is skipped
    })
  ));
  return { manager, ptys, tasks };
}

describe('SchedulerManager.fire — global concurrency cap', () => {
  const CAP = 5; // the default scheduled-run limit in scheduler.ts

  it('skips the (cap+1)th simultaneous auto fire with the concurrency reason', async () => {
    const { manager, ptys, tasks } = await makeMultiScheduleManager(CAP + 1);

    // Fire CAP distinct schedules — each spawns one live session (overlap never
    // trips: different schedules, different sessions).
    for (let i = 0; i < CAP; i += 1) await autoFire(manager, tasks[i].id);
    expect(ptys.createCalls).toHaveLength(CAP);

    // The (cap+1)th coincident fire must be skipped, NOT spawned.
    await autoFire(manager, tasks[CAP].id);
    expect(ptys.createCalls).toHaveLength(CAP);

    // ...and recorded as skipped with the concurrency-cap reason (distinct from
    // the overlap "previous run still active" message).
    const runs = manager.list().find((t) => t.id === tasks[CAP].id)!.status.runs;
    expect(runs[0].result).toBe('skipped');
    expect(runs[0].message).toMatch(/concurrency-cap/);
  });

  it('lets a capped fire proceed once a live run exits and frees a slot', async () => {
    const { manager, ptys, tasks } = await makeMultiScheduleManager(CAP + 1);
    for (let i = 0; i < CAP; i += 1) await autoFire(manager, tasks[i].id);

    // At the cap → skipped.
    await autoFire(manager, tasks[CAP].id);
    expect(ptys.createCalls).toHaveLength(CAP);

    // One running session exits, freeing a global slot.
    ptys.simulateExit(ptys.sessions[0].id, 0);
    await manager.attachReport('no-such-session', 'drain');

    // Now the previously-capped schedule fires for real.
    await autoFire(manager, tasks[CAP].id);
    expect(ptys.createCalls).toHaveLength(CAP + 1);
  });

  it('manual "Run now" bypasses the concurrency cap (explicit user action)', async () => {
    // Consistent with how runNow bypasses the overlap guard — a deliberate
    // click is the user overriding the cap, same as overlap today.
    const { manager, ptys, tasks } = await makeMultiScheduleManager(CAP + 1);
    for (let i = 0; i < CAP; i += 1) await autoFire(manager, tasks[i].id);
    expect(ptys.createCalls).toHaveLength(CAP);

    await manager.runNow(tasks[CAP].id);
    expect(ptys.createCalls).toHaveLength(CAP + 1);
  });
});

describe('SchedulerManager.fire — zombie-session recovery', () => {
  const CAP = 5; // mirrors MAX_CONCURRENT_SCHEDULED_RUNS in scheduler.ts

  it('reaps a zombie whose process died without an exit event, freeing the slot', async () => {
    // Regression: a run whose pty never delivered onExit (machine slept/woke)
    // stayed pinned `running` and held a concurrency slot forever. Enough of
    // them deadlocked every schedule with concurrency-cap skips until an app
    // restart. The fire-time reap must clear them so a poll self-heals.
    const { manager, ptys, tasks } = await makeMultiScheduleManager(CAP + 1);
    for (let i = 0; i < CAP; i += 1) await autoFire(manager, tasks[i].id);
    expect(ptys.createCalls).toHaveLength(CAP);

    // All CAP processes die WITHOUT emitting exit — classic lost-onExit zombies.
    for (let i = 0; i < CAP; i += 1) ptys.killProcess(ptys.sessions[i].id);

    // The next auto fire reaps them up front, sees the cap is clear, and runs.
    await autoFire(manager, tasks[CAP].id);
    expect(ptys.createCalls).toHaveLength(CAP + 1);
  });

  it('clears a self-overlap zombie so the same schedule can fire again', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'work' });
    await autoFire(manager, task.id);
    expect(ptys.createCalls).toHaveLength(1);

    // Its process vanishes with no exit event → overlap guard would otherwise
    // skip forever with "previous run still active".
    ptys.killProcess(ptys.sessions[0].id);

    await autoFire(manager, task.id);
    expect(ptys.createCalls).toHaveLength(2);
  });

  it('records the interrupted (reaped) run as an error, not a success', async () => {
    // The optimistic fire-time record is `success`; a reaped run must be
    // corrected to error so the failure is visible and the run isn't trusted
    // by a downstream `--needs` freshness check.
    const { manager, ptys, task } = await makeManager({ prompt: 'work' });
    await autoFire(manager, task.id);
    const sessionId = ptys.sessions[0].id;
    ptys.killProcess(sessionId);

    await autoFire(manager, task.id); // triggers the reap of the prior run

    const runs = manager.list().find((t) => t.id === task.id)!.status.runs;
    const reaped = runs.find((r) => r.sessionId === sessionId)!;
    expect(reaped.result).toBe('error');
  });
});

describe('SchedulerManager.attachReport', () => {
  const runsOf = (manager: SchedulerManager, id: string) =>
    manager.list().find((t) => t.id === id)!.status.runs;

  it('attaches a report to the run owning the sessionId', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'work' });
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;

    await manager.attachReport(sid, '## done\nall good', 'success');

    const run = runsOf(manager, task.id).find((r) => r.sessionId === sid)!;
    expect(run.report).toBe('## done\nall good');
    expect(run.reportStatus).toBe('success');
    expect(run.reportedAt).toBeTruthy();
  });

  it('report survives the exit-time recordRun merge (report BEFORE exit)', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'work' });
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;

    // Report arrives while the session is still alive (optimistic run).
    await manager.attachReport(sid, 'early report', 'partial');
    // Then the pty exits → recordRun overwrites result/duration.
    ptys.simulateExit(sid, 0);
    await manager.attachReport('no-such-session', 'drain');

    const run = runsOf(manager, task.id).find((r) => r.sessionId === sid)!;
    expect(run.result).toBe('success'); // exit code 0 finalized
    expect(run.durationMs).toBeDefined();
    expect(run.report).toBe('early report'); // NOT clobbered by the exit merge
    expect(run.reportStatus).toBe('partial');
  });

  it('report attaches to an already-finalized run (report AFTER exit)', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'work' });
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;

    ptys.simulateExit(sid, 0);
    await manager.attachReport('no-such-session', 'drain'); // finalize first
    await manager.attachReport(sid, 'late report', 'success'); // then report

    const run = runsOf(manager, task.id).find((r) => r.sessionId === sid)!;
    expect(run.result).toBe('success');
    expect(run.report).toBe('late report');
  });

  it('is a no-op (no throw) when no run matches the sessionId', async () => {
    const { manager, task } = await makeManager({ prompt: 'work' });
    await autoFire(manager, task.id);
    await expect(manager.attachReport('no-such-session', 'orphan')).resolves.toBeUndefined();
  });
});

describe('SchedulerManager — incomplete (exit-0 with no schedule_report)', () => {
  // Regression for the reported bug: a severed stream (Zscaler SSE idle-drop,
  // etc.) can still leave the CLI exiting 0 after the agent never reached its
  // work — indistinguishable from a real success by exit code alone. A
  // report-capable, non-silent schedule that exits 0 without ever filing a
  // `schedule_report` must be stamped `incomplete`, not `success`.
  const runsOf = (manager: SchedulerManager, id: string) =>
    manager.list().find((t) => t.id === id)!.status.runs;

  it('stamps a claude run "incomplete" when exit-0 arrives with no report filed', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'work' }); // profile: claude, inboxLevel default 'quiet'
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;

    ptys.simulateExit(sid, 0);
    await manager.attachReport('no-such-session', 'drain'); // no schedule_report ever called

    const run = runsOf(manager, task.id).find((r) => r.sessionId === sid)!;
    expect(run.result).toBe('incomplete');
    expect(run.message).toMatch(/schedule_report/);
    expect(manager.list().find((t) => t.id === task.id)!.status.lastRunResult).toBe('incomplete');
  });

  it('still reports "success" when the report was filed before exit', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'work' });
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;

    await manager.attachReport(sid, 'all good', 'success');
    ptys.simulateExit(sid, 0);
    await manager.attachReport('no-such-session', 'drain');

    const run = runsOf(manager, task.id).find((r) => r.sessionId === sid)!;
    expect(run.result).toBe('success');
  });

  it('does not flag "incomplete" on a `silent` schedule (nothing reads its report)', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'work', inboxLevel: 'silent' });
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;

    ptys.simulateExit(sid, 0);
    await manager.attachReport('no-such-session', 'drain');

    const run = runsOf(manager, task.id).find((r) => r.sessionId === sid)!;
    expect(run.result).toBe('success');
  });

  it('does not flag "incomplete" on a profile that can\'t file a report (e.g. cursor)', async () => {
    const { manager, ptys, task } = await makeManager({ profile: 'cursor', prompt: 'work' });
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;

    ptys.simulateExit(sid, 0);
    await manager.attachReport('no-such-session', 'drain');

    const run = runsOf(manager, task.id).find((r) => r.sessionId === sid)!;
    expect(run.result).toBe('success');
  });

  it('a non-zero exit still records "error", never "incomplete"', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'work' });
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;

    ptys.simulateExit(sid, 1);
    await manager.attachReport('no-such-session', 'drain');

    const run = runsOf(manager, task.id).find((r) => r.sessionId === sid)!;
    expect(run.result).toBe('error');
  });

  it('still notifies loudly when the turn finished without a schedule_report', async () => {
    const append = vi.fn(async () => undefined);
    const { manager, ptys, task } = await makeManager({ prompt: 'work', inboxLevel: 'quiet' }, { append });
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;

    await manager.onAgentFinished(sid);
    ptys.simulateExit(sid, 0);
    await manager.attachReport('no-such-session', 'drain');

    const run = runsOf(manager, task.id).find((r) => r.sessionId === sid)!;
    expect(run.result).toBe('incomplete');
    expect(run.finishedAt).toBeTruthy();
    expect(append).toHaveBeenCalledTimes(1);
    const notice = append.mock.calls[0][0] as { comments: string; notify: string };
    expect(notice.notify).toBe('loud');
    expect(notice.comments).toContain('incomplete');
  });
});

describe('SchedulerManager.recordRun — eviction of a long-lived run', () => {
  const statusOf = (manager: SchedulerManager, id: string) =>
    manager.list().find((t) => t.id === id)!.status;

  it('does not double-count or duplicate when an evicted run finally exits', async () => {
    // Regression (QA high-sev #3): with retain=1, run #1 fires and stays alive.
    // A second (manual) fire unshifts run #2 and the slice(0,1) EVICTS run #1
    // from status.runs. When run #1's pty finally exits, its exit-time
    // recordRun must recognize it as the tail of an already-counted run — NOT
    // unshift a fresh entry (which would double-count the fire and list the run
    // twice). `runNow` (manual) bypasses the overlap guard so both fires spawn.
    const { manager, ptys, task } = await makeManager({ prompt: 'work', retain: 1 });

    await manager.runNow(task.id); // run #1 — stays alive
    const sid1 = ptys.sessions[0].id;
    // Its tab dies without the exit event arriving yet (a live session's row is never trimmed).
    ptys.sessions[0].status = 'exited';
    await manager.runNow(task.id); // run #2 — evicts run #1 from the retain=1 buffer
    const sid2 = ptys.sessions[1].id;

    // Snapshot BEFORE run #1's late exit (statusOf returns the live object, so
    // read the values we care about now rather than aliasing it).
    const runCountBefore = statusOf(manager, task.id).runCount;
    expect(statusOf(manager, task.id).runs).toHaveLength(1); // retain cap
    expect(runCountBefore).toBe(2); // two genuine fires counted
    expect(statusOf(manager, task.id).runs[0].sessionId).toBe(sid2); // newest on top

    // Run #1 (evicted) exits late — its tail must be recognized and dropped.
    ptys.simulateExit(sid1, 0);
    await manager.attachReport('no-such-session', 'drain');

    const after = statusOf(manager, task.id);
    // runCount stays at 2 — the exit is neither a new fire nor a re-insert.
    expect(after.runCount).toBe(2);
    // The evicted run does NOT resurface, and no run.id is duplicated.
    expect(after.runs).toHaveLength(1);
    expect(after.runs[0].sessionId).toBe(sid2); // still the newest run
    const ids = after.runs.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    // The aged-out run must not clobber the "last run" summary.
    expect(after.lastRunSessionId).toBe(sid2);
  });
});

describe('SchedulerManager report-backed idle close', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('closes a reported idle run without Stop and frees the next slot', async () => {
    const { manager, ptys, task, agent } = await makeManager();
    await autoFire(manager, task.id);
    const sessionId = ptys.sessions[0].id;
    await manager.attachReport(sessionId, 'Work completed');

    agent.idle = true;
    manager.onAgentStateChanged(sessionId);
    await vi.advanceTimersByTimeAsync(REPORTED_IDLE_CLOSE_GRACE_MS - 1);
    expect(ptys.closeExpectedCalls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(ptys.closeExpectedCalls).toEqual([sessionId]);

    ptys.simulateExit(sessionId, 0);
    await autoFire(manager, task.id);
    expect(ptys.createCalls).toHaveLength(2);
    expect(manager.get(task.id).status.runs.find(run => run.sessionId === sessionId)).toMatchObject({
      report: 'Work completed', result: 'success', finishedAt: expect.any(String)
    });
    manager.stopAll();
  });

  it('waits for a report and restarts the grace window after activity', async () => {
    const { manager, ptys, task, agent } = await makeManager();
    await autoFire(manager, task.id);
    const sessionId = ptys.sessions[0].id;
    agent.idle = true;
    manager.onAgentStateChanged(sessionId);
    await vi.advanceTimersByTimeAsync(REPORTED_IDLE_CLOSE_GRACE_MS);
    expect(ptys.closeExpectedCalls).toEqual([]);

    await manager.attachReport(sessionId, 'Work completed');
    await vi.advanceTimersByTimeAsync(REPORTED_IDLE_CLOSE_GRACE_MS - 1);
    agent.idle = false;
    manager.onAgentStateChanged(sessionId);
    agent.idle = true;
    manager.onAgentStateChanged(sessionId);
    await vi.advanceTimersByTimeAsync(REPORTED_IDLE_CLOSE_GRACE_MS - 1);
    expect(ptys.closeExpectedCalls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(ptys.closeExpectedCalls).toEqual([sessionId]);
    manager.stopAll();
  });

  it.each(['auto-close off', 'visible session', 'draft', 'recent input', 'subagent'] as const)(
    'keeps a reported idle run open with %s', async condition => {
      const { manager, ptys, task, agent, pendingSubagents } = await makeManager({ autoCloseOnFinish: condition !== 'auto-close off' });
      await autoFire(manager, task.id);
      const session = ptys.sessions[0];
      await manager.attachReport(session.id, 'Work completed');
      if (condition === 'visible session') session.headless = false;
      if (condition === 'draft') session.draftPending = true;
      if (condition === 'recent input') session.lastKeyInputAt = Date.now() + 1;
      if (condition === 'subagent') pendingSubagents.count = 1;

      agent.idle = true;
      manager.onAgentStateChanged(session.id);
      await vi.advanceTimersByTimeAsync(REPORTED_IDLE_CLOSE_GRACE_MS);
      expect(ptys.closeExpectedCalls).toEqual([]);
      if (condition === 'subagent') {
        pendingSubagents.count = 0;
        manager.onSubagentCountChanged(session.id);
        await vi.advanceTimersByTimeAsync(REPORTED_IDLE_CLOSE_GRACE_MS);
        expect(ptys.closeExpectedCalls).toEqual([session.id]);
      }
      manager.stopAll();
    }
  );

  it.each(['Stop', 'scheduler teardown', 'new activity'] as const)('rechecks a pending fallback after %s', async event => {
    const { manager, ptys, task, agent } = await makeManager();
    await autoFire(manager, task.id);
    const sessionId = ptys.sessions[0].id;
    agent.idle = true;
    await manager.attachReport(sessionId, 'Work completed');

    if (event === 'Stop') await manager.onAgentFinished(sessionId);
    if (event === 'scheduler teardown') manager.stopAll();
    if (event === 'new activity') agent.idle = false;

    await vi.advanceTimersByTimeAsync(REPORTED_IDLE_CLOSE_GRACE_MS);
    expect(ptys.closeExpectedCalls).toEqual(event === 'Stop' ? [sessionId] : []);
    manager.stopAll();
  });
});

describe('SchedulerManager.onAgentFinished', () => {
  const runsOf = (manager: SchedulerManager, id: string) =>
    manager.list().find((t) => t.id === id)!.status.runs;

  it('stamps finishedAt + duration on the run while the pty stays alive', async () => {
    // Explicitly opt OUT of auto-close — the create default is now `true`, and
    // this case is specifically the "finished but left open at the prompt" path.
    const { manager, ptys, task } = await makeManager({
      prompt: 'work',
      autoCloseOnFinish: false
    });
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;

    await manager.onAgentFinished(sid);

    const run = runsOf(manager, task.id).find((r) => r.sessionId === sid)!;
    expect(run.finishedAt).toBeTruthy();
    expect(run.durationMs).toBeDefined();
    // The session is NOT killed for a non-auto-close task — it stays open.
    expect(ptys.closeExpectedCalls).toEqual([]);
    expect(ptys.sessions[0].status).toBe('running');
  });

  it('closes the pty (expected) for an auto-close task', async () => {
    const { manager, ptys, task } = await makeManager({
      prompt: 'work',
      autoCloseOnFinish: true
    });
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;

    await manager.onAgentFinished(sid);

    const run = runsOf(manager, task.id).find((r) => r.sessionId === sid)!;
    expect(run.finishedAt).toBeTruthy();
    expect(ptys.closeExpectedCalls).toEqual([sid]);
  });

  it('waits for a later zero-pending parent Stop after background work completes', async () => {
    const { manager, ptys, task, pendingSubagents } = await makeManager({
      prompt: 'work',
      autoCloseOnFinish: true
    });
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;
    pendingSubagents.count = 2;

    await manager.onAgentFinished(sid);
    await manager.onAgentFinished(sid); // duplicate parent Stop cannot arm another close
    expect(ptys.closeExpectedCalls).toEqual([]);

    pendingSubagents.count = 0;
    manager.onSubagentCountChanged(sid);
    // Child completion alone must leave time for parent result handling/reporting.
    expect(ptys.closeExpectedCalls).toEqual([]);

    await manager.onAgentFinished(sid);
    expect(ptys.closeExpectedCalls).toEqual([sid]);
  });

  it('times out a deferred background subagent run with an explicit error', async () => {
    vi.useFakeTimers();
    try {
      const { manager, ptys, task, pendingSubagents } = await makeManager({
        prompt: 'work',
        autoCloseOnFinish: true
      });
      await autoFire(manager, task.id);
      const sid = ptys.sessions[0].id;
      pendingSubagents.count = 1;

      await manager.onAgentFinished(sid);
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

      expect(ptys.closeExpectedCalls).toEqual([sid]);
      const run = runsOf(manager, task.id).find((candidate) => candidate.sessionId === sid)!;
      expect(run.result).toBe('error');
      expect(run.message).toBe('background subagent timed out');

      // A later expected PTY exit cannot overwrite the explicit timeout error.
      ptys.simulateExit(sid, 0);
    await manager.attachReport('no-such-session', 'drain');
      const finalRun = runsOf(manager, task.id).find((candidate) => candidate.sessionId === sid)!;
      expect(finalRun.result).toBe('error');
      expect(finalRun.message).toBe('background subagent timed out');
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears a deferred timeout when parent reaches its final Stop', async () => {
    vi.useFakeTimers();
    try {
      const { manager, ptys, task, pendingSubagents } = await makeManager({
        prompt: 'work',
        autoCloseOnFinish: true
      });
      await autoFire(manager, task.id);
      const sid = ptys.sessions[0].id;
      pendingSubagents.count = 1;
      await manager.onAgentFinished(sid);

      pendingSubagents.count = 0;
      await manager.onAgentFinished(sid);
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

      expect(ptys.closeExpectedCalls).toEqual([sid]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears deferred state on stopAll without closing the session', async () => {
    vi.useFakeTimers();
    try {
      const { manager, ptys, task, pendingSubagents } = await makeManager({
        prompt: 'work',
        autoCloseOnFinish: true
      });
      await autoFire(manager, task.id);
      pendingSubagents.count = 1;
      await manager.onAgentFinished(ptys.sessions[0].id);

      manager.stopAll();
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
      expect(ptys.closeExpectedCalls).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('finishedAt survives the exit-time recordRun merge', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'work' });
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;

    await manager.onAgentFinished(sid); // turn ends, pty still alive
    await manager.attachReport(sid, 'done'); // filed its report, as expected
    ptys.simulateExit(sid, 0);
    await manager.attachReport('no-such-session', 'drain'); // later the pty actually exits

    const run = runsOf(manager, task.id).find((r) => r.sessionId === sid)!;
    expect(run.result).toBe('success');
    expect(run.finishedAt).toBeTruthy(); // not clobbered by the exit merge
  });

  it('leaves an unmatched interactive session open', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'work' });
    await autoFire(manager, task.id);

    await manager.onAgentFinished('no-such-session');

    expect(ptys.closeExpectedCalls).toEqual([]);
  });

  it('applies maxDurationMinutes watchdog to force-close runs on timeout', async () => {
    vi.useFakeTimers();
    try {
      const { manager, ptys, task } = await makeManager({
        prompt: 'work',
        maxDurationMinutes: 5,
        autoCloseOnFinish: true
      });
      await autoFire(manager, task.id);
      const sid = ptys.sessions[0].id;
      await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
      expect(ptys.closeExpectedCalls).toEqual([]);
      await vi.advanceTimersByTimeAsync(1 * 60 * 1000);
      expect(ptys.closeExpectedCalls).toEqual([sid]);
      ptys.simulateExit(sid, 0);
    await manager.attachReport('no-such-session', 'drain');
      const run = runsOf(manager, task.id).find((r) => r.sessionId === sid)!;
      expect(run.result).toBe('error');
      expect(run.message).toContain('exceeded maximum duration of 5 minutes');
    } finally {
      vi.useRealTimers();
    }
  });

  it('serializes coincident automatic fires while a launch is awaiting acknowledgement', async () => {
    const { manager, ptys, task } = await makeManager({ prompt: 'work' });
    let release!: (value: unknown) => void;
    const launched = new Promise<unknown>(resolve => { release = resolve; });
    const internals = manager as unknown as { deps: { launchTerminal: unknown }; serial<T>(work: () => Promise<T>): Promise<T> };
    internals.deps.launchTerminal = () => launched;
    const first = internals.serial(() => autoFire(manager, task.id));
    await vi.waitFor(() => expect(manager.list()[0].status.runs[0]?.launchState).toBe('pending'));
    const reserved = manager.list()[0].status.runs[0].sessionId;
    const second = internals.serial(() => autoFire(manager, task.id));
    release(ptys.create({ projectId: 'proj-1', preallocatedSessionId: reserved }));
    await Promise.all([first, second]);
    expect(ptys.createCalls).toHaveLength(1);
    expect(runsOf(manager, task.id)).toEqual(expect.arrayContaining([expect.objectContaining({ result: 'skipped' })]));
    manager.stopAll();
  });
});

/**
 * Fallback max-runtime watchdog for a scheduled `autoCloseOnFinish` run on a
 * provider that can't signal turn-end (`canAutoCloseOnFinish` false). Claude
 * self-reaps via the Stop hook + `onAgentFinished`, and codex now ALSO self-reaps
 * (A6: its `-c hooks.Stop=…` bridge curls the same callback), so neither arms the
 * watchdog. cursor has no hook bridge in v1, so it's the profile that still needs
 * the coarse ceiling — without it a headless cursor autoClose run would leak one
 * replyable pty per fire. Uses fake timers to advance past the 30-min ceiling
 * deterministically.
 */
describe('SchedulerManager.fire — non-hook fallback watchdog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const WATCHDOG_MS = 30 * 60 * 1000;

  it('force-closes a cursor autoClose run after the ceiling (no Stop hook)', async () => {
    const { manager, ptys, task } = await makeManager({
      profile: 'cursor',
      prompt: 'work',
      autoCloseOnFinish: true
    });
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;

    // Before the ceiling: still alive, not closed.
    await vi.advanceTimersByTimeAsync(WATCHDOG_MS - 1000);
    expect(ptys.closeExpectedCalls).toEqual([]);

    // Past the ceiling: the watchdog reaps the session it can't hear finish.
    await vi.advanceTimersByTimeAsync(2000);
    expect(ptys.closeExpectedCalls).toEqual([sid]);
  });

  it('does NOT arm the watchdog for a claude run (Stop hook self-reaps)', async () => {
    const { manager, ptys, task } = await makeManager({
      profile: 'claude',
      prompt: 'work',
      autoCloseOnFinish: true
    });
    await autoFire(manager, task.id);

    await vi.advanceTimersByTimeAsync(WATCHDOG_MS + 5000);
    // Claude reaps via onAgentFinished, never the coarse watchdog.
    expect(ptys.closeExpectedCalls).toEqual([]);
  });

  it('does NOT arm the watchdog for a codex run (its -c Stop hook bridge self-reaps)', async () => {
    const { manager, ptys, task } = await makeManager({
      profile: 'codex',
      prompt: 'work',
      autoCloseOnFinish: true
    });
    await autoFire(manager, task.id);

    await vi.advanceTimersByTimeAsync(WATCHDOG_MS + 5000);
    // codex now flips canAutoCloseOnFinish ON (A6), so it self-reaps via
    // onAgentFinished like claude — the coarse watchdog must not arm.
    expect(ptys.closeExpectedCalls).toEqual([]);
  });

  it('does NOT arm the watchdog when autoCloseOnFinish is off', async () => {
    const { manager, ptys, task } = await makeManager({
      profile: 'cursor',
      prompt: 'work',
      autoCloseOnFinish: false
    });
    await autoFire(manager, task.id);

    await vi.advanceTimersByTimeAsync(WATCHDOG_MS + 5000);
    expect(ptys.closeExpectedCalls).toEqual([]);
  });

  it('clears the watchdog when the session exits before the ceiling', async () => {
    const { manager, ptys, task } = await makeManager({
      profile: 'cursor',
      prompt: 'work',
      autoCloseOnFinish: true
    });
    await autoFire(manager, task.id);
    const sid = ptys.sessions[0].id;

    // The pty exits on its own well before the ceiling.
    ptys.simulateExit(sid, 0);
    await manager.attachReport('no-such-session', 'drain');
    await vi.advanceTimersByTimeAsync(WATCHDOG_MS + 5000);
    // No force-close — the watchdog was cleared on exit (no double-reap).
    expect(ptys.closeExpectedCalls).toEqual([]);
  });

  it('stopAll clears pending watchdogs without force-closing sessions', async () => {
    const { manager, ptys, task } = await makeManager({
      profile: 'cursor',
      prompt: 'work',
      autoCloseOnFinish: true
    });
    await autoFire(manager, task.id);

    manager.stopAll();
    await vi.advanceTimersByTimeAsync(WATCHDOG_MS + 5000);
    // stopAll releases the timer (Rule 3); it does not itself reap the pty.
    expect(ptys.closeExpectedCalls).toEqual([]);
  });
});

/**
 * Pausing a schedule == `setEnabled(id, false)` (the panel's "Pause all" maps
 * each enabled task through this). These lock the safety contract the user
 * relies on: a paused schedule MUST NOT fire by itself — not when its timer
 * would have elapsed, not on a re-arm, and not after an app restart. The only
 * thing that may still spawn it is an explicit manual "Run now".
 *
 * Uses fake timers so an enabled task's real `setTimeout(arm)` can be advanced
 * deterministically without waiting out the (minimum 60s) interval.
 */
describe('SchedulerManager — paused schedules do not auto-fire', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('disabling clears the armed timer so the elapsed interval never fires', async () => {
    // Enabled task → create() arms a setTimeout. Disable it, then advance well
    // past the interval: a cleared timer means zero spawns.
    const { manager, ptys, task } = await makeManager({ prompt: 'work', enabled: true });

    await manager.setEnabled(task.id, false);
    await vi.advanceTimersByTimeAsync(60 * 60_000); // an hour — far past the 5m interval

    expect(ptys.createCalls).toHaveLength(0);
  });

  it('an enabled task DOES auto-fire when its interval elapses (control)', async () => {
    // Guards against a false-negative: prove the harness actually fires when
    // NOT paused, so the disabled-case assertion above is meaningful. The
    // `every: '5m'` default plus the arm() 5s grace floor → advance one full
    // interval to cross the scheduled delay.
    const { manager, ptys, task } = await makeManager({ prompt: 'work', enabled: true });

    await vi.advanceTimersByTimeAsync(5 * 60_000 + 5_000);

    expect(ptys.createCalls).toHaveLength(1);
    // And it self-re-armed for the next interval — still enabled.
    expect(manager.list().find((t) => t.id === task.id)?.enabled).toBe(true);
  });

  it('re-arming a disabled task schedules no timer (arm() early-returns)', async () => {
    // arm() bails on !enabled, so no setTimeout is registered — advancing well
    // past any interval produces zero spawns. (nextRunAt is a display hint set
    // at create() regardless of enabled, so we assert on firing, not that field.)
    const { manager, ptys, task } = await makeManager({ prompt: 'work', enabled: false });

    (manager as unknown as { arm: (id: string) => void }).arm(task.id);
    await vi.advanceTimersByTimeAsync(60 * 60_000); // an hour — far past the 5m interval

    expect(ptys.createCalls).toHaveLength(0);
  });

  it('persists enabled:false so a restart (loadAll) does not re-arm it', async () => {
    // The boot path only arms tasks whose persisted `enabled` is true. Assert
    // the disabled state is what would be read back, locking restart-safety.
    const { manager, task } = await makeManager({ prompt: 'work', enabled: true });

    await manager.setEnabled(task.id, false);

    expect(manager.list().find((t) => t.id === task.id)?.enabled).toBe(false);
  });

  it('manual "Run now" still fires a paused schedule (explicit user action)', async () => {
    // The one sanctioned bypass: pausing stops AUTOMATIC fires, not a
    // deliberate click. Documents that runNow is intentionally exempt.
    const { manager, ptys, task } = await makeManager({ prompt: 'work', enabled: false });

    await manager.runNow(task.id);

    expect(ptys.createCalls).toHaveLength(1);
  });
});

/**
 * Cron cadence: create/validate, wall-clock-aligned arming, the >24d chunked
 * re-arm, and the single boot catch-up for a slot missed while the app was down.
 * Uses fake timers pinned to a fixed wall-clock so cron math is deterministic.
 */
describe('SchedulerManager — cron cadence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates a cron schedule and computes nextRunAt at the wall-clock slot', async () => {
    // Wednesday 2026-07-15 08:00 UTC → weekdays-at-09:00 fires same day 09:00.
    vi.setSystemTime(new Date('2026-07-15T08:00:00Z'));
    const { manager, task } = await makeManager({
      every: undefined,
      cron: '0 9 * * 1-5',
      tz: 'UTC',
      enabled: true
    });
    const live = manager.list().find((t) => t.id === task.id)!;
    expect(live.schedule).toEqual({ cron: '0 9 * * 1-5', tz: 'UTC' });
    expect(live.status.nextRunAt).toBe('2026-07-15T09:00:00.000Z');
  });

  it('rejects a schedule that sets both every and cron', async () => {
    await expect(
      makeManager({ cron: '0 9 * * *', enabled: false })
    ).rejects.toThrow(/exactly one/i);
  });

  it('rejects an invalid cron expression', async () => {
    await expect(
      makeManager({ every: undefined, cron: 'not a cron', enabled: false })
    ).rejects.toThrow(/invalid cron/i);
  });

  it('fires when the cron slot elapses, then re-arms for the next slot', async () => {
    vi.setSystemTime(new Date('2026-07-15T08:59:00Z')); // 1 min before 09:00
    const { manager, ptys, task } = await makeManager({
      every: undefined,
      cron: '0 9 * * 1-5',
      tz: 'UTC',
      prompt: 'work',
      enabled: true
    });

    // Cross the 09:00 slot (60s away; grace floor is 5s so it doesn't interfere).
    await vi.advanceTimersByTimeAsync(61_000);
    expect(ptys.createCalls).toHaveLength(1);

    // Re-armed for the NEXT weekday slot: Thursday 2026-07-16 09:00.
    const live = manager.list().find((t) => t.id === task.id)!;
    expect(live.status.nextRunAt).toBe('2026-07-16T09:00:00.000Z');
  });

  it('boot catch-up: a slot missed while down fires once, soon (grace floor)', async () => {
    // lastRunAt was yesterday 09:00; "now" is well past today's 09:00 slot (the
    // app was closed across it). arm() should schedule a single near-immediate
    // fire (clamped to the 5s grace floor), not replay every missed slot.
    vi.setSystemTime(new Date('2026-07-15T14:00:00Z'));
    const { manager, ptys, task } = await makeManager({
      every: undefined,
      cron: '0 9 * * 1-5',
      tz: 'UTC',
      prompt: 'work',
      enabled: false
    });
    // Simulate a persisted lastRunAt from the previous day's fire, then arm.
    const live = manager.list().find((t) => t.id === task.id)!;
    live.status.lastRunAt = '2026-07-14T09:00:00.000Z';
    live.enabled = true;
    (manager as unknown as { arm: (id: string) => void }).arm(task.id);

    // Nothing fires before the grace floor…
    await vi.advanceTimersByTimeAsync(4_000);
    expect(ptys.createCalls).toHaveLength(0);
    // …then the single catch-up fire lands just after 5s.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(ptys.createCalls).toHaveLength(1);
  });

  it('chunked re-arm: a far-future slot sleeps the cap and does NOT fire', async () => {
    // A yearly cron (next slot > 24d out) must not fire immediately. arm()
    // schedules a MAX_INTERVAL_MS re-arm hop instead; advancing a normal
    // interval produces zero spawns while nextRunAt still points at the slot.
    vi.setSystemTime(new Date('2026-03-01T00:00:00Z'));
    const { manager, ptys, task } = await makeManager({
      every: undefined,
      cron: '0 0 1 1 *', // Jan 1 — ~10 months away
      tz: 'UTC',
      prompt: 'work',
      enabled: true
    });

    await vi.advanceTimersByTimeAsync(MAX_INTERVAL_MS - 1);
    expect(ptys.createCalls).toHaveLength(0);
    const live = manager.list().find((t) => t.id === task.id)!;
    expect(live.status.nextRunAt).toBe('2027-01-01T00:00:00.000Z');
  });
});

describe('SchedulerManager poll reloads emit only on content change', () => {
  async function polled() {
    const project: Project = { id: 'proj-1', name: 'P', path: '/tmp/proj', createdAt: 0, lastActiveAt: 0 };
    const records = new Map<string, any>();
    const persistence = {
      load: vi.fn(async () => structuredClone([...records.values()])),
      save: vi.fn(async (value: any) => { records.set(value.id, structuredClone(value)); }),
      remove: vi.fn(async (value: any) => { records.delete(value.id); }),
      localProjects: vi.fn(() => [project])
    };
    const manager = new SchedulerManager();
    manager.setDeps({
      persistence, ptys: Object.assign(new FakePtyManager(), { reapDeadSessions: vi.fn() }) as unknown as PtyManager,
      launchTerminal: vi.fn() as never,
      store: { listProjects: () => [project], getConfig: () => ({}) } as never
    } as never);
    const changed = vi.fn(); manager.on('changed', changed);
    return { manager, records, changed, project };
  }

  it('emits once for two reloads of unchanged persistence', async () => {
    const { manager, changed, project } = await polled();
    await manager.loadAll([project]); await manager.loadAll([project]);
    expect(changed).toHaveBeenCalledTimes(1);
    manager.stopAll();
  });

  it('emits when persistence changed externally', async () => {
    const { manager, records, changed, project } = await polled();
    const task = await manager.create({ name: 't', projectId: 'proj-1', profile: 'claude', every: '5m', enabled: false });
    changed.mockClear();
    await manager.loadAll([project]); expect(changed).not.toHaveBeenCalled();
    records.set(task.id, { ...structuredClone(records.get(task.id)), name: 'renamed' });
    await manager.loadAll([project]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(manager.list()[0].name).toBe('renamed');
    manager.stopAll();
  });

  it('signals polled after every poll tick, even when nothing changed', async () => {
    vi.useFakeTimers();
    try {
      const { manager, changed } = await polled();
      const polledEvents = vi.fn(); manager.on('polled', polledEvents);
      manager.startWatching();
      await vi.advanceTimersByTimeAsync(15_000);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(polledEvents).toHaveBeenCalledTimes(2);
      expect(changed).toHaveBeenCalledTimes(1);
      manager.stopWatching(); manager.stopAll();
    } finally { vi.useRealTimers(); }
  });

  it('logs a throwing polled listener and stops signalling after stopWatching', async () => {
    vi.useFakeTimers();
    try {
      const { manager } = await polled();
      const logger = vi.fn();
      (manager as unknown as { deps: { logger: unknown } }).deps.logger = logger;
      const polledEvents = vi.fn(() => { throw new Error('listener boom'); });
      manager.on('polled', polledEvents);
      manager.startWatching();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(polledEvents).toHaveBeenCalledTimes(1);
      expect(logger).toHaveBeenCalledWith('refresh', expect.objectContaining({ message: 'listener boom' }));
      manager.stopWatching();
      await vi.advanceTimersByTimeAsync(45_000);
      expect(polledEvents).toHaveBeenCalledTimes(1);
      manager.stopAll();
    } finally { vi.useRealTimers(); }
  });

  it('skips a poll tick while a mutation is pending', async () => {
    vi.useFakeTimers();
    try {
      const { manager } = await polled();
      const polledEvents = vi.fn(); manager.on('polled', polledEvents);
      const load = vi.spyOn(manager, 'loadAll');
      (manager as unknown as { pending: number }).pending = 1;
      manager.startWatching();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(load).not.toHaveBeenCalled();
      expect(polledEvents).not.toHaveBeenCalled();
      manager.stopWatching(); manager.stopAll();
    } finally { vi.useRealTimers(); }
  });

  it('does not signal polled when watching stopped while the poll was loading', async () => {
    vi.useFakeTimers();
    try {
      const { manager } = await polled();
      const polledEvents = vi.fn(); manager.on('polled', polledEvents);
      let finish!: () => void;
      vi.spyOn(manager, 'loadAll').mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
      manager.startWatching();
      await vi.advanceTimersByTimeAsync(15_000);
      manager.stopWatching();
      finish(); await vi.advanceTimersByTimeAsync(0);
      expect(polledEvents).not.toHaveBeenCalled();
      manager.stopAll();
    } finally { vi.useRealTimers(); }
  });

  it('does not re-emit after a mutation when the poll sees identical content', async () => {
    const { manager, changed, project } = await polled();
    await manager.create({ name: 't', projectId: 'proj-1', profile: 'claude', every: '5m', enabled: false });
    const afterCreate = changed.mock.calls.length;
    expect(afterCreate).toBeGreaterThan(0);
    await manager.loadAll([project]);
    expect(changed).toHaveBeenCalledTimes(afterCreate);
    manager.stopAll();
  });
});

it('SchedulerManager passes other events through without touching the change fingerprint', async () => {
  const manager = new SchedulerManager(); const other = vi.fn(); manager.on('other', other);
  expect(manager.emit('other', 1)).toBe(true); expect(other).toHaveBeenCalledWith(1);
});
