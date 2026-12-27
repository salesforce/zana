import * as pty from 'node-pty';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { controlCredentialForSession } from './control-credential.js';
import { execFile, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { appendFileSync, writeSync, readlinkSync, readFileSync, chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { readdir as readdirAsync, rm as rmAsync, stat as statAsync, unlink as unlinkAsync } from 'node:fs/promises';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { isWithin } from '@zana-ai/zcc-path-confine';
import type { LaunchProfileId, TerminalSession, AppConfig, ProjectSettings, ProjectRemote, InboxNotifyLevel, Persona, SessionCohort, SessionWorktree, HarnessModelRoutingV1 } from '@zana-ai/zcc-domain/product';
import { SESSION_MEMORY_DEFAULTS, isDurableCoordination } from '@zana-ai/zcc-domain/product';
import { computeMaxLiveSessions, resolveMaxLiveSessions } from './capacity.js';
import { classifyTerminalInput } from './pty-input-activity.js';
import {
  framePieces, pasteEnvelope, validatePromptText, codePointLength,
  type PromptTextFailure, type PromptTextMode
} from './pty-prompt-text.js';
export { computeMaxLiveSessions, resolveMaxLiveSessions } from './capacity.js';
import { harnessFamilyOf, isClaudeProfile } from '@zana-ai/zcc-domain/launch-provider';
import { cliPlanIntentForLaunch } from './harness/cli-plan-files.js';
import {
  alwaysOnPluginMcpAllowlist,
  ensureMcpConfigForProjectSync,
  externallyProvidedAllowlistEntries,
  prepareSessionMcpConfig,
  sessionPluginMcpServers
} from './mcp-config.js';
import { allowlistIgnoredWarning, planUserMcpDisable } from './mcp-allowlist-disable.js';
import { stripInheritedClaudeSession, ensureInteractiveTerminalEnv, augmentPath } from './env.js';
import { resolveHarnessCommand } from './harness/harness-verify.js';
import { claudeSupportsAppendSystemPromptFile } from './harness/claude/system-prompt-file-support.js';
import {
  assertWindowsCommandLineFits,
  CREATE_PROCESS_COMMAND_LINE_LIMIT,
  spillSystemPromptLayers,
  windowsCommandLineLength,
  windowsDirectLaunch
} from './harness/windows-command.js';
import { isTmuxAvailable, buildLocalTmuxCommand, wrapRemoteTmux, tmuxSessionName, killLocalTmuxSession } from './tmux.js';
import {
  SESSION_CALLBACK_ENV_KEYS,
  SESSION_IDENTITY_ENV_KEYS,
  sessionEnvFilePath,
  stripInheritedSessionCallbacks,
  withBlankedSessionCallbacks,
  writeSessionEnvFile
} from './tmux-session-env.js';
import { planSeatContract } from './squad-seat-contract.js';
import { installRemoteSeatPlugin, type RemoteSeatInstaller } from './remote-seat-delivery.js';
import { parseSeatDenyEntries } from './squad-seat-deny.js';
import { assertRemoteSeatContract, prepareSeatSpawn, shimFirstPath, writeSeatPluginDir, type SeatSpawnPlan } from './squad-seat-spawn.js';
import { providerFor, registrationFor, renderRemoteCommand } from './harness/registry.js';
import type { SkillSettings } from './harness/registration.js';
import { squadRequestsFull, effectiveUnattendedProfile, profilePostureOf, unattendedExecutionRouting, unrestrictedSiblingOf, withoutExecutionIntent } from './harness/unattended-launch.js';
import type { AgentLiveness, HarnessAuthInjection, LaunchProvider, ProviderHookUrls, SeatPluginInput } from './harness/launch-provider.js';
import { probeAgentLiveness as probeAgentLivenessImpl } from './harness/agent-liveness.js';
import type { HarnessAuthCredential, HarnessAuthKey } from './harness-auth.js';
import { resolveExecutionState, resolveModelTarget, resolveRoleTarget, type AuthorizedModelTarget } from './harness/target-resolution.js';
import {
  environmentFor,
  type ExecEnvId,
  type ExecEnvContext,
  type ExecutionSession
} from './harness/execution-environment.js';
import { personaArgs_build } from './harness/claude/provider.js';
import {
  planAutomatedClaudeLaunch,
  type McpLaunchWarning,
  removeAutomatedConfigDir,
  sweepStaleAutomatedConfigDirs
} from './harness/claude/automated-isolation.js';
import { resolveZccDataDir } from './host-config.js';
import { shellQuote } from './harness/shell-quote.js';
import { PTY_SESSION_INSTRUCTIONS_MAX_CHARS } from '@zana-ai/zcc-contracts/runtime';
import { cleanExtraArgs, mergeAllowedTools, mergeDisallowedTools } from './harness/argv-utils.js';
import {
  buildWorktreeGuidance,
  buildSystemPromptGuidance,
  applyHeapCeiling,
  extractPinnedSessionId,
  extraArgsPinSession
} from '@zana-ai/zcc-spawn-plan';
export { applyHeapCeiling, extractPinnedSessionId };
import { nativeSessionFields } from './harness/session-adapter.js';
import { resolveAdditionalWorkspaceWriteRootsSync } from '@zana-ai/zcc-host-workspace';
import {
  CLI_REMOTE_TOOL_PROXY_INSTRUCTIONS,
  REMOTE_TOOL_PROXY_DISALLOWED_TOOLS
} from './remote-tool-proxy.js';
import { REMOTE_FS_TOOL_NAMES } from './remote-fs-mcp-tools.js';
import { terminatePtyProcessTree, windowsPtyAlreadyKilled } from './pty-termination.js';
import { clearInheritedSessionIdentity, sessionIdentityEnv } from './session-identity-env.js';

// Electron-Vite emits an ESM `require` shim for the main bundle. Keep this
// module-local resolver distinct so the bundled declarations cannot collide.
const nodeRequire = createRequire(import.meta.url);

function ensureNodePtySpawnHelperExecutable(): void {
  if (process.platform === 'win32') return;
  const packageRoot = dirname(nodeRequire.resolve('node-pty/package.json'));
  // Packaged native modules execute from app.asar.unpacked, where electron-builder
  // has already preserved the helper's executable bit. The resolved app.asar path
  // is virtual and cannot be passed to chmod (it fails with ENOTDIR).
  if (packageRoot.includes(`${sep}app.asar${sep}`)) return;
  const helper = join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
  if (existsSync(helper)) chmodSync(helper, 0o755);
}

/** Opt-in debug capture (ZCC_DEBUG_YOLO_CAPTURE) has no expiry — bound it here so a long-lived dev box doesn't accumulate `.jsonl` files forever. */
const DIAGNOSTIC_CAPTURE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Wait after first TUI output before typing a stdin-after-ready opening task. */
const STDIN_OPENING_PROMPT_AFTER_READY_MS = 500;
const STDIN_OPENING_PROMPT_DEADLINE_MS = 60_000;

function sweepStaleDiagnosticCaptures(dir: string): void {
  try {
    const now = Date.now();
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.jsonl')) continue;
      const path = join(dir, name);
      try {
        if (now - statSync(path).mtimeMs > DIAGNOSTIC_CAPTURE_MAX_AGE_MS) unlinkSync(path);
      } catch {
        /* best-effort per-file */
      }
    }
  } catch {
    /* best-effort */
  }
}

/**
 * Host-owned dir for per-session provider MCP config files (OpenCode's
 * `OPENCODE_CONFIG` file). A file the CLI deep-merges survives an env-clobbering
 * wrapper that would destroy the inline-config env var. One file per session
 * (the URL is session-scoped); unlinked on exit, and swept for crash orphans.
 */
const SESSION_MCP_CONFIG_DIR = join(tmpdir(), 'zcc-session-mcp');
/** Bound crash-orphaned session MCP config files on a long-lived box. */
const SESSION_MCP_CONFIG_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/**
 * Throttle the orphan sweep so a burst of session creates doesn't re-scan the
 * dir on every spawn. Module-scoped: the sweep is a whole-dir janitor, not
 * per-manager work.
 */
const SESSION_MCP_SWEEP_MIN_INTERVAL_MS = 60_000;
let lastSessionMcpSweepAt = 0;

/**
 * Fire-and-forget async sweep of crash-orphaned session MCP config files. Never
 * awaited on the spawn path — `create()` must not block the event loop on a
 * growing dir scan (Rule 5) — and throttled so concurrent creates don't each
 * re-scan. A live session's own file is fresh, so a concurrent sweep never
 * removes it (age gate); unlink-on-exit ({@link PtyManager.finalizeExit}) is the
 * primary reclaim, this only mops crash orphans.
 */
/** Suffix of a per-session native tool gate directory (a provider that names one on argv). */
const NATIVE_TOOL_GATE_DIR_SUFFIX = '.native-tool-gate.d';

/**
 * Remove crash-orphaned per-session launch artifacts older than the age cap.
 * Artifacts are named `<sessionId>.<suffix>`; one whose session is still owned
 * by a live PtyManager is never removed, however old its mtime — the native
 * tool gate module/dir a running session loaded must outlive any later launch.
 */
export async function sweepStaleSessionArtifacts(
  dir: string,
  now: number,
  isOwnedBySession: (sessionId: string) => boolean
): Promise<void> {
  try {
    for (const name of await readdirAsync(dir)) {
      const isGateDir = name.endsWith(NATIVE_TOOL_GATE_DIR_SUFFIX);
      if (!isGateDir && !name.endsWith('.json') && !name.endsWith('.instructions.md') && !name.endsWith('.native-tool-gate.mjs')) continue;
      const dot = name.indexOf('.');
      if (dot > 0 && isOwnedBySession(name.slice(0, dot))) continue;
      const path = join(dir, name);
      try {
        if (now - (await statAsync(path)).mtimeMs > SESSION_MCP_CONFIG_MAX_AGE_MS) await (isGateDir ? rmAsync(path, { recursive: true, force: true }) : unlinkAsync(path));
      } catch {
        /* best-effort per-file */
      }
    }
  } catch {
    /* best-effort */
  }
}

function sweepStaleSessionMcpConfigs(dir: string, isOwnedBySession: (sessionId: string) => boolean): void {
  const now = Date.now();
  if (now - lastSessionMcpSweepAt < SESSION_MCP_SWEEP_MIN_INTERVAL_MS) return;
  lastSessionMcpSweepAt = now;
  void sweepStaleSessionArtifacts(dir, now, isOwnedBySession);
}

interface Live {
  session: TerminalSession;
  /**
   * The process this session is driven through. Usually a real `node-pty`
   * `IPty` (local/sandbox/remote spawns). For an async, handle-owning execution
   * environment (a microVM/container), it's an {@link ExecutionSession} — the
   * pty layer only touches the surface both types share (`pid`/`onData`/
   * `onExit`/`write`/`resize`/`kill`/`destroy`), so `write`/`reply`/`resize`/
   * `close`/`finalizeExit` need no per-type branching. See
   * {@link PtyManager.attachExecutionSession} for how the async handle is
   * swapped in after the backend boots.
   */
  proc: pty.IPty | ExecutionSession;
  /**
   * The TUI has advertised bracketed-paste support. Treat injected multi-line
   * text as one paste so the following synthetic Return is a discrete submit.
   */
  bracketedPasteEnabled?: boolean;
  /**
   * Approximate length of the user's in-progress prompt line, derived from
   * renderer writes by {@link classifyTerminalInput}. Backs
   * `session.draftPending`; never exact (the line editor is not modeled).
   */
  draftChars?: number;
  /**
   * STICKY "the prompt may hold text" guard (#861). Set on any non-trivial
   * keystroke, every `insert`, and a restored-unverified session; cleared only
   * after a Return or Ctrl-C was written to the PTY. Never cleared by
   * staleness. `submit` refuses while set; `draftChars` stays a heuristic hint.
   */
  inputDirty?: boolean;
  /**
   * Set by a plugin `insert`; cleared when `inputDirty` clears (a Return or Ctrl-C
   * reached the PTY). While set, `reply()` refuses: its trailing Return would
   * submit the plugin's text with no approval sheet (#861 security review).
   */
  pluginDraft?: boolean;
  /** Local tmux owns the inner process; app shutdown should drop only our client. */
  localTmuxBacked?: boolean;
  closeRequested?: boolean;
  /**
   * Present only for a tmux-backed REMOTE session — the recipe to re-open the
   * ssh link and re-attach the (still-live) remote tmux session after an
   * unexpected drop. See {@link PtyManager.tryReattachRemote}.
   */
  reattach?: RemoteReattach;
  /** Remote tmux teardown is awaiting SSH confirmation; suppress reconnect races. */
  remoteTerminationInFlight?: boolean;
  /**
   * Present for a REMOTE agent spawn (both tmux-backed and headless): the recipe
   * to actively SIGKILL the remote CLI process on teardown. Local `proc.kill()`
   * only drops the local `ssh`; a CLI that ignores the resulting SIGHUP
   * (OpenCode) would otherwise orphan on the box. `pid` is filled once the boot
   * sentinel is parsed off the output stream. See {@link PtyManager.reapRemoteProcess}.
   */
  remoteReap?: RemoteReap;
  /** Set once {@link PtyManager.maybeReapRemote} has fired, so close→exit (and a
   *  finalize with no explicit close) reap at most once. */
  remoteReapFired?: boolean;
}

/**
 * Everything needed to transparently re-establish a dropped remote ssh link and
 * re-attach its persistent tmux session, keeping the SAME zcc session id so the
 * UI and `reply()` reconnect seamlessly. Only populated when the session was
 * wrapped in remote tmux (`wrapRemoteTmux`) — that's the only case where the
 * remote agent actually survived the drop and can be re-attached; a non-tmux
 * remote reconnect would start a fresh conversation, so we don't auto-reconnect
 * it.
 */
interface RemoteReattach {
  /** `ssh` argv (keepalive opts + `-t <target> <remoteCmd>`), reused verbatim. */
  sshArgs: string[];
  cols: number;
  rows: number;
  spawnEnv: Record<string, string>;
  /** How many reconnect attempts have been made since the last stable stretch. */
  attempts: number;
  /** Timer handle for a pending reconnect (so a manual close can cancel it). */
  timer?: ReturnType<typeof setTimeout>;
  /**
   * `ssh` target (`user@host` or `host`) and the tmux session name — the inputs
   * to the out-of-band liveness probe that distinguishes a dropped link from a
   * remote agent that genuinely finished. See {@link PtyManager.probeRemoteSession}.
   */
  target: string;
  tmuxName: string;
  /** Keepalive/-o opts to reuse on the probe ssh (a subset of sshArgs, no `-t`). */
  probeOpts: string[];
}

/**
 * Recipe to actively reap a REMOTE agent process. Local teardown kills only the
 * local `ssh` proxy, and a CLI that ignores the resulting SIGHUP (OpenCode) then
 * orphans on the box, burning CPU indefinitely. With the remote PID (parsed from
 * the spawn's boot sentinel) main can `ssh … kill -KILL` it on close, and a
 * persisted copy lets the next boot reap survivors of a quit/hard-crash where the
 * async graceful kill could not finish before the app exited. Populated for every
 * remote AGENT spawn (tmux-backed and headless); a plain remote shell honors
 * SIGHUP so it needs none.
 */
interface RemoteReap {
  /** `ssh` target (`user@host` or `host`); rejected at reap if it starts with `-`. */
  target: string;
  /** Keepalive / `-J jump` opts to reach the box on the reap ssh (no `-t`). */
  probeOpts: string[];
  /** True when tmux-backed (the boot reaper spares one that re-attached on restore). */
  tmux: boolean;
  /** Remote CLI PID, parsed from the boot sentinel; absent until it streams.
   *  NEVER fills for a tmux-backed remote — tmux SWALLOWS the OSC boot sentinel
   *  (unknown OSC, no `allow-passthrough`), so the byte never reaches our pty. A
   *  tmux-backed remote is reaped via {@link tmuxName} instead. */
  pid?: number;
  /** tmux session name (`cc-<id>`) when tmux-backed. This is the reap route for a
   *  tmux-backed remote (see {@link pid}): main resolves the live `#{pane_pid}` on
   *  the box at reap time and SIGKILLs it, then drops the session. Absent for a
   *  headless remote (which captures {@link pid} from the sentinel instead). */
  tmuxName?: string;
  /** Bounded carry buffer: a trailing partial-sentinel prefix held back from the
   *  forwarded output stream so a sentinel split across PTY chunks is still parsed
   *  (see {@link trailingSentinelPartialLen}). Only ever set for a headless remote
   *  before {@link pid} is captured; released once the pid arrives or on exit. */
  pidCarry?: string;
}

/**
 * Result of the pre-reconnect remote liveness probe (`tmux has-session`):
 *  - `alive`     — the tmux session still exists ⇒ a real dropped link ⇒ reattach.
 *  - `gone`      — ssh connected but tmux reports no such session ⇒ the remote
 *                  agent genuinely ended ⇒ finalize, do NOT relaunch a fresh one.
 *  - `unknown`   — ssh itself failed/timed out ⇒ can't tell ⇒ treat as transient
 *                  and let the backoff/budget decide (fail-safe toward reconnect).
 */
type RemoteLiveness = 'alive' | 'gone' | 'unknown';

/**
 * A placeholder {@link ExecutionSession} used while an async, handle-owning
 * execution environment (microVM/container) boots its backend. The session is
 * registered `starting` immediately so its tab lights up with a spinner; any
 * input the user types (or an inbox `reply()` injects) in that window is
 * BUFFERED here and replayed — in submit order — once the real handle is
 * attached (see {@link PtyManager.attachExecutionSession}). `onData`/`onExit`
 * are never wired on the deferred handle (the pty layer only calls
 * `wireSessionIo` on the real handle), so callbacks registered here would never
 * fire — we keep no-op registrars for surface-compatibility only.
 */
class DeferredExecSession implements ExecutionSession {
  readonly pid = undefined;
  private pending: string[] = [];
  private killed = false;
  onData(): void {
    /* the real handle carries output; nothing streams before it attaches */
  }
  onExit(): void {
    /* finalized by attachExecutionSession on failure, not via this handle */
  }
  write(data: string): void {
    if (this.killed) return;
    this.pending.push(data);
  }
  resize(): void {
    /* no tty yet — the real handle picks up the session's dims on attach */
  }
  kill(): void {
    // Closed mid-boot: drop buffered input so it can't leak to the guest once
    // it (briefly) exists. attachExecutionSession sees no live session and
    // tears the freshly-booted guest down.
    this.killed = true;
    this.pending = [];
  }
  /** Replay buffered input into the real handle, in submit order. */
  drainInto(real: ExecutionSession): void {
    if (this.killed) return;
    for (const data of this.pending) real.write(data);
    this.pending = [];
  }
}

/**
 * Timeout (ms) for the out-of-band `ssh … tmux has-session` liveness probe.
 * Kept short — it's a single round-trip; a slow/hung link resolves to `unknown`
 * (transient) so a genuinely dropped-but-recovering link still reconnects.
 */
const REMOTE_PROBE_TIMEOUT_MS = 12_000;

/**
 * Boot sentinel a remote AGENT spawn emits so main can learn the remote CLI's
 * PID. The whole `cd … && exec env … bash -lic 'exec <cli> …'` chain is one
 * process (every step `exec`s in place), so the login shell's `$$` — captured
 * BEFORE the first exec — is the CLI's own PID. It's wrapped in a private OSC
 * escape (`ESC ] 6997 ; <pid> BEL`): terminals swallow OSC, so even an unstripped
 * copy can't garble a TUI, and it never reads as meaningful agent output. We
 * strip it from the stream on capture regardless. `printf` renders the octal
 * escapes portably; `$$` is unquoted so the shell expands it.
 */
const REMOTE_PID_SENTINEL_EMIT = `printf '\\033]6997;zcc-remote-pid=%s\\007' $$ ; `;
const REMOTE_PID_SENTINEL_RE = /\x1b\]6997;zcc-remote-pid=(\d+)\x07/;
/** Fixed head of the sentinel (everything before the variable `<pid>\x07`). */
const REMOTE_PID_SENTINEL_HEAD = '\x1b]6997;zcc-remote-pid=';
/**
 * Upper bound on the per-session carry buffer for a straddling sentinel. A real
 * pid is a handful of digits; cap the held partial at the head length plus a
 * generous digit allowance so a pathological remote that streams the head then
 * an unbounded digit run (never a BEL) can't grow the carry without limit
 * (Rule 5) — past the cap we give up on that partial and forward it.
 */
const REMOTE_PID_SENTINEL_MAX_CARRY = REMOTE_PID_SENTINEL_HEAD.length + 20;

/**
 * Length of the trailing substring of `s` that could be the start of an
 * as-yet-incomplete boot sentinel, so it must be CARRIED (held back from the
 * forwarded output) and re-examined once the next chunk arrives — PTY chunk
 * boundaries are arbitrary, so a split `\x1b]6997;zcc-remote-pid=<pid>\x07`
 * would otherwise never be captured and would leak fragments into the terminal.
 * Two forms of partial: (b) the full head followed by digits but no terminator
 * yet, or (a) a proper prefix of the head as a suffix. Returns 0 when nothing
 * trailing could extend into a sentinel. Bounded by REMOTE_PID_SENTINEL_MAX_CARRY.
 */
function trailingSentinelPartialLen(s: string): number {
  // (b) full head + zero-or-more digits, terminator (BEL) not yet arrived.
  const withDigits = s.match(/\x1b\]6997;zcc-remote-pid=\d*$/);
  if (withDigits) {
    const len = withDigits[0].length;
    return len <= REMOTE_PID_SENTINEL_MAX_CARRY ? len : 0;
  }
  // (a) a proper prefix of the head appearing as a suffix of `s`.
  const maxN = Math.min(s.length, REMOTE_PID_SENTINEL_HEAD.length - 1);
  for (let n = maxN; n > 0; n--) {
    if (s.endsWith(REMOTE_PID_SENTINEL_HEAD.slice(0, n))) return n;
  }
  return 0;
}

function remoteCommandExitCode(error: unknown): number | undefined {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'number' ? code : undefined;
}

/**
 * Reconnect budget for a dropped tmux-backed remote link. Attempts use an
 * exponential backoff capped at REMOTE_REATTACH_MAX_DELAY_MS; the counter
 * resets to 0 once a re-attached link streams data (proving it's stable again).
 */
const REMOTE_REATTACH_MAX_ATTEMPTS = 6;
const REMOTE_REATTACH_BASE_DELAY_MS = 1_000;
const REMOTE_REATTACH_MAX_DELAY_MS = 15_000;

/**
 * Coalesce window (ms) for PTY output before it crosses IPC. A chatty command
 * (`npm install`, `git log`) makes node-pty fire `onData` dozens of times a
 * second in tiny chunks; forwarding each as its own IPC message floods the
 * main→renderer pipe. We buffer per-session and flush on this timer, so a burst
 * collapses into one message per window while idle output still arrives within
 * ~one frame. Small enough to feel instant, large enough to absorb a burst.
 */
const PTY_DATA_FLUSH_MS = 8;

/**
 * Per-session output backlog cap (characters). A renderer subscribes to a
 * session's `onData` only once its `TerminalView` mounts — which, for an agent
 * launched straight into the inspector modal / List-view monitor, happens
 * AFTER the pty has already spawned and printed its startup banner. Those early
 * bytes are broadcast to no listener and would be lost, leaving a blank
 * viewport with only a cursor (a "Working" Claude then emits nothing more for
 * seconds). So we retain a bounded tail of recent output and replay it to a
 * late subscriber (see {@link PtyManager.getBacklog}). 256 KB comfortably holds
 * a full-screen Claude TUI plus a healthy scrollback while staying tiny next to
 * xterm's own 50k-line client cap; the oldest bytes are trimmed once exceeded.
 */
const PTY_BACKLOG_MAX_CHARS = 256 * 1024;

/**
 * Hard ceiling on concurrently-live ptys this manager will hold open. Every
 * live session is a real OS process plus an open pty file descriptor (and, for
 * claude sessions, a child node tree whose heap can reach multiple GB on a
 * large-context model); leave the count unbounded and a programmatic caller —
 * the scheduler spawning headless runs whose intervals align, or a runaway
 * create() loop — can exhaust file descriptors AND memory, taking the whole app
 * down (an OS memory-pressure / jetsam kill) rather than failing one launch.
 *
 * The cap is no longer a flat 50. A claude session on a large-context model
 * holds GBs of conversation in V8 heap, so 50 of them can dwarf a 16–64GB box's
 * RAM long before fd exhaustion is the concern. {@link computeMaxLiveSessions}
 * derives a memory-aware default from physical RAM (≈ half of RAM /
 * {@link SESSION_MEMORY_DEFAULTS.perSessionBudgetMB} steady-state per session),
 * clamped to a safe [min, defaultLiveSessions] band, so a roomy box lands on the
 * {@link SESSION_MEMORY_DEFAULTS.defaultLiveSessions} default while the cap still
 * scales DOWN on smaller machines instead of inviting an OOM. The operator can
 * override it via {@link AppConfig.maxLiveSessions} up to the fd-era ceiling
 * (50), which survives as the hard upper bound for an explicit value.
 *
 * The cap counts the live map directly, so an exited session (which deletes
 * itself from the map in onExit) immediately frees a slot. Headless / scheduled
 * sessions count exactly like visible tabs: they spawn the same process + fd +
 * heap, so exempting them would defeat the cap precisely in the unattended
 * fan-out case it exists to guard against.
 *
 * NOTE: this cap counts only the ptys THIS manager spawns. Subagents an agent
 * fans out (the Agent tool, teams, workflows) are grandchildren of a claude
 * session and are NOT counted here — the per-session heap ceiling
 * ({@link buildSessionEnv}) is the backstop for that tree, since NODE_OPTIONS
 * is inherited by those child node processes.
 */
/** Per-session output buffer + its pending flush timer. */
interface DataBuffer {
  chunks: string[];
  timer: ReturnType<typeof setTimeout> | null;
}

/** Profiles that run a Claude-family CLI (i.e. an MCP host). */
// Re-export isClaudeProfile for backward compatibility with existing imports.
// New code should import from `@zana-ai/zcc-domain/launch-provider`.
export { isClaudeProfile };
// personaArgs_build is Claude-specific; re-export it for existing tests.
// New code should import from ./harness/claude/provider.js.
export { personaArgs_build };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Crash-on-start GET/stop still need the record after `live` drops. Rule 5 cap. */
export const PTY_RECENT_EXITED_CAP = 32;

/**
 * Thrown by {@link PtyManager.create} when a spawn is refused before any child
 * is started. Carries a stable machine `code` so callers (and the headless
 * native-tool-policy e2e) can assert the exact refusal. OBL-018: fail-closed
 * when a tool-policy plugin is required but no native-tool hook is reachable.
 */
export class SpawnRefusedError extends Error {
  constructor(
    readonly code: 'native-tool-policy-unreachable' | 'mcp-allowlist-unavailable',
    message: string
  ) {
    super(message);
    this.name = 'SpawnRefusedError';
  }
}

/**
 * A non-fatal launch notice. {@link PtyManager.surfaceLaunchWarnings} is the ONE
 * consumer: every launch path (Claude isolated seed, the interactive session
 * file, Codex/OpenCode, `supportsMcp: false`) pushes into the `launchWarnings`
 * list that `create()` builds and never surfaces its own. `McpLaunchWarning`
 * from the isolated-seed plan is structurally a `LaunchWarning`.
 */
export interface LaunchWarning {
  code: string;
  message: string;
  /** MCP server the notice names, when it is about one. */
  server?: string;
}

/** Payload of the `'launchWarning'` event: durable routing (inbox) is the host's job. */
export interface LaunchWarningEvent {
  sessionId: string;
  projectId: string;
  personaId?: string;
  warnings: LaunchWarning[];
}

/** Supplied by the process that owns execution. The standalone daemon must
 * receive only a session credential, never the shared instance's signing key. */
export interface PtyManagerHostServices {
  resolveHarnessAuth?: (family: HarnessAuthKey) => HarnessAuthCredential;
  sessionCredential?: (sessionId: string) => string;
  /** Packed daemons prepare their own portable addon inside the spawn adapter. */
  prepareNativePty?: () => void;
  /** Delivers a remote Squad seat plugin over ssh stdin; replaced in tests so no ssh runs. */
  installRemoteSeatPlugin?: RemoteSeatInstaller;
}

export class PtyManager extends EventEmitter {
  constructor(private readonly hostServices: PtyManagerHostServices = {}) { super(); }
  private live = new Map<string, Live>();
  private recentExited = new Map<string, TerminalSession>();
  /** Base URL of the local MCP server, set after the http listener boots. */
  private mcpBaseUrl: string | null = null;
  /**
   * Registered project roots supplier for the spawn-time cwd re-check (0.4 /
   * Rule 2). Injected once at boot from `index.ts` (`store.listProjects()`).
   * Returns the canonical (realpath'd) roots a local spawn cwd must resolve
   * inside; a spawn whose cwd escapes them all is rejected. Left null in unit
   * tests, where the check is skipped (no store) — the IPC/control-plane path
   * still confines via `createTerminalConfined`, so this is defence-in-depth at
   * the last chokepoint before `pty.spawn`, catching direct core callers
   * (scheduler/goal-manager) that pass a raw `project.path`.
   */
  private projectRoots: (() => string[]) | null = null;
  /**
   * Session ids the launcher itself asked to close (e.g. a scheduler
   * auto-close Stop hook). On exit we report code 0 for these so the run is
   * logged as a clean "success" rather than the non-zero code `proc.kill()`
   * actually yields. See `closeExpected`.
   */
  private expectedClose = new Set<string>();
  /**
   * Per-session output buffers. node-pty `onData` pushes here; a short timer
   * (PTY_DATA_FLUSH_MS) drains each buffer into a single `data` emit. See
   * {@link bufferData} / {@link flushData}.
   */
  private dataBuffers = new Map<string, DataBuffer>();
  /**
   * Per-session output backlog — a bounded tail of the bytes already emitted on
   * `data`, retained so a renderer that subscribes late (agent launched into
   * the inspector modal / List-view monitor, whose TerminalView mounts after
   * the pty has spawned and printed) can replay it into a fresh xterm instead
   * of showing an empty buffer. Trimmed to {@link PTY_BACKLOG_MAX_CHARS};
   * dropped in {@link clearDataBuffer} on exit teardown.
   */
  private backlogs = new Map<string, string>();
  /** Async execution failures are available to the creator until readiness settles. */
  private startupFailures = new Map<string, string>();
  private stdinOpeningPromptCleanup = new Map<string, () => void>();
  /** Opt-in diagnostic files retained past exit; never populated in normal runs. */
  private diagnosticFiles = new Map<string, string>();
  /** Per-session provider MCP config file path (OpenCode's `OPENCODE_CONFIG`),
   *  written on spawn and unlinked in {@link finalizeExit}. Absent for providers
   *  that carry MCP another way (claude file-arg, codex `-c`, shell none). */
  private sessionMcpConfigFiles = new Map<string, string>();
  /** Squad seat files (#675) by session id: shim directory + instructions file; removed in {@link finalizeExit}. */
  private seatSpawns = new Map<string, SeatSpawnPlan>();
  /** Per-session plugin instruction files (OpenCode); unlinked in {@link finalizeExit}. */
  private sessionInstructionFiles = new Map<string, string>();
  /** Spilled `--append-system-prompt` layers (Windows over-limit launches); own slot so it never collides with plugin instructions. */
  private sessionSystemPromptFiles = new Map<string, string>();
  /** Per-session native tool gate modules (OpenCode); unlinked in {@link finalizeExit}. */
  private sessionNativeToolGateFiles = new Map<string, string>();
  /** Per-session native tool gate directories (named on argv); removed in {@link finalizeExit}. */
  private sessionNativeToolGateDirs = new Map<string, string>();
  /** Tmux identity env files not yet consumed by the pane; unlinked on exit (the pane normally deletes it first). */
  private sessionEnvFiles = new Map<string, string>();
  /** Per-run isolated CLAUDE_CONFIG_DIR of unattended Claude sessions, by session id; removed in {@link finalizeExit}. */
  private automatedConfigDirs = new Map<string, string>();
  private automatedConfigSwept = false;

  /** Prepare an unattended Claude run's isolated config dir. Also sweeps stale leaves once per process. */
  private planAutomatedClaude(
    sessionId: string,
    cwd: string,
    requiredMcps?: readonly string[],
    mcpAllowlist?: readonly string[]
  ): ReturnType<typeof planAutomatedClaudeLaunch> {
    const plan = planAutomatedClaudeLaunch({
      ownerId: sessionId,
      cwd,
      ...(requiredMcps?.length ? { requiredMcps } : {}),
      ...(mcpAllowlist ? { mcpAllowlist, externallyProvidedMcps: externallyProvidedAllowlistEntries(mcpAllowlist) } : {})
    });
    this.automatedConfigDirs.set(sessionId, plan.configDir);
    if (!this.automatedConfigSwept) {
      this.automatedConfigSwept = true;
      sweepStaleAutomatedConfigDirs({
        dataDir: resolveZccDataDir(),
        liveOwnerIds: new Set(this.automatedConfigDirs.keys())
      });
    }
    return plan;
  }

  private releaseAutomatedConfigDir(sessionId: string): void {
    const leaf = this.automatedConfigDirs.get(sessionId);
    if (!leaf) return;
    this.automatedConfigDirs.delete(sessionId);
    try {
      removeAutomatedConfigDir(resolveZccDataDir(), leaf);
    } catch {
      /* best-effort — swept by age on a later launch */
    }
  }

  /** Run scheduled commands through a native supervisor with stable child PID ownership. */
  private scheduledSupervisor(command: string, args: string[]): { command: string; args: string[] } {
    const packaged = join(process.resourcesPath ?? '', 'scheduled-supervisor');
    const binary = existsSync(packaged)
      ? packaged
      : join(process.cwd(), 'resources', 'scheduled-supervisor');
    return { command: binary, args: [command, ...args] };
  }

  /**
   * Buffer a PTY chunk and arm a flush. All output for a session funnels
   * through here so a burst of small chunks collapses into one IPC message
   * per ~frame instead of one per chunk. The agent-status detector reads the
   * SAME coalesced stream (it only cares about OSC titles / spinner glyphs,
   * which survive coalescing intact), so batching doesn't blind it.
   */
  private bufferData(sessionId: string, data: string): void {
    let buf = this.dataBuffers.get(sessionId);
    if (!buf) {
      buf = { chunks: [], timer: null };
      this.dataBuffers.set(sessionId, buf);
    }
    buf.chunks.push(data);
    if (buf.timer === null) {
      buf.timer = setTimeout(() => this.flushData(sessionId), PTY_DATA_FLUSH_MS);
    }
  }

  /**
   * Drain a session's buffered output into one `data` event. Idempotent and
   * safe to call when nothing is buffered (used on exit to flush the tail
   * before the `exit` event, so no final bytes are dropped).
   */
  private flushData(sessionId: string): void {
    const buf = this.dataBuffers.get(sessionId);
    if (!buf) return;
    if (buf.timer !== null) {
      clearTimeout(buf.timer);
      buf.timer = null;
    }
    if (buf.chunks.length === 0) return;
    const data = buf.chunks.join('');
    buf.chunks = [];
    this.appendBacklog(sessionId, data);
    this.emit('data', sessionId, data);
  }

  /**
   * Append emitted output to the session's replay backlog, trimming the oldest
   * bytes past the cap. Trimming at a raw char boundary can bisect a multi-byte
   * escape sequence, but xterm tolerates a leading partial sequence on replay
   * (it's just discarded), and the subsequent live stream re-establishes state
   * — so a slightly-lossy head is acceptable for a best-effort replay.
   */
  private appendBacklog(sessionId: string, data: string): void {
    const prev = this.backlogs.get(sessionId) ?? '';
    const next = prev + data;
    this.backlogs.set(
      sessionId,
      next.length > PTY_BACKLOG_MAX_CHARS ? next.slice(next.length - PTY_BACKLOG_MAX_CHARS) : next
    );
  }

  /**
   * The retained output tail for a session, for a late-subscribing renderer to
   * replay into a fresh xterm. Empty string when nothing is buffered (unknown
   * session, or one that has produced no output yet).
   */
  getBacklog(sessionId: string): string {
    return this.backlogs.get(sessionId) ?? '';
  }

  /** Drop a session's buffer + pending timer (on exit, after a final flush). */
  private clearDataBuffer(sessionId: string): void {
    const buf = this.dataBuffers.get(sessionId);
    if (buf?.timer != null) clearTimeout(buf.timer);
    this.dataBuffers.delete(sessionId);
    this.backlogs.delete(sessionId);
  }

  list(projectId: string): TerminalSession[] {
    return [...this.live.values()]
      .filter((l) => l.session.projectId === projectId)
      .map((l) => l.session);
  }

  /**
   * Every live session across all projects. Used by the menu-bar popover, which
   * surfaces the whole fleet rather than one project's tabs. Includes headless
   * (background/scheduled) sessions — a blocked scheduled run is exactly what
   * the popover wants to surface.
   */
  listAll(): TerminalSession[] {
    return [...this.live.values()].map((l) => l.session);
  }

  /** Look up a single live session by id, or null if it isn't running. */
  getSession(sessionId: string): TerminalSession | null {
    return this.live.get(sessionId)?.session ?? null;
  }

  /**
   * Live session, or one that exited recently enough that HTTP GET/stop can
   * still name it. Orchestrator stamps, `waitForReady`, and `isLiveSession`
   * stay on {@link getSession} so a finished PTY is never treated as running.
   */
  getRememberedSession(sessionId: string): TerminalSession | null {
    return this.getSession(sessionId) ?? this.recentExited.get(sessionId) ?? null;
  }

  private setLive(id: string, live: Live): void {
    this.recentExited.delete(id);
    this.live.set(id, live);
  }

  private rememberExited(session: TerminalSession): void {
    this.recentExited.delete(session.id);
    this.recentExited.set(session.id, session);
    while (this.recentExited.size > PTY_RECENT_EXITED_CAP) {
      const oldest = this.recentExited.keys().next().value;
      if (oldest === undefined) break;
      this.recentExited.delete(oldest);
    }
  }

  /** Resolve only after an async backend owns a real execution handle. */
  waitForReady(sessionId: string, timeoutMs?: number): Promise<TerminalSession> {
    const current = this.getSession(sessionId);
    if (!current) return Promise.reject(new Error('terminal failed before execution handle was ready'));
    if (current.status === 'running') return Promise.resolve(current);
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        this.off('sessionUpdated', onUpdate);
        this.off('exit', onExit);
      };
      const onUpdate = (session: TerminalSession) => {
        if (session.id !== sessionId || session.status !== 'running') return;
        cleanup();
        resolve(session);
      };
      const onExit = (id: string, code: number) => {
        if (id !== sessionId) return;
        cleanup();
        const reason = this.startupFailures.get(sessionId);
        this.startupFailures.delete(sessionId);
        reject(new Error(reason ?? `terminal failed before execution handle was ready (exit ${code})`));
      };
      this.on('sessionUpdated', onUpdate);
      this.on('exit', onExit);
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          cleanup();
          reject(new Error(`terminal execution handle was not ready within ${timeoutMs}ms`));
        }, Math.max(1, timeoutMs));
      }
    });
  }

  /** Count of live ptys still running (used for the quit-confirmation prompt). */
  liveCount(): number {
    return this.live.size;
  }

  /**
   * Throw if we're already at the resolved live-session cap. Called at the top
   * of every spawn path (local + remote) so we fail BEFORE allocating any
   * process or fd. The cap is resolved per-call from the launch config
   * ({@link resolveMaxLiveSessions}) so an operator override / a smaller machine
   * takes effect without a restart. Counts `this.live.size` directly — exited
   * sessions have already removed themselves from the map (see onExit), so a
   * freed slot is available on the very next create. Throwing (rather than
   * returning null) is deliberate: the IPC create handler already surfaces
   * create errors to the renderer, and the scheduler's fire() wraps create in
   * try/catch and records the failure as an errored run — so the cap is visible,
   * never a silent drop.
   */
  private assertCapacity(config?: AppConfig): void {
    const cap = resolveMaxLiveSessions(config);
    if (this.live.size >= cap) {
      throw new Error(
        `live-session cap reached (${this.live.size}/${cap}); ` +
          `close a session before opening another`
      );
    }
  }

  /**
   * Set the base URL of the local MCP server. Called once at boot from
   * `index.ts` after `startMcpServer()` resolves. Re-callable for tests.
   */
  setMcpBaseUrl(url: string | null) {
    this.mcpBaseUrl = url;
  }

  /**
   * The local TCP port the MCP/hook http server is bound to, parsed from
   * `mcpBaseUrl` (`http://127.0.0.1:<port>`). Used by the remote path to build
   * the `ssh -R <remotePort>:127.0.0.1:<localPort>` reverse forward. Returns
   * null when the server isn't up or the URL carries no explicit port — in which
   * case the remote spawn falls through to the historical no-hooks behaviour.
   */
  private localMcpPort(): number | null {
    if (!this.mcpBaseUrl) return null;
    try {
      const port = Number(new URL(this.mcpBaseUrl).port);
      return Number.isInteger(port) && port > 0 ? port : null;
    } catch {
      return null;
    }
  }

  /**
   * Inject the registered-project-roots supplier for the spawn-time cwd
   * re-check (0.4 / Rule 2). Called once at boot from `index.ts`. When unset
   * (unit tests), {@link assertCwdConfined} is a no-op.
   */
  setProjectRoots(roots: (() => string[]) | null) {
    this.projectRoots = roots;
  }

  /**
   * Resolver for the operator's layered RULES.md guidance (WARP-C5), keyed by
   * projectId. Injected once at boot from `index.ts`, where `store.listProjects()`
   * is available to map the id to a confined project root and read
   * `~/.zcc/RULES.md` + `<root>/.zcc/RULES.md`. Kept as an injected closure so
   * PtyManager stays free of file I/O and Rule-2 concerns (those live at the
   * wiring site + `rules-file.ts`). Returns the composed system-prompt block, or
   * null when there's nothing to inject (a launch then stays byte-identical).
   * Null in unit tests (no wiring) → no rules layer, argv unchanged.
   */
  private rulesResolver: ((projectId: string) => string | null) | null = null;

  /** Inject the RULES.md guidance resolver (WARP-C5). Called once at boot. */
  setRulesResolver(resolver: ((projectId: string) => string | null) | null) {
    this.rulesResolver = resolver;
  }

  /**
   * Re-confine a LOCAL spawn cwd at the moment of spawn (Rule 2): a path is
   * only trusted after `realpath`-matching a registered project root. Upstream
   * confinement (`createTerminalConfined`) resolves cwd when the terminal is
   * first requested, but a symlink swapped afterwards — or a raw `project.path`
   * handed straight to `create()` by a core caller (scheduler/goal-manager) —
   * could still point outside every registered root by spawn time. We realpath
   * the cwd AND each root here and reject an escape, so a symlinked project
   * path (e.g. `~/.zcc/projects.json` hand-edited to a link → `/`) can't spawn
   * an agent outside the confined tree.
   *
   * Skipped when no roots supplier is injected (unit tests). Remote spawns are
   * exempt — their cwd lives on the remote host, never realpath-able locally.
   */
  private assertCwdConfined(cwd: string): void {
    if (!this.projectRoots) return; // no store wired (tests) → skip
    let realCwd: string;
    try {
      realCwd = realpathSync(cwd);
    } catch {
      throw new Error(`spawn cwd does not resolve: ${cwd}`);
    }
    const roots = this.projectRoots();
    const ok = roots.some((root) => {
      try {
        return isWithin(realCwd, realpathSync(root));
      } catch {
        return false;
      }
    });
    if (!ok) {
      throw new Error(`spawn cwd escapes every registered project root: ${cwd}`);
    }
  }

  /**
   * Ensure the per-project `.mcp.json` exists on disk and return its path,
   * or null if the write failed. Null makes the caller skip MCP injection
   * entirely (terminal still opens) rather than launch claude with a
   * `--mcp-config` that points at nothing.
   * @param extraServerNames Optional persona mcpServers to merge into the config.
   */
  private safeEnsureMcpConfig(projectId: string, extraServerNames?: string[]): string | null {
    try {
      return ensureMcpConfigForProjectSync(projectId, extraServerNames);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[pty] ensureMcpConfigForProjectSync(${projectId}) failed:`, err);
      return null;
    }
  }

  /**
   * Write a provider's per-session MCP config to a host-owned `0600` file and
   * return its path (null on failure → caller falls back to the env channel).
   * Used for OpenCode's `OPENCODE_CONFIG` file, whose deep-merge survives a
   * wrapper that clobbers the inline-config env var. Swept for crash orphans on
   * every call; unlinked on session exit ({@link finalizeExit}).
   */
  /** True while this manager still tracks the session or any of its launch artifacts. */
  private ownsSessionArtifacts(sessionId: string): boolean {
    return this.live.has(sessionId)
      || this.sessionMcpConfigFiles.has(sessionId)
      || this.sessionInstructionFiles.has(sessionId)
      || this.sessionSystemPromptFiles.has(sessionId)
      || this.sessionNativeToolGateFiles.has(sessionId)
      || this.sessionNativeToolGateDirs.has(sessionId);
  }

  private writeSessionMcpConfigFile(sessionId: string, contents: string): string | null {
    try {
      mkdirSync(SESSION_MCP_CONFIG_DIR, { recursive: true });
      sweepStaleSessionMcpConfigs(SESSION_MCP_CONFIG_DIR, (id) => this.ownsSessionArtifacts(id));
      const path = join(SESSION_MCP_CONFIG_DIR, `${sessionId}.json`);
      writeFileSync(path, contents, { mode: 0o600 });
      this.sessionMcpConfigFiles.set(sessionId, path);
      return path;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[pty] writeSessionMcpConfigFile(${sessionId}) failed:`, err);
      return null;
    }
  }

  /**
   * Write the allowlisted persona's private strict-mode MCP file to
   * `<tmpdir>/zcc-session-mcp/<sessionId>.json` (0600, atomic) and track it with
   * the other per-session launch files so exit, a refused spawn and the stale
   * sweeper (which must never delete a live session's file) all see it. Null on
   * failure; the caller refuses the launch.
   */
  private prepareSessionMcpFile(
    sessionId: string,
    allowlist: readonly string[],
    cwd: string
  ): { path: string; warnings: McpLaunchWarning[] } | null {
    try {
      sweepStaleSessionMcpConfigs(SESSION_MCP_CONFIG_DIR, (id) => this.ownsSessionArtifacts(id));
      const prepared = prepareSessionMcpConfig({ dir: SESSION_MCP_CONFIG_DIR, sessionId, allowlist, cwd });
      this.sessionMcpConfigFiles.set(sessionId, prepared.path);
      return prepared;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[pty] prepareSessionMcpFile(${sessionId}) failed:`, err);
      return null;
    }
  }

  /**
   * THE single launch-warning consumption hook. Every launch path pushes its
   * notices into the `launchWarnings` list `create()` builds; this surfaces them
   * once, deduplicated: logged, announced to the terminal, and emitted as a
   * `'launchWarning'` event ({@link LaunchWarningEvent}) for the host to route
   * into the durable inbox channel (the `resolveCliSkillSettings` pattern). A
   * warning never carries a credential value, only the server name and reason.
   */
  private surfaceLaunchWarnings(
    session: TerminalSession,
    personaId: string | undefined,
    warnings: readonly LaunchWarning[]
  ): void {
    if (warnings.length === 0) return;
    const seen = new Set<string>();
    const unique = warnings.filter((warning) => {
      const key = `${warning.code}\0${warning.server ?? ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    for (const warning of unique) {
      // eslint-disable-next-line no-console
      console.warn(`[pty] launch warning (${session.id}): ${warning.message}`);
    }
    // eslint-disable-next-line no-control-regex
    const banner = unique.map((w) => `\r\n\x1b[33m${w.message.replace(/[\u0000-\u001f\u007f]/g, '?')}\x1b[0m`).join('') + '\r\n';
    this.appendBacklog(session.id, banner);
    this.emit('data', session.id, banner);
    const event: LaunchWarningEvent = {
      sessionId: session.id,
      projectId: session.projectId,
      ...(personaId ? { personaId } : {}),
      warnings: unique
    };
    this.emit('launchWarning', event);
  }

  /** Remove a session's Squad seat files (#675) and forget the entry. */
  private releaseSeatSpawn(sessionId: string): void {
    const plan = this.seatSpawns.get(sessionId);
    if (!plan) return;
    this.seatSpawns.delete(sessionId);
    plan.release();
  }

  /** Session ids that hold any per-session launch file (MCP config, instructions, native tool gate). */
  private sessionLaunchFileIds(): string[] {
    return [...new Set([
      ...this.sessionMcpConfigFiles.keys(),
      ...this.sessionInstructionFiles.keys(),
      ...this.sessionSystemPromptFiles.keys(),
      ...this.sessionNativeToolGateFiles.keys(),
      ...this.sessionNativeToolGateDirs.keys()
    ])];
  }

  /** Unlink every per-session launch file written so far for a spawn that is being refused. */
  private releaseSessionLaunchFiles(sessionId: string): void {
    for (const files of [this.sessionNativeToolGateFiles, this.sessionInstructionFiles, this.sessionSystemPromptFiles, this.sessionMcpConfigFiles]) {
      const path = files.get(sessionId);
      if (!path) continue;
      files.delete(sessionId);
      try { unlinkSync(path); } catch { /* best-effort */ }
    }
    const gateDir = this.sessionNativeToolGateDirs.get(sessionId);
    if (gateDir) {
      this.sessionNativeToolGateDirs.delete(sessionId);
      try { rmSync(gateDir, { recursive: true, force: true }); } catch { /* best-effort */ }
    }
  }

  /**
   * Write a Squad seat's plugin directory inside its seat root (#804) and return its path and argv. The seat
   * root's release removes it. Throws (spawn refused) when the seat cannot carry what it needs: a seat
   * without the zcc-inbox MCP URL would run without its execution tools.
   */
  private installSeatPlugin(
    seat: SeatSpawnPlan,
    provider: LaunchProvider,
    input: SeatPluginInput
  ): { dir: string; args: string[]; env?: Record<string, string> } | null {
    if (!input.mcpUrl) {
      throw new Error("Squad seat contract can't be delivered: the MCP server is not available yet. Retry once it is up.");
    }
    const engineRefusal = provider.seatLocalRefusal?.(input);
    if (engineRefusal) throw new Error(`Squad seat contract can't be delivered: ${engineRefusal}`);
    const bundle = provider.seatPlugin?.(input);
    if (!bundle || !seat.root) throw new Error("Squad seat contract can't be delivered: the seat plugin could not be prepared for this harness.");
    const dir = writeSeatPluginDir(seat.root, bundle.dirName, bundle.files);
    const prepared = bundle.prepare?.(seat.root);
    return { dir, args: bundle.args(dir), ...(prepared ? { env: prepared.env } : {}) };
  }

  /**
   * Create a session's native tool gate directory (`0700`) with its files
   * (`0600`) and return its path (null on failure; a partial directory is removed).
   * Removed on session exit ({@link finalizeExit}).
   */
  private writeSessionNativeToolGateDir(
    sessionId: string,
    build: (dir: string) => { files: ReadonlyArray<{ path: string; contents: string }>; args: string[] } | null
  ): { dir: string; args: string[] } | null {
    const dir = join(SESSION_MCP_CONFIG_DIR, `${sessionId}${NATIVE_TOOL_GATE_DIR_SUFFIX}`);
    try {
      const bundle = build(dir);
      if (!bundle) return null;
      mkdirSync(SESSION_MCP_CONFIG_DIR, { recursive: true });
      sweepStaleSessionMcpConfigs(SESSION_MCP_CONFIG_DIR, (id) => this.ownsSessionArtifacts(id));
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      this.sessionNativeToolGateDirs.set(sessionId, dir);
      for (const file of bundle.files) {
        const target = join(dir, file.path);
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        writeFileSync(target, file.contents, { mode: 0o600 });
      }
      return { dir, args: bundle.args };
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[pty] writeSessionNativeToolGateDir(${sessionId}) failed:`, err);
      this.sessionNativeToolGateDirs.delete(sessionId);
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
      return null;
    }
  }

  /**
   * Write a session's native tool gate module to a host-owned `0600` file and
   * return its path (null on failure). Unlinked on session exit ({@link finalizeExit}).
   */
  private writeSessionNativeToolGateFile(sessionId: string, source: string): string | null {
    try {
      mkdirSync(SESSION_MCP_CONFIG_DIR, { recursive: true });
      const path = join(SESSION_MCP_CONFIG_DIR, `${sessionId}.native-tool-gate.mjs`);
      writeFileSync(path, source, { mode: 0o600 });
      this.sessionNativeToolGateFiles.set(sessionId, path);
      return path;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[pty] writeSessionNativeToolGateFile(${sessionId}) failed:`, err);
      return null;
    }
  }

  /** Write spilled `--append-system-prompt` layers to a host-owned `0600` file (own slot; unlinked on exit). */
  private writeSessionSystemPromptFile(sessionId: string, text: string): string | null {
    try {
      mkdirSync(SESSION_MCP_CONFIG_DIR, { recursive: true });
      const path = join(SESSION_MCP_CONFIG_DIR, `${sessionId}.system-prompt.md`);
      writeFileSync(path, text, { mode: 0o600 });
      this.sessionSystemPromptFiles.set(sessionId, path);
      return path;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[pty] writeSessionSystemPromptFile(${sessionId}) failed:`, err);
      return null;
    }
  }

  /**
   * Write a session's plugin instructions to a host-owned `0600` file next to its
   * MCP config and return the path (null on failure: the session then starts
   * without them). Unlinked on session exit ({@link finalizeExit}).
   */
  private writeSessionInstructionsFile(sessionId: string, text: string): string | null {
    try {
      mkdirSync(SESSION_MCP_CONFIG_DIR, { recursive: true });
      const path = join(SESSION_MCP_CONFIG_DIR, `${sessionId}.instructions.md`);
      writeFileSync(path, text, { mode: 0o600 });
      this.sessionInstructionFiles.set(sessionId, path);
      return path;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[pty] writeSessionInstructionsFile(${sessionId}) failed:`, err);
      return null;
    }
  }

  /**
   * Spawn a local session. A throw before the PTY exists never reaches
   * {@link finalizeExit}, so any automated config dir registered during the
   * failed call is released here instead of leaking for the process lifetime.
   */
  create(opts: Parameters<PtyManager['createUnguarded']>[0]): TerminalSession {
    const before = new Set(this.automatedConfigDirs.keys());
    const beforeSeats = new Set(this.seatSpawns.keys());
    const beforeLaunchFiles = new Set(this.sessionLaunchFileIds());
    try {
      return this.createUnguarded(opts);
    } catch (error) {
      for (const id of [...this.automatedConfigDirs.keys()]) {
        if (!before.has(id) && !this.live.has(id)) this.releaseAutomatedConfigDir(id);
      }
      for (const id of [...this.seatSpawns.keys()]) {
        if (!beforeSeats.has(id) && !this.live.has(id)) this.releaseSeatSpawn(id);
      }
      for (const id of this.sessionLaunchFileIds()) {
        if (!beforeLaunchFiles.has(id) && !this.live.has(id)) this.releaseSessionLaunchFiles(id);
      }
      throw error;
    }
  }

  /** @internal Use {@link create}; this is its unguarded body. */
  createUnguarded(opts: {
    /** Main coordinator-owned identity, allocated before authorization/commit. */
    preallocatedSessionId?: string;
    projectId: string;
    /** MAIN-only thread binding for this session; never read from renderer input. */
    threadId?: string;
    /**
     * MAIN-only: standing plugin instructions the plugin host evaluated for this
     * session. Bounded again here; delivered through the provider's own channel.
     */
    pluginInstructions?: string;
    profile: LaunchProfileId;
    cwd: string;
    cols: number;
    rows: number;
    config: AppConfig;
    projectSettings?: ProjectSettings;
    extraArgs?: string[];
    harnessRouting?: import('@zana-ai/zcc-domain/product').HarnessModelRoutingV1;
    /**
     * MAIN-only: the concrete model id the launch preflight resolved for a
     * portable model level, bound into the authorized launch digest. Used
     * verbatim for that level; the spawn never re-maps or re-probes. Absent ⇒
     * the provider's own level mapping (no preflight pin).
     */
    authorizedModel?: AuthorizedModelTarget;
    title?: string;
    remote?: ProjectRemote;
    /**
     * Optional persona to launch as. When set, the persona's flag layer is
     * inserted between AppConfig globals and per-project settings, and
     * `persona.baseProfile` (if present) overrides `profile` as the base command.
     * The resolved persona sits at: base → AppConfig globals → MCP → PERSONA →
     * ProjectSettings → per-tab extraArgs (lowest → highest precedence).
     */
    persona?: Persona;
    /**
     * Schedule setting for closing the session after the agent finishes.
     * Hook-capable harnesses deliver completion to the scheduler, which owns
     * the decision to close. SSH-backed runs need the reverse tunnel to deliver
     * that callback to the local server.
     */
    autoCloseOnFinish?: boolean;
    /**
     * Spawn the session already detached from the tab strip. The pty runs
     * normally; `visibleTerminals()` in the renderer filters it out until the
     * user promotes it (e.g. the inbox "Open in session" deep-link). Used by
     * scheduler fires so background runs don't pile up visible tabs — yet stay
     * alive and replyable from the inbox.
     */
    headless?: boolean;
    /**
     * Marks this spawn as a scheduled run. When set (and the profile is
     * claude-family), `buildSystemPromptGuidance(true)` adds the schedule-report
     * block so the agent knows to file a run report via `schedule_report`. Off
     * for user-opened tabs so they aren't nagged to report.
     *
     * Scheduled fires are unattended: default-posture profiles remap onto the
     * adapter's unrestricted (yolo) sibling, AskUserQuestion is denied, and
     * inherited interactive/plan/accept-edits execution is replaced with
     * autonomous so the run cannot stall on a permission prompt.
     */
    scheduled?: boolean;
    /**
     * Opt an unattended (headless / scheduled / autonomous) Claude spawn out of
     * the per-run automated config isolation: no `--setting-sources user`, no
     * forced CLAUDE_CONFIG_DIR, so the user's MCPs/plugins/hooks apply. Set only
     * by trusted main-side callers (scheduler); never from renderer input.
     */
    useUserConfig?: boolean;
    /**
     * MCP server names an isolated unattended Claude run needs (scheduler-set).
     * Launch is refused, before any process starts, when one is not carried into
     * the isolated config. Ignored when the run is not isolated.
     */
    requiredMcps?: string[];
    /**
     * Mark this spawn as part of an AUTONOMOUS team run (agents must act
     * unattended). Full bypass (`--dangerously-skip-permissions`) is NOT used —
     * an enterprise-managed Claude Code policy (`managed-settings.json:
     * disableBypassPermissionsMode`) forbids it org-wide and silently falls back
     * to prompting. Instead this forces `--permission-mode acceptEdits` (the most
     * autonomy the policy permits): file edits + MCP tools auto-accept; only raw
     * Bash still prompts. It also pre-approves `agent_send` (peer messaging) and
     * disallows `AskUserQuestion` (an unattended agent must decide, not ask).
     * MAIN-only (never settable from the renderer `CreateTerminalRequest`); set by
     * `launchTeam` for autonomous launches.
     */
    autonomous?: boolean;
    /** Main-owned Team launch semantics; renderer cannot set this field. */
    coordinationMode?: import('@zana-ai/zcc-domain/product').TeamCoordinationMode;
    /**
     * Absolute paths of the durable coordinator's plan-handoff files (authored
     * plan plus the host-named plan-correction files). MAIN-only. Each grants an
     * exact-file `Edit(//abs)` rule (the Claude CLI ignores `Write(path)` rules;
     * `Edit(path)` covers every file-editing tool) so the coordinator can write
     * only those files without a broad edit permission.
     */
    authoredPlanPaths?: readonly string[];
    /** Opening task already composes persona kickoff, so delayed pty injection must stay off. */
    suppressPersonaInitialPrompt?: boolean;
    /**
     * Scheduled inbox loudness, baked onto the session so an agent `inbox_push`
     * during this run is stamped (or, when `silent`, dropped) accordingly.
     */
    inboxLevel?: InboxNotifyLevel;
    /**
     * Isolated git worktree this session was launched into (the launcher's
     * "Isolate in a worktree" option). Set by `createTerminalConfined` after the
     * `terminals:create` handler minted/adopted the checkout; `cwd` above already
     * points at `worktree.path`. Recorded verbatim on the session so the Agents
     * board can badge the branch and the on-close prune can find the checkout.
     * Absent on a normal launch. Drives the WORKTREE guidance in the spawn plan.
     */
    worktree?: SessionWorktree;
    /**
     * Host Environment this CLI Agent was provisioned into. Recorded so the
     * inspector can offer commit/PR and so last-session destroy can prune the
     * managed checkout. Absent on a project-root / Quick Agent launch.
     */
    workspaceEnvironmentId?: string;
    /**
     * Team-launch cohort stamp (set only by `launchTeam`). Carried verbatim onto
     * the session record so the Agents board can group the launch's tabs and
     * mark the orchestrator. Absent on every other spawn.
     */
    cohort?: SessionCohort;
    /**
     * MAIN-only (#675): this launch is a Squad seat, so its harness must carry the
     * persona's contract. Set by the Squad spawn paths; never from a renderer request.
     */
    squadSeat?: true;
    squadAutonomy?: import('@zana-ai/zcc-domain/product').SquadAutonomy;
    /**
     * Wake-from-sleep reconnect (REMOTE only): the original session id whose
     * dead `ssh` proxy we're replacing. Re-attaches the live `cc-<id>` tmux
     * session on the box. See {@link createRemote}. Ignored on local spawns.
     */
    reconnectTmuxId?: string;
    /** Reconnect resume: fold `--continue` into a remote claude spawn so a
     *  create-fresh reconnect resumes the prior conversation. See {@link createRemote}. */
    resume?: boolean;
    /**
     * Provider-native EXACT-session resume target — the id to reopen instead of
     * the profile's blunt most-recent resume. Used by session restore for a
     * profile whose resume dialect is a POSITIONAL subcommand the launcher can't
     * append (codex: `resume <uuid>`). Claude's per-tab resume rides `extraArgs`
     * (`--resume <claudeSessionId>`) instead, so this is codex-only today. Passed
     * straight to `provider.resolveLaunch`; a provider that resumes by flag
     * ignores it. Renderer-supplied on restore, but it only selects WHICH prior
     * session the CLI reopens (the CLI validates it) — never a path/trust anchor.
     */
    resumeSessionId?: string;
    /**
     * Execution environment — WHERE the agent runs (local vs kernel-sandbox),
     * orthogonal to `profile` (WHAT agent runs). Defaults to `'local'` (verbatim
     * spawn, byte-identical to before this field existed). `'sandbox'` runs the
     * agent process under an OS kernel sandbox (Seatbelt on macOS), inherited by
     * every child it spawns; it degrades to a verbatim spawn with an honest
     * `isolationStatus` when the kernel can't enforce it. See
     * {@link environmentFor}. LOCAL only — ignored on the remote path.
     */
    environment?: ExecEnvId;
    /**
     * Deny outbound network from the sandboxed agent (sandbox env only). Off by
     * default — a pty agent needs the LLM API + local MCP callbacks. Set for
     * untrusted/no-egress work. Ignored when `environment` isn't `'sandbox'`.
     */
    sandboxDenyNetwork?: boolean;
    /**
     * microVM-only ADVISORY hints (env `'microvm'`). `microVmImage` is an
     * allowlist key or an allowlisted ref; cpus/memory are clamped — all
     * re-authorized in the microVM builder (Rule 1). Ignored by other envs.
     */
    microVmImage?: string;
    microVmCpus?: number;
    microVmMemoryMib?: number;
    /** Internal migration lane: authenticated server-host execution for local shells only. */
    runtimeHost?: boolean;
    /**
     * MAIN-only: local CLI + SSH remote tools. Omit `remote` so this stays on
     * the local spawn path (MCP injection). Set only by createTerminalConfined
     * after re-authorizing Experimental + store `project.remote` (Rule 1).
     */
    remoteToolProxy?: boolean;
    /**
     * Interactive opening task for a harness whose TUI cannot take an initial
     * prompt on argv (`initialTaskDelivery: stdin-after-ready`). Typed via
     * {@link reply} after
     * first output. Absent for spawn-arg harnesses (prompt already on argv) and
     * for resume / scheduled launches.
     */
    openingPrompt?: string;
    /**
     * MAIN-only (rule 1): whether an enabled tool-policy plugin requires a native
     * veto on this spawn. Main owns the plugin inventory and decides before spawn;
     * the daemon only checks the flag. When set and no native-tool hook endpoint is
     * reachable, the spawn is REFUSED (fail-closed, OBL-018). Absent → treated as
     * `true` by the daemon so an older caller cannot open a fail-open window.
     */
    nativeToolPolicyRequired?: boolean;
    /**
     * MAIN-only: resolved skill-allowlist trimming for the harness's settings
     * payload (see `resolveSkillSettings`). Absent leaves argv unchanged.
     */
    skillSettings?: SkillSettings;
  }): TerminalSession {
    // Only main supplies this option, from the authorized Squad snapshot. Do
    // this before the local/remote fork so both CLI paths use the same policy.
    if (opts.squadSeat && opts.squadAutonomy && opts.cohort?.executionId && isDurableCoordination(opts.coordinationMode)) {
      const profile = opts.persona?.baseProfile ?? opts.profile;
      const full = squadRequestsFull(opts.squadAutonomy, opts.cohort.role, {
        ...opts, profile, extraArgs: cleanExtraArgs(opts.extraArgs)
      });
      const sibling = full && profilePostureOf(profile) === 'default' ? unrestrictedSiblingOf(profile) : undefined;
      const supervised = opts.squadAutonomy === 'supervised';
      if (supervised && (profilePostureOf(profile) === 'unrestricted' || opts.persona?.permissionMode === 'bypassPermissions')) {
        throw new Error('Supervised Squads require a restricted persona profile.');
      }
      opts = { ...opts, autonomous: false,
        ...(supervised ? { config: { ...opts.config, autoModeEnabled: false } } : {}),
        ...(sibling ? { profile: sibling, persona: opts.persona && { ...opts.persona, baseProfile: sibling } } : {})
      };
    }
    if (opts.remote) {
      // A remote spawn carries no seat contract (host-local files), so a Squad seat that needs one fails
      // instead of respawning silently without it (restore or restart after a persona edit).
      if (opts.squadSeat) {
        const remoteProvider = providerFor(opts.profile);
        assertRemoteSeatContract({
          capability: remoteProvider.squadSeat,
          persona: opts.persona,
          refusedForSquads: remoteProvider.refusedForSquads,
          unmappableSeatDeny: remoteProvider.unmappableSeatDeny?.bind(remoteProvider),
          harnessLabel: remoteProvider.title(opts.profile),
          unrestrictedProfile: profilePostureOf(opts.profile) === 'unrestricted',
          unrestrictedProfileName: unrestrictedSiblingOf(opts.profile)
        });
      }
      return this.createRemote({ ...opts, remote: opts.remote });
    }
    // Live-session cap: refuse cleanly before spawning anything. Checked here
    // (after the remote delegation, so the remote path is guarded by
    // createRemote's own check and never double-counted) and before we mint
    // ids / write the MCP config, so a rejected launch leaves no residue. The
    // thrown error surfaces to the renderer via the create IPC handler and is
    // caught by the scheduler's fire() try/catch (recorded as an errored run,
    // then skipped) — never a silent drop.
    this.assertCapacity(opts.config);
    // Rule 2: re-confine the LOCAL spawn cwd at spawn time. A symlink-escape cwd
    // (or a raw project.path handed in by a core caller) is rejected here,
    // before any id/MCP-config residue. No-op in tests (no roots injected).
    this.assertCwdConfined(opts.cwd);
    // When a persona is present, its baseProfile (if any) overrides the
    // opts.profile as the base command. This lets a persona declare "I always
    // run as claude-yolo" without the caller needing to know.
    const personaOrOptsProfile = opts.persona?.baseProfile ?? opts.profile;
    // Unattended identity: autonomous Claude-family squads (including resume)
    // and scheduled default-posture fires remap onto the adapter's unrestricted
    // sibling so they cannot inherit prompting permission settings. See
    // effectiveUnattendedProfile. CAVEAT: an enterprise `managed-settings.json:
    // disableBypassPermissionsMode` policy, if present on this fleet, makes
    // claude ignore the bypass flag and silently fall back to prompting — the
    // known trade-off of choosing the yolo base.
    const effectiveProfile: LaunchProfileId = effectiveUnattendedProfile(
      opts.profile,
      opts.persona,
      { autonomous: opts.autonomous, scheduled: opts.scheduled }
    );
    const spawnPersona = opts.persona
      ? { ...opts.persona, baseProfile: effectiveProfile }
      : undefined;
    // Validate: unrestricted profiles cannot have structured execution routing
    if (profilePostureOf(effectiveProfile) === 'unrestricted' && opts.harnessRouting) {
      const family = harnessFamilyOf(effectiveProfile);
      const adapterConfig = family && opts.harnessRouting.byAdapter?.[family];
      if (adapterConfig?.executionState || adapterConfig?.executionTargetId || adapterConfig?.compatibility) {
        throw new Error('Structured execution state conflicts with unrestricted profile.');
      }
    }
    const harnessRouting = opts.scheduled
      ? (profilePostureOf(effectiveProfile) === 'unrestricted'
          ? withoutExecutionIntent(opts.harnessRouting, effectiveProfile)
          : unattendedExecutionRouting(personaOrOptsProfile, opts.harnessRouting) ?? opts.harnessRouting)
      : (profilePostureOf(effectiveProfile) === 'unrestricted'
          ? withoutExecutionIntent(opts.harnessRouting, effectiveProfile)
          : opts.harnessRouting);
    // Resolve the launch provider for this profile (Rule 6: the profile → provider
    // mapping lives in the registry; PtyManager dispatches through the seam and
    // never names a provider in its launch logic).
    const provider = providerFor(effectiveProfile);
    // A seat whose native sessions die with its seat root starts a fresh session; the persona and deny gate
    // are re-sent on every launch, so nothing is lost but the chat history (#804).
    if (opts.squadSeat && opts.resumeSessionId && provider.seatSessionNotResumable?.({ profile: effectiveProfile, config: opts.config })) {
      console.info(`[pty] Squad seat on ${effectiveProfile} cannot reopen its old session; starting a fresh one`);
      opts = { ...opts, resumeSessionId: undefined };
    }
    const caps = provider.capabilities(effectiveProfile);
    // Auto mode (Claude Code's native classifier-backed --permission-mode auto)
    // is the default for interactive claude launches. Resolve it up front: it
    // decides the base permission flag (resolveLaunch), whether the Overseer hook
    // is installed (they're mutually exclusive — auto mode is a superset), the
    // CLAUDE_CODE_ENABLE_AUTO_MODE env var, and the classifier --settings block.
    const preCleanedExtra = cleanExtraArgs(opts.extraArgs);
    const permissionInput = {
      profile: effectiveProfile,
      config: opts.config,
      persona: spawnPersona,
      projectSettings: opts.projectSettings,
      harnessRouting,
      extraArgs: preCleanedExtra
    };
    const autoModeActive = provider.computeAutoModeActive(permissionInput);
    // A portable model level uses the id main's preflight resolved for THIS
    // launch (digest-bound `authorizedModel`), never a re-mapping through
    // provider metadata another launch's probe could have shaped.
    const modelTarget = resolveModelTarget(provider, {
      config: opts.config,
      persona: spawnPersona,
      projectSettings: opts.projectSettings,
      perTabRouting: harnessRouting,
      profile: effectiveProfile,
      extraArgs: preCleanedExtra,
      scope: 'local',
      authorizedModel: opts.authorizedModel
    });
    const roleTarget = resolveRoleTarget(provider, {
      config: opts.config,
      persona: spawnPersona,
      projectSettings: opts.projectSettings,
      perTabRouting: harnessRouting,
      profile: effectiveProfile,
      extraArgs: preCleanedExtra,
      scope: 'local'
    });
    const execution = resolveExecutionState(provider, {
      config: opts.config,
      persona: spawnPersona,
      projectSettings: opts.projectSettings,
      perTabRouting: harnessRouting,
      profile: effectiveProfile,
      extraArgs: preCleanedExtra,
      scope: 'local'
    });
    // A resolved native role pins its own model — suppress any host-injected
    // `--model` (per-tab / persona / project / global routing) so the forced
    // catalog model can't override the agent's pin (ProviderModelNotFoundError /
    // exit 64). See apps/host-daemon/AGENTS.md (OpenCode role/model) + provider.nativeRolePinsModel.
    const suppressModelForRole = Boolean(roleTarget.targetId && provider.nativeRolePinsModel);
    const metadata = provider.launchMetadata({
      model: modelTarget,
      role: roleTarget,
      execution,
      observedAt: Date.now()
    });
    const combinationError = provider.validateRoutingCombination?.({
      roleTargetId: roleTarget.targetId,
      executionOrigin: execution.origin,
      executionTargetId: execution.targetId
    });
    if (combinationError) throw new Error(`${combinationError}.`);
    const cliPlanIntent = cliPlanIntentForLaunch({
      familyId: harnessFamilyOf(effectiveProfile),
      executionState: execution.state,
      roleTargetId: roleTarget.targetId
    }) || undefined;

    const { command, args, env: launchEnv } = provider.resolveLaunch(
      effectiveProfile,
      opts.config,
      autoModeActive,
      opts.resumeSessionId
    );
    // Mint the session id up front so we can bake it into the per-session
    // MCP + hook URLs the agent/CLI connect back on. This lets `inbox_push`
    // stamp the originating terminal onto each entry and lets a Stop hook
    // name the exact tab to close — without it, callbacks can only target
    // the project, not the specific session.
    const sessionId = opts.preallocatedSessionId ?? randomUUID();
    // Unattended Claude runs (headless / scheduled / autonomous) load only a
    // Zana-generated auth+gateway settings file from a per-run CLAUDE_CONFIG_DIR
    // instead of the user's full hooks/plugins/project settings. A failed
    // automated admission throws before any interactive launch state is built.
    // Persona MCP allowlist: undefined = unset (every path unchanged), array = allowlist.
    const personaMcpAllowlist = opts.persona?.mcpServers;
    const automatedClaude =
      caps.injectsClaudeMcpConfig &&
      (opts.headless || opts.scheduled || opts.autonomous) &&
      !opts.useUserConfig &&
      (!opts.environment || opts.environment === 'local' || opts.environment === 'runtime-host')
        ? this.planAutomatedClaude(sessionId, opts.cwd, opts.requiredMcps, personaMcpAllowlist)
        : null;
    // Non-fatal launch notices from every path; surfaced once, after the spawn,
    // by surfaceLaunchWarnings (the single consumption hook).
    const launchWarnings: LaunchWarning[] = [...(automatedClaude?.warnings ?? [])];
    // The per-session zcc-inbox MCP server URL, with the project + session
    // identity baked into the path so callbacks (inbox_push, hooks) can stamp the
    // exact originating terminal. Null until the local MCP server has a base URL.
    // Used two ways below: claude env-substitutes it into its `--mcp-config` file
    // via `ZCC_MCP_URL`; a provider whose CLI carries MCP as ARGS (codex) bakes it
    // straight into `provider.mcpArgs`.
    const sessionCredential = (this.hostServices.sessionCredential ?? controlCredentialForSession)(sessionId);
    const mcpServerUrl = this.mcpBaseUrl
      ? `${this.mcpBaseUrl}/mcp/${opts.projectId}/${sessionId}/${sessionCredential}`
      : null;
    // For claude-family profiles, point the CLI at the launcher-owned
    // .mcp.json so the agent picks up the zcc-inbox server. The URL in
    // that file is `${ZCC_MCP_URL}`, which Claude evaluates against the
    // env we inject below — keeps the per-project config file static
    // (just one file per project) but identity-bearing at spawn time.
    //
    // Guarantee the file exists *now*, synchronously, rather than trusting an
    // earlier async write to have landed. The async writers race app boot;
    // pointing `--mcp-config` at a not-yet-written file would silently drop
    // the inbox server. If even the sync write fails, fall back to no MCP
    // injection so the terminal still opens.
    //
    // An allowlisted persona (array, including `[]`) gets a private per-session
    // strict-mode file holding exactly zcc-inbox plus the allowlisted servers
    // (D12 sanitized view); an unset allowlist keeps the shared per-project file
    // and argv byte-identical. A write failure refuses the launch: falling back
    // to the shared file would silently load servers the persona excluded.
    let sessionMcpStrict = false;
    let mcpConfigPath: string | null = null;
    if (caps.injectsClaudeMcpConfig && this.mcpBaseUrl) {
      if (personaMcpAllowlist) {
        const prepared = this.prepareSessionMcpFile(sessionId, personaMcpAllowlist, opts.cwd);
        if (!prepared) {
          this.releaseSessionLaunchFiles(sessionId);
          this.releaseAutomatedConfigDir(sessionId);
          throw new SpawnRefusedError(
            'mcp-allowlist-unavailable',
            'persona MCP allowlist could not be applied: the per-session MCP config could not be written'
          );
        }
        mcpConfigPath = prepared.path;
        sessionMcpStrict = true;
        launchWarnings.push(...prepared.warnings);
      } else {
        mcpConfigPath = this.safeEnsureMcpConfig(opts.projectId, undefined);
      }
    } else if (caps.injectsClaudeMcpConfig && personaMcpAllowlist) {
      // D7: no MCP server to deliver through, so the allowlist cannot apply; say so instead of silently loading everything.
      launchWarnings.push(allowlistIgnoredWarning('the MCP server was not available at launch'));
    }
    // The inbox/mesh/report GUIDANCE text — one assembled string, delivered two
    // ways below. Teaches the agent when to use inbox_push (and, for scheduled
    // runs, to file a run report), how to discover peers (the mesh tools are
    // pre-approved below, so using them never prompts), and how to resolve
    // sibling projects / the zana orchestration surface + library without being
    // handed paths. Scheduled runs get the extra schedule-report block; user-
    // opened tabs get only the inbox guidance. Built once so the claude
    // `--append-system-prompt` path and the codex `-c developer_instructions`
    // path (guidanceArgs) deliver IDENTICAL guidance.
    const injectProductGuidance = opts.config.injectProductGuidance !== false;
    const injectRemoteInstructions = opts.config.injectRemoteInstructions !== false;
    const guidanceText = injectProductGuidance
      ? buildSystemPromptGuidance(Boolean(opts.scheduled), opts.coordinationMode)
      : '';
    const remoteInstructions =
      opts.remoteToolProxy && injectRemoteInstructions ? CLI_REMOTE_TOOL_PROXY_INSTRUCTIONS : '';
    const systemPromptText = [guidanceText, remoteInstructions]
      .filter((part) => part.length > 0)
      .join('\n\n');
    const rulesText = injectProductGuidance && this.rulesResolver
      ? this.rulesResolver(opts.projectId)
      : null;
    const claudeMcpArgs = mcpConfigPath
      ? [
          '--mcp-config',
          mcpConfigPath,
          // Appended to the system prompt at spawn so it doesn't pollute the
          // user's global claude config — the guidance only applies to
          // launcher-spawned tabs.
          ...(systemPromptText ? ['--append-system-prompt', systemPromptText] : []),
          // An isolated-worktree launch layers a SECOND --append-system-prompt
          // block (additive: claude concatenates them) teaching the agent it's
          // on its own branch/checkout. Only when `worktree` is set — a normal
          // launch's argv is byte-identical to before. The path/branch come from
          // the app-managed worktree record (a realpath under ~/zcc-worktrees),
          // never raw user free-text.
          ...(opts.worktree
            ? ['--append-system-prompt', buildWorktreeGuidance(opts.worktree)]
            : []),
          // Operator RULES.md block: another additive layer, present ONLY when a
          // global/project RULES.md contributed text. Placed AFTER the worktree
          // block so a project's standing rules read as the latest word. Absent
          // otherwise (byte-identical argv).
          ...(rulesText ? ['--append-system-prompt', rulesText] : [])
        ]
      : [];
    // MCP wiring for providers whose CLI carries MCP config as ARGS rather than
    // as claude's `--mcp-config` file (codex takes `-c mcp_servers.zcc-inbox.url=…`).
    // The provider owns the concrete flag (Rule 6): claude/cursor/shell return []
    // here — claude uses the file+env path above, cursor can't be bridged (its CLI
    // reads MCP only from off-limits project/global config), shell has no MCP.
    // Gated on a live server URL, same as the claude file path.
    // MCP wiring for providers whose CLI carries MCP config as an ENV VAR rather
    // than a file (claude) or `-c` arg (codex): OpenCode reads
    // `OPENCODE_CONFIG_CONTENT` (inline config JSON, deep-merged last over its own
    // config), so the provider returns `{ OPENCODE_CONFIG_CONTENT: … }` with the
    // zcc-inbox server + identity-bearing URL baked in — no file touched (Rule 2),
    // and the deep merge preserves the user's own MCP servers. Merged into the
    // child env below. claude/codex/cursor/pi/shell return `{}` (they use the
    // file+env, `-c`-arg, or no MCP surface). Gated on a live server URL, same as
    // the claude file path + providerMcpArgs. Rule 6: the concrete
    // `OPENCODE_CONFIG_CONTENT` string lives only in the OpenCode provider.
    // GUIDANCE wiring for providers whose CLI carries system-prompt guidance as
    // ARGS (codex takes `-c developer_instructions=…`). The counterpart to
    // providerMcpArgs for the *instructions* channel: only meaningful when we
    // actually wired the inbox server in, so gate it on the SAME live-URL check —
    // teaching an agent to use inbox_push it doesn't have would be noise. claude
    // returns [] (its guidance rides on --append-system-prompt above); cursor/
    // shell return [] (no flag-level guidance channel). Rule 6: the concrete
    // `-c developer_instructions` string lives only in the codex provider.
    // codex has ONE `developer_instructions` value (not claude's stack of
    // additive `--append-system-prompt` blocks), so fold the SAME worktree +
    // RULES.md blocks the claude path layers onto `claudeMcpArgs` into a single
    // composed guidance string here. Order mirrors the claude path (base →
    // worktree → rules) so a codex tab reads the identical standing instructions
    // as a claude tab. Both extras are absent on a normal launch, so the composed
    // string collapses to `guidanceText` (byte-identical argv, golden-argv net).
    // Plugin instructions come last so a plugin's standing guidance reads as the
    // latest word, and are bounded here whatever the caller sent.
    const pluginInstructionText = (opts.pluginInstructions ?? '')
      .trim()
      .slice(0, PTY_SESSION_INSTRUCTIONS_MAX_CHARS);
    const composedGuidanceText = [
      guidanceText,
      ...(opts.worktree ? [buildWorktreeGuidance(opts.worktree)] : []),
      ...(rulesText ? [rulesText] : []),
      ...(pluginInstructionText ? [pluginInstructionText] : [])
    ].filter((part) => part.length > 0).join('\n\n');
    // HOOK wiring for providers whose CLI carries lifecycle hooks as ARGS (codex
    // takes `-c hooks.<Event>=[…]` + either a scoped `hooks.state` trust
    // override or, as the degraded fallback, the global
    // `--dangerously-bypass-hook-trust` flag). The lifecycle counterpart to providerMcpArgs/providerGuidanceArgs: it
    // registers `command` hooks that curl the SAME identity-baked `/hook/*` URLs
    // the claude path bakes into its `ZCC_*_URL` env, so codex's signals land on
    // the same provider-AGNOSTIC handlers (onStopHook / onNotifyHook /
    // onFirstPromptHook / onSubagentHook). Per-hook wanted-ness mirrors the claude
    // gates (below) but is expressed provider-neutrally from `opts`: turn-end,
    // notify, and subagent hooks ride every callback-bearing tab. A Stop hook is
    // also the generic lifecycle source for interactive status, not just scheduler
    // completion for scheduled runs.
    // claude returns [] here (its hooks ride the launcher-owned `--settings` JSON
    // gated on `injectsClaudeMcpConfig`); cursor/shell return []. Rule 6: the
    // concrete `-c hooks.…` strings + bypass flag live ONLY in the codex provider.
    // Lifecycle hooks (stop/notify/firstprompt/subagent) stay interactive-only:
    // headless sessions have no live tab to drive status, so their lifecycle base
    // is null, unchanged. The native-tool VETO is different — it must reach headless
    // workers (scheduler, goals, squad) too, so it derives from a separate
    // headless-independent URL off the same relay. OBL-018: fail-open closed below.
    const providerHookBase =
      this.mcpBaseUrl && !opts.headless
        ? `${this.mcpBaseUrl}/hook`
        : null;
    const nativeToolUrl = this.mcpBaseUrl
      ? `${this.mcpBaseUrl}/hook/nativetool/${opts.projectId}/${sessionId}`
      : null;
    // Main decides whether a tool-policy plugin is enabled before spawn (rule 1);
    // the daemon only checks the main-supplied flag. Absent (older caller) → required.
    const nativeToolPolicyRequired = opts.nativeToolPolicyRequired ?? true;
    if (!nativeToolUrl && nativeToolPolicyRequired) {
      throw new SpawnRefusedError(
        'native-tool-policy-unreachable',
        'tool policy plugin enabled but native-tool hook endpoint is unavailable'
      );
    }
    const squadReview = this.mcpBaseUrl && opts.squadSeat && isDurableCoordination(opts.coordinationMode)
      && opts.cohort?.role === 'worker' && opts.cohort.executionId && opts.cohort.slotId
      && profilePostureOf(effectiveProfile) !== 'unrestricted' && provider.canReviewSquadCommands?.(permissionInput)
      ? `${this.mcpBaseUrl}/hook/squad-review/${opts.projectId}/${sessionId}` : undefined;
    const providerHookUrls: ProviderHookUrls = {
      squadReview,
      ...(providerHookBase
        ? {
            stop: `${providerHookBase}/stop/${opts.projectId}/${sessionId}`,
            notify: `${providerHookBase}/notify/${opts.projectId}/${sessionId}`,
            firstPrompt: opts.scheduled || isDurableCoordination(opts.coordinationMode)
              ? undefined
              : `${providerHookBase}/firstprompt/${opts.projectId}/${sessionId}`,
            subagent: `${providerHookBase}/subagent/${opts.projectId}/${sessionId}`
          }
        : {}),
      ...(nativeToolUrl ? { nativeTool: nativeToolUrl } : {})
    };
    // Per-harness AUTH override (Settings → Harness): a stored base URL + token
    // for this profile's credential family, letting the operator point the CLI at
    // a gateway/proxy or supply a key WITHOUT running the CLI's own `login`. The
    // provider owns the profile→family map (`authKey`, Rule 6) and its CLI's auth
    // dialect (`authInjection`): claude/cursor emit env only, codex also emits a
    // `-c model_providers.*` block. The execution owner supplies its credential
    // resolver (never renderer-supplied); absent credentials return `{}`,
    // so `authInjection` returns `{}` and a plain launch stays
    // byte-identical (guarded by the golden-argv net). `env` is merged into the
    // child env below; `args` splice into fullArgs alongside the other `-c` args.
    const authFamily = provider.authKey(effectiveProfile);
    // Squad seat (#675): only a launch that carries the main-owned marker gets the
    // persona's contract. Without it `seat` is undefined and nothing below changes.
    const seat = opts.squadSeat
      ? prepareSeatSpawn({
          capability: provider.squadSeat,
          persona: spawnPersona,
          harnessCommand: command,
          refusedForSquads: provider.refusedForSquads,
          unmappableSeatDeny: provider.unmappableSeatDeny?.bind(provider),
          harnessLabel: provider.title(effectiveProfile),
          unrestrictedProfile: profilePostureOf(effectiveProfile) === 'unrestricted',
          unrestrictedProfileName: unrestrictedSiblingOf(effectiveProfile),
          needsRoot: provider.seatPlugin !== undefined,
          sessionId
        })
      : undefined;
    if (seat) this.seatSpawns.set(sessionId, seat);
    // A seat persona with denies needs the native-tool gate whether or not a tool-policy plugin is
    // enabled (R17): the denies are enforced there, so a launch that cannot install it is refused.
    const nativeToolGateRequired = nativeToolPolicyRequired || seat?.requiresGate === true;
    if (seat?.requiresGate && !providerHookUrls.nativeTool) {
      throw new SpawnRefusedError(
        'native-tool-policy-unreachable',
        'persona denies need the native tool hook endpoint, which is unavailable'
      );
    }
    // Both Codex's folded guidance and OpenCode's instructions file ride the MCP integration,
    // so with no MCP URL (server not up yet, or failed to start) the contract would vanish silently.
    // Fail the spawn instead; create() releases the seat files.
    if (seat && seat.instructionsText.length > 0 && !mcpServerUrl) {
      throw new Error("Squad seat contract can't be delivered: the MCP server is not available yet. Retry once it is up.");
    }
    const seatGuidanceText = seat?.foldIntoGuidance
      ? [composedGuidanceText, seat.instructionsText].filter((part) => part.length > 0).join('\n\n')
      : composedGuidanceText;
    // Persona MCP allowlist on a harness that is not the Claude CLI. Zana's own servers
    // (zcc-inbox + the persona-selected plugin servers) follow the allowlist through
    // sessionPluginMcpServers; the harness's own user/project servers are disabled by
    // name (no clear-all exists, and nothing is materialised: names only). A harness
    // that cannot do that ignores the list with a notice, never a block (D7).
    const sessionServers = sessionPluginMcpServers(opts.persona?.mcpServers);
    let disabledUserServers: string[] = [];
    if (personaMcpAllowlist && !caps.injectsClaudeMcpConfig) {
      const enumeration = provider.enumerateUserMcpServers({ cwd: opts.cwd, env: process.env });
      if (!enumeration) {
        launchWarnings.push(allowlistIgnoredWarning('this harness cannot apply an MCP server allowlist'));
      } else if (!mcpServerUrl) {
        launchWarnings.push(allowlistIgnoredWarning('the MCP server was not available at launch'));
      } else {
        const plan = planUserMcpDisable({
          allowlist: personaMcpAllowlist,
          enumeration,
          injectedNames: new Set(sessionServers.map((server) => server.name)),
          externallyProvided: externallyProvidedAllowlistEntries(personaMcpAllowlist)
        });
        disabledUserServers = plan.disabled;
        launchWarnings.push(...plan.warnings);
      }
    }
    const providerIntegration = provider.integration.configure({
      profile: effectiveProfile,
      ...(mcpServerUrl
        ? {
            mcp: {
              url: mcpServerUrl,
              servers: sessionServers,
              ...(disabledUserServers.length > 0 ? { disabledServers: disabledUserServers } : {})
            },
            guidance: seatGuidanceText
          }
        : {}),
      ...(seat?.instructionsFile ? { instructionsFile: seat.instructionsFile } : {}),
      ...(providerHookBase || providerHookUrls.nativeTool ? {
        lifecycle: {
          stop: providerHookUrls.stop,
          blocked: providerHookUrls.notify ? `${providerHookUrls.notify}/blocked` : undefined,
          unblocked: providerHookUrls.notify ? `${providerHookUrls.notify}/unblocked` : undefined,
          firstPrompt: providerHookUrls.firstPrompt,
          subagentStart: providerHookUrls.subagent ? `${providerHookUrls.subagent}/start` : undefined,
          subagentStop: providerHookUrls.subagent ? `${providerHookUrls.subagent}/stop` : undefined,
          nativeTool: providerHookUrls.nativeTool,
          squadReview
        }
      } : {}),
      ...(authFamily ? { auth: this.hostServices.resolveHarnessAuth?.(authFamily) ?? {} } : {})
    });
    // MCP-via-FILE hardening (OpenCode). A provider that reads MCP from a
    // DISCOVERED config file returns the env-var name + file contents; we write a
    // per-session `0600` temp file and point that var at it below. This is the
    // clobber-proof twin of `providerIntegration.mcpEnv`: a telemetry/wrapper shim
    // on PATH that OVERWRITES the inline-config env var (`OPENCODE_CONFIG_CONTENT`)
    // can't touch a SEPARATE env var, and OpenCode deep-merges the file's
    // `mcp.zcc-inbox` back into the resolved config regardless. LOCAL spawns only —
    // the remote path carries MCP in its own inline env (buildRemoteCommand), where
    // this host-local file wouldn't exist. Best-effort: a write failure just leaves
    // the env channel (byte-identical to before for every non-file provider, which
    // returns no `mcpConfigFile`). Rule 6: the concrete env-var name lives only in
    // the provider — core reads it generically off the contribution.
    const mcpConfigFileEnvVar = providerIntegration.mcpConfigFile?.envVar;
    // A provider that reads plugin instructions from a file named in its config
    // gets them in a host-owned `0600` file, listed in the same config document.
    // A provider that vetoes through a module its config names gets one per
    // session. When a tool policy is required and the gate cannot be put in
    // place, the spawn is refused rather than started without its veto.
    const nativeToolGateSource = provider.nativeToolGateViaConfigFile && providerIntegration.mcpConfigFile && providerHookUrls.nativeTool
      ? provider.nativeToolGatePluginSource(effectiveProfile, providerHookUrls.nativeTool)
      : null;
    const nativeToolGatePath = nativeToolGateSource
      ? this.writeSessionNativeToolGateFile(sessionId, nativeToolGateSource)
      : null;
    if (provider.nativeToolGateViaConfigFile && !nativeToolGatePath && nativeToolGateRequired) {
      throw new SpawnRefusedError(
        'native-tool-policy-unreachable',
        'tool policy plugin enabled but the native tool gate could not be installed for this launch'
      );
    }
    const pluginInstructionsPath =
      pluginInstructionText && provider.pluginInstructionsViaConfigFile && providerIntegration.mcpConfigFile
        ? this.writeSessionInstructionsFile(sessionId, pluginInstructionText)
        : null;
    const withGate = (contents: string) => {
      if (!nativeToolGatePath) return contents;
      try { return provider.mergeNativeToolGateConfig(effectiveProfile, contents, nativeToolGatePath); }
      catch (error) {
        if (!nativeToolGateRequired) return contents;
        throw new SpawnRefusedError(
          'native-tool-policy-unreachable',
          `tool policy plugin enabled but the native tool gate could not be merged into the launch config: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    };
    const mcpConfigFilePath = providerIntegration.mcpConfigFile
      ? this.writeSessionMcpConfigFile(
          sessionId,
          withGate(pluginInstructionsPath
            ? provider.mergePluginInstructionsConfig(
                effectiveProfile,
                providerIntegration.mcpConfigFile.contents,
                pluginInstructionsPath
              )
            : providerIntegration.mcpConfigFile.contents)
        )
      : null;
    // A file-channel harness delivers the disables through that file; losing it would
    // silently load every excluded server, so refuse (the Claude interactive rule).
    if (disabledUserServers.length > 0 && providerIntegration.mcpConfigFile && !mcpConfigFilePath) {
      this.releaseSessionLaunchFiles(sessionId);
      throw new SpawnRefusedError(
        'mcp-allowlist-unavailable',
        'persona MCP allowlist could not be applied: the per-session MCP config could not be written'
      );
    }
    // The gate only governs the session if the config naming it landed.
    const nativeToolGateWired = Boolean(nativeToolGatePath && mcpConfigFilePath);
    if (provider.nativeToolGateViaConfigFile && !nativeToolGateWired && nativeToolGateRequired) {
      this.releaseSessionLaunchFiles(sessionId);
      throw new SpawnRefusedError(
        'native-tool-policy-unreachable',
        'tool policy plugin enabled but the native tool gate config could not be written for this launch'
      );
    }
    // A provider whose CLI loads its veto from a directory named on argv gets a
    // per-session one. It is only added when a policy is required, so a launch
    // without a tool-policy plugin stays byte-identical. When it cannot be put
    // in place the spawn is refused rather than started without its veto.
    // A Squad seat on a plugin-directory harness carries MCP, persona text and gate in one plugin inside the
    // seat root (#804); it replaces the plain gate directory for that seat.
    const seatPluginInstall = seat && provider.seatPlugin
      ? this.installSeatPlugin(seat, provider, {
          profile: effectiveProfile,
          config: opts.config,
          ...(nativeToolGateRequired && providerHookUrls.nativeTool ? { nativeToolUrl: providerHookUrls.nativeTool } : {}),
          ...(mcpServerUrl ? { mcpUrl: mcpServerUrl } : {}),
          ...(seat.instructionsText.length > 0 ? { personaText: seat.instructionsText } : {})
        })
      : null;
    const nativeToolGateDir = seatPluginInstall
      ? (nativeToolGateRequired && providerHookUrls.nativeTool ? seatPluginInstall : null)
      : provider.nativeToolGateViaDirectory && providerHookUrls.nativeTool && nativeToolGateRequired
        ? this.writeSessionNativeToolGateDir(sessionId, (dir) =>
            provider.nativeToolGateDirectory(effectiveProfile, providerHookUrls.nativeTool!, dir))
        : null;
    if (provider.nativeToolGateViaDirectory && nativeToolGateRequired && !nativeToolGateDir) {
      this.releaseSessionLaunchFiles(sessionId);
      throw new SpawnRefusedError(
        'native-tool-policy-unreachable',
        'tool policy plugin enabled but the native tool gate directory could not be installed for this launch'
      );
    }
    // The seat's denies live in the gate: a harness whose hook is rendered by its integration has no file
    // to check, so the hook URL (verified above) is the wiring; any other must have installed its gate.
    if (seat?.requiresGate && !provider.nativeToolGateViaLifecycleHooks && !nativeToolGateWired && !nativeToolGateDir) {
      this.releaseSessionLaunchFiles(sessionId);
      throw new SpawnRefusedError(
        'native-tool-policy-unreachable',
        'persona denies need a native tool gate and this harness could not install one for this launch'
      );
    }
    // Persona flags: inserted AFTER claudeMcpArgs so the persona's
    // append-system-prompt layers on TOP of the inbox guidance (personas can
    // build on the baseline inbox behavior), and BEFORE projectSettings so
    // per-project overrides still win. The provider owns whether it honours
    // personas: the shell provider returns [] (a persona on a shell tab is a
    // no-op), so no profile branch is needed here.
    const personaArgs = spawnPersona
      ? provider.personaArgs(spawnPersona, effectiveProfile)
      : [];
    const psArgs = opts.projectSettings
      ? provider.projectSettingsArgs(opts.projectSettings, effectiveProfile)
      : [];

    // The host owns callback identity; the selected registration decides whether
    // and how its CLI encodes the lifecycle contribution. Codex continues through
    // its integration adapter above, while Claude renders its --settings payload
    // through its registration without generic launch code naming a hook policy.
    const lifecycleBase = caps.injectsClaudeMcpConfig && this.mcpBaseUrl
      ? `${this.mcpBaseUrl}/hook`
      : undefined;
    const lifecycleContribution = registrationFor(effectiveProfile)?.renderLifecycle?.({
      profile: effectiveProfile,
      caps,
      config: opts.config,
      scheduled: !!opts.scheduled,
      headless: !!opts.headless,
      autoModeActive,
      callbacks: lifecycleBase ? {
        stop: `${lifecycleBase}/stop/${opts.projectId}/${sessionId}`,
        notify: `${lifecycleBase}/notify/${opts.projectId}/${sessionId}`,
        firstPrompt: opts.scheduled || isDurableCoordination(opts.coordinationMode)
          ? undefined
          : `${lifecycleBase}/firstprompt/${opts.projectId}/${sessionId}`,
        subagent: `${lifecycleBase}/subagent/${opts.projectId}/${sessionId}`,
        toolActivity: `${lifecycleBase}/toolactivity/${opts.projectId}/${sessionId}`,
        overseer: `${lifecycleBase}/overseer/${opts.projectId}/${sessionId}`,
        contentScreen: `${lifecycleBase}/contentscreen/${opts.projectId}/${sessionId}`,
        squadReview,
        nativeTool: `${lifecycleBase}/nativetool/${opts.projectId}/${sessionId}`
      } : {},
      scope: 'local',
      // D9: a set MCP allowlist decides the server set, so the strict flag rides the
      // existing strict-mcp emission (orthogonal to the skills restriction, which
      // keeps its own keys). Unset leaves the skills settings exactly as given.
      ...(sessionMcpStrict
        ? { skillSettings: { ...(opts.skillSettings ?? {}), strictMcp: true as const } }
        : opts.skillSettings ? { skillSettings: opts.skillSettings } : {})
    }) ?? { args: [], env: {} };
    // Pre-approve the inbox push tool so the agent can use it without
    // prompting. We merge into the allowedTools list (rather than emit a
    // second --allowedTools flag) because some claude-cli versions take
    // last-occurrence-wins, which would silently drop this permission when
    // the project also configures allowedTools.
    // Gate the inbox allowlist on the config file actually being in place
    // (mcpConfigPath), not just mcpBaseUrl — no point pre-approving a tool
    // whose server we failed to wire up.
    // Agent-mesh tools. The discovery tools (register/list/find) and the
    // read-only `agent_inbox` are safe to pre-approve so they never raise a
    // prompt. `agent_send` is normally NOT here — sending a message to a peer is
    // a human-in-the-loop action, so the first send surfaces a permission prompt
    // the user blesses once (prompt-on-first-send, Q6).
    //
    // EXCEPTION — autonomous team runs (`autonomous`): the whole point is agents
    // messaging each other to reach a goal unattended, so prompt-on-first-send
    // would block every agent on its first hand-off. For these (and only these)
    // spawns we pre-approve `agent_send` too, so the team runs with zero
    // approvals. Non-autonomous agents keep the deliberate one-time prompt.
    const meshAllow = [
      'mcp__zcc-inbox__register_agent',
      'mcp__zcc-inbox__list_agents',
      'mcp__zcc-inbox__find_agent',
      'mcp__zcc-inbox__agent_inbox',
      ...(opts.autonomous || isDurableCoordination(opts.coordinationMode) ? ['mcp__zcc-inbox__agent_send'] : [])
    ];
    // Agent-data tools — follow-ups, library, and goals. Same host-confined trust
    // model as `inbox_push`: the `projectId`/`sessionId` they operate on is closed
    // over from the MCP URL route (`/mcp/:projectId/:sessionId`), never agent
    // free-text, and writes are provenance-stamped + confined to the `.zcc/`
    // agent-data subtree (mirrors the overseer's `ZCC_AGENT_DATA_DIRS` carve-out).
    // So parking a question / note / goal mid-run never raises a prompt. Reads and
    // creates/writes are pre-approved; `library_remove` (a DELETE) is deliberately
    // NOT — destructive ops still surface a first-use prompt.
    const agentDataAllow = [
      'mcp__zcc-inbox__followup_create',
      'mcp__zcc-inbox__followup_list',
      'mcp__zcc-inbox__followup_resolve',
      'mcp__zcc-inbox__library_write',
      'mcp__zcc-inbox__library_read',
      'mcp__zcc-inbox__library_list',
      'mcp__zcc-inbox__goal_create',
      'mcp__zcc-inbox__goal_list',
       // register_project is project-confined by main and is the documented way
       // to land a completed scaffold in the sidebar without a prompt.
       'mcp__zcc-inbox__register_project'
    ];
    // `remote_exec` runs an arbitrary shell command on a registered remote (SSH)
    // project — a privileged action, so like `agent_send` it is NOT pre-approved
    // for a normal agent (the first call raises a permission prompt the user
    // blesses once). The ONE exception is an autonomous team run, where a blocking
    // prompt would stall an unattended fleet — mirroring the `agent_send`
    // carve-out in `meshAllow`.
    const remoteExecAllow = opts.autonomous ? ['mcp__zcc-inbox__remote_exec'] : [];
    // `microvm_exec` runs an arbitrary shell command inside a SANDBOXED microVM
    // playground (isolated guest, no host mount). It's safer than `remote_exec`
    // (the blast radius is a throwaway VM, not a real box), but it's still a
    // privileged "run code" action, so it follows the SAME pre-approval posture:
    // NOT pre-approved for a normal agent (first call prompts), auto-allowed ONLY
    // on an autonomous team run where a blocking prompt would stall the fleet.
    // `microvm_reset` just wipes a guest — harmless — so it rides the same gate.
    const microvmExecAllow = opts.autonomous
      ? ['mcp__zcc-inbox__microvm_exec', 'mcp__zcc-inbox__microvm_reset']
      : [];
    const remoteFsAllow = opts.remoteToolProxy
      ? REMOTE_FS_TOOL_NAMES.map((name) => `mcp__zcc-inbox__${name}`)
      : [];
    // "Trust all ZCC tools" (AppConfig.trustZccToolsEnabled) short-circuits the
    // narrow per-tool allow-list to the whole-server wildcard `mcp__zcc-inbox`
    // plus always-on plugin MCP servers (`mcp__plugin_<id>_<name>`). Claude
    // treats an `mcp__<server>` entry with no `__tool` suffix as "pre-approve
    // all its tools", so agents are never prompted for ANY zcc inbox tool or
    // always-on plugin MCP tool — including the ones normally withheld behind
    // a first-use prompt (`agent_send`, `remote_exec`, `microvm_exec`,
    // `library_remove`). Covers future tools too, with no list to maintain.
    // Still gated on `mcpConfigPath` (no zcc-inbox server is even wired into
    // the session without it, so allowing it is moot).
    const trustAllZcc = opts.config.trustZccToolsEnabled === true;
    const runInTerminalAllow = opts.config.inAppAgentTerminalsEnabled === true
      ? ['mcp__zcc-inbox__run_in_terminal']
      : [];
    // `inbox_search` is read-only (never mutates the inbox), so it's safe to
    // pre-approve alongside the other read tools — same rationale as `agent_inbox`.
    const narrowInboxAllow = !mcpServerUrl
      ? []
      : opts.scheduled
          ? [
              'mcp__zcc-inbox__inbox_push',
              'mcp__zcc-inbox__inbox_search',
              'mcp__zcc-inbox__schedule_list',
              'mcp__zcc-inbox__preview_file',
              'mcp__zcc-inbox__schedule_report',
              ...meshAllow,
              ...agentDataAllow,
              ...remoteExecAllow,
              ...microvmExecAllow,
              ...remoteFsAllow,
              ...runInTerminalAllow
            ]
          : [
              'mcp__zcc-inbox__inbox_push',
              'mcp__zcc-inbox__inbox_search',
              'mcp__zcc-inbox__schedule_list',
              'mcp__zcc-inbox__preview_file',
              ...meshAllow,
              ...agentDataAllow,
              ...remoteExecAllow,
              ...microvmExecAllow,
              ...remoteFsAllow,
              ...runInTerminalAllow
            ];
    const inboxAllow = !mcpConfigPath
      ? []
      : trustAllZcc
        ? ['mcp__zcc-inbox', ...alwaysOnPluginMcpAllowlist(personaMcpAllowlist)]
        : narrowInboxAllow;
    // Per-tab Claude session id. Forcing `--session-id <uuid>` at first launch
    // gives each claude tab a *stable, distinct* transcript id, so restore can
    // resume that exact conversation (`--resume <id>`) rather than the blunt
    // `--continue`, which only reopens the single most-recent conversation in
    // the cwd — collapsing every tab onto one. We mint it ONLY when we own the
    // id: skip when the caller already pins a session (resume-picker / restore
    // tabs carry `--resume`/`--continue`/`--session-id` in extraArgs, and the
    // `claude-resume` profile carries `--resume` in its base args), since adding
    // a second `--session-id` would conflict.
    const cleanedExtra = preCleanedExtra;
    const callerPinsSession =
      provider.baseArgsPinSession(effectiveProfile) ||
      extraArgsPinSession(cleanedExtra) ||
      Boolean(opts.resumeSessionId);
    // When WE mint the id, remember it so restore can `--resume` this exact
    // conversation. When the CALLER pins one (restore re-launches carry
    // `--resume <uuid>`), surface that same uuid as the session's
    // claudeSessionId so the resume chain survives repeated relaunches — else
    // the second restore would lose the id and fall back to blunt `--continue`.
    const minted =
      caps.acceptsSessionId && !callerPinsSession ? randomUUID() : undefined;
    const claudeSessionId = minted ?? extractPinnedSessionId(cleanedExtra);
    const sessionIdArgs = minted ? ['--session-id', minted] : [];
    const nativeMint = !callerPinsSession
      ? registrationFor(effectiveProfile)?.nativeSessionMint
      : undefined;
    const mintedNativeId = nativeMint ? randomUUID() : undefined;
    const nativeMintArgs = mintedNativeId && nativeMint
      ? [...nativeMint.spawnArgs(mintedNativeId)]
      : [];
    const nativeConversationId =
      mintedNativeId
      ?? (registrationFor(effectiveProfile)?.nativeSessionPatch
        ? (opts.resumeSessionId ?? extractPinnedSessionId(cleanedExtra))
        : undefined);
    // Invariant: an empty / whitespace-only opening prompt must NEVER reach
    // argv as a positional. `claude ''` is a stray empty first-turn that the
    // CLI may misinterpret; callers (LaunchPanel, GUS, scheduler) mostly guard
    // this, but we enforce it once at the choke point so no current or future
    // caller can leak a dangling positional. See cleanExtraArgs.
    // Autonomous-run argv layer, applied only for `autonomous` spawns (normal
    // agents are untouched). The permission lever depends on the effective base
    // profile:
    //  1a. `claude-yolo` base (the "yolo" squad launch) already carries
    //      `--dangerously-skip-permissions` from resolveLaunch — full bypass, no
    //      per-tool prompts at all (raw Bash included). We must NOT also emit
    //      `--permission-mode`: the CLI rejects combining it with skip-permissions,
    //      and skip-permissions is strictly broader anyway. NOTE: an enterprise
    //      `managed-settings.json: disableBypassPermissionsMode` policy, if present
    //      on this fleet, makes claude ignore the flag and silently fall back to
    //      prompting — chosen deliberately by the operator who selects the yolo
    //      base for a squad.
    //  1b. non-yolo Claude base → `--permission-mode acceptEdits`, the autonomy
    //      lever a managed policy PERMITS: auto-accepts file edits + MCP tools with
    //      no prompt; only raw Bash still prompts. Placed AFTER personaArgs/psArgs
    //      so it wins over any persona/project permissionMode (claude CLI: last
    //      --permission-mode occurrence wins).
    //  2. `--disallowedTools AskUserQuestion` — that built-in tool pops an
    //     interactive prompt and waits for the user; neither acceptEdits nor
    //     skip-permissions suppresses it (it's a question, not a permission). An
    //     unattended agent must decide, not ask, so we remove the tool entirely.
    // The orchestrator prompt also instructs them to decide autonomously.
    //
    // BOTH flags are Claude-CLI-only. A non-Claude harness (opencode/codex/cursor/
    // pi) rejects them: opencode prints its usage and EXITS 1 at spawn (every Team
    // slot dies at ~0s with no diagnostic). So gate each on the capability that
    // owns its flag family — `acceptsPermissionMode` (already false for claude-yolo
    // AND every non-Claude harness) for --permission-mode, and `injectsClaudeMcpConfig`
    // for --disallowedTools (same gate as the sibling jobTeamArgs / remote-tools
    // deny below). Non-Claude harnesses convey autonomy through their own
    // executionContribution instead (opencode: `--agent build --auto`).
    const autonomousPermissionArgs =
      caps.acceptsPermissionMode ? ['--permission-mode', 'acceptEdits'] : [];
    const autonomousDisallowArgs =
      caps.injectsClaudeMcpConfig ? ['--disallowedTools', 'AskUserQuestion'] : [];
    const autonomousArgs = (opts.autonomous || opts.scheduled)
      ? [...autonomousPermissionArgs, ...autonomousDisallowArgs]
      : [];
    // Job Team's MCP allowlist and AskUserQuestion denial use Claude-only argv
    // flags. Passing them to another harness makes its CLI reject the launch
    // before it can consume the already-bound kickoff prompt.
    const durableJobTeam = isDurableCoordination(opts.coordinationMode);
    const claudeJobTeamPolicy = durableJobTeam && caps.injectsClaudeMcpConfig;
    const jobTeamAllow = durableJobTeam
      ? [
          'mcp__zcc-inbox__execution.snapshot',
          'mcp__zcc-inbox__execution.source.list',
          'mcp__zcc-inbox__execution.source.read',
          'mcp__zcc-inbox__execution.plan.register',
          'mcp__zcc-inbox__execution.work.claim',
          'mcp__zcc-inbox__execution.work.assign',
          'mcp__zcc-inbox__execution.work.dispatch_ready',
          'mcp__zcc-inbox__execution.work.complete',
          'mcp__zcc-inbox__execution.work.fail',
          'mcp__zcc-inbox__execution.work.block',
          'mcp__zcc-inbox__execution.work.answer',
          'mcp__zcc-inbox__execution.work.release',
          'mcp__zcc-inbox__execution.work.retry',
          'mcp__zcc-inbox__execution.worker.respawn',
          ...(opts.cohort?.role === 'orchestrator' ? ['mcp__zcc-inbox__execution.worker.review'] : []),
          'mcp__zcc-inbox__execution.work.heartbeat',
          'mcp__zcc-inbox__execution.delivery.pull',
          'mcp__zcc-inbox__execution.delivery.ack',
          'mcp__zcc-inbox__execution.event',
          'mcp__zcc-inbox__execution.complete'
      ]
      : [];
    const jobTeamArgs = claudeJobTeamPolicy
      ? ['--disallowedTools', 'AskUserQuestion']
      : [];
    // Exact-file plan-authoring grant (`//` = absolute in Claude permission rules).
    // Deny rules still win over this allow, so it never widens persona/managed policy.
    // Every path is checked on its own; an unsafe entry is dropped, never widened.
    const authoredPlanAllow = claudeJobTeamPolicy
      ? (opts.authoredPlanPaths ?? [])
          .filter((path) => typeof path === 'string' && isAbsolute(path)
            && !/[(),*?\[\]]/.test(path)
            && !path.split(/[\\/]/).includes('..'))
          .map((path) => `Edit(/${path})`)
      : [];
    // Codex supports native MCP approval configuration via `-c`. Keep ordinary
    // sessions on their configured on-request policy; durable Job Teams get only
    // the same safe tools Claude already receives. The explicit Trust-all switch
    // is intentionally broader and maps to Codex's server-wide approval mode.
    const mcpApprovalArgs = !mcpServerUrl
      ? []
      : trustAllZcc
        ? provider.mcpApprovalArgs(effectiveProfile, { defaultToolsApprovalMode: 'approve' })
        : durableJobTeam
          ? provider.mcpApprovalArgs(effectiveProfile, {
              tools: [...narrowInboxAllow, ...jobTeamAllow]
                .map((tool) => tool.replace(/^mcp__zcc-inbox__/, ''))
            })
          : [];
    // Precedence order (lowest → highest):
    //   base profile args → AppConfig globals (already in `args`)
    //   → claudeMcpArgs → providerMcpArgs → providerGuidanceArgs → providerHookArgs
    //   → projectSettings → PERSONA → autonomousArgs → lifecycle args → extraArgs
    // providerMcpArgs + providerGuidanceArgs + providerHookArgs sit with the MCP/
    // guidance/hook layer (right after claudeMcpArgs); they're non-empty only for a
    // provider whose CLI carries those as args (codex), and empty for claude (which
    // uses the file path + --append-system-prompt + --settings above) — so at most
    // one delivery path is ever active. Registration lifecycle args (near the end)
    // are Claude's `--settings` block, distinct from codex's provider hook args.
    // autonomousArgs sits right before lifecycle args so its `--permission-mode acceptEdits` wins over
    // any persona/project permissionMode (claude CLI: last occurrence wins).
    // --disallowedTools can come from persona.deniedTools, projectSettings.deniedTools,
    // autonomousArgs' `AskUserQuestion` suppression, AND per-tab extraArgs — fold
    // every occurrence into one union (same rationale as mergeAllowedTools above).
    // Remote-tools native-fs/shell deny is Claude-only (`--disallowedTools`); Cursor
    // and other CLIs reject that flag (`unknown option`). Gate on the same
    // injectsClaudeMcpConfig cap that already owns `--mcp-config` / inbox allow.
    const fullArgs = mergeDisallowedTools(
      mergeAllowedTools(
        [
          ...args,
          ...(!suppressModelForRole && !modelTarget.structuredSelected ? (modelTarget.contribution.args ?? []) : []),
          ...sessionIdArgs,
          ...nativeMintArgs,
          ...claudeMcpArgs,
          ...(pluginInstructionText ? provider.pluginInstructionArgs(effectiveProfile, pluginInstructionText) : []),
           ...(providerIntegration.mcpArgs ?? []),
          ...mcpApprovalArgs,
           ...(providerIntegration.guidanceArgs ?? []),
           ...(providerIntegration.hookArgs ?? []),
          ...(seatPluginInstall?.args ?? nativeToolGateDir?.args ?? []),
           ...(providerIntegration.authArgs ?? []),
          ...psArgs,
          ...personaArgs,
          ...(!suppressModelForRole && modelTarget.structuredSelected ? (modelTarget.contribution.args ?? []) : []),
          ...(roleTarget.contribution.args ?? []),
          ...(execution.contribution.args ?? []),
          ...autonomousArgs,
          ...jobTeamArgs,
           ...lifecycleContribution.args,
          ...(automatedClaude?.args ?? []),
          ...cleanedExtra
        ],
        [...inboxAllow, ...(claudeJobTeamPolicy ? jobTeamAllow : []), ...authoredPlanAllow]
      ),
      opts.remoteToolProxy && caps.injectsClaudeMcpConfig
        ? [...REMOTE_TOOL_PROXY_DISALLOWED_TOOLS]
        : []
    );
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      TERM: 'xterm-256color',
      // Server-bound control-plane identity. The id alone is advisory; this MAC
      // proves main minted the identity for this exact session. It cannot mint a
      // sibling/orchestrator credential because main keeps the boot secret.
      ZCC_SESSION_ID: sessionId,
      ZCC_SESSION_TOKEN: sessionCredential
    };
    // Project/thread hints come only from the main-authorized spawn context. An
    // ambient value inherited from a parent session is dropped first so this
    // session never reports another session's thread.
    clearInheritedSessionIdentity(env);
    Object.assign(env, sessionIdentityEnv({ projectId: opts.projectId, threadId: opts.threadId }));
    // Finder/Dock and the electron-vite sandbox omit `~/.local/bin`. node-pty
    // `posix_spawnp` does not always honor env PATH the way `execFile` does,
    // so we also resolve the harness basename against the augmented PATH.
    env.PATH = augmentPath(env.PATH ?? process.env.PATH);
    // A seat harness with a private config home (Grok Build) points at it.
    if (seatPluginInstall?.env) Object.assign(env, seatPluginInstall.env);
    // Squad seat shims (#675) go first, so a denied command resolves to its shim.
    if (seat?.shimDir) env.PATH = shimFirstPath(seat.shimDir, env.PATH);
    // Drop Claude Code's own nested-session markers before they reach a claude
    // WE spawn. When ZCC itself runs inside a Claude session (e.g. `npm run dev`
    // from a Claude shell), `...process.env` above carries CLAUDECODE /
    // CLAUDE_CODE_SESSION_ID / … into the child, which then behaves as a NESTED
    // child session and writes no interactive transcript — silently breaking
    // every transcript-derived feature (Slack answer-relay, idle-triage, close
    // summaries). A Finder-launched app has a clean env, so this only bites in
    // dev, but sanitizing at the source removes the footgun for good. See
    // stripInheritedClaudeSession.
    stripInheritedClaudeSession(env);
    // Same footgun for Zana's own per-session callback URLs: an app launched from
    // a Zana tab inherits that tab's ZCC_MCP_URL / hook URLs. A harness that does
    // not re-set a key below (codex wires MCP via `-c`, not ZCC_MCP_URL) would
    // otherwise call back into the PARENT session's route, which is not bound to
    // this session's execution. Every key this launch owns is re-set later.
    stripInheritedSessionCallbacks(env);
    ensureInteractiveTerminalEnv(env);
    // Per-harness auth env override: merge AFTER stripInheritedClaudeSession (it
    // touches only CLAUDE* session markers, never our auth vars) and AFTER the
    // ambient `...process.env` copy, so a stored gateway/token deliberately WINS
    // over any ambient value for that family (the operator asked for this
    // endpoint). Empty when nothing is stored, so the ambient env is untouched.
    if (providerIntegration.authEnv) {
      Object.assign(env, providerIntegration.authEnv);
    }
    // Per-harness MCP-via-env override (OpenCode's `OPENCODE_CONFIG_CONTENT`):
    // merge AFTER the ambient env copy so the launcher-owned zcc-inbox config wins,
    // and after the auth env (disjoint keys). Empty `{}` for every other provider,
    // so a claude/codex/cursor/pi/shell launch is byte-identical. This is the
    // env-var twin of the claude `ZCC_MCP_URL` set below (which claude
    // env-substitutes into its `--mcp-config` file) — OpenCode instead reads the
    // whole zcc-inbox server block from this var, deep-merged over its own config.
    Object.assign(env, providerIntegration.mcpEnv);
    // Point the provider's MCP-config file env var (OpenCode's `OPENCODE_CONFIG`)
    // at the per-session file we wrote above — the clobber-proof channel. Set
    // AFTER mcpEnv (disjoint var), and only when the file actually landed. The
    // key name comes from the provider (Rule 6), so core stays literal-free.
    if (mcpConfigFileEnvVar && mcpConfigFilePath) {
      env[mcpConfigFileEnvVar] = mcpConfigFilePath;
    }
    if (launchEnv) Object.assign(env, launchEnv);
    // Per-session V8 heap ceiling: bound a runaway claude (and its subagent
    // node subtree, which inherits NODE_OPTIONS) so it aborts its own turn at
    // the ceiling instead of growing until the OS memory-pressure killer takes
    // the whole app down. Claude-family only — a plain shell has no node heap to
    // bound, and forcing the flag on every `node` it runs would be surprising.
    applyHeapCeiling(env, caps.injectsClaudeMcpConfig, opts.config);
    if (caps.injectsClaudeMcpConfig) {
      // Pre-trust the workspace so a claude WE spawn never blocks on the
      // interactive "Do you trust the files in this folder?" dialog. Every cwd
      // we launch into is a path main already realpath-confined against a
      // registered project (Rule 1/2), so the folder is trusted by
      // construction — the dialog would only ever stall an otherwise-authorized
      // agent (and headless/scheduled runs have no one to answer it). This
      // suppresses ONLY the folder-trust prompt; tool-permission gating
      // (permissionMode / --allowedTools / the Overseer hook) is unaffected.
      // Claude-family only — a plain shell has no such dialog.
      env.CLAUDE_CODE_TRUST_ALL_WORKSPACES = '1';
    }
    Object.assign(env, lifecycleContribution.env);
    // Last, so no ambient or stored value can redirect an isolated run's config dir.
    if (automatedClaude) Object.assign(env, automatedClaude.env);
    if (mcpConfigPath && mcpServerUrl) {
      // Claude env-substitutes `${ZCC_MCP_URL}` into its `--mcp-config` file at
      // spawn. (codex bakes the same URL directly into `providerMcpArgs` instead,
      // so it needs no env var here.)
      env.ZCC_MCP_URL = mcpServerUrl;
    }
    // tmux persistence (opt-in, Phase 2): back the session with a tmux session
    // so it survives an app restart and can be re-attached. We only WRAP the
    // command — node-pty stays the client, so onData/write/resize/coalescing/
    // the live-cap are all unchanged, and env still injects (the tmux pane's
    // child inherits it). Gated on: the scope covering LOCAL sessions ('all' —
    // 'remote' deliberately excludes local, the common case, since the extra
    // tmux server/client buys nothing for a session that never leaves the
    // box), tmux actually present (silently falls back to a plain spawn
    // otherwise — never an error), and NOT a scheduled/unrelated headless run
    // (those are short-lived/auto-closed, so persistence buys nothing and would
    // leak tmux servers). Addressable Team workers are lifecycle-managed and
    // survive for startup reconciliation. `new-session -A -s cc-<id>` attaches
    // if the session exists (restore re-attach) or creates it.
    const wantsTmux =
      opts.config.tmuxScope === 'all' &&
      !opts.scheduled &&
      (!opts.headless || opts.cohort?.role === 'worker') &&
      isTmuxAvailable();
    // Session-scoped vars must be handed to tmux via `new-session -e` — a tmux
    // pane inherits the SERVER-global env (snapshotted from the first session),
    // not this client's env, so without `-e` the 2nd+ agent would inherit the
    // 1st agent's hook URLs and mis-route its first-prompt / sub-agent hooks
    // (wrong card named, wrong card flipped to Delegating). Host/global env
    // (PATH, HOME, …) still inherits normally; only these per-session ZCC_*
    // vars need the override.
    const sessionEnv: Record<string, string | undefined> = {
      ...Object.fromEntries(SESSION_CALLBACK_ENV_KEYS.map((key) => [key, env[key]])),
      // OpenCode's inline MCP config carries the per-session zcc-inbox URL, so it's
      // session-scoped exactly like the ZCC_*_URL vars: without the `-e` override a
      // 2nd+ tmux-backed OpenCode agent would inherit the 1st's baked-in session URL
      // and mis-route its inbox callbacks. Undefined (omitted) for every non-OpenCode
      // launch. See providerMcpEnv above.
      OPENCODE_CONFIG_CONTENT: env.OPENCODE_CONFIG_CONTENT,
      // A tmux pane inherits the server's env, not this client's: hand the
      // isolated config dir over explicitly (omitted for every other launch).
      ...(automatedClaude ? automatedClaude.env : {}),
      // A tmux pane takes its PATH from the tmux server, so a Squad seat's shim-first PATH is handed over here.
      ...(seat?.shimDir ? { PATH: env.PATH } : {})
    };
    // The provider MCP-config-file env var (OpenCode's `OPENCODE_CONFIG`) is
    // session-scoped exactly like the vars above — its file carries this session's
    // own baked-in URL — so a tmux-backed 2nd+ agent needs the `-e` override too, or
    // it inherits the server-global (1st agent's) value and mis-routes. Absent
    // (unset key) for every non-file provider. The file itself is host-global on
    // disk, reachable by the tmux pane; only the path var needs forwarding.
    if (mcpConfigFileEnvVar) {
      sessionEnv[mcpConfigFileEnvVar] = env[mcpConfigFileEnvVar];
    }
    // Execution environment (WHERE it runs) — resolve, then wrap the inner launch
    // and rewrite the per-session callback env. `local` is the identity (both
    // no-ops), so a launch without `environment` is byte-identical to before this
    // seam existed (guarded by the golden-argv net). `sandbox` wraps the agent
    // process under an OS kernel sandbox; because the wrap sits INSIDE the tmux
    // wrap, the tmux server stays trusted infra while the agent subtree is
    // confined. Comms are unchanged for Tier 1 (rewriteCallbackEnv is identity —
    // a sandboxed process shares the host loopback), but the hook is applied here
    // so a future container/VM env (whose loopback ≠ host) plugs in with no caller
    // change.
    // `runtime-host` is internal-only. A renderer-provided value remains a local
    // launch unless the trusted main coordinator opts into the migration lane.
    const requestedEnvironment = opts.environment === 'runtime-host' ? 'local' : opts.environment;
    // This migration lane now covers every plain local profile. Tmux, remote SSH,
    // sandbox, and microVM stay on their dedicated compatibility backends until
    // their lifecycle/recovery contracts move to the host.
    const useRuntimeHost = opts.runtimeHost === true
      && !wantsTmux
      && !opts.remote
      && (requestedEnvironment === undefined || requestedEnvironment === 'local');
    // Seat files are host-local paths; a sandbox, container or microVM cannot see them.
    if (seat && requestedEnvironment !== undefined && requestedEnvironment !== 'local') {
      throw new Error("Squad seat contract can't be delivered in this execution environment. Run the seat locally.");
    }
    const execEnv = environmentFor(useRuntimeHost ? 'runtime-host' : requestedEnvironment);
    const envCtx: ExecEnvContext = {
      sessionId,
      projectId: opts.projectId,
      cwd: opts.cwd,
      extraWriteRoots: resolveAdditionalWorkspaceWriteRootsSync(opts.cwd),
      allowNetwork: !opts.sandboxDenyNetwork,
      // microVM advisory hints (re-authorized in the microVM builder — Rule 1);
      // ignored by local/sandbox.
      microVmImage: opts.microVmImage,
      microVmCpus: opts.microVmCpus,
      microVmMemoryMib: opts.microVmMemoryMib
    };
    // Windows: when the Claude command line would pass CreateProcess's limit (a
    // durable Squad orchestrator carries about 25 K before plugin instructions or
    // RULES), the system-prompt layers go to one 0600 file read through
    // `--append-system-prompt-file`. Other platforms and short launches keep argv as is.
    let launchArgs = fullArgs;
    if (process.platform === 'win32' && caps.injectsClaudeMcpConfig
      && windowsCommandLineLength(command, fullArgs) > CREATE_PROCESS_COMMAND_LINE_LIMIT
      && claudeSupportsAppendSystemPromptFile(command)) {
      const spill = spillSystemPromptLayers(fullArgs, (text) => this.writeSessionSystemPromptFile(sessionId, text));
      if (spill) {
        launchArgs = spill.args;
        // eslint-disable-next-line no-console
        console.info(`[pty] ${sessionId}: command line over the Windows limit; moved ${(fullArgs.length - spill.args.length) / 2 + 1} system-prompt layer(s), ${spill.text.length} chars, to a file`);
      }
    }
    const wrapped = execEnv.wrap({ command, args: launchArgs }, envCtx);
    // On Windows a `.cmd` shim would route the launch through cmd.exe and its
    // 8191-character cap: a trivial forwarder (`@"…\claude.exe" %*`) earlier
    // on PATH than the exe, or an npm/pnpm/yarn shim (`codex.cmd`, which runs
    // `node.exe <script> %*`). Run the program it runs instead, with the env
    // change the shim makes (pnpm's NODE_PATH). Identity off win32.
    const { env: shimEnv, ...direct } = windowsDirectLaunch(
      resolveHarnessCommand(wrapped.command, env.PATH),
      wrapped.args,
      process.platform,
      env
    );
    if (shimEnv) Object.assign(env, shimEnv);
    const inner = { ...wrapped, ...direct };
    const isolationStatus = execEnv.status(envCtx);
    // Callback-env rewrite: identity for local/sandbox (a sandboxed process shares
    // the host loopback, so the 127.0.0.1 callbacks resolve unchanged). Invoked
    // here so a future container/VM env — whose loopback ≠ the host's — plugs in
    // with no caller change. NOTE for that future env: `sessionEnv` (the tmux `-e`
    // overrides built above) is captured PRE-rewrite; a non-identity rewrite must
    // rebuild `sessionEnv` from `env` after this Object.assign, or tmux panes would
    // carry the un-rewritten URLs.
    // NOTE for a non-identity rewrite (async/VM env, below): `sessionEnv` (the
    // tmux `-e` overrides) is captured PRE-rewrite, but tmux is disabled for the
    // async path (a guest process has no host PID for tmux to wrap), so the
    // rewritten env only needs to reach the guest via `createSession`. We pass
    // the post-rewrite `sessionEnv` explicitly there.
    const rewrittenCallbackEnv = execEnv.rewriteCallbackEnv(
      Object.fromEntries(
        Object.entries(sessionEnv).filter(([, v]) => v !== undefined) as [string, string][]
      ),
      envCtx
    );
    Object.assign(env, rewrittenCallbackEnv);

    if (process.env.ZCC_DEBUG_YOLO_CAPTURE) {
      try {
        const dir = process.env.ZCC_DEBUG_YOLO_CAPTURE;
        mkdirSync(dir, { recursive: true });
        sweepStaleDiagnosticCaptures(dir);
        const file = join(dir, `${sessionId}.jsonl`);
        writeFileSync(file, `${JSON.stringify({
          event: 'spawn',
          at: Date.now(),
          command: inner.command,
          args: inner.args,
          cwd: opts.cwd,
          profile: opts.profile,
          personaId: opts.persona?.id,
          env: {
            PATH: env.PATH,
            HOME: env.HOME,
            TERM: env.TERM,
            ZCC_SESSION_ID: env.ZCC_SESSION_ID,
            OPENCODE_CONFIG_CONTENT: env.OPENCODE_CONFIG_CONTENT,
            // The MCP-config-file channel (OpenCode's `OPENCODE_CONFIG`): the path
            // var + the file we wrote, so a capture proves the clobber-proof channel
            // landed even when a shim has overwritten OPENCODE_CONFIG_CONTENT.
            ...(mcpConfigFileEnvVar ? { [mcpConfigFileEnvVar]: env[mcpConfigFileEnvVar] } : {}),
            mcpConfigFilePath
          }
        })}\n`, { mode: 0o600 });
        this.diagnosticFiles.set(sessionId, file);
      } catch {
        this.diagnosticFiles.delete(sessionId);
      }
    }

    // Session record, shared by both launch paths.
    const session: TerminalSession = {
      id: sessionId,
      capabilitySurface: {
        // hookBase gates the registry's tool-before-native veto descriptor, so it
        // tracks NATIVE-TOOL reachability (headless-independent), not just lifecycle:
        // codex rides nativeToolUrl, claude rides lifecycleBase's nativeTool hook.
        surface: 'pty', harness: registrationFor(effectiveProfile)?.id ?? effectiveProfile,
        headless: !!opts.headless, hookBase: provider.nativeToolGateViaConfigFile ? nativeToolGateWired : provider.nativeToolGateViaDirectory ? Boolean(nativeToolGateDir) : Boolean(nativeToolUrl || lifecycleBase)
      },
      projectId: opts.projectId,
      ...(opts.threadId ? { threadId: opts.threadId } : {}),
      // Title tracks the REQUESTED profile (matching the old titleFor(opts.profile)),
      // not the persona's effective baseProfile.
      title: opts.title ?? providerFor(opts.profile).title(opts.profile),
      profile: opts.profile,
      cwd: opts.cwd,
      // pid is set by the sync spawn below, or by attachExecutionSession once an
      // async backend (microVM/container) has booted its guest process.
      pid: undefined,
      // `starting` for an async handle-owning env (the VM is still booting — the
      // UI shows a "Preparing…" spinner and buffers input); `running` for the
      // sync path, byte-identical to before this branch existed.
      status: execEnv.createSession ? 'starting' : 'running',
      createdAt: Date.now(),
      extraArgs: opts.extraArgs,
      metadata,
      claudeSessionId,
      cliPlanIntent,
      ...nativeSessionFields(
        nativeConversationId
          ? registrationFor(opts.profile)?.nativeSessionPatch?.(nativeConversationId)
          : opts.resumeSessionId
            ? registrationFor(opts.profile)?.nativeSessionPatch?.(opts.resumeSessionId)
            : undefined
      ),
      headless: opts.headless || undefined,
      scheduled: opts.scheduled || undefined,
      inboxLevel: opts.scheduled ? opts.inboxLevel : undefined,
      personaId: opts.persona?.id,
      cohort: opts.cohort,
      worktree: opts.worktree,
      workspaceEnvironmentId: opts.workspaceEnvironmentId,
      // Record WHERE it runs + whether isolation is actually in force, so the
      // Agents board can badge a sandboxed session and surface an honest posture
      // when the kernel couldn't enforce it (warn-and-run). Omitted for a plain
      // local launch (the common case) to keep the record lean.
      environment: useRuntimeHost
        ? 'runtime-host'
        : requestedEnvironment && requestedEnvironment !== 'local'
          ? requestedEnvironment
          : undefined,
      isolationStatus: isolationStatus.isolated || isolationStatus.reason ? isolationStatus : undefined,
      remoteToolProxy: opts.remoteToolProxy || undefined
    };

    // ASYNC, HANDLE-OWNING ENV (microVM/container) — the backend boot is async
    // and the SDK owns the guest process, so there is no `{command,args}` to
    // hand node-pty. Register the session immediately in `starting` with a
    // deferred handle (buffers `write`s until the guest is up), broadcast it so
    // the tab lights up with a spinner, then boot the backend in the background
    // and swap in the real ExecutionSession when ready (see attachExecutionSession).
    // create() itself STAYS synchronous — no caller pays the boot latency.
    if (execEnv.createSession) {
      const deferred = new DeferredExecSession();
      this.setLive(session.id, { session, proc: deferred });
      this.emit('sessionUpdated', session);
      void this.attachExecutionSession(session, execEnv, inner, envCtx, rewrittenCallbackEnv, env, opts, caps);
      return session;
    }

    // SYNC ENV (local / sandbox, optionally tmux-wrapped) — byte-identical to
    // before the async branch existed (guarded by the golden-argv net).
    // tmux relays the whole `new-session … -- <cmd> <args>` invocation to its
    // server by packing the argv into a libevent imsg capped at MAX_IMSGSIZE
    // (16 KiB). A launch whose argv is large — a durable Job Team coordinator
    // carries a multi-KiB `--append-system-prompt` + `--settings` JSON + the
    // initial-prompt positional — overflows that cap, so tmux exits 1 printing
    // "command too long" and the inner child is NEVER spawned (the live symptom:
    // orchestrator never boots → no plan registered → run stuck at 0 work units).
    // node-pty's own direct spawn is bounded by ARG_MAX (~256 KiB on macOS), far
    // above any prompt we emit, so when the tmux-wrapped command would breach the
    // imsg budget we fall back to a plain (non-restore-backed) spawn: launching
    // correctly beats tmux restore-backing for the rare oversized session.
    // Identity rides a 0600 env file the pane sources then deletes, never `-e`.
    let identityEnvFile: string | undefined;
    if (wantsTmux) {
      try {
        identityEnvFile = sessionEnvFilePath(sessionId);
      } catch (err) {
        console.warn(`[pty] session ${sessionId}: identity env dir unavailable; spawning without tmux:`, err);
      }
    }
    const tmuxEnv = withBlankedSessionCallbacks(sessionEnv);
    const tmuxBytes = (cmd: { command: string; args: string[] }) =>
      Buffer.byteLength([cmd.command, ...cmd.args].join(' '), 'utf8');
    let prospectiveTmux = identityEnvFile
      ? buildLocalTmuxCommand(sessionId, inner.command, inner.args, tmuxEnv, identityEnvFile)
      : undefined;
    // Conservative bound below MAX_IMSGSIZE (16384) minus tmux's per-arg framing
    // and imsg header; empirically a serialized argv ~16 KiB is rejected while
    // ~15.7 KiB is accepted.
    const TMUX_IMSG_SAFE_BYTES = 15_000;
    let tmuxCommandBytes = prospectiveTmux ? tmuxBytes(prospectiveTmux) : 0;
    // An oversized launch (plugin instructions can add up to 16 KB to one argument) keeps its
    // restore backing: the 0600 env file the pane already sources carries the command and args.
    let spillArgv: string[] | undefined;
    if (prospectiveTmux && identityEnvFile && tmuxCommandBytes >= TMUX_IMSG_SAFE_BYTES) {
      const spilled = buildLocalTmuxCommand(sessionId, inner.command, inner.args, tmuxEnv, identityEnvFile, true);
      if (tmuxBytes(spilled) < TMUX_IMSG_SAFE_BYTES) {
        prospectiveTmux = spilled;
        spillArgv = [inner.command, ...inner.args];
        tmuxCommandBytes = tmuxBytes(spilled);
      }
    }
    let useTmux = !!prospectiveTmux && tmuxCommandBytes < TMUX_IMSG_SAFE_BYTES;
    if (prospectiveTmux && !useTmux) {
      console.warn(
        `[pty] session ${sessionId}: tmux wrapper skipped — command ${tmuxCommandBytes}B ` +
          `exceeds imsg-safe budget ${TMUX_IMSG_SAFE_BYTES}B; spawning directly (no restore backing).`
      );
    }
    if (useTmux && identityEnvFile) {
      try {
        writeSessionEnvFile(
          sessionId,
          {
            ...Object.fromEntries(SESSION_IDENTITY_ENV_KEYS.map((key) => [key, env[key]])),
            // tmux ignores `-e PATH` for the pane (proved on tmux 3.8), so the pane also sources the seat PATH from this file.
            ...(seat?.shimDir ? { PATH: env.PATH } : {})
          },
          spillArgv
        );
        this.sessionEnvFiles.set(sessionId, identityEnvFile);
      } catch (err) {
        console.warn(`[pty] session ${sessionId}: writing ${identityEnvFile} failed; spawning without tmux:`, err);
        useTmux = false;
      }
    }
    const spawnCmd = useTmux && prospectiveTmux
      ? prospectiveTmux
      : opts.scheduled && process.platform !== 'win32'
      ? this.scheduledSupervisor(inner.command, inner.args)
      : inner;
    // Fail with the limit named, not cmd.exe's bare "The command line is too
    // long." in an exited terminal. No-op off win32.
    assertWindowsCommandLineFits(spawnCmd.command, spawnCmd.args);
    (this.hostServices.prepareNativePty ?? ensureNodePtySpawnHelperExecutable)();
    const proc = pty.spawn(spawnCmd.command, spawnCmd.args, {
      name: 'xterm-256color',
      cols: opts.cols,
      rows: opts.rows,
      cwd: opts.cwd,
      env
    });
    session.pid = proc.pid;

    this.setLive(session.id, {
      session,
      proc,
      localTmuxBacked: useTmux || undefined,
      // A restored conversation may bring back an unsent prompt we never saw. Harness-neutral:
      // the caller's resume options, or any provider/extraArgs signal that pins an existing
      // session (`callerPinsSession`; a pinned id is treated as a restore, failing closed).
      inputDirty: Boolean(opts.resume || callerPinsSession) || undefined,
    });
    // Broadcast every newly-created session so scheduler-spawned tabs (which
    // bypass the renderer's create() return path) still light up the tab strip.
    this.emit('sessionUpdated', session);
    this.wireSessionIo(session, proc, opts, caps);
    this.surfaceLaunchWarnings(session, opts.persona?.id, launchWarnings);

    return session;
  }

  /**
   * Wire a live process's I/O into the session: output buffering, the optional
   * autonomous-capture tee, persona `initialPrompt` injection, and the exit
   * finalizer. Shared by the sync `pty.spawn` path and the async
   * {@link attachExecutionSession} path so both a real `pty.IPty` and an
   * {@link ExecutionSession} are driven identically. `proc` is the union type;
   * only the surface both share is touched.
   */
  private wireSessionIo(
    session: TerminalSession,
    proc: pty.IPty | ExecutionSession,
    opts: {
      autonomous?: boolean;
      persona?: Persona;
      scheduled?: boolean;
      resume?: boolean;
      suppressPersonaInitialPrompt?: boolean;
      openingPrompt?: string;
    },
    caps: { injectsClaudeMcpConfig: boolean }
  ): void {
    let pasteModeTail = '';
    proc.onData((data) => {
      this.bufferData(session.id, data);
      // Applications that opt into bracketed paste emit these standard terminal
      // mode controls. Remember the current mode so an injected multi-line
      // assignment is delivered like a real terminal paste, not as a sequence
      // of newline keypresses. The prompt's Return stays outside the envelope.
      const live = this.live.get(session.id);
      if (live?.proc === proc) {
        const output = pasteModeTail + data;
        // Mode controls are eight characters. Keep only an incomplete control
        // across output chunks, and apply complete controls in stream order.
        pasteModeTail = output.slice(-7);
        for (const match of output.matchAll(/\x1b\[\?2004([hl])/g)) {
          live.bracketedPasteEnabled = match[1] === 'h';
        }
      }
    });
    const diagnosticFile = this.diagnosticFiles.get(session.id);
    if (diagnosticFile) {
      proc.onData((data: string) => {
        try {
          appendFileSync(diagnosticFile, `${JSON.stringify({ event: 'data', at: Date.now(), data })}\n`);
        } catch {
          /* best-effort */
        }
      });
    }
    // Persona initialPrompt: when a persona declares an opening prompt AND this
    // is an interactive claude-family spawn (not scheduled — the scheduler
    // delivers prompts as positional argv for non-interactive runs), write the
    // prompt to the pty after the first data event (the agent's ready signal).
    // This mirrors how the scheduler fires non-interactive prompts, but as a pty
    // write so interactive sessions can actually run it.
    if (opts.persona?.initialPrompt && caps.injectsClaudeMcpConfig && !opts.scheduled && !opts.suppressPersonaInitialPrompt) {
      let promptWritten = false;
      const writePrompt = () => {
        if (promptWritten) return;
        promptWritten = true;
        // Write on next tick so the agent is fully ready. The scheduler-style
        // positional argv would have landed before the agent starts; for
        // interactive we wait for first data (the welcome banner) then inject.
        setTimeout(() => {
          const live = this.live.get(session.id);
          if (live && opts.persona?.initialPrompt) {
            live.proc.write(`${opts.persona.initialPrompt}\r`);
          }
        }, 100);
      };
      proc.onData(writePrompt);
    }
    if (opts.openingPrompt && !opts.scheduled && !opts.resume) {
      this.scheduleStdinOpeningPrompt(session.id, opts.openingPrompt, proc, providerFor(session.profile).stdinReadyMarker);
    }
    proc.onExit((event) => {
      const { exitCode } = event;
      const signal = 'signal' in event && typeof event.signal === 'number' ? event.signal : undefined;
      // A launcher-initiated close (auto-close Stop hook) reports as a clean
      // exit so the scheduler logs the run as success, not a kill-signal error.
      const expected = this.expectedClose.delete(session.id);
      const reportedExitCode = expected ? 0 : exitCode;
      if (diagnosticFile) {
        try {
          appendFileSync(diagnosticFile, `${JSON.stringify({ event: 'exit', at: Date.now(), exitCode: reportedExitCode, signal })}\n`);
        } catch {
          /* best-effort */
        }
      }
      this.finalizeExit(session.id, reportedExitCode, signal);
    });
  }

  /**
   * Boot an async, handle-owning execution environment (microVM/container) and
   * attach its {@link ExecutionSession} as the session's `proc`. Runs in the
   * background off {@link create} so no caller pays the VM-boot / image-pull
   * latency; the session already exists in `starting` with a
   * {@link DeferredExecSession} buffering any input the user/reply sends.
   *
   * On success: swap the real handle in, flush buffered input, wire I/O, stamp
   * the pid, flip to `running`, broadcast. On failure: FAIL-CLOSED — finalize
   * the session with a non-zero exit so the UI surfaces an honest error rather
   * than silently falling back to an unisolated local spawn (design §5).
   */
  private async attachExecutionSession(
    session: TerminalSession,
    execEnv: ReturnType<typeof environmentFor>,
    inner: { command: string; args: string[] },
    envCtx: ExecEnvContext,
    sessionEnv: Record<string, string>,
    spawnEnv: Record<string, string>,
    opts: { autonomous?: boolean; persona?: Persona; scheduled?: boolean; resume?: boolean; cols: number; rows: number; openingPrompt?: string },
    caps: { injectsClaudeMcpConfig: boolean }
  ): Promise<void> {
    let exec: ExecutionSession;
    try {
      // createSession is present (checked by the caller); assert for the type.
      exec = await execEnv.createSession!(inner, {
        ...envCtx,
        cols: opts.cols,
        rows: opts.rows,
          sessionEnv,
          spawnEnv
      });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`[pty] createSession for ${session.id} failed:`, err);
      const live = this.live.get(session.id);
      // The session may have been closed while the backend was booting.
      if (!live) return;
      // Surface an honest failure line in the terminal, then fail-closed.
      const reason = err instanceof Error ? err.message : String(err);
      this.startupFailures.set(session.id, reason);
      this.bufferData(
        session.id,
        `\r\n\x1b[31m[zcc] isolated environment failed to start: ${reason}\x1b[0m\r\n`
      );
      this.finalizeExit(session.id, 1);
      return;
    }
    const live = this.live.get(session.id);
    if (!live) {
      // Closed mid-boot — tear the freshly-booted guest down immediately.
      try {
        exec.kill();
      } catch {
        /* best-effort */
      }
      return;
    }
    // Swap the deferred handle for the real one, then flush any input buffered
    // while the guest was booting (in submit order).
    const deferred = live.proc;
    live.proc = exec;
    live.session.pid = exec.pid;
    live.session.status = 'running';
    if (deferred instanceof DeferredExecSession) deferred.drainInto(exec);
    this.wireSessionIo(session, exec, opts, caps);
    this.emit('sessionUpdated', session);
  }

  /**
   * Shared teardown for a session whose process has ended (or vanished). Flushes
   * the buffered output tail BEFORE the `exit` event — otherwise a burst that
   * landed right as the process exited would be dropped on the floor — then
   * marks the session exited, emits `exit`, and drops it from the live map so
   * its cap slot frees immediately. Idempotent: a no-op once the session is
   * gone, so the onExit callback and {@link reapDeadSessions} can't double-fire.
   */
  private finalizeExit(sessionId: string, exitCode: number, signal?: number): void {
    this.stdinOpeningPromptCleanup.get(sessionId)?.();
    this.flushData(sessionId);
    const live = this.live.get(sessionId);
    // Diagnose an opaque non-zero exit from the retained output tail BEFORE the
    // backlog is dropped. A provider may turn a bare exit code into a specific,
    // actionable message (OpenCode exit-64 = a pinned model gone from the gateway).
    // Emit it as a terminal `data` event so the renderer shows it inline, ahead of
    // `exit`. Read the backlog first — clearDataBuffer() deletes it. Keep the
    // explanation to forward on the `exit` event too, so a Team slot's FAILED
    // reconcile can record WHY it died instead of a generic detail-less line.
    let explanation: string | undefined;
    if (live && exitCode !== 0) {
      const provider = providerFor(live.session.profile);
      explanation = provider.explainUnexpectedExit?.(
        live.session.profile,
        exitCode,
        this.getBacklog(sessionId)
      );
      if (explanation) this.emit('data', sessionId, `\r\n\x1b[31m${explanation}\x1b[0m\r\n`);
    }
    this.clearDataBuffer(sessionId);
    this.diagnosticFiles.delete(sessionId);
    // Unlink the tmux identity env file if the pane never consumed it.
    const envFile = this.sessionEnvFiles.get(sessionId);
    if (envFile) {
      this.sessionEnvFiles.delete(sessionId);
      try {
        unlinkSync(envFile);
      } catch {
        /* best-effort — the pane already consumed it */
      }
    }
    this.releaseAutomatedConfigDir(sessionId);
    // Unlink this session's provider MCP config file (OpenCode's `OPENCODE_CONFIG`),
    // if we wrote one. Best-effort; a crash orphan is swept by age on next write.
    const mcpConfigFile = this.sessionMcpConfigFiles.get(sessionId);
    if (mcpConfigFile) {
      this.sessionMcpConfigFiles.delete(sessionId);
      try {
        unlinkSync(mcpConfigFile);
      } catch {
        /* best-effort — already gone or swept */
      }
    }
    const systemPromptFile = this.sessionSystemPromptFiles.get(sessionId);
    if (systemPromptFile) {
      this.sessionSystemPromptFiles.delete(sessionId);
      try {
        unlinkSync(systemPromptFile);
      } catch {
        /* best-effort — already gone or swept */
      }
    }
    const instructionsFile = this.sessionInstructionFiles.get(sessionId);
    if (instructionsFile) {
      this.sessionInstructionFiles.delete(sessionId);
      try {
        unlinkSync(instructionsFile);
      } catch {
        /* best-effort — already gone or swept */
      }
    }
    const gateFile = this.sessionNativeToolGateFiles.get(sessionId);
    if (gateFile) {
      this.sessionNativeToolGateFiles.delete(sessionId);
      try {
        unlinkSync(gateFile);
      } catch {
        /* best-effort — already gone or swept */
      }
    }
    const gateDir = this.sessionNativeToolGateDirs.get(sessionId);
    if (gateDir) {
      this.sessionNativeToolGateDirs.delete(sessionId);
      try {
        rmSync(gateDir, { recursive: true, force: true });
      } catch {
        /* best-effort — already gone or swept */
      }
    }
    this.releaseSeatSpawn(sessionId);
    if (!live) return;
    if (live.session.status === 'running') this.startupFailures.delete(sessionId);
    live.session.status = 'exited';
    live.session.exitCode = exitCode;
    // Trailing args are additive (plain EventEmitter): existing `(id, code)`
    // listeners ignore them; the Team lifecycle integration consumes them.
    const origin = live.closeRequested ? 'requested' : live.localTmuxBacked ? 'local-tmux' : undefined;
    this.emit('exit', sessionId, exitCode, signal ?? null, explanation ?? null, origin);
    this.rememberExited(live.session);
    // A remote agent that ignores SIGHUP survives the local ssh proxy dying, so a
    // DROPPED-LINK exit (no explicit close ran) would otherwise orphan it — the
    // headless case that has no tmux to reattach and no close() to reap. Reap by
    // PID here as the catch-all. Idempotent (the flag makes a prior close()/
    // closeExpected() reap a no-op); a still-reattaching session never reaches
    // finalize, so this only fires once the session is genuinely ending.
    this.maybeReapRemote(live);
    this.live.delete(sessionId);
    // Release node-pty's master /dev/ptmx fd. On a normal `onExit`, node-pty's
    // own socket-close path already frees it — but reapDeadSessions() finalizes
    // sessions whose `onExit` was LOST (child reaped across sleep/wake), and for
    // those the master fd is still open and would otherwise leak for the life of
    // the process. macOS caps PTYs at kern.tty.ptmx_max (default 511); a slow
    // leak here eventually makes EVERY new pty.spawn throw the misleading
    // "posix_spawnp failed." (node-pty reports a failed posix_openpt() with that
    // same message). destroy() is idempotent + caught on Unix, so it's a harmless
    // no-op on the normal path and the load-bearing cleanup on the reap path.
    // On Windows destroy() is `kill()`, which closes the pseudoconsole again: it
    // is NOT a no-op after close()/terminatePtyProcessTree already released the
    // pty, and a second native close corrupts the heap (node-pty#983, exit code
    // 0xC0000374). So it is skipped for a pty that was already killed.
    // `destroy()` lives on the concrete Unix/Windows terminal, not the public
    // `IPty` type — reach for it defensively so a node-pty version without it
    // is a no-op rather than a type error.
    const disposable = live.proc as pty.IPty & { destroy?: () => void };
    try {
      if (!windowsPtyAlreadyKilled(disposable)) disposable.destroy?.();
    } catch {
      /* socket already torn down (normal exit) — nothing to release */
    }
  }

  /**
   * Sweep live sessions for any whose OS process has already exited without
   * node-pty delivering an `onExit`. Observed after the machine sleeps/wakes:
   * the child gets reaped by the OS but the pty's exit event is lost, leaving
   * the session pinned `running` forever — a zombie that holds a live-session
   * slot AND a scheduler concurrency slot indefinitely (the scheduler's overlap
   * and concurrency-cap guards read liveness from here, so enough zombies
   * deadlock every schedule with "previous run still active" / "concurrency-cap"
   * skips). Probes each pid with signal `0` (sends nothing — just an
   * existence + permission check) and finalizes the ones that are gone via the
   * same path as a clean exit. Returns the reaped session ids. Cheap enough to
   * call on demand before a liveness-sensitive decision.
   */
  reapDeadSessions(): string[] {
    const dead: string[] = [];
    for (const [id, live] of this.live) {
      if (live.session.status === 'exited') continue; // already torn down
      const pid = live.session.pid;
      if (pid === undefined) continue; // nothing to probe — leave it alone
      try {
        process.kill(pid, 0);
      } catch (err) {
        // ESRCH: no such process → it's gone, reap it. EPERM: alive but owned
        // by another uid (pid reused) → treat as alive, do NOT reap.
        if ((err as NodeJS.ErrnoException).code === 'ESRCH') dead.push(id);
      }
    }
    // Finalize after the scan so we don't mutate `this.live` mid-iteration.
    // -1 marks an unclean disappearance (vs a real exit code), so the
    // scheduler records the interrupted run as an error rather than success.
    for (const id of dead) this.finalizeExit(id, -1);
    return dead;
  }

  /**
   * Spawn a local `ssh` subprocess that allocates a PTY on the remote host
   * (`-t`) and runs either the user's login shell or a claude CLI session.
   *
   * For Claude profiles we apply the same global and per-project flag layers
   * as local spawns. Remote lifecycle callbacks and opt-in MCP use the SSH
   * reverse tunnel to reach the local listener.
   */
  private createRemote(opts: {
    /** Main coordinator-owned identity, allocated before authorization/commit. */
    preallocatedSessionId?: string;
    projectId: string;
    /** MAIN-only thread binding for this session; never read from renderer input. */
    threadId?: string;
    profile: LaunchProfileId;
    cwd: string;
    cols: number;
    rows: number;
    config: AppConfig;
    projectSettings?: ProjectSettings;
    harnessRouting?: HarnessModelRoutingV1;
    /** See {@link create}'s `authorizedModel` — reaches the remote argv verbatim. */
    authorizedModel?: AuthorizedModelTarget;
    extraArgs?: string[];
    /**
     * Provider-native EXACT-session resume target. Threaded into remote
     * `resolveLaunch` so Pi/Grok/Cursor `--session` / `--resume <uuid>` match
     * the local create() path.
     */
    resumeSessionId?: string;
    title?: string;
    remote: ProjectRemote;
    persona?: Persona;
    /** See {@link create}'s `skillSettings`. */
    skillSettings?: SkillSettings;
    headless?: boolean;
    scheduled?: boolean;
    autoCloseOnFinish?: boolean;
    inboxLevel?: InboxNotifyLevel;
    /** See {@link create}'s `autonomous` — forces acceptEdits + AskUserQuestion deny. */
    autonomous?: boolean;
    cohort?: SessionCohort;
    /**
     * Wake-from-sleep reconnect: the ORIGINAL session id of a remote tab whose
     * local `ssh` proxy died when the machine slept. We name the remote tmux
     * session `cc-<reconnectTmuxId>` so `tmux new -A -s` RE-ATTACHES the live
     * agent that's still running detached on the box (attach-or-create). The NEW
     * local pty always gets a fresh `sessionId` (below) so a late `onExit` from
     * the dead proxy can't finalize this replacement. Ignored unless it's a
     * valid UUID (renderer-supplied → untrusted; it flows into the tmux command
     * string, so a non-UUID could otherwise inject shell metacharacters).
     */
    reconnectTmuxId?: string;
    /**
     * Fold `--continue` into the remote claude argv. Set on reconnect so that if
     * the remote tmux session is GONE (tmux create-fresh branch — box rebooted,
     * or persistence was off), the fresh pane resumes the prior conversation from
     * the on-disk transcript instead of starting cold. No-op for shell profiles.
     */
    resume?: boolean;
    /**
     * See {@link create}'s `openingPrompt`. Typed after first remote output.
     * Reconnect re-attach must not replay it (bindRemoteProc is reused without this).
     */
    openingPrompt?: string;
    /**
     * See {@link create}'s `nativeToolPolicyRequired`. The remote veto rides the
     * reverse-tunnelled /hook/nativetool route; when set and that route is
     * unreachable the remote spawn is REFUSED (fail-closed, OBL-018). Absent →
     * treated as `true` so an older caller cannot open a fail-open window.
     */
    nativeToolPolicyRequired?: boolean;
    /** See {@link create}'s `squadSeat`. The seat plugin is delivered to the remote host over ssh stdin (#804). */
    squadSeat?: true;
  }): TerminalSession {
    const { remote } = opts;
    // The session record is consumed by the renderer for remote file drops. It
    // must name the remote login directory, not the local placeholder project
    // directory that createTerminalConfined passes through as opts.cwd.
    const remoteCwd = remote.remotePath || opts.config.remoteDefaultPath || '';
    // Same live-session cap as the local path — a remote ssh pty is still a
    // local subprocess + fd held in this.live, so it counts identically.
    this.assertCapacity(opts.config);
    // Defense in depth: addRemoteProject already rejects leading-dash values,
    // but reject again here so a hand-edited projects.json can't smuggle
    // `-oProxyCommand=...` into ssh's argv as a flag.
    if (remote.host.startsWith('-')) throw new Error(`refusing ssh host starting with '-': ${remote.host}`);
    if (remote.user && remote.user.startsWith('-')) throw new Error(`refusing ssh user starting with '-': ${remote.user}`);
    if (remote.proxyJump && remote.proxyJump.startsWith('-')) {
      throw new Error(`refusing ssh proxyJump starting with '-': ${remote.proxyJump}`);
    }
    const target = remote.user ? `${remote.user}@${remote.host}` : remote.host;
    // Mint a FRESH id for the new local pty. A reconnect keeps the OLD id only
    // for the tmux session NAME (so `new -A -s` re-attaches the still-live
    // agent) — never for the local session id, else a late `onExit` from the
    // dead proxy could finalize (kill) this replacement.
    const sessionId = opts.preallocatedSessionId ?? randomUUID();
    // The tmux session name reuses the reconnect id when it's a valid UUID; an
    // invalid value (renderer-supplied, flows into the tmux command string) is
    // ignored and we fall back to a plain new session under the fresh id.
    const tmuxId =
      opts.reconnectTmuxId && UUID_RE.test(opts.reconnectTmuxId)
        ? opts.reconnectTmuxId
        : sessionId;
    // Whether this spawn is actually wrapped in a persistent tmux session on the
    // box — stamped onto the session below so a wake-reconnect knows the STABLE
    // `cc-<id>` name to re-attach (the pty id is minted fresh each reconnect).
    let wrappedTmuxId: string | undefined;
    // Resolve the provider by the REQUESTED profile (not the persona's
    // baseProfile): the old buildRemoteCmd branched shell-vs-claude on
    // `opts.profile`, and the claude provider re-derives the effective profile
    // from persona.baseProfile internally — preserving that exact behaviour.
    const remoteRegistration = registrationFor(opts.profile);
    if (!remoteRegistration || !remoteRegistration.supportedScopes.includes('remote')) {
      throw new Error(`Harness profile ${opts.profile} does not support remote execution`);
    }
    const remoteProvider = remoteRegistration.implementation;
    const remoteEffectiveProfile = effectiveUnattendedProfile(
      opts.profile,
      opts.persona,
      { autonomous: opts.autonomous, scheduled: opts.scheduled }
    );
    const remotePersona = opts.persona
      ? { ...opts.persona, baseProfile: remoteEffectiveProfile }
      : undefined;
    const remoteHarnessRouting = profilePostureOf(remoteEffectiveProfile) === 'unrestricted'
      ? withoutExecutionIntent(opts.harnessRouting, remoteEffectiveProfile)
      : opts.scheduled
        ? unattendedExecutionRouting(
            opts.persona?.baseProfile ?? opts.profile,
            opts.harnessRouting
          ) ?? opts.harnessRouting
        : opts.harnessRouting;
    const remoteExtra = cleanExtraArgs(opts.extraArgs);
    const remoteModelTarget = resolveModelTarget(remoteProvider, {
      config: opts.config,
      persona: remotePersona,
      projectSettings: opts.projectSettings,
      perTabRouting: remoteHarnessRouting,
      profile: remoteEffectiveProfile,
      extraArgs: remoteExtra,
      scope: 'remote',
      authorizedModel: opts.authorizedModel
    });
    const remoteRoleTarget = resolveRoleTarget(remoteProvider, {
      config: opts.config,
      persona: remotePersona,
      projectSettings: opts.projectSettings,
      perTabRouting: remoteHarnessRouting,
      profile: remoteEffectiveProfile,
      extraArgs: remoteExtra,
      scope: 'remote'
    });
    const remoteExecution = resolveExecutionState(remoteProvider, {
      config: opts.config,
      persona: remotePersona,
      projectSettings: opts.projectSettings,
      perTabRouting: remoteHarnessRouting,
      profile: remoteEffectiveProfile,
      extraArgs: remoteExtra,
      scope: 'remote'
    });
    const resolvedMetadata = remoteProvider.launchMetadata({
      model: remoteModelTarget,
      role: remoteRoleTarget,
      execution: remoteExecution,
      observedAt: Date.now()
    });
    // A tmux reattach may connect to an older process. Do not describe its
    // posture from current mutable settings until a collector proves it.
    const metadata = opts.reconnectTmuxId
      ? {
          ...resolvedMetadata,
          sections: resolvedMetadata.sections.map((section) => ({
            ...section,
            values: section.values.map((field) =>
              field.label === 'Harness' ? field : { label: field.label }
            )
          }))
        }
      : resolvedMetadata;
    // Per-harness auth (Settings → Harness) is DELIBERATELY local-only: the
    // credential lives in this machine's encrypted `~/.zcc/harness-auth.enc`, and
    // pushing a decrypted token over the ssh command line / env would leak it to
    // the remote box's process table and shell history. A remote agent
    // authenticates with the remote CLI's own login (`~/.claude`, `codex login`,
    // …) on that host — so `create()` injects `authInjection`, `createRemote`
    // does not. If remote auth override is ever wanted, forward it over the same
    // `ssh -R` tunnel as the hooks, never as argv/env.
    // The SSH reverse forward carries lifecycle hooks to the local MCP server.
    // Interactive runs use it for status and auto-naming. Scheduled auto-close
    // runs also need it so the scheduler hears when the agent finishes.
    const remoteCaps = remoteProvider.capabilities(remoteEffectiveProfile);
    const requiresRemoteAutoClose = opts.scheduled && opts.autoCloseOnFinish && remoteCaps.canAutoCloseOnFinish;
    const wantsRemoteHooks =
      remoteCaps.supportsHooks &&
      !!this.mcpBaseUrl &&
      (!opts.headless || requiresRemoteAutoClose);
    // Durable Team sessions require execution.* tools to close assigned work.
    // Unlike optional inbox MCP for ordinary remote tabs, this capability is
    // part of the host-stamped execution contract and must also reach headless
    // workers. `executionId` is main-owned and appears only on durable cohorts.
    const wantsRemoteExecutionMcp =
      !!this.mcpBaseUrl &&
      !!opts.cohort?.executionId &&
      (opts.cohort.role === 'worker' || opts.cohort.role === 'orchestrator');
    let remoteForward: { remotePort: number; reverse: string } | null = null;
    let remoteHookUrls: ProviderHookUrls | undefined;
    // Opt-in MCP forwarding (`remoteMcpEnabled`): the reverse tunnel already
    // reaches our local MCP/hook http server, so once it's wired we can also
    // point the remote agent's `--mcp-config` at the SAME loopback port to give
    // it the zcc-inbox surface. Set below, inside the tunnel block, only when the
    // flag is on. Overseer stays excluded regardless.
    let remoteMcpUrl: string | undefined;
    // A Squad seat on a plugin-directory harness reaches its gate and MCP tools over the same reverse tunnel
    // (#804), whether or not the harness has lifecycle hooks of its own.
    const remoteSeatPlugin = opts.squadSeat && remoteProvider.seatPlugin ? remoteProvider : undefined;
    if (wantsRemoteHooks || wantsRemoteExecutionMcp || remoteSeatPlugin) {
      const localPort = this.localMcpPort();
      if (localPort !== null) {
        // Deterministic per-session remote loopback port so a reconnect reuses
        // the SAME `-R` forward, and concurrent agents on one host don't collide
        // (session ids are unique → distinct ports). Confined to a high
        // ephemeral band. A stale forward from a crashed agent that reused the
        // same port is harmless: sshd rejects the duplicate bind and the hook
        // curl just fails closed (exit 0), never blocking the agent.
        // A seat keys its port and its remote directory on the tmux id, which a reconnect keeps.
        const remotePort = remotePortForSession(remoteSeatPlugin ? tmuxId : sessionId);
        remoteForward = { remotePort, reverse: `${remotePort}:127.0.0.1:${localPort}` };
        const base = `http://127.0.0.1:${remotePort}`;
        // Same identity-in-URL contract as the local path: the session id is
        // baked into the URL so the server resolves it, and the agent can never
        // forge it. Only the async hooks (no MCP, no Overseer).
        //
        // ONE per-event URL set drives both remote wirings from the same gates:
        //  - Claude's registration renders its env + `--settings` payload, and
        //  - a `-c`-hooks provider (codex) consumes `remoteHookUrls` in
        //    `buildRemoteCommand` → `hookArgs`.
        // So codex remote reaches the identical `/hook/*` routes as claude remote.
        // Interactive sessions also get the first-prompt callback.
        remoteHookUrls = {
          notify: `${base}/hook/notify/${opts.projectId}/${sessionId}`,
          subagent: `${base}/hook/subagent/${opts.projectId}/${sessionId}`,
          stop: `${base}/hook/stop/${opts.projectId}/${sessionId}`,
          nativeTool: `${base}/hook/nativetool/${opts.projectId}/${sessionId}`,
          ...(opts.scheduled ? {} : { firstPrompt: `${base}/hook/firstprompt/${opts.projectId}/${sessionId}` })
        };
        // MCP over the same reverse tunnel (opt-in). Same identity-in-URL
        // contract as the local `mcpServerUrl` and the hook URLs above: the
        // project + session ids are baked into the path so the server resolves
        // the route and the agent can't forge it. The provider embeds this URL
        // inline in `--mcp-config` (no remote file). Gated behind the config
        // flag; absent ⇒ the historical MCP-cut-off remote agent.
        if (opts.config.remoteMcpEnabled || wantsRemoteExecutionMcp || remoteSeatPlugin) {
          remoteMcpUrl = `${base}/mcp/${opts.projectId}/${sessionId}/${(this.hostServices.sessionCredential ?? controlCredentialForSession)(sessionId)}`;
        }
      }
    }
    // Mint a harness-owned native conversation id (Pi/Grok `--session-id`) so
    // remote restore can reopen THAT conversation. Skip when the caller already
    // pins one (resume profiles / extraArgs / resumeSessionId).
    const remotePinsSession =
      remoteProvider.baseArgsPinSession(remoteEffectiveProfile) ||
      extraArgsPinSession(remoteExtra) ||
      Boolean(opts.resumeSessionId);
    const remoteNativeMint = !remotePinsSession
      ? remoteRegistration.nativeSessionMint
      : undefined;
    const remoteMintedNativeId = remoteNativeMint ? randomUUID() : undefined;
    const remoteExtraWithMint = remoteMintedNativeId && remoteNativeMint
      ? [...remoteNativeMint.spawnArgs(remoteMintedNativeId), ...remoteExtra]
      : remoteExtra;
    const remoteNativeConversationId =
      remoteMintedNativeId
      ?? (remoteRegistration.nativeSessionPatch
        ? (opts.resumeSessionId ?? extractPinnedSessionId(remoteExtraWithMint))
        : undefined);
    const remoteLifecycle = registrationFor(remoteEffectiveProfile)?.renderLifecycle?.({
      profile: remoteEffectiveProfile,
      caps: remoteCaps,
      config: opts.config,
      scheduled: !!opts.scheduled,
      headless: !!opts.headless,
      autoModeActive: remoteProvider.computeAutoModeActive({
        profile: remoteEffectiveProfile,
        config: opts.config,
        persona: remotePersona,
        projectSettings: opts.projectSettings,
        harnessRouting: remoteHarnessRouting,
        extraArgs: remoteExtraWithMint
      }),
      callbacks: remoteHookUrls ? {
        stop: remoteHookUrls.stop,
        notify: remoteHookUrls.notify,
        firstPrompt: remoteHookUrls.firstPrompt,
        subagent: remoteHookUrls.subagent,
        nativeTool: remoteHookUrls.nativeTool
      } : {},
      scope: 'remote',
      ...(opts.skillSettings ? { skillSettings: opts.skillSettings } : {})
    });
    // A seat without its MCP URL (server not up yet) would run without its execution tools: say so before
    // the generic tool-policy refusal below.
    if (remoteSeatPlugin && (!remoteMcpUrl || !remoteForward)) {
      throw new Error("Squad seat contract can't be delivered: the MCP server is not available yet. Retry once it is up.");
    }
    // Fail-closed on the remote path too (OBL-018): the native-tool veto rides the
    // reverse-tunnelled /hook/nativetool route. If main requires a tool policy but
    // no such route is reachable (no tunnel / no local MCP port), refuse before spawn.
    if (!remoteHookUrls?.nativeTool && (opts.nativeToolPolicyRequired ?? true)) {
      throw new SpawnRefusedError(
        'native-tool-policy-unreachable',
        'tool policy plugin enabled but native-tool hook endpoint is unavailable for the remote spawn'
      );
    }
    // A seat whose persona has denies is enforced only through the gate, so it never starts without one, even
    // when the tool-policy requirement above is switched off.
    if (remoteSeatPlugin && !remoteHookUrls?.nativeTool && parseSeatDenyEntries(opts.persona?.deniedTools).length > 0) {
      throw new SpawnRefusedError(
        'native-tool-policy-unreachable',
        'persona denies need the native tool hook endpoint, which is unavailable for the remote spawn'
      );
    }
    // Deliver the seat plugin to the remote host before the interactive session starts: one non-interactive ssh
    // call carries the files on stdin (no credential in any argv) and confirms the reverse bind.
    let seatPluginArgs: string[] | undefined;
    if (remoteSeatPlugin) {
      if (!remoteMcpUrl || !remoteForward) throw new Error('unreachable: seat tunnel was checked above');
      const requirements = remoteSeatPlugin.seatRemoteRequirements?.();
      if (!requirements) throw new Error("Squad seat contract can't be delivered: this harness has no remote seat requirements.");
      const personaText = planSeatContract({ persona: { appendSystemPrompt: opts.persona?.appendSystemPrompt }, enforceShims: false }).instructionsText;
      const gateWanted = remoteHookUrls?.nativeTool !== undefined;
      const bundle = remoteSeatPlugin.seatPlugin!({
        profile: remoteEffectiveProfile,
        remote: true,
        mcpUrl: remoteMcpUrl,
        ...(gateWanted ? { nativeToolUrl: remoteHookUrls!.nativeTool } : {}),
        ...(personaText.length > 0 ? { personaText } : {})
      });
      if (!bundle) throw new Error("Squad seat contract can't be delivered: the seat plugin could not be prepared for this harness.");
      const installEnv: NodeJS.ProcessEnv = { ...process.env, PATH: augmentPath(process.env.PATH) };
      const remoteDir = installRemoteSeatPlugin({
        target,
        host: remote.host,
        jumpOpts: remote.proxyJump ? ['-J', remote.proxyJump] : [],
        reverse: remoteForward.reverse,
        reversePort: remoteForward.remotePort,
        id: tmuxId,
        dirName: bundle.dirName,
        files: bundle.files,
        requirements
      }, installEnv, this.hostServices.installRemoteSeatPlugin);
      seatPluginArgs = bundle.args(remoteDir);
    }
    const { cmd: builtCmd, claudeSessionId: remoteClaudeSessionId } = renderRemoteCommand(remoteEffectiveProfile, {
      ...opts,
      extraArgs: remoteExtraWithMint,
      resumeSessionId: opts.resumeSessionId,
      profile: remoteEffectiveProfile,
      persona: remotePersona,
      harnessRouting: remoteHarnessRouting,
      lifecycle: remoteLifecycle,
      remoteHookUrls,
      remoteMcpUrl,
      ...(seatPluginArgs ? { seatPluginArgs } : {}),
      scheduled: opts.scheduled,
      mintClaudeSessionId: randomUUID
    });
    let remoteCmd = builtCmd;
    // A remote AGENT (not a plain shell) may ignore the SIGHUP that local `ssh`
    // teardown delivers and ORPHAN on the box, burning CPU (OpenCode does). Prepend
    // the boot sentinel so main learns the remote CLI's PID and can actively
    // SIGKILL it on close and at the next boot. Prepend BEFORE the tmux wrap so it
    // fires inside the pane too — both remote variations are covered. A plain
    // remote shell honors SIGHUP (no orphan) and its command may be empty, which
    // the prefix would break, so it is excluded.
    const wantsRemoteReap = opts.profile !== 'shell';
    if (wantsRemoteReap) remoteCmd = `${REMOTE_PID_SENTINEL_EMIT}${remoteCmd}`;
    // tmux persistence on the REMOTE: survive a flaky `ssh -t` link by
    // re-attaching the live remote session. Gated on the scope covering REMOTE
    // sessions ('remote' or 'all'; missing matches Settings' "all sessions")
    // + non-scheduled/headless. We can't probe the remote's PATH from here, so
    // we rely on `tmux` being on the remote PATH; a missing remote tmux
    // surfaces as a normal command error in the terminal (no worse than any
    // other missing remote binary). The wrap goes OUTSIDE the cd/exec the
    // remote cmd already builds, so the whole login command runs inside tmux.
    //
    // On a WAKE RECONNECT we force this wrap on even if tmuxScope has since
    // been narrowed to 'off': the original spawn (when the box's `cc-<id>`
    // session was created) required a remote-covering scope to be active, so
    // the only way the agent is still alive to re-attach is via tmux. Skipping
    // the wrap here would spawn a bare second agent instead of re-attaching
    // the live one.
    //
    // `tmuxBacked` also gates upstream's auto-reconnect recipe below: only a
    // tmux-backed remote can be transparently re-attached after a dropped link
    // (the remote agent keeps running in its detached tmux session). A
    // wake-reconnect spawn is tmux-backed by construction, so folding
    // `reconnectTmuxId` in here arms auto-reconnect for it too.
    // Settings displays missing tmuxScope as "all sessions" (the default).
    // Honor that on the remote wrap so SSH CLI sessions are tmux-backed
    // unless the user has explicitly chosen 'off'.
    const remoteTmuxScope = opts.config.tmuxScope ?? 'all';
    const tmuxBacked =
      ((remoteTmuxScope === 'remote' || remoteTmuxScope === 'all') ||
        !!opts.reconnectTmuxId) &&
      !opts.scheduled &&
      !opts.headless;
    if (tmuxBacked) {
      // Pass the whole compound login command (`cd … && exec …`) to tmux as a
      // SINGLE shell-quoted token so tmux runs it via `sh -c` (honoring the
      // `&&`) inside the persistent pane, rather than exec'ing a bare argv.
      remoteCmd = wrapRemoteTmux(tmuxId, shellQuote(remoteCmd));
      wrappedTmuxId = tmuxId;
    }
    // SSH keepalives so an idle link isn't silently reaped by a NAT/proxy hop
    // (the common "agent died after X minutes of no traffic" cause). ssh sends
    // a probe every 30s and gives up after 4 unanswered (~2 min) — at which
    // point the pty exits and, for a tmux-backed session, our onExit
    // auto-reconnects. We add ONLY keepalive opts here, never touching
    // auth/host resolution, so interactive auth is unchanged.
    const keepaliveOpts = [
      '-o', 'ServerAliveInterval=30',
      '-o', 'ServerAliveCountMax=4',
      '-o', 'TCPKeepAlive=yes'
    ];
    // Bastion / jump host (`ProjectRemote.proxyJump`): `-J <spec>` so the whole
    // connection — INCLUDING the `-R` reverse tunnel below — traverses the hop
    // and the forward terminates on the FINAL host. Without expressing the jump
    // to the local ssh, a bastion setup silently breaks remote hooks/MCP. Flag-
    // shaped values were rejected above. Kept in `probeOpts` too so the cheap
    // reattach liveness check reaches the box through the same hop.
    const jumpOpts = remote.proxyJump ? ['-J', remote.proxyJump] : [];
    // Reverse-tunnel forward for remote hooks (`remoteForward`, wired above) is
    // folded in here so it rides on the SAME argv the reattach recipe captures —
    // a reconnect re-establishes the `-R` forward for free. Guarded so a
    // hooks-off spawn adds nothing.
    // Squad seats and scheduled auto-close depend on the forward. Exit if SSH
    // cannot bind it so the agent cannot get stuck without its callbacks.
    const forwardOpts = remoteForward
      ? ['-R', remoteForward.reverse, ...(remoteSeatPlugin || requiresRemoteAutoClose ? ['-o', 'ExitOnForwardFailure=yes'] : [])]
      : [];
    const sshArgs = [...keepaliveOpts, ...jumpOpts, ...forwardOpts, '-t', target, remoteCmd];
    const spawnEnv: Record<string, string> = {
      ...(process.env as Record<string, string>),
      ZCC_SESSION_ID: sessionId,
      ZCC_SESSION_TOKEN: (this.hostServices.sessionCredential ?? controlCredentialForSession)(sessionId),
      TERM: 'xterm-256color'
    };
    // Same hints as the local path, set on the local ssh process only. They are
    // not written into the remote command: the session token is never forwarded
    // (it would be visible in the remote process list), so a remote process has
    // no way to use the lookup and remote identity stays in the hook/MCP URL path
    // segments.
    clearInheritedSessionIdentity(spawnEnv);
    Object.assign(spawnEnv, sessionIdentityEnv({ projectId: opts.projectId, threadId: opts.threadId }));
    spawnEnv.PATH = augmentPath(spawnEnv.PATH ?? process.env.PATH);
    stripInheritedSessionCallbacks(spawnEnv);
    ensureInteractiveTerminalEnv(spawnEnv);

    (this.hostServices.prepareNativePty ?? ensureNodePtySpawnHelperExecutable)();
    const proc = pty.spawn('ssh', sshArgs, {
      name: 'xterm-256color',
      cols: opts.cols,
      rows: opts.rows,
      cwd: process.env.HOME ?? '/',
      env: spawnEnv
    });

    const session: TerminalSession = {
      id: sessionId,
      capabilitySurface: {
        surface: 'pty', harness: remoteRegistration.id,
        headless: !!opts.headless, // A config-file gate names a host-local module, so a remote launch carries no veto.
        hookBase: Boolean(remoteHookUrls?.nativeTool) && !remoteProvider.nativeToolGateViaConfigFile && !remoteProvider.nativeToolGateViaDirectory
      },
      projectId: opts.projectId,
      ...(opts.threadId ? { threadId: opts.threadId } : {}),
      title: opts.title ?? `${remoteProvider.title(opts.profile)} · ${remote.host}`,
      profile: opts.profile,
      cwd: remoteCwd,
      pid: proc.pid,
      status: 'running',
      createdAt: Date.now(),
      extraArgs: opts.extraArgs,
      metadata,
      claudeSessionId: remoteClaudeSessionId,
      ...nativeSessionFields(
        remoteNativeConversationId
          ? remoteRegistration.nativeSessionPatch?.(remoteNativeConversationId)
          : undefined
      ),
      headless: opts.headless || undefined,
      scheduled: opts.scheduled || undefined,
      inboxLevel: opts.scheduled ? opts.inboxLevel : undefined,
      personaId: opts.persona?.id,
      cohort: opts.cohort,
      remoteTmuxId: wrappedTmuxId,
      // Honest reverse-tunnel posture. Optimistic-until-proven-failed: if we wired
      // an `-R` forward, assume it bound (the common case) and let the ssh output
      // stream downgrade it if the remote bind fails (see `bindRemoteProc`). Absent
      // when no tunnel was requested (plain remote shell / scheduled / headless).
      remoteTunnel: remoteForward ? { ok: true } : undefined
    };

    // Arm auto-reconnect only for tmux-backed remotes: the remote agent lives
    // in a detached tmux session that outlives the ssh link, so re-running the
    // SAME `new -A -s cc-<id>` argv re-attaches the running conversation. A
    // non-tmux remote can't be re-attached (its child dies with the link), so
    // we leave `reattach` undefined and it finalizes as exited like today.
    const reattach: RemoteReattach | undefined = tmuxBacked
      ? {
          sshArgs,
          cols: opts.cols,
          rows: opts.rows,
          spawnEnv,
          attempts: 0,
          // Probe inputs: the keepalive opts (NOT the `-t`, which is
          // interactive-only) PLUS the jump opts (so the probe reaches the box
          // through the same bastion hop as the spawn), plus the target and tmux
          // session name, so the liveness check is a cheap non-tty
          // `ssh <opts> [-J jump] <target> tmux has-session`.
          target,
          // Probe the id we ACTUALLY wrapped (`tmuxId`), not the fresh
          // `sessionId`: on a wake-reconnect these differ (`tmuxId` is the
          // reused `reconnectTmuxId`), and the sshArgs re-attach `cc-<tmuxId>`.
          // For a normal spawn `tmuxId === sessionId`, so this is a no-op there.
          tmuxName: tmuxSessionName(tmuxId),
          probeOpts: [...keepaliveOpts, ...jumpOpts]
        }
      : undefined;
    // Active-reap recipe (both variations): a remote agent that ignores SIGHUP
    // survives local teardown, so main must reach the box and SIGKILL it by PID.
    // Reuses the SAME keepalive + jump opts as the reattach probe (never `-t`),
    // so the reap ssh traverses the same bastion hop. `tmux` records whether the
    // remote is tmux-backed so the boot orphan-reap can spare a re-attached tmux
    // session while still reaping a headless one.
    //
    // Reap route differs by variation: a HEADLESS remote fills `pid` from the boot
    // sentinel (see `bindRemoteProc`) and is killed by pid. A TMUX-BACKED remote
    // NEVER fills `pid` — tmux swallows the OSC sentinel — so we record the tmux
    // session name (`cc-<tmuxId>`, the id we actually wrapped) and reap it by
    // resolving the live pane pid on the box. Recorded at spawn time, so a
    // tmux-backed remote is reapable immediately (no wait on a byte that never
    // comes) — the fix for tmux-backed coordinators orphaning after a quit.
    const remoteReap: RemoteReap | undefined = wantsRemoteReap
      ? {
          target,
          probeOpts: [...keepaliveOpts, ...jumpOpts],
          tmux: tmuxBacked,
          tmuxName: tmuxBacked ? tmuxSessionName(tmuxId) : undefined
        }
      : undefined;
    this.bindRemoteProc(session, proc, reattach, remoteReap);
    // A remote box resolves its MCP servers on its own machine and the remote path carries
    // at most an inline zcc-inbox (never a strict or per-session file), so a persona MCP
    // allowlist cannot be delivered: ignore it with a visible notice, never block (D7).
    if (opts.persona?.mcpServers !== undefined) {
      this.surfaceLaunchWarnings(session, opts.persona.id, [
        allowlistIgnoredWarning('remote (SSH) sessions cannot apply an MCP server allowlist')
      ]);
    }
    if (opts.openingPrompt && !opts.scheduled && !opts.resume) {
      this.scheduleStdinOpeningPrompt(session.id, opts.openingPrompt, proc, providerFor(session.profile).stdinReadyMarker);
    }
    this.emit('sessionUpdated', session);

    return session;
  }

  /**
   * Wire a remote ssh pty's data/exit handlers and register it live. Factored
   * out of {@link createRemote} so a reconnect can rebind a FRESH `proc` onto
   * the SAME session id (and its accumulated buffers/backlog) without going
   * through the full spawn/cap/env path again.
   */
  private bindRemoteProc(
    session: TerminalSession,
    proc: pty.IPty,
    reattach?: RemoteReattach,
    reap?: RemoteReap
  ): void {
    this.setLive(session.id, { session, proc, reattach, remoteReap: reap });
    proc.onData((chunk) => {
      let data = chunk;
      // Any streamed byte proves the (re-)attached link is stable — reset the
      // reconnect budget so a long, occasionally-flaky session isn't starved.
      const live = this.live.get(session.id);
      if (live?.reattach) live.reattach.attempts = 0;
      // Capture the remote CLI's PID from the boot sentinel exactly once (the
      // login shell's `$$`, printed before the first `exec`, so it equals the
      // final agent PID across the exec chain). Record it on the reap recipe and
      // the session (durably ledgered by main), then STRIP the escape sequence so
      // it never renders in the terminal. Runs only until `pid` is captured; a
      // reattach re-attaches an existing pane and never re-runs the inner command.
      //
      // PTY chunk boundaries are arbitrary, so the sentinel can straddle two
      // chunks. A HEADLESS remote actually streams the sentinel, so we carry a
      // trailing partial-sentinel prefix across the boundary (bounded — see
      // `trailingSentinelPartialLen`) and re-examine it on the next chunk;
      // otherwise a split sentinel is never captured and its fragments leak. A
      // tmux-backed remote SWALLOWS the OSC (its `pid` never streams), so we must
      // NOT hold back its TUI escapes — just strip any complete (injected /
      // defensive) sentinel present in the chunk without carry.
      if (live?.remoteReap && live.remoteReap.pid === undefined) {
        const reap = live.remoteReap;
        const carryable = !reap.tmux;
        const combined = carryable ? (reap.pidCarry ?? '') + data : data;
        let capturedPid: number | undefined;
        const stripped = combined.replace(
          new RegExp(REMOTE_PID_SENTINEL_RE.source, 'g'),
          (_full, digits: string) => {
            if (capturedPid === undefined) {
              const pid = Number(digits);
              if (Number.isInteger(pid) && pid > 1) capturedPid = pid;
            }
            return '';
          }
        );
        if (capturedPid !== undefined) {
          reap.pid = capturedPid;
          live.session.remotePid = capturedPid;
          this.emit('sessionUpdated', live.session);
        }
        // Once the pid is captured we stop tracking the sentinel entirely (only
        // one is ever emitted). Otherwise (headless only) carry the trailing
        // partial-prefix so a split sentinel completes on the next chunk; forward
        // everything else, in order.
        const partialLen =
          carryable && capturedPid === undefined ? trailingSentinelPartialLen(stripped) : 0;
        if (partialLen > 0) {
          reap.pidCarry = stripped.slice(stripped.length - partialLen);
          data = stripped.slice(0, stripped.length - partialLen);
        } else {
          if (carryable) reap.pidCarry = undefined;
          data = stripped;
        }
      }
      // Honest tunnel posture: if a reverse forward was requested and still reads
      // as ok, watch the ssh output for OpenSSH's "remote port forwarding failed"
      // warning and downgrade the session so the UI stops implying the remote
      // agent can reach back. Checked only while still ok (cheap: one regex until
      // it either fails or the session ends still-ok).
      if (live && session.remoteTunnel?.ok) {
        const failedPort = detectRemoteForwardFailure(data);
        if (failedPort !== null) {
          session.remoteTunnel = {
            ok: false,
            reason: `ssh could not bind remote port ${failedPort} — hooks and forwarded MCP won't reach this app (port in use, or AllowTcpForwarding/GatewayPorts disallow it on the remote)`
          };
          this.emit('sessionUpdated', session);
        }
      }
      this.bufferData(session.id, data);
    });
    proc.onExit((event) => {
      const { exitCode } = event;
      const signal = 'signal' in event && typeof event.signal === 'number' ? event.signal : undefined;
      const expected = this.expectedClose.delete(session.id);
      const live = this.live.get(session.id);
      // Release any held sentinel-carry: the stream is ending, so a dangling
      // partial can never complete and must not survive onto a reattached proc.
      if (live?.remoteReap) live.remoteReap.pidCarry = undefined;
      if (live?.remoteTerminationInFlight) {
        // tmux teardown can close this SSH proxy before terminateSession calls
        // closeExpected(). Keep the close request as teardown owner, not reconnect.
        live.session.pid = undefined;
        return;
      }
      if (!expected && this.tryReattachRemote(session.id)) return; // reconnecting
      this.finalizeExit(session.id, expected ? 0 : exitCode, signal);
    });
  }

  /**
   * A tmux-backed remote pty exited unexpectedly (dropped link). If there's
   * reconnect budget left, schedule a re-attach of the still-live remote tmux
   * session with exponential backoff and return true (caller must NOT finalize
   * — the session stays live). Returns false when the session isn't
   * reconnectable or the budget is exhausted, so the caller finalizes it exited.
   */
  private tryReattachRemote(sessionId: string): boolean {
    const live = this.live.get(sessionId);
    if (!live?.reattach) return false;
    const r = live.reattach;
    if (r.attempts >= REMOTE_REATTACH_MAX_ATTEMPTS) return false;
    r.attempts += 1;
    // Backoff: 1s, 2s, 4s… capped. `attempts` was just incremented, so the
    // first retry (attempts=1) waits the base delay.
    const delay = Math.min(
      REMOTE_REATTACH_BASE_DELAY_MS * 2 ** (r.attempts - 1),
      REMOTE_REATTACH_MAX_DELAY_MS
    );
    // Keep the tab visible as reconnecting rather than dead. We reuse the
    // 'starting' status (a transient, non-terminal state the UI already knows)
    // so no new enum value is needed downstream.
    live.session.status = 'starting';
    live.session.pid = undefined;
    this.emit('sessionUpdated', live.session);
    r.timer = setTimeout(() => {
      // Re-resolve: a manual close during the delay drops the entry.
      const cur = this.live.get(sessionId);
      if (!cur?.reattach || cur.remoteTerminationInFlight) return;
      // Liveness probe BEFORE relaunching: `new -A -s` is attach-OR-CREATE, so
      // if the remote agent already finished (its tmux session is gone) a blind
      // reconnect would silently spawn a FRESH conversation — a zombie reconnect.
      // Probe first; only reattach when the session still exists (or when we
      // can't tell — fail-safe toward reconnect so a flaky link still recovers).
      void this.probeRemoteSession(cur.reattach).then((liveness) => {
        // Re-resolve again: the async probe took a round-trip.
        const live2 = this.live.get(sessionId);
        if (!live2?.reattach || live2.remoteTerminationInFlight) return; // closed during the probe
        if (liveness === 'gone') {
          // The remote agent genuinely ended — finalize instead of relaunching.
          this.disarmReattach(live2);
          this.finalizeExit(sessionId, 0);
          return;
        }
        let proc: pty.IPty;
        try {
          (this.hostServices.prepareNativePty ?? ensureNodePtySpawnHelperExecutable)();
          proc = pty.spawn('ssh', live2.reattach.sshArgs, {
            name: 'xterm-256color',
            cols: live2.reattach.cols,
            rows: live2.reattach.rows,
            cwd: process.env.HOME ?? '/',
            env: live2.reattach.spawnEnv
          });
        } catch {
          // Spawn itself failed — treat as another failed attempt; retry or give
          // up per the same budget by recursing through the exit path.
          if (!this.tryReattachRemote(sessionId)) this.finalizeExit(sessionId, -1);
          return;
        }
        live2.session.status = 'running';
        live2.session.pid = proc.pid;
        // A reattach re-establishes the `-R` forward from scratch, so reset a
        // previously-failed tunnel posture back to optimistic — the fresh proc's
        // output stream will re-downgrade it if the bind fails again. Only when a
        // tunnel was in play (leave an absent posture absent).
        if (live2.session.remoteTunnel) live2.session.remoteTunnel = { ok: true };
        // Carry the already-captured reap recipe (its PID doesn't re-emit on a
        // tmux re-attach) so a reconnected session stays reapable.
        this.bindRemoteProc(live2.session, proc, live2.reattach, live2.remoteReap);
        this.emit('sessionUpdated', live2.session);
      });
    }, delay);
    return true;
  }

  /**
   * Out-of-band remote liveness probe: `ssh <keepaliveOpts> <target> tmux
   * has-session -t <name>` (non-tty, no `-t`). Distinguishes a dropped link
   * (tmux session still alive → reattach) from a remote agent that genuinely
   * ended (ssh connects, tmux reports no session → finalize). Never throws;
   * resolves to `unknown` on any ssh failure/timeout so an undecidable case
   * fails safe toward reconnect. See {@link RemoteLiveness}.
   */
  private probeRemoteSession(r: RemoteReattach): Promise<RemoteLiveness> {
    // Reject a target that could be read as an ssh flag — mirrors createRemote's
    // leading-dash guard, since we build a fresh argv here.
    if (r.target.startsWith('-')) return Promise.resolve('unknown');
    const args = [
      ...r.probeOpts,
      '-o', 'BatchMode=yes', // never block on an auth prompt in a background probe
      r.target,
      'tmux', 'has-session', '-t', r.tmuxName
    ];
    return new Promise<RemoteLiveness>((resolve) => {
      execFile('ssh', args, { timeout: REMOTE_PROBE_TIMEOUT_MS, windowsHide: true }, (err) => {
        if (!err) return resolve('alive'); // exit 0 → session exists
        // ssh's own failures (connect refused/timeout, auth) exit 255; a killed
        // (timed-out) probe has err.killed. Both are "can't tell" → transient.
        const e = err as { code?: number | string; killed?: boolean };
        if (e.killed || e.code === 255 || e.code === 'ETIMEDOUT') {
          return resolve('unknown');
        }
        // ssh connected and ran tmux, which exited non-zero (1) → no such
        // session ⇒ the remote agent ended.
        return resolve('gone');
      });
    });
  }

  /**
   * Inner-agent liveness for a tmux-backed REMOTE worker — distinct from the
   * pty/process liveness `probeRemoteSession` reports. A remote agent's ssh/tmux
   * wrapper can stay `running` after the inner agent exits (the remote-opencode
   * zombie); this asks tmux which command the pane is actually running and lets
   * the provider classify it (`opencode`/`node` => alive, a bare login shell =>
   * dead). Returns `unknown` — and NEVER probes — for a local session, a session
   * whose provider does not report liveness, or any ssh failure/timeout, so a
   * claim is only ever reclaimed on a POSITIVE `dead`. Never throws.
   */
  async probeAgentLiveness(sessionId: string): Promise<AgentLiveness> {
    const live = this.live.get(sessionId);
    if (!live?.reattach) return 'unknown'; // local, or non-tmux remote — can't distinguish
    const provider = providerFor(live.session.profile);
    if (!provider.reportsAgentLiveness || !provider.classifyPaneCommand) return 'unknown';
    const classify = provider.classifyPaneCommand.bind(provider);
    try {
      return await probeAgentLivenessImpl({
        execFile,
        target: live.reattach.target,
        tmuxName: live.reattach.tmuxName,
        probeOpts: live.reattach.probeOpts,
        timeoutMs: REMOTE_PROBE_TIMEOUT_MS,
        classify
      });
    } catch {
      return 'unknown'; // defensive — the impl already never rejects
    }
  }

  /** Cancel a pending reconnect timer and clear the reattach recipe. */
  private disarmReattach(l: Live): void {
    if (!l.reattach) return;
    if (l.reattach.timer) clearTimeout(l.reattach.timer);
    l.reattach = undefined;
  }

  /**
   * Type an opening task after the provider's input-ready marker, or first
   * output for providers without one. Retain only enough tail to match a marker
   * split across chunks; release the listener and deadline on every exit path.
   */
  private scheduleStdinOpeningPrompt(
    sessionId: string,
    prompt: string,
    proc: pty.IPty | ExecutionSession,
    readyMarker?: string
  ): void {
    const body = prompt.trim();
    if (!body) return;
    let armed = false;
    let tail = '';
    let subscription: { dispose(): void } | void;
    const cleanup = () => {
      armed = true;
      clearTimeout(timer);
      subscription?.dispose();
      this.stdinOpeningPromptCleanup.delete(sessionId);
    };
    let timer = setTimeout(() => {
      cleanup();
      if (this.live.get(sessionId)?.proc !== proc) return;
      this.emit('data', sessionId, '\r\nInitial task was not sent: the agent input did not become ready. Send the task once its prompt appears.\r\n');
    }, STDIN_OPENING_PROMPT_DEADLINE_MS);
    this.stdinOpeningPromptCleanup.set(sessionId, cleanup);
    subscription = proc.onData((data) => {
      if (armed) return;
      if (readyMarker) {
        const candidate = tail + data;
        tail = candidate.slice(-readyMarker.length);
        if (!candidate.includes(readyMarker)) return;
      }
      armed = true;
      subscription?.dispose();
      clearTimeout(timer);
      timer = setTimeout(() => {
        cleanup();
        if (this.live.get(sessionId)?.proc !== proc) return;
        this.reply(sessionId, body);
      }, STDIN_OPENING_PROMPT_AFTER_READY_MS);
    });
  }

  write(id: string, data: string) {
    if (this.deferIfLocked(id, () => this.writeNow(id, data))) return;
    this.writeNow(id, data);
  }

  private writeNow(id: string, data: string) {
    const live = this.live.get(id);
    if (!live) return;
    // Stamp the human-activity clock. This method backs ONLY the
    // `terminals.write` IPC (renderer keystrokes); agent-injected input goes
    // through `reply()`, which writes to `proc` directly and never lands here —
    // so this timestamp stays a true "a person was typing" signal that
    // AutoCloseIdleService uses to spare an actively-used tab.
    const now = Date.now();
    live.session.lastInputAt = now;
    // xterm also forwards terminal-generated reports (mouse motion, focus,
    // cursor/device/color replies) through this channel. Only real keys and
    // pastes move the key clock and the draft heuristic.
    const input = classifyTerminalInput(data, live.draftChars ?? 0);
    if (input.keyInput) {
      live.session.lastKeyInputAt = now;
      live.draftChars = input.draftChars;
      live.session.draftPending = input.draftChars > 0;
    }
    live.proc.write(data);
    if (input.keyInput) this.trackInputDirty(live, data);
  }

  /**
   * Sticky `inputDirty` bookkeeping, run after the bytes reached the PTY. The
   * last Return / Ctrl-C OUTSIDE a bracketed paste clears; any real key after
   * it (or any real key at all when there is none) sets.
   */
  private trackInputDirty(live: Live, data: string): void {
    const flat = data.replace(/\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)/g, '\0');
    const reset = Math.max(flat.lastIndexOf('\r'), flat.lastIndexOf('\x03'));
    if (reset < 0) {
      live.inputDirty = true;
      return;
    }
    live.inputDirty = classifyTerminalInput(flat.slice(reset + 1), 0).keyInput;
    if (!live.inputDirty) live.pluginDraft = false;
  }

  /**
   * Send a line of input to a session — the text, then a carriage return, as
   * if the user typed it and hit Enter. Backs `terminals.reply`, used by the
   * inbox to answer a question an agent pushed via `inbox_push` without
   * leaving the inbox. Returns false when no live pty matches (e.g. the
   * session exited), so callers can surface a "session ended" message.
   *
   * The CR is sent as a SEPARATE, deferred write rather than appended to the
   * body. Claude Code's TUI watches for input that arrives as one fast burst
   * and treats it as a paste — buffering the whole chunk (trailing CR
   * included) as literal text instead of submitting. That's why an inbox
   * reply would land in the prompt box but never run. Writing the CR on its
   * own, a tick later, makes the TUI register it as a discrete Enter keypress.
   *
   * A provider whose TUI lacks that burst-paste heuristic (OpenCode's Go TUI —
   * {@link LaunchProvider.submitViaBracketedPaste}) needs the body wrapped in a
   * BRACKETED-PASTE envelope (`ESC[200~` … `ESC[201~`) so a multi-line body's
   * embedded `\n`s are buffered as one literal paste; without it each `\n` reads
   * as a premature Enter and a worker assignment submits only its truncated
   * first line (`turnCount: 0`). The deferred CR still submits the buffered
   * paste. Gated by provider so the Claude path stays byte-identical.
   *
   * Other TUIs, including current Codex, advertise bracketed-paste mode at
   * runtime. Honor that standard mode too. The 200ms gap allows time for the
   * TUI to process the paste before Return; it is not a drain acknowledgement.
   */
  reply(id: string, text: string): boolean {
    const live = this.live.get(id);
    if (!live) return false;
    // A reply deferred behind the write queue reports success now. If an insert ahead of it
    // sets `pluginDraft`, replyNow would refuse it later and the caller would think it was
    // sent, so refuse up front instead (a plain `false`, retried like any busy reply).
    if (live.pluginDraft === true || (this.writeLocks.has(id) && (this.insertsInFlight.get(id) ?? 0) > 0)) return false;
    // A deferred reply runs holding the lock it was handed and releases it itself.
    if (this.deferIfLocked(id, () => { this.replyNow(id, text, true); }, true)) return true;
    return this.replyNow(id, text, false);
  }

  private replyNow(id: string, text: string, holding: boolean): boolean {
    const live = this.live.get(id);
    if (!live) {
      if (holding) this.releaseWriteLock(id);
      return false;
    }
    // A plugin-inserted draft was never approved for submission: this reply's
    // trailing Return would send it. Refuse until the user submits or clears it.
    if (live.pluginDraft === true) {
      if (holding) this.releaseWriteLock(id);
      return false;
    }
    const bracketed = providerFor(live.session.profile).submitViaBracketedPaste || live.bracketedPasteEnabled === true;
    const body = pasteEnvelope(text, bracketed);
    // Mid-reconnect gap: when a tmux-backed remote drops, the old proc may be
    // dead while the detached agent still runs in tmux. In this window
    // (`reattach` armed, no live pid yet), send input via out-of-band
    // `tmux send-keys` over one-shot ssh so inbox replies still reach the agent.
    if (live.reattach && !live.session.pid) {
      this.sendKeysRemote(live.reattach, body);
      live.draftChars = 0;
      live.session.draftPending = false;
      if (holding) this.releaseWriteLock(id);
      return true;
    }
    try {
      live.proc.write(body);
    } catch (err) {
      if (holding) this.releaseWriteLock(id);
      throw err;
    }
    // Hold the per-session write queue across the deferred Return so a user
    // keystroke or insert cannot land between body and Return.
    const held = holding || this.acquireWriteLock(id);
    setTimeout(() => {
      try {
        // Re-resolve: the session may have exited during the delay.
        const stillLive = this.live.get(id);
        if (!stillLive) return;
        stillLive.proc.write('\r');
        // The Return submits whatever was in the prompt, a user draft included.
        stillLive.draftChars = 0;
        stillLive.session.draftPending = false;
        stillLive.inputDirty = false;
      } finally {
        if (held) this.releaseWriteLock(id);
      }
    }, 200);
    return true;
  }

  // ---- #861: insert / submit text at a CLI agent's prompt -------------------

  /** Quiet window after the last human key before an agent-side write is allowed. */
  static readonly PROMPT_WRITE_QUIET_MS = 2_000;
  /** Pause between a submitted body and its Return (same gap `reply` uses). */
  static readonly PROMPT_SUBMIT_RETURN_DELAY_MS = 200;
  private static readonly WRITE_QUEUE_MAX = 32;
  private static readonly WRITE_QUEUE_WAIT_MS = 5_000;
  private static readonly RECONNECT_RETRY_MS = 2_000;

  /** Present key = lock held; value = FIFO of waiters that take the lock over. */
  private writeLocks = new Map<string, Array<() => void>>();
  /** Inserts running or queued per session; a reply behind one may be refused at the `pluginDraft` guard. */
  private insertsInFlight = new Map<string, number>();
  private agentStateProbe: ((id: string) => string | undefined) | null = null;

  /**
   * Supplies the resolved agent state (`idle`/`done`/`waiting`/...) that the
   * host-daemon does not track itself. Without a probe both ops answer
   * `AGENT_BUSY` (`state_unknown`): fail closed.
   */
  setAgentStateProbe(probe: ((id: string) => string | undefined) | null): void {
    this.agentStateProbe = probe;
  }

  /** Sticky-guard snapshot for plugin-facing records. */
  getInputState(id: string): { draftPending: boolean; lastKeyInputAt?: number; inputDirty: boolean } | null {
    const live = this.live.get(id);
    if (!live) return null;
    return {
      draftPending: live.session.draftPending === true,
      lastKeyInputAt: live.session.lastKeyInputAt,
      inputDirty: live.inputDirty === true
    };
  }

  private acquireWriteLock(id: string): boolean {
    if (this.writeLocks.has(id)) return false;
    this.writeLocks.set(id, []);
    return true;
  }

  private releaseWriteLock(id: string): void {
    const q = this.writeLocks.get(id);
    if (!q) return;
    const next = q.shift();
    if (!next) {
      this.writeLocks.delete(id);
      return;
    }
    next(); // takes the lock over; it releases when done
  }

  /** When the lock is held, queue `fn` to run (then release) in order. */
  private deferIfLocked(id: string, fn: () => void, selfRelease = false): boolean {
    const q = this.writeLocks.get(id);
    if (!q) return false;
    // A stuck queue must not swallow keystrokes forever: past the bound, write through.
    if (q.length >= PtyManager.WRITE_QUEUE_MAX * 8) return false;
    q.push(selfRelease ? fn : () => {
      try { fn(); } finally { this.releaseWriteLock(id); }
    });
    return true;
  }

  /** Resolves true when the caller now holds the lock, false on bound or timeout. */
  private acquireWriteLockAsync(id: string): Promise<boolean> {
    if (this.acquireWriteLock(id)) return Promise.resolve(true);
    const q = this.writeLocks.get(id) as Array<() => void>;
    if (q.length >= PtyManager.WRITE_QUEUE_MAX) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const waiter = () => {
        if (settled) { this.releaseWriteLock(id); return; } // timed out: pass the lock on
        settled = true;
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const at = q.indexOf(waiter);
        if (at >= 0) q.splice(at, 1);
        resolve(false);
      }, PtyManager.WRITE_QUEUE_WAIT_MS);
      q.push(waiter);
    });
  }

  /** Sync checks shared by insert, submit and the pre-sheet preflight. */
  private promptOpCheck(live: Live | undefined, text: unknown, mode: PromptTextMode): PromptTextFailure | null {
    if (!live) return { ok: false, code: 'NOT_FOUND' };
    const dirty = live.inputDirty === true;
    if (mode === 'submit' && dirty) return { ok: false, code: 'DRAFT_PENDING' };
    const provider = providerFor(live.session.profile);
    const bad = validatePromptText(text, {
      mode,
      allowNewline: provider.submitViaBracketedPaste === true,
      clean: !dirty
    });
    if (bad) return bad;
    const status = provider.adapter.status;
    const hasBlockedDetector = Boolean(status?.interactionHook || status?.detectBlockedPrompt);
    if (!hasBlockedDetector || !provider.promptTextMenuAware) return { ok: false, code: 'AGENT_BUSY', reason: 'harness_unsupported' };
    if (live.reattach && !live.session.pid) {
      return { ok: false, code: 'RECONNECTING', retryAfterMs: PtyManager.RECONNECT_RETRY_MS };
    }
    const state = this.agentStateProbe?.(live.session.id);
    if (state === undefined) return { ok: false, code: 'AGENT_BUSY', reason: 'state_unknown' };
    const restsInWaiting = status?.mode === 'output-activity' || status?.mode === 'screen-scan';
    const atRest = state === 'idle' || state === 'done' || (state === 'waiting' && restsInWaiting);
    if (!atRest) return { ok: false, code: 'AGENT_BUSY', reason: 'not_at_rest' };
    const lastKey = live.session.lastKeyInputAt;
    if (lastKey !== undefined) {
      const wait = lastKey + PtyManager.PROMPT_WRITE_QUIET_MS - Date.now();
      if (wait > 0) return { ok: false, code: 'AGENT_BUSY', reason: 'user_typing', retryAfterMs: wait };
    }
    return null;
  }

  /** Non-writing check; lets main refuse before drawing an approval sheet. */
  preflightPromptText(id: string, text: string, mode: PromptTextMode): PromptTextFailure | null {
    return this.promptOpCheck(this.live.get(id), text, mode);
  }

  private writePromptFrame(live: Live, text: string): void {
    const provider = providerFor(live.session.profile);
    const bracketed = provider.submitViaBracketedPaste || live.bracketedPasteEnabled === true;
    for (const piece of framePieces(text, bracketed)) live.proc.write(piece);
  }

  /**
   * Insert `text` at the prompt's current cursor position (for a clean prompt
   * that is the end) without submitting. Never writes a Return. Sets the sticky
   * `inputDirty` guard. `draftWasPending` comes from one snapshot taken inside
   * the per-session queue.
   */
  async insert(
    id: string,
    text: string
  ): Promise<{ ok: true; draftWasPending: boolean } | PromptTextFailure> {
    this.insertsInFlight.set(id, (this.insertsInFlight.get(id) ?? 0) + 1);
    try {
      return await this.insertQueued(id, text);
    } finally {
      const left = (this.insertsInFlight.get(id) ?? 1) - 1;
      if (left > 0) this.insertsInFlight.set(id, left);
      else this.insertsInFlight.delete(id);
    }
  }

  private async insertQueued(
    id: string,
    text: string
  ): Promise<{ ok: true; draftWasPending: boolean } | PromptTextFailure> {
    if (!this.live.has(id)) return { ok: false, code: 'NOT_FOUND' };
    if (!this.acquireWriteLock(id) && !(await this.acquireWriteLockAsync(id))) return { ok: false, code: 'SESSION_BUSY' };
    try {
      const live = this.live.get(id);
      const bad = this.promptOpCheck(live, text, 'insert');
      if (bad || !live) return bad ?? { ok: false, code: 'NOT_FOUND' };
      const draftWasPending = live.inputDirty === true || live.session.draftPending === true;
      try {
        this.writePromptFrame(live, text);
      } catch {
        live.inputDirty = true; // some bytes may have landed
        live.pluginDraft = true;
        return { ok: false, code: 'WRITE_FAILED' };
      }
      // TEMP-DIAG (#1330): remove once the Linux lost-second-insert is understood.
      const queueDiag = (when: string) => {
        const stream = (live.proc as unknown as { _writeStream?: { _writeQueue?: Array<{ offset: number; buffer: { byteLength: number } }>; _fd?: number } })._writeStream;
        const head = stream?._writeQueue?.[0];
        let link = '?'; let info = '?';
        try { link = readlinkSync(`/proc/self/fd/${stream?._fd}`); info = readFileSync(`/proc/self/fdinfo/${stream?._fd}`, 'utf8').replace(/\s+/g, ' ').slice(0, 120); } catch { /* non-linux */ }
        console.warn(`insert-diag t=${Date.now()} ${when} pid=${live.session.pid} fd=${stream?._fd} link=${link} info=${info} term=${(live.proc as unknown as { ptsName?: string }).ptsName ?? (live.proc as unknown as { _pty?: string })._pty} queue=${stream?._writeQueue?.length} head=${head ? `${head.offset}/${head.buffer.byteLength}` : 'none'}`);
      };
      queueDiag('after-write');
      setTimeout(() => {
        queueDiag('+1s');
        const fd = (live.proc as unknown as { _writeStream?: { _fd?: number } })._writeStream?._fd;
        if (fd !== undefined) {
          try { const r = spawnSync('sh', ['-c', 'printf Y >&3'], { stdio: ['ignore', 'ignore', 'ignore', fd], timeout: 3000, windowsHide: true }); console.warn(`insert-diag armB status=${r.status} err=${r.error?.message}`); } catch (e) { console.warn(`insert-diag armB threw ${(e as Error).message}`); }
          try { console.warn(`insert-diag direct-write n=${writeSync(fd, 'Z')}`); } catch (e) { console.warn(`insert-diag direct-write err=${(e as Error).message}`); }
        }
      }, 1000).unref();
      live.inputDirty = true;
      live.pluginDraft = true;
      live.draftChars = (live.draftChars ?? 0) + codePointLength(text);
      live.session.draftPending = true;
      return { ok: true, draftWasPending };
    } finally {
      this.releaseWriteLock(id);
    }
  }

  /**
   * Type `text` and press Return once. Called by main only AFTER the user
   * approved a sheet showing this exact text; every check is repeated inside
   * the per-session queue (the queue is not held during the approval wait).
   * Resolves after the Return. If the session exits or its live object changes
   * between body and Return the result is `PARTIAL` (`submitted: false`).
   */
  async submit(id: string, text: string): Promise<{ ok: true; submitted: true } | PromptTextFailure> {
    const first = this.live.get(id);
    if (!first) return { ok: false, code: 'NOT_FOUND' };
    if (!this.acquireWriteLock(id) && !(await this.acquireWriteLockAsync(id))) return { ok: false, code: 'SESSION_BUSY' };
    try {
      const live = this.live.get(id);
      if (live !== first) return { ok: false, code: 'NOT_FOUND' };
      const bad = this.promptOpCheck(live, text, 'submit');
      if (bad || !live) return bad ?? { ok: false, code: 'NOT_FOUND' };
      try {
        this.writePromptFrame(live, text);
      } catch {
        live.inputDirty = true;
        return { ok: false, code: 'WRITE_FAILED', submitted: false };
      }
      live.inputDirty = true; // body is in the prompt until the Return lands
      live.draftChars = (live.draftChars ?? 0) + codePointLength(text);
      live.session.draftPending = true;
      await new Promise<void>((resolve) => setTimeout(resolve, PtyManager.PROMPT_SUBMIT_RETURN_DELAY_MS));
      const cur = this.live.get(id);
      if (cur !== live) return { ok: false, code: 'PARTIAL', submitted: false };
      try {
        cur.proc.write('\r');
      } catch {
        return { ok: false, code: 'PARTIAL', submitted: false };
      }
      cur.inputDirty = false;
      cur.pluginDraft = false;
      cur.draftChars = 0;
      cur.session.draftPending = false;
      return { ok: true, submitted: true };
    } finally {
      this.releaseWriteLock(id);
    }
  }

  /**
   * Best-effort out-of-band delivery to a detached remote tmux session.
   * Sends body literally (`-l`) and only then a discrete Enter keypress.
   */
  private sendKeysRemote(r: RemoteReattach, text: string): void {
    if (r.target.startsWith('-')) return;
    const send = (keys: string, literal: boolean, then?: () => void) => {
      const remoteCmd =
        `tmux send-keys -t ${shellQuote(r.tmuxName)}` +
        (literal ? ' -l' : '') +
        ` ${shellQuote(keys)}`;
      const args = [...r.probeOpts, '-o', 'BatchMode=yes', r.target, remoteCmd];
      execFile('ssh', args, { timeout: REMOTE_PROBE_TIMEOUT_MS, windowsHide: true }, (err) => {
        if (!err) then?.();
      });
    };
    send(text, true, () => send('Enter', false));
  }

  resize(id: string, cols: number, rows: number) {
    const l = this.live.get(id);
    if (!l) return;
    try {
      l.proc.resize(cols, rows);
    } catch {
      /* pty may have exited */
    }
  }

  /** Kill the persistent remote tmux process before closing its local SSH proxy. */
  killRemoteTmux(id: string): Promise<boolean> {
    const live = this.live.get(id);
    const reattach = live?.reattach;
    if (!reattach || reattach.target.startsWith('-')) return Promise.resolve(false);
    live.remoteTerminationInFlight = true;
    // Keep recipe for recovery if teardown fails, but cancel any pending attach:
    // `tmux new -A` would otherwise recreate the session we are closing.
    if (reattach.timer) {
      clearTimeout(reattach.timer);
      reattach.timer = undefined;
    }
    const args = [
      ...reattach.probeOpts,
      '-o', 'BatchMode=yes',
      reattach.target,
      'tmux', 'kill-session', '-t', reattach.tmuxName
    ];
    return new Promise((resolve) => {
      execFile('ssh', args, { timeout: REMOTE_PROBE_TIMEOUT_MS, windowsHide: true }, (error) => {
        if (!error) {
          const current = this.live.get(id);
          if (current) current.remoteTerminationInFlight = false;
          return resolve(true);
        }
        // Agent may exit between close click and kill request. `kill-session`
        // then exits 1 although there is nothing left to terminate.
        if (remoteCommandExitCode(error) !== 1) {
          this.finishRemoteTerminationFailure(id);
          return resolve(false);
        }
        const probeArgs = [
          ...reattach.probeOpts,
          '-o', 'BatchMode=yes',
          reattach.target,
          'tmux', 'has-session', '-t', reattach.tmuxName
        ];
        execFile('ssh', probeArgs, { timeout: REMOTE_PROBE_TIMEOUT_MS, windowsHide: true }, (probeError) => {
          if (remoteCommandExitCode(probeError) === 1) {
            const current = this.live.get(id);
            if (current) current.remoteTerminationInFlight = false;
            resolve(true);
            return;
          }
          this.finishRemoteTerminationFailure(id);
          resolve(false);
        });
      });
    });
  }

  private finishRemoteTerminationFailure(sessionId: string): void {
    const live = this.live.get(sessionId);
    if (!live) return;
    live.remoteTerminationInFlight = false;
    if (!live.session.pid && !this.tryReattachRemote(sessionId)) {
      this.finalizeExit(sessionId, -1);
    }
  }

  /**
   * Best-effort active reap of the REMOTE agent process on close. Killing the
   * local `ssh` proxy (below) only drops the link; that delivers SIGHUP to the
   * remote pty session leader, which OpenCode IGNORES — so it orphans on the box.
   * If we captured the remote PID from the boot sentinel, reach the box and
   * SIGKILL it directly. Covers BOTH variations: a headless remote (no tmux to
   * `kill-session`) AND a tmux-backed one (`tmux kill-session` also only SIGHUPs
   * the pane, so a HUP-ignoring agent can orphan out of tmux too). Fire-and-
   * forget: the app stays alive after a normal close, so the async ssh completes
   * in the background; the QUIT/crash case is backstopped by the boot orphan-reap.
   */
  private maybeReapRemote(l: Live): void {
    if (l.remoteReapFired) return;
    const reap = l.remoteReap;
    // Reapable when we have EITHER a captured pid (headless) OR a tmux session
    // name (tmux-backed — pid never captured because tmux ate the sentinel).
    if (!reap || (reap.pid === undefined && reap.tmuxName === undefined)) return;
    l.remoteReapFired = true;
    void this.reapRemoteProcess(reap);
  }

  /**
   * SIGKILL a remote agent over a one-shot non-tty `ssh` (never `-t`), reusing the
   * recorded keepalive + jump opts so it traverses any bastion hop. Used both on
   * close ({@link maybeReapRemote}) and by main's boot orphan-reap over the durable
   * ledger. Two routes, chosen by the recipe:
   *
   *  - TMUX-BACKED (`tmuxName` set): tmux swallows the boot PID sentinel, so `pid`
   *    is never captured. Resolve the live pane pid ON THE BOX (`tmux list-panes
   *    -F '#{pane_pid}'` — the login shell that `exec`'d the agent, so same pid),
   *    SIGKILL its process GROUP then the bare pid (OpenCode ignores the SIGHUP
   *    that `kill-session` alone delivers, so it would orphan OUT of tmux), then
   *    drop the session. This is the fix for tmux-backed coordinators orphaning.
   *  - HEADLESS (`pid` set): SIGKILL the captured pid directly. Negative-pid kills
   *    the process GROUP first (the remote login shell is the pty session/pgroup
   *    leader and its `$$` — captured pre-`exec` — equals the exec'd agent's pid),
   *    then the bare pid as a fallback.
   *
   * `tmuxName` wins when both are present (it is strictly more thorough), though
   * by construction they are mutually exclusive (tmux-backed excludes headless).
   * SIGKILL because OpenCode ignores SIGHUP/SIGTERM; `; true` makes ssh exit 0
   * whether or not anything was still alive (already-dead is not a failure).
   * Validates target, pid, and tmux name so a malformed recipe can't build a bad argv.
   */
  reapRemoteProcess(reap: {
    target: string;
    probeOpts: readonly string[];
    pid?: number;
    tmuxName?: string;
  }): Promise<boolean> {
    const { target, probeOpts, pid, tmuxName } = reap;
    if (target.startsWith('-')) return Promise.resolve(false);
    let remoteCmd: string;
    if (tmuxName !== undefined) {
      // Confine the interpolated session name to our own `cc-<id>` shape so it
      // can never smuggle shell metacharacters into the remote command.
      if (!/^cc-[A-Za-z0-9._-]+$/.test(tmuxName)) return Promise.resolve(false);
      remoteCmd =
        `p=$(tmux list-panes -t ${tmuxName} -F '#{pane_pid}' 2>/dev/null | head -1); ` +
        `[ -n "$p" ] && { kill -KILL -"$p" 2>/dev/null; kill -KILL "$p" 2>/dev/null; }; ` +
        `tmux kill-session -t ${tmuxName} 2>/dev/null; true`;
    } else {
      if (pid === undefined || !Number.isInteger(pid) || pid <= 1) return Promise.resolve(false);
      remoteCmd = `kill -KILL -${pid} 2>/dev/null; kill -KILL ${pid} 2>/dev/null; true`;
    }
    const args = [...probeOpts, '-o', 'BatchMode=yes', target, remoteCmd];
    return new Promise((resolve) => {
      execFile('ssh', args, { timeout: REMOTE_PROBE_TIMEOUT_MS, windowsHide: true }, (error) => resolve(!error));
    });
  }

  /**
   * The active-reap recipe for a live remote session — including the remote PID
   * once the boot sentinel has arrived — or undefined for a local / plain-shell
   * session. Read by main to durably ledger the recipe (Rule 1: main owns the
   * on-disk record; the renderer never supplies these values).
   */
  getRemoteReap(id: string): RemoteReap | undefined {
    return this.live.get(id)?.remoteReap;
  }

  close(id: string) {
    this.stdinOpeningPromptCleanup.get(id)?.();
    const l = this.live.get(id);
    if (!l) return;
    l.closeRequested = true;
    if (l.reattach) {
      // `tmux kill-session` only SIGHUPs the pane. SIGKILL the agent first so a
      // HUP-ignoring process cannot orphan out of the session we are closing.
      this.maybeReapRemote(l);
      void this.killRemoteTmux(id).then((terminated) => {
        const live = this.live.get(id);
        if (!live || !terminated) return;
        this.disarmReattach(live);
        try {
          terminatePtyProcessTree(live.proc, { signal: 'SIGTERM' });
        } catch {
          /* ignore */
        }
        if (!live.session.pid) this.finalizeExit(id, 0);
      });
      return;
    }
    if (l.localTmuxBacked) void killLocalTmuxSession(id);
    // A user/host close must win over a pending remote reconnect: disarm the
    // reattach recipe (and any scheduled timer) BEFORE killing, so the pty's
    // onExit finalizes the session instead of scheduling another re-attach.
    this.disarmReattach(l);
    try {
      // The PTY child is a process-group leader; terminate the whole group so
      // agent CLIs and their descendants cannot survive as orphaned spawns.
      terminatePtyProcessTree(l.proc, { signal: 'SIGTERM' });
    } catch {
      /* ignore */
    }
    // Killing the local ssh proxy only SIGHUPs the remote; actively SIGKILL a
    // HUP-ignoring remote agent by its captured PID so it can't orphan.
    this.maybeReapRemote(l);
    // If the kill lands during a reconnect backoff there's no live proc to fire
    // onExit, so finalize here — disarmReattach already ensured we won't loop.
    if (!l.session.pid) this.finalizeExit(id, 0);
  }

  /**
   * Close a session the launcher itself decided to end (the auto-close Stop
   * hook fired). Marks the exit as expected so `onExit` reports code 0 — a
   * scheduled run that finished cleanly shouldn't log as an error just
   * because `proc.kill()` delivers a signal. Returns false if already gone.
   */
  closeExpected(id: string): boolean {
    this.stdinOpeningPromptCleanup.get(id)?.();
    const l = this.live.get(id);
    if (!l) return false;
    l.closeRequested = true;
    if (l.reattach) {
      const localAlreadyGone = l.session.pid === undefined;
      this.maybeReapRemote(l);
      void this.killRemoteTmux(id).then((terminated) => {
        const live = this.live.get(id);
        if (!live || !terminated) return;
        this.expectedClose.add(id);
        this.disarmReattach(live);
        try {
          const expectedTermination = live.proc as ExecutionSession & { terminateExpected?: () => void };
          if (expectedTermination.terminateExpected) expectedTermination.terminateExpected();
          else terminatePtyProcessTree(live.proc, { signal: 'SIGTERM' });
        } catch {
          /* already dead — the onExit (if any) will still clear the flag */
        }
        if (!live.session.pid) this.finalizeExit(id, 0);
      });
      // SSH can already be gone when tmux teardown closes the proxy. Drop the
      // local session now; the remote kill above still runs to completion.
      if (localAlreadyGone) {
        this.expectedClose.add(id);
        this.disarmReattach(l);
        this.finalizeExit(id, 0);
      }
      return true;
    }
    this.expectedClose.add(id);
    if (l.localTmuxBacked) void killLocalTmuxSession(id);
    this.disarmReattach(l);
    try {
      const expectedTermination = l.proc as ExecutionSession & { terminateExpected?: () => void };
      if (expectedTermination.terminateExpected) expectedTermination.terminateExpected();
      else terminatePtyProcessTree(l.proc, { signal: 'SIGTERM' });
    } catch {
      /* already dead — the onExit (if any) will still clear the flag */
    }
    // Same active reap as close(): drop a HUP-ignoring remote agent by PID.
    this.maybeReapRemote(l);
    if (!l.session.pid) this.finalizeExit(id, 0);
    return true;
  }

  /**
   * Live sessions {@link killAll} (with `preserveLocalTmux`) will terminate: not local-tmux-backed and
   * not remote-tmux-wrapped, so they cannot be reattached after the app quits.
   */
  listEndingAtShutdown(): TerminalSession[] {
    return [...this.live.values()]
      .filter((l) => !l.localTmuxBacked && !l.session.remoteTmuxId && l.session.status !== 'exited')
      .map((l) => l.session);
  }

  killAll(opts?: { preserveLocalTmux?: boolean }) {
    for (const [id, live] of this.live) {
      if (opts?.preserveLocalTmux && live.localTmuxBacked) continue;
      this.close(id);
    }
  }

  /**
   * Toggle the headless flag on a live session. Headless tabs stay visible
   * to `list()` but the renderer hides them from the tab strip — used when
   * the user detaches a tab to the background ("Send to background"; the pty
   * keeps running). Returns the updated session, or null if missing.
   */
  setHeadless(id: string, headless: boolean): TerminalSession | null {
    const live = this.live.get(id);
    if (!live) return null;
    if (live.session.headless === headless) return live.session;
    live.session.headless = headless || undefined;
    this.emit('sessionUpdated', live.session);
    return live.session;
  }

  /**
   * Toggle the per-agent Heartbeat opt-in on a live session (the idle-nudge
   * feature; see {@link HeartbeatService}). Mirrors {@link setHeadless}: stores
   * the flag on the session and emits `sessionUpdated` so the renderer reflects
   * it without a separate channel. Returns the updated session, or null if
   * missing. Background agents (scheduled/headless) shouldn't be enabled — the
   * UI hides the toggle for them and the service re-checks before nudging.
   */
  setHeartbeat(id: string, on: boolean): TerminalSession | null {
    const live = this.live.get(id);
    if (!live) return null;
    if ((live.session.heartbeat ?? false) === on) return live.session;
    live.session.heartbeat = on || undefined;
    this.emit('sessionUpdated', live.session);
    return live.session;
  }

  /**
   * Stamp a DETECTED Codex rollout session id onto a live session. Codex mints
   * its own UUID (unlike claude's forced `--session-id`), so it's resolved after
   * spawn on the first transcript read (see `CodexSessionResolver`) and reported
   * here so the record carries it — restore then does `codex resume <id>` to
   * reopen THIS conversation. Idempotent + main-authoritative: the id comes from
   * main's own rollout scan, never renderer/agent free-text (Rule 1). Emits
   * `sessionUpdated` so the renderer snapshot picks it up. No-op if unknown or
   * already set.
   */
  setCodexSessionId(id: string, codexSessionId: string): TerminalSession | null {
    const live = this.live.get(id);
    if (!live) return null;
    if (live.session.codexSessionId === codexSessionId) return live.session;
    live.session.codexSessionId = codexSessionId;
    this.emit('sessionUpdated', live.session);
    return live.session;
  }

  /**
   * Stamp a DETECTED OpenCode session id onto a live session. OpenCode mints
   * its own id server-side (unlike claude's forced `--session-id`), so it's
   * resolved after spawn via `OpenCodeSessionResolver` and reported here so
   * the record carries it — restore then does `opencode --session <id>` to
   * reopen THIS conversation. Idempotent + main-authoritative: the id comes
   * from main's own `opencode session list` query, never renderer/agent
   * free-text (Rule 1). Emits `sessionUpdated` so the renderer snapshot picks
   * it up. No-op if unknown or already set.
   */
  setOpenCodeSessionId(id: string, openCodeSessionId: string): TerminalSession | null {
    const live = this.live.get(id);
    if (!live) return null;
    if (live.session.openCodeSessionId === openCodeSessionId) return live.session;
    live.session.openCodeSessionId = openCodeSessionId;
    this.emit('sessionUpdated', live.session);
    return live.session;
  }

  /** Apply validated, harness-owned native session identity detected by main. */
  setNativeSessionFields(
    id: string,
    patch: import('./harness/session-adapter.js').NativeSessionPatch
  ): TerminalSession | null {
    const live = this.live.get(id);
    if (!live) return null;
    let changed = false;
    if ('codexSessionId' in patch && live.session.codexSessionId !== patch.codexSessionId) {
      live.session.codexSessionId = patch.codexSessionId;
      changed = true;
    }
    if ('openCodeSessionId' in patch && live.session.openCodeSessionId !== patch.openCodeSessionId) {
      live.session.openCodeSessionId = patch.openCodeSessionId;
      changed = true;
    }
    if (changed) this.emit('sessionUpdated', live.session);
    return live.session;
  }

  /** Stamp opaque main-owned restore authority onto a live session. */
  setRestoreCapabilityId(id: string, restoreCapabilityId: string): TerminalSession | null {
    const live = this.live.get(id);
    if (!live) return null;
    live.session.restoreCapabilityId = restoreCapabilityId;
    this.emit('sessionUpdated', live.session);
    return live.session;
  }
}

// `cleanExtraArgs` + `mergeAllowedTools` now live in `./harness/argv-utils.js`
// (shared by the local assembly here AND every provider's remote path, so the
// two can't drift). `cleanExtraArgs` also resolves bare `--model` family aliases
// (Bedrock/Vertex/Foundry) at that single funnel point — see argv-utils.js.
// Re-exported here to preserve the historical import surface
// (`import { cleanExtraArgs } from '../pty.js'` in tests + callers).
export { cleanExtraArgs, mergeAllowedTools, mergeDisallowedTools };

/**
 * Deterministic per-session remote loopback port for the reverse-tunnel hook
 * forward. Hashing the session id (unique) gives a stable port so a reconnect
 * reuses the SAME `-R` forward and concurrent agents on one host don't collide,
 * confined to a high ephemeral band [49200, 51200).
 */
export function remotePortForSession(sessionId: string): number {
  const REMOTE_HOOK_PORT_BASE = 49_200;
  const REMOTE_HOOK_PORT_RANGE = 2_000; // → [49200, 51200)
  let h = 0;
  for (let i = 0; i < sessionId.length; i++) {
    h = (h * 31 + sessionId.charCodeAt(i)) >>> 0;
  }
  return REMOTE_HOOK_PORT_BASE + (h % REMOTE_HOOK_PORT_RANGE);
}

/**
 * Detect ssh's remote-port-forwarding failure warning in a chunk of the ssh
 * output stream. When an `ssh -R` reverse forward can't bind on the remote (the
 * loopback port is already taken, or the sshd's `AllowTcpForwarding`/`GatewayPorts`
 * disallow it), OpenSSH prints, to the session's stderr (which our pty merges
 * into the data stream):
 *
 *   Warning: remote port forwarding failed for listen port 49999
 *
 * This is the ONLY honest, self-contained signal that the tunnel didn't come up:
 * a second ssh connection can't observe the `-R` binding (it lives inside the
 * interactive session), so an out-of-band probe would be meaningless. We match
 * the warning to downgrade the session's optimistic `remoteTunnel` posture to a
 * failed one with a human-readable reason. Pure + exported for tests. Returns the
 * listen port when matched (for the reason string), else null.
 */
export function detectRemoteForwardFailure(chunk: string): number | null {
  const m = chunk.match(/remote port forwarding failed for listen port (\d+)/i);
  return m ? Number(m[1]) : null;
}

/**
 * Build the inline `--settings` JSON that registers our per-session hooks.
 * `--settings` MERGES with the user's settings files, so this adds hooks
 * without disturbing their config. Every command relies only on `sh` + `curl`
 * (both present on macOS) and exits 0 so it stays fire-and-forget — a hook
 * must never block the agent.
 *
 *  - `stop` (opt-in): a Stop hook that POSTs to `$ZCC_HOOK_URL` so the scheduler
 *    learns the turn ended (and, for auto-close tasks, the pty gets killed).
 *    Guards on `stop_hook_active` so a re-entrant Stop fire can't race the kill.
 *  - `notify` (opt-in): the live-status hooks that let the UI show
 *    "blocked — needs you". Two independent producers cover the two ways a
 *    Claude turn can stop for the user:
 *      · Notification → POST `/blocked`, but ONLY for the notification types
 *        that mean "waiting on the user" (permission_prompt / elicitation_dialog).
 *        idle_prompt / auth_success / elicitation_complete are skipped — idle is
 *        already covered by the OSC title, and treating it as blocked would make
 *        every finished turn look stuck.
 *      · PreToolUse/PostToolUse matched to `AskUserQuestion` → POST
 *        `/blocked` and `/unblocked`. AskUserQuestion is the built-in
 *        interactive multi-choice prompt (a TOOL, not a notification — it
 *        doesn't reliably fire Notification), so the tool boundary is the
 *        dependable signal: Pre fires as the prompt opens, Post when answered.
 *    Both are cleared by UserPromptSubmit / Stop → POST `/unblocked`, so the
 *    overlay drops the moment the user answers or the turn ends.
 *  - `subagents` (opt-in): a PreToolUse matched to `Task` → POST `/start` and a
 *    SubagentStop → POST `/stop`, so the UI can badge the live count of
 *    sub-agents (Task tool spawns) running under the parent session.
 *  - `toolActivity` (opt-in): a match-all PreToolUse → POST `/start` and a
 *    match-all PostToolUse → POST `/stop`, bracketing EVERY tool call (not
 *    just Task/AskUserQuestion) so `AgentStatusTracker` can veto a false `idle`
 *    OSC reading while a quiet tool (Bash, WebSearch, …) is still running. Also
 *    appends a Stop → POST `/clear` drift guard, since a turn can't end
 *    mid-tool. See `docs/live-agent-status-plan.md` §"Hooks — done truth and
 *    idle-veto".
 *  - `overseer` (experimental, opt-in): a SYNCHRONOUS match-all PreToolUse that
 *    POSTs the tool-call event and ECHOES the server's permission decision —
 *    the one hook here that blocks the agent and prints output. Fail-open: any
 *    error / empty reply leaves the normal prompt intact. See {@link Overseer}.
 *  - `contentScreen` (experimental, opt-in): a SYNCHRONOUS match-all PostToolUse
 *    that POSTs the tool-RESULT event and ECHOES the server's verdict as
 *    `additionalContext` — screens inbound content rather than gating an
 *    outbound call, so there's no permission decision, only an optional
 *    warning. Fail-open, same posture as `overseer`. See {@link ContentScreen}.
 */
/** @deprecated Claude hook encoding belongs to `harness/claude/hooks`. */
function buildHookSettings(opts: {
  stop: boolean;
  notify: boolean;
  firstPrompt?: boolean;
  subagents?: boolean;
  /**
   * Generic tool-in-flight idle-veto (opt-in). See the doc comment above.
   */
  toolActivity?: boolean;
  overseer?: boolean;
  /**
   * curl `-m` (max seconds) for the synchronous Overseer hook. Must sit just
   * above the server's decision-timeout guard. Default 10 (fast path); widened
   * by the caller when the deep "think harder" tier is enabled.
   */
  overseerCurlMaxSec?: number;
  /**
   * Content Screen (experimental, opt-in) — the synchronous PostToolUse
   * counterpart to `overseer`. See {@link ContentScreen}.
   */
  contentScreen?: boolean;
  /**
   * curl `-m` (max seconds) for the synchronous Content Screen hook. Mirrors
   * `overseerCurlMaxSec`: must sit just above the server's
   * `contentScreenDecisionTimeoutMs` guard. Defaults to 10.
   */
  contentScreenCurlMaxSec?: number;
  /**
   * Auto-mode classifier trust block (the `autoMode` settings key). When present
   * it's merged alongside `hooks` in the same `--settings` payload. Undefined ⇒
   * omitted entirely (the bare `--permission-mode auto` flag still enables auto
   * mode; this only tunes the classifier).
   */
  autoMode?: Record<string, unknown>;
}): string {
  // node-pty passes argv without a shell, so the whole JSON needs no shell
  // escaping — but each command itself runs under `sh -c`, hence the inner
  // quoting care (single-quoted literals embedded in a single-quoted argv).
  const hooks: Record<string, unknown[]> = {};

  if (opts.stop) {
    const stopCmd =
      'ZCC_IN=$(cat); ' +
      'case "$ZCC_IN" in *\'"stop_hook_active":true\'*) exit 0;; esac; ' +
      'if [ -n "$ZCC_HOOK_URL" ]; then ' +
      'curl -s -m 5 -X POST "$ZCC_HOOK_URL" >/dev/null 2>&1 || true; ' +
      'fi; exit 0';
    hooks.Stop = [{ matcher: '', hooks: [{ type: 'command', command: stopCmd }] }];
  }

  if (opts.notify) {
    // POST /blocked. Reads (and discards) the event JSON on stdin first so the
    // hook stays well-behaved, then pings the callback.
    const postBlocked =
      'cat >/dev/null 2>&1; ' +
      '[ -n "$ZCC_NOTIFY_URL" ] && ' +
      'curl -s -m 5 -X POST "$ZCC_NOTIFY_URL/blocked" >/dev/null 2>&1 || true; exit 0';
    // POST /unblocked — the user answered / the turn ended.
    const postUnblocked =
      'cat >/dev/null 2>&1; ' +
      '[ -n "$ZCC_NOTIFY_URL" ] && ' +
      'curl -s -m 5 -X POST "$ZCC_NOTIFY_URL/unblocked" >/dev/null 2>&1 || true; exit 0';
    // Notification: only the types that mean "waiting on the user". We match
    // notification_type substrings (no jq dependency) and deliberately list
    // them explicitly rather than match-all — elicitation_complete /
    // elicitation_response / idle_prompt / auth_success are NOT blocked states,
    // so a match-all would produce false reds.
    const notifyBlocked =
      'ZCC_IN=$(cat); ' +
      'case "$ZCC_IN" in ' +
      '*\'"permission_prompt"\'*|*\'"elicitation_dialog"\'*) ' +
      '[ -n "$ZCC_NOTIFY_URL" ] && ' +
      'curl -s -m 5 -X POST "$ZCC_NOTIFY_URL/blocked" >/dev/null 2>&1 || true;; ' +
      'esac; exit 0';

    hooks.Notification = [{ matcher: '', hooks: [{ type: 'command', command: notifyBlocked }] }];
    // AskUserQuestion is a built-in TOOL (the interactive multi-choice prompt),
    // not a notification — so we catch it at the tool boundary, which is the
    // reliable signal: PreToolUse fires just before the prompt is shown, and
    // PostToolUse fires once the user picks. The matcher scopes these to that
    // one tool, so no other tool call is touched.
    hooks.PreToolUse = [
      { matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: postBlocked }] }
    ];
    hooks.PostToolUse = [
      { matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: postUnblocked }] }
    ];
    // A submitted prompt means the previous wait ended and a new lifecycle turn
    // began. Stop deliberately does NOT send this callback: turn completion has
    // its own route, and treating it as "unblocked" would reopen a completed
    // turn immediately after it becomes idle.
    hooks.UserPromptSubmit = [
      { matcher: '', hooks: [{ type: 'command', command: postUnblocked }] }
    ];
  }

  if (opts.firstPrompt) {
    // Forward the prompt JSON (stdin) so the main process can name the tab from
    // the first instruction. Distinct from the notify `/unblocked` command:
    // that one discards stdin and pings a fixed URL; this one sends the body so
    // we get the prompt text. Best-effort, exit 0 — a hook must never block the
    // agent. Idempotency lives in the main process (it names once per session),
    // so it's fine that this fires on every prompt.
    const postFirstPrompt =
      'ZCC_IN=$(cat); ' +
      '[ -n "$ZCC_FIRSTPROMPT_URL" ] && ' +
      'printf "%s" "$ZCC_IN" | ' +
      'curl -s -m 5 -X POST --data-binary @- "$ZCC_FIRSTPROMPT_URL" >/dev/null 2>&1 || true; exit 0';
    const firstPromptHook = { type: 'command', command: postFirstPrompt };
    if (Array.isArray(hooks.UserPromptSubmit)) {
      // Add as a second UserPromptSubmit entry so it coexists with the notify
      // `/unblocked` command without one consuming the other's stdin.
      (hooks.UserPromptSubmit as unknown[]).push({
        matcher: '',
        hooks: [firstPromptHook]
      });
    } else {
      hooks.UserPromptSubmit = [{ matcher: '', hooks: [firstPromptHook] }];
    }
  }

  if (opts.subagents) {
    // Sub-agent (Task tool) live-count + per-child identity. PreToolUse matched
    // to `Task` fires the instant a sub-agent is dispatched; SubagentStop fires
    // when one finishes. The trailing path segment (`start`/`stop`) selects the
    // event. Best-effort, exit 0, never blocks.
    //
    // `start` FORWARDS the event JSON on stdin (it carries `tool_input`'s
    // `description`/`subagent_type`, which main parses into the child node) —
    // same `printf | curl --data-binary @-` idiom as the firstprompt hook, no
    // jq. The 5 s curl timeout + `|| true; exit 0` + main's 64 KB server-side
    // cap bound every failure mode, so a large/slow payload can never stall the
    // Task spawn. Even an empty/garbage body still POSTs `/start`, so the COUNT
    // stays exact regardless of whether identity parsed.
    const postStart =
      'ZCC_IN=$(cat); ' +
      '[ -n "$ZCC_SUBAGENT_URL" ] && ' +
      'printf "%s" "$ZCC_IN" | ' +
      'curl -s -m 5 -X POST --data-binary @- "$ZCC_SUBAGENT_URL/start" >/dev/null 2>&1 || true; exit 0';
    // `stop` (SubagentStop) carries no `tool_input` — nothing to forward, so it
    // keeps discarding stdin. Start→stop correlation is solved in main (FIFO),
    // not by the stop payload.
    const postStop =
      'cat >/dev/null 2>&1; ' +
      '[ -n "$ZCC_SUBAGENT_URL" ] && ' +
      'curl -s -m 5 -X POST "$ZCC_SUBAGENT_URL/stop" >/dev/null 2>&1 || true; exit 0';
    const taskStart = { matcher: 'Task', hooks: [{ type: 'command', command: postStart }] };
    // PreToolUse may already carry the notify AskUserQuestion entry — append the
    // Task matcher rather than clobber it. Each entry is scoped to its own tool.
    if (Array.isArray(hooks.PreToolUse)) {
      hooks.PreToolUse.push(taskStart);
    } else {
      hooks.PreToolUse = [taskStart];
    }
    // SubagentStop has no tool matcher (it's a lifecycle event, not a tool
    // boundary) — match-all is correct here.
    hooks.SubagentStop = [{ matcher: '', hooks: [{ type: 'command', command: postStop }] }];
  }

  if (opts.toolActivity) {
    // Generic idle-veto: bracket EVERY tool call, not just Task/AskUserQuestion,
    // so a quiet Bash/WebSearch/etc. call doesn't get misread as idle. Discards
    // stdin (only the boundary matters, never the tool identity) — same
    // discard-then-ping idiom as the notify/subagent commands.
    const postToolStart =
      'cat >/dev/null 2>&1; ' +
      '[ -n "$ZCC_TOOLACTIVITY_URL" ] && ' +
      'curl -s -m 5 -X POST "$ZCC_TOOLACTIVITY_URL/start" >/dev/null 2>&1 || true; exit 0';
    const postToolStop =
      'cat >/dev/null 2>&1; ' +
      '[ -n "$ZCC_TOOLACTIVITY_URL" ] && ' +
      'curl -s -m 5 -X POST "$ZCC_TOOLACTIVITY_URL/stop" >/dev/null 2>&1 || true; exit 0';
    const toolStartHook = { matcher: '', hooks: [{ type: 'command', command: postToolStart }] };
    const toolStopHook = { matcher: '', hooks: [{ type: 'command', command: postToolStop }] };
    // Append rather than clobber — PreToolUse/PostToolUse may already carry the
    // notify AskUserQuestion / subagents Task / overseer entries. Each entry is
    // independent and gets its own stdin copy, so they don't interfere.
    if (Array.isArray(hooks.PreToolUse)) {
      hooks.PreToolUse.push(toolStartHook);
    } else {
      hooks.PreToolUse = [toolStartHook];
    }
    if (Array.isArray(hooks.PostToolUse)) {
      hooks.PostToolUse.push(toolStopHook);
    } else {
      hooks.PostToolUse = [toolStopHook];
    }
    // Drift guard: a turn can't end mid-tool-call, so reset the in-flight
    // counter on Stop in case a PostToolUse never fired (e.g. a killed tool).
    const postToolClear = {
      type: 'command',
      command:
        'cat >/dev/null 2>&1; ' +
        '[ -n "$ZCC_TOOLACTIVITY_URL" ] && ' +
        'curl -s -m 5 -X POST "$ZCC_TOOLACTIVITY_URL/clear" >/dev/null 2>&1 || true; exit 0'
    };
    if (Array.isArray(hooks.Stop)) {
      (hooks.Stop[0] as { hooks: unknown[] }).hooks.push(postToolClear);
    } else {
      hooks.Stop = [{ matcher: '', hooks: [postToolClear] }];
    }
  }

  if (opts.overseer) {
    // Experimental auto-approval. UNLIKE every other hook here, this one is
    // SYNCHRONOUS and PRINTS its output: it pipes the PreToolUse event JSON
    // (stdin) to our local server and echoes the server's reply to stdout, which
    // Claude Code parses as a `{hookSpecificOutput:{permissionDecision}}`
    // verdict. Fail-open by construction:
    //   · no URL / curl error / non-2xx → curl prints nothing → empty stdout →
    //     Claude Code sees no decision → the agent's normal prompt is unchanged.
    //   · `exit 0` always, so a failure is never a *blocking* hook error (that
    //     would need exit 2). The worst case is "no opinion".
    // `-m <sec>` bounds the wait just above the server's own decision timeout,
    // so a hung server still degrades to the normal prompt rather than wedging
    // the agent. The default 10s sits above the fast path's 8s guard; when the
    // deep "think harder" tier is on the caller widens this to sit above the
    // larger deep guard (the escalated call blocks a few extra seconds while a
    // stronger model reasons). `--data-binary @-` forwards the body verbatim.
    const curlMaxSec = opts.overseerCurlMaxSec ?? 10;
    const overseerCmd =
      'ZCC_IN=$(cat); ' +
      'if [ -n "$ZCC_OVERSEER_URL" ]; then ' +
      'printf "%s" "$ZCC_IN" | ' +
      `curl -s -m ${curlMaxSec} -X POST --data-binary @- "$ZCC_OVERSEER_URL" 2>/dev/null || true; ` +
      'fi; exit 0';
    // Match-all (empty matcher) so every tool call is offered to the cascade;
    // the server decides per call. Appended to any existing PreToolUse entries
    // (notify's AskUserQuestion, subagents' Task) — each entry is independent,
    // gets its own stdin copy, and only THIS one emits a decision, so they don't
    // interfere. When multiple PreToolUse hooks answer, Claude Code takes the
    // most restrictive, so our `allow` can never override another hook's block.
    const overseerHook = { matcher: '', hooks: [{ type: 'command', command: overseerCmd }] };
    if (Array.isArray(hooks.PreToolUse)) {
      hooks.PreToolUse.push(overseerHook);
    } else {
      hooks.PreToolUse = [overseerHook];
    }
  }

  if (opts.contentScreen) {
    // Experimental inbound content screen. Like `overseer` this is SYNCHRONOUS
    // and PRINTS its output, but on PostToolUse: it pipes the tool-RESULT event
    // JSON (stdin, carries `tool_response`) to our local server and echoes the
    // reply, which Claude Code parses as a `{hookSpecificOutput:
    // {additionalContext}}` warning injected into the agent's context — there is
    // no permission decision to make this late, so this is the only lever left.
    // Fail-open by construction, same posture as the overseer command: no URL /
    // curl error / non-2xx / empty reply → empty stdout → no warning is added,
    // the tool result reaches the agent exactly as it would have anyway.
    // `-m <sec>` sits just above the server's decision-timeout guard, same
    // rationale as the overseer command's ceiling.
    const contentScreenCurlMaxSec = opts.contentScreenCurlMaxSec ?? 10;
    const contentScreenCmd =
      'ZCC_IN=$(cat); ' +
      'if [ -n "$ZCC_CONTENTSCREEN_URL" ]; then ' +
      'printf "%s" "$ZCC_IN" | ' +
      `curl -s -m ${contentScreenCurlMaxSec} -X POST --data-binary @- "$ZCC_CONTENTSCREEN_URL" 2>/dev/null || true; ` +
      'fi; exit 0';
    // Match-all (empty matcher): every tool's result is offered to the cascade,
    // which decides per-call whether the tool is even screenable (see
    // isScreenableTool). Appended to any existing PostToolUse entries (notify's
    // AskUserQuestion) — each gets its own stdin copy and only this one emits
    // `additionalContext`, so they don't interfere.
    const contentScreenHook = { matcher: '', hooks: [{ type: 'command', command: contentScreenCmd }] };
    if (Array.isArray(hooks.PostToolUse)) {
      hooks.PostToolUse.push(contentScreenHook);
    } else {
      hooks.PostToolUse = [contentScreenHook];
    }
  }

  const settings: Record<string, unknown> = { hooks };
  if (opts.autoMode) settings.autoMode = opts.autoMode;
  return JSON.stringify(settings);
}

/**
 * Build the `autoMode` settings block from AppConfig, or undefined when the
 * operator hasn't customized any classifier trust (the bare flag is enough). Each
 * rule list is prefixed with the literal `"$defaults"` so operator entries extend
 * — never replace — Claude Code's built-in guardrails (per the auto-mode-config
 * docs: an array without `"$defaults"` discards every built-in rule for that
 * section). Called only when the launch is actually in auto mode.
 */
/** @deprecated Claude auto-mode settings belong to `harness/claude/hooks`. */
export function buildAutoModeSettings(config: AppConfig): Record<string, unknown> | undefined {
  const block: Record<string, unknown> = {};
  const withDefaults = (arr?: string[]) =>
    arr && arr.length > 0 ? ['$defaults', ...arr] : undefined;
  const env = withDefaults(config.autoModeEnvironment);
  if (env) block.environment = env;
  const allow = withDefaults(config.autoModeAllow);
  if (allow) block.allow = allow;
  const soft = withDefaults(config.autoModeSoftDeny);
  if (soft) block.soft_deny = soft;
  const hard = withDefaults(config.autoModeHardDeny);
  if (hard) block.hard_deny = hard;
  if (config.autoModeClassifyAllShell === true) block.classifyAllShell = true;
  return Object.keys(block).length > 0 ? block : undefined;
}
