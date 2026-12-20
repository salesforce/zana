/**
 * Fake agent-harness binaries for deterministic e2e specs.
 *
 * Generalizes the inline `STUB` shell script that used to live in
 * `agent-status-hydrate.spec.ts`. A spec points a launch profile's binary config
 * key (`claudeBinary` / `cursorBinary` / `codexBinary` / `piBinary`) at one of
 * these stubs so the app spawns a REAL pty running a controlled sequence — no
 * network, no real CLI, no flakiness.
 *
 * How agent state is driven: main's `AgentStatusTracker.classifyOscTitle`
 * (src/main/agent-status.ts) classifies ANY profile's OSC-2 title — a leading
 * braille glyph (U+2800–U+28FF) or `✻` (U+273B) → `working`, a leading `✳`
 * (U+2733) → `idle`,
 * anything else → no change. So:
 *   - profile 'claude'  emits those OSC titles (drives working/idle lanes),
 *   - profile 'generic' emits plain stdout (codex/pi/cursor shape — the tracker
 *     leaves OSC state untouched; they surface via activity heuristics instead).
 *
 * The octal escapes below are interpreted by the shell's `printf`, NOT by JS —
 * they must be the byte-exact sequence `extractLastOscTitle` parses. This is the
 * load-bearing detail; a wrong byte yields a title the classifier ignores.
 */
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

export type HarnessProfile = 'claude' | 'generic';

export type HarnessSequence =
  /** Braille spinner (working) then block forever. The classic "hold working" stub. */
  | 'working-hold'
  /** Enter blocked through the real notify callback, then hold there. */
  | 'blocked-hold'
  /** Work briefly, then settle to ✳ idle and hold — drives a working→idle transition. */
  | 'work-then-idle'
  /** Work briefly, then clean exit(code) — drives the onExit lifecycle. */
  | 'work-then-exit'
  /** Exercise live notify + Stop lifecycle callbacks, then hold at the prompt. */
  | 'lifecycle-flow'
  /** Generic agent: plain stdout, no OSC title, hold forever. */
  | 'plain-hold'
  /** Generic agent: plain stdout, then exit(code). */
  | 'plain-exit';

export interface FakeAgentOptions {
  /** 'claude' → OSC titles; 'generic' → plain stdout. Defaults from `sequence`. */
  profile?: HarnessProfile;
  /** A named canned sequence. Ignored when `script` is provided. */
  sequence?: HarnessSequence;
  /** Fully custom shell body (sans shebang) — overrides the preset. */
  script?: string;
  /** Exit code for the *-exit sequences (default 0). */
  exitCode?: number;
  /** Idle title text after the working phase (work-then-idle, claude). */
  idleTitle?: string;
  /** Working title text (claude sequences). */
  workingTitle?: string;
  /**
   * Absolute path of a stream-json Claude fixture. When set, the stub `exec`s it for
   * `--input-format` invocations (Modern discovery/bridge) like a real single `claude`.
   */
  streamJsonFixture?: string;
}

export interface FakeAgentBinary {
  /** Absolute path to the executable stub — point a `*Binary` config key here. */
  path: string;
  /** The tmp dir holding it (call `cleanup()` or rm this in a spec's finally). */
  dir: string;
  /** Remove the tmp dir (best-effort). */
  cleanup(): void;
}

/**
 * Hold-forever stub for Cursor/Codex/Pi/OpenCode CLI Agent launches.
 * Answers `--version` immediately with a calver at/above every family's reviewed
 * floor (Cursor 2026.01.23, OpenCode 1.18.0, Codex 0.140.0, Pi 0.52.12).
 * OpenCode Edits injects `--agent build --auto`; launch-time preflight
 * (`discoverRoleTargets`) must see `build` as a directly-launchable primary or
 * the spawn is blocked (`role target unavailable`). Answer `agent list` /
 * `debug agent` the same way the catalog fixture does, then hold.
 * Other catalog probes (`--list-models`, `app-server`, `acp`, and Grok's ACP
 * model list `models`) exit 0 so `refreshCatalog` / ACP `list_models` do not
 * hang, then `cat`. ACP runs the configured native binary, so an unanswered
 * `models` would hold Check status until the bridge's 30 s list timeout.
 * Do not use {@link makeFakeOpenCodeBinary} here — that fixture exits 64 on spawn.
 */
export function makeFakeGenericHoldBinary(version = '2026.09.02'): FakeAgentBinary {
  return makeFakeAgentBinary({
    profile: 'generic',
    script: [
      `if [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi`,
      'if [ "$1" = "agent" ] && [ "$2" = "list" ]; then',
      '  echo "build (primary)"',
      '  echo "plan (primary)"',
      '  exit 0',
      'fi',
      'if [ "$1" = "debug" ] && [ "$2" = "agent" ]; then',
      '  echo "{\\"name\\":\\"$3\\",\\"permission\\":{\\"read\\":true},\\"tools\\":{\\"bash\\":true}}"',
      '  exit 0',
      'fi',
      'if [ "$1" = "--list-models" ] || [ "$1" = "models" ] || [ "$1" = "app-server" ] || [ "$1" = "agent" ] || [ "$1" = "acp" ]; then exit 0; fi',
      'echo "generic agent running"',
      'cat'
    ].join('\n')
  });
}

/**
 * Deterministic OpenCode catalog for Electron tests. Exercises `agent list` and
 * `debug agent` without reading a developer's OpenCode configuration.
 */
export function makeFakeOpenCodeBinary(): FakeAgentBinary {
  return makeFakeAgentBinary({
    profile: 'generic',
    script: [
      'if [ "$1" = "--version" ]; then echo "1.18.10"; exit 0; fi',
      'if [ "$1" = "agent" ] && [ "$2" = "list" ]; then',
      '  echo "build (primary)"',
      '  echo "plan (primary)"',
      '  echo "hidden-system (primary)"',
      '  echo "worker (subagent)"',
      '  exit 0',
      'fi',
      'if [ "$1" = "debug" ] && [ "$2" = "agent" ]; then',
      '  if [ "$3" = "hidden-system" ]; then',
      '    echo "{\\"name\\":\\"hidden-system\\",\\"hidden\\":true,\\"permission\\":{\\"read\\":true}}"',
      '  else',
      '    echo "{\\"name\\":\\"$3\\",\\"permission\\":{\\"read\\":true},\\"tools\\":{\\"bash\\":true}}"',
      '  fi',
      '  exit 0',
      'fi',
      'echo "unexpected fake OpenCode invocation: $*" >&2',
      'exit 64'
    ].join('\n')
  });
}

/** OpenCode fixture whose catalog changes only after its marker file appears. */
export function makeRefreshableFakeOpenCodeBinary(): FakeAgentBinary & {
  refreshMarker: string;
  catalogCalls: string;
} {
  const binary = makeFakeAgentBinary({
    profile: 'generic',
    script: [
      'ROOT=$(dirname "$0")',
      'if [ "$1" = "--version" ]; then echo "1.18.10"; exit 0; fi',
      'if [ "$1" = "agent" ] && [ "$2" = "list" ]; then',
      '  printf "%s\\n" "$*" >> "$ROOT/catalog-calls"',
      '  echo "build (primary)"',
      '  if [ -f "$ROOT/refresh-marker" ]; then echo "review (primary)"; else echo "plan (primary)"; fi',
      '  exit 0',
      'fi',
      'if [ "$1" = "debug" ] && [ "$2" = "agent" ]; then',
      '  echo "{\\"name\\":\\"$3\\",\\"permission\\":{\\"read\\":true}}"',
      '  exit 0',
      'fi',
      'exit 64'
    ].join('\n')
  });
  return {
    ...binary,
    refreshMarker: join(binary.dir, 'refresh-marker'),
    catalogCalls: join(binary.dir, 'catalog-calls')
  };
}

// U+2809 ⠉ braille "working" spinner glyph, as shell printf octal bytes.
const BRAILLE_WORKING = '\\342\\240\\211';
// U+2733 ✳ idle/done marker, as shell printf octal bytes.
const IDLE_MARK = '\\342\\234\\263';

/** Emit an OSC-2 title (`ESC ] 2 ; <title> BEL`) via printf, byte-exact. */
function oscTitle(title: string): string {
  return `printf '\\033]2;${title}\\007'`;
}

const HOLD = 'cat';

function presetBody(opts: FakeAgentOptions): string {
  const profile = opts.profile ?? 'claude';
  const seq = opts.sequence ?? (profile === 'claude' ? 'working-hold' : 'plain-hold');
  const working = opts.workingTitle ?? 'Cooking';
  const idle = opts.idleTitle ?? 'ready';
  const code = opts.exitCode ?? 0;

  // Report a Claude version at the reviewed evidence floor so model-target
  // preflight (Haiku, etc.) does not block e2e launches as "CLI version below
  // reviewed floor (installed 1.0.0, requires >= 2.1.220)".
  const versionIntercept = 'if [ "$1" = "--version" ]; then echo "2.1.220 (Claude Code)"; exit 0; fi\n';

  switch (seq) {
    case 'working-hold':
      return `${versionIntercept}${oscTitle(`${BRAILLE_WORKING} ${working}`)}\n${HOLD}`;
    case 'blocked-hold':
      return [
        versionIntercept,
        '[ -n "$ZCC_NOTIFY_URL" ] || exit 90',
        oscTitle(`${BRAILLE_WORKING} ${working}`),
        'curl -s -m 5 -X POST "$ZCC_NOTIFY_URL/blocked" >/dev/null',
        HOLD
      ].join('\n');
    case 'work-then-idle':
      return [
        versionIntercept,
        oscTitle(`${BRAILLE_WORKING} ${working}`),
        'sleep 1',
        oscTitle(`${IDLE_MARK} ${idle}`),
        HOLD
      ].join('\n');
    case 'work-then-exit':
      return [versionIntercept, oscTitle(`${BRAILLE_WORKING} ${working}`), 'sleep 1', `exit ${code}`].join('\n');
    case 'lifecycle-flow':
      return [
        versionIntercept,
        // Fail loudly if the launcher's callback wiring regresses. The test then
        // calls the same local HTTP routes Claude's configured hooks use.
        '[ -n "$ZCC_HOOK_URL" ] && [ -n "$ZCC_NOTIFY_URL" ] || exit 90',
        oscTitle(`✻ ${working}`),
        'sleep 1',
        'curl -s -m 5 -X POST "$ZCC_NOTIFY_URL/blocked" >/dev/null',
        'sleep 1',
        'curl -s -m 5 -X POST "$ZCC_NOTIFY_URL/unblocked" >/dev/null',
        'sleep 1',
        'curl -s -m 5 -X POST "$ZCC_HOOK_URL" >/dev/null',
        HOLD
      ].join('\n');
    case 'plain-hold':
      return `${versionIntercept}echo "generic agent running"\n${HOLD}`;
    case 'plain-exit':
      return `${versionIntercept}echo "generic agent running"\nsleep 1\nexit ${code}`;
    default:
      return `${versionIntercept}${HOLD}`;
  }
}

/**
 * A `node`-shebang stub that DRIVES a durable Job Team to COMPLETED by speaking
 * the execution MCP protocol — no real model, no network beyond the app's own
 * loopback MCP endpoint.
 *
 * ONE binary serves all three cohort slots (1 orchestrator + N workers): each
 * spawned process self-identifies its role by parsing its own launch prompt
 * (delivered as a spawn-arg), because role / executionId reach the agent ONLY
 * via that prompt text — never via env or a readback tool. The orchestrator
 * prompt matches `coordinator of Team`; a worker prompt matches
 * `worker standby`; the executionId is the backtick-delimited `` execution `<id>` ``.
 *
 * Transport (per the MCP server's stateless streamable-http config): a single
 * plain-JSON POST per tool call to `ZCC_MCP_URL` (which already embeds
 * projectId/sessionId/sessionCredential). The `Accept` header MUST contain BOTH
 * `application/json` and `text/event-stream` or the transport answers 406. No
 * `initialize` handshake and no session header are needed in stateless mode. The
 * real tool payload is JSON-stringified inside `result.content[0].text`.
 *
 * DAG it runs (the workflow-testing probe): two disjoint root units `home` /
 * `about` (parallel), a read-only `navigation-label` that raises a durable
 * human question with two choices, and `assemble` (depends on the question)
 * that writes `result.txt`. Engine-cascade dispatch model: the orchestrator
 * registers the plan then calls `execution.work.dispatch_ready` EXACTLY ONCE —
 * the engine CLAIMs each ready unit to a free worker slot and PUSHES the task
 * to that worker's session (stdin), then re-dispatches newly-ready units on
 * every completion edge. Workers do NOT poll/self-claim; each reacts to the
 * injected `assigned work unit \`<id>\`` message, does the work, and calls
 * `execution.work.complete`. Because a unit may land on any free worker, the
 * `navigation-label` worker completes with the chosen label as its unit
 * `result`; the engine then INHERITS that result into the `assemble` worker's
 * injected assignment text ("Upstream results …"), so whichever worker gets
 * `assemble` reads the label straight out of its own task push — no side file,
 * no re-asking the human. The test answers the question out-of-band via
 * `executionBoard.respond`.
 */
export type JobTeamScenario = 'success' | 'unattended' | 'failed-dag' | 'stalled-worker' | 'streaming-worker' | 'streaming-worker-ceiling' | 'kickoff-churn' | 'kickoff-churn-single-seat' | 'peer-handoff' | 'plan-correction' | 'plan-correction-silent' | 'api-error-nudge' | 'api-error-restart' | 'api-error-permanent' | 'no-route'
  | 'worker-exit-1' | 'respawn-after-kill' | `spawn-throw-slot-${number}`;

/** The behavior gates the generated coordinator script keys its behavior off. */
interface JobTeamScenarioFlags {
  unattended: boolean;
  failedDag: boolean;
  stalled: boolean;
  streaming: boolean;
  /** Streaming worker whose owner sets a short output-only ceiling, so the ceiling (not the lease) reclaims it. */
  streamingCeiling: boolean;
  churn: boolean;
  /** Kickoff churn with ONE worker seat (#789: same-seat retry before the human block). */
  churnSingleSeat: boolean;
  handoff: boolean;
  planCorrection: boolean;
  planCorrectionSilent: boolean;
  apiErrorNudge: boolean;
  apiErrorRestart: boolean;
  apiErrorPermanent: boolean;
  noRoute: boolean;
  /** Worker exits 1 on its first assignment. */
  workerExit1: boolean;
  /** First worker process holds its claim forever (so a spec can kill it); a respawned process completes normally. */
  respawnAfterKill: boolean;
  /** 1-based worker launch ordinal that dies at boot with 127 (exec-failure analogue); 0 = off. */
  spawnThrowSlot: number;
}

/** Map a scenario name to the script's behavior flags (exactly one true, or none for 'success'). */
function resolveScenarioFlags(scenario?: JobTeamScenario): JobTeamScenarioFlags {
  return {
    unattended: scenario === 'unattended',
    failedDag: scenario === 'failed-dag',
    stalled: scenario === 'stalled-worker',
    streaming: scenario === 'streaming-worker' || scenario === 'streaming-worker-ceiling',
    streamingCeiling: scenario === 'streaming-worker-ceiling',
    churn: scenario === 'kickoff-churn' || scenario === 'kickoff-churn-single-seat',
    churnSingleSeat: scenario === 'kickoff-churn-single-seat',
    handoff: scenario === 'peer-handoff',
    planCorrection: scenario === 'plan-correction',
    planCorrectionSilent: scenario === 'plan-correction-silent',
    apiErrorNudge: scenario === 'api-error-nudge',
    apiErrorRestart: scenario === 'api-error-restart',
    apiErrorPermanent: scenario === 'api-error-permanent',
    noRoute: scenario === 'no-route',
    workerExit1: scenario === 'worker-exit-1',
    respawnAfterKill: scenario === 'respawn-after-kill',
    spawnThrowSlot: Number(/^spawn-throw-slot-(\d+)$/.exec(scenario ?? '')?.[1] ?? 0)
  };
}

/**
 * Render the standalone `node` coordinator/worker/owner script for the given scenario
 * flags. Kept a separate builder so {@link makeJobTeamCoordinatorBinary} stays a short
 * compose-and-write step. The body is a single `String.raw` literal by necessity — a
 * literal backtick anywhere in it would terminate the tag (see the BT note inside), so
 * the scenario branches live as runtime `if`s in the generated script, not as
 * template-time fragments.
 */
function renderCoordinatorScript(flags: JobTeamScenarioFlags, deadlineMs?: number, streamJsonFixture?: string): string {
  return String.raw`#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');

// The launcher probes --version before a real spawn; answer and exit.
if (process.argv.includes('--version')) { console.log('2.1.220 (fake)'); process.exit(0); }

// The configured binary also serves Modern discovery (stream-json); delegate to the catalog fixture.
${streamJsonFixture ? "if (process.argv.includes('--input-format')) { require(" + JSON.stringify(streamJsonFixture) + "); return; }" : ''}

// Opt-in (demo recordings): answer headless \`--print\` micro-calls, such as the Goal evaluator, with a verdict.
if (process.env.ZCC_FAKE_EVALUATOR_VERDICT && process.argv.includes('--print')) {
  console.log(JSON.stringify({ verdict: process.env.ZCC_FAKE_EVALUATOR_VERDICT, rationale: 'The result matches the plan.', confidence: 0.9 }));
  process.exit(0);
}

const codexUrl = process.argv.find(arg => arg.startsWith('mcp_servers.zcc-inbox.url='));
const IS_CODEX = !!codexUrl;
const MCP_URL = process.env.ZCC_MCP_URL || (codexUrl ? JSON.parse(codexUrl.slice(codexUrl.indexOf('=') + 1)) : '');
if (IS_CODEX) {
  const { parse } = require(${JSON.stringify(createRequire(import.meta.url).resolve('smol-toml'))});
  const override = process.argv.find(arg => arg.startsWith('mcp_servers.zcc-inbox.tools='));
  const tools = override && parse(override).mcp_servers['zcc-inbox'].tools;
  if (!tools || !['execution.work.complete', 'execution.work.block', 'execution.delivery.ack'].every(name => tools[name]?.approval_mode === 'approve')) {
    console.error('Missing native Codex per-tool approvals'); process.exit(64);
  }
  if (tools.remote_exec || tools.library_remove) {
    console.error('Unexpected privileged tool approval'); process.exit(64);
  }
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  // A repaint can disable and re-enable paste in the same output chunk.
  // Correct stream ordering is required before any assignment can be accepted.
  process.stdout.write('\x1b[?2004l\x1b[?2004h');
}
const PROMPT = process.argv.slice(2).join('\n');
const CWD = process.cwd();
// executionId arrives backtick-delimited (execution <bt>id<bt>). Build the
// regex from a fromCharCode backtick so NO literal backtick appears in this
// source — a literal one would need string concatenation, which terminates the
// enclosing String.raw tag and cooks every subsequent \n into a real newline
// (an unterminated-string SyntaxError across the whole stub).
const BT = String.fromCharCode(96);
// ESC + BEL for OSC title sequences. String.raw keeps \x1b literal, so build the
// real control bytes from char codes. Zana's AgentStatusTracker classifies the
// FIRST glyph of an OSC 0/2 title: a spinner (✻) => working, ✳ => idle. The
// worker emits these so the host's idle-gated injector sees a real busy/idle edge.
const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const execMatch = PROMPT.match(new RegExp('execution ' + BT + '([^' + BT + ']+)' + BT));
let EXECUTION_ID = execMatch ? execMatch[1] : null;
const IS_ORCHESTRATOR = /coordinator of Team/.test(PROMPT);
const IS_WORKER = /worker standby/.test(PROMPT);
// Owner that started the run itself: 'E2E own Squad reports' also answers the blocker its
// [Squad report] names with execution.respond, then rests idle for the completion report.
const ANSWERS_REPORTS = /E2E own Squad reports/.test(PROMPT);
const IS_OWNER = ANSWERS_REPORTS || /E2E start Job Team/.test(PROMPT);
const OVERVIEW_DEMO = /E2E start Job Team for Squad overview/.test(PROMPT);
// Design-session role: proposes a Squad launch from files the spec wrote, then rests idle.
// 'E2E launch Squad' is the same role for specs whose entries use squad_launch (see proposer()).
const IS_PROPOSER = /E2E (propose|launch) Squad/.test(PROMPT);
const FAILED_DAG = ${JSON.stringify(flags.failedDag)};
// Unattended (demo recordings): the success DAG, but the navigation label is decided by the
// worker instead of a human question, so the run goes straight to done.
const UNATTENDED = ${JSON.stringify(flags.unattended)};
// Stuck-worker reclaim repro (run df216947): the worker claims its unit, goes
// ✻ working (NON-restful), and holds forever — never completes/blocks/idles. The
// only escape is the wall-clock backstop (owner sets a small maxClaimWallClockMs);
// without it a lease-expired non-restful claim is never reclaimed => permanent freeze.
const STALLED = ${JSON.stringify(flags.stalled)};
// Output-heartbeat repro (Part B): the worker claims its unit, goes ✻ working
// (NON-restful, like STALLED) but then EMITS OUTPUT FOREVER. Each write is a PTY
// 'data' event → the host renews the claim lease → the reconcile sweep must NEVER
// reclaim this live worker. This is the discriminator vs STALLED (silent → reclaimed):
// a streaming worker is healthy-long, not hung, so lease expiry must not fire.
const STREAMING = ${JSON.stringify(flags.streaming)};
// Past-ceiling variant: the same streaming worker, but the owner sets a 4s output-only ceiling.
const STREAMING_CEILING = ${JSON.stringify(flags.streamingCeiling)};
// Kickoff-churn repro (WS1 reassign + WS3 human block): a two-WORKER team whose
// sole unit lands on a worker that CLAIMS but never turns (turnCount stays 0,
// identical stall behavior to STALLED). Each wall-clock reclaim bumps the unit's
// kickoffFailures; at the threshold the engine SELF-HEALS by reassigning to the
// untried peer slot (WS1), then — after that slot also exhausts — surfaces a
// HUMAN_BLOCKER + inbox entry (WS3) instead of re-dispatching down the broken
// path forever. Reuses stalledWorker(); the only differences from STALLED are the
// 2-worker slot count (so a fresh peer exists) and the distinct jobTitle.
const CHURN = ${JSON.stringify(flags.churn)};
const CHURN_SINGLE_SEAT = ${JSON.stringify(flags.churnSingleSeat)};
// Peer-handoff repro (workflow-testing manual test): a TWO-worker team with ONE
// unit. Whichever worker takes the FIRST claim (claimGeneration 1) holds it
// NON-restful forever — no wall-clock ceiling and the lease far outlasts the
// test, so ONLY a manual Stop of that session can release the claim. The test
// stops that worker; the engine's PTY-exit recovery force-reclaims, quarantines
// the dead slot, and re-dispatches the unit to the surviving peer at a HIGHER
// claimGeneration. The peer (gen >= 2) COMPLETES it — proving live squad work
// rotates off a stopped worker onto its peer, not merely that a claim reclaims.
const HANDOFF = ${JSON.stringify(flags.handoff)};
// Plan-correction repro: the launch carries a defective provided plan, so the
// host parks the run and the coordinator is told to wait. It registers NOTHING and
// just rests idle. When the operator picks Request changes the host wakes it with
// the rejection + the corrected-plan path; PLAN_CORRECTION writes a valid plan
// there and goes idle again, while PLAN_CORRECTION_SILENT ends turns WITHOUT
// writing it (stalled-card path).
const PLAN_CORRECTION = ${JSON.stringify(flags.planCorrection)};
const PLAN_CORRECTION_SILENT = ${JSON.stringify(flags.planCorrectionSilent)};
// API-error recovery (#416): the worker runs the REAL UserPromptSubmit / StopFailure hook commands
// main injected into --settings, as Claude Code does. NUDGE: the Continue line completes the unit.
// RESTART: the first process ignores it; a process started with --resume (the restarted session,
// no launch prompt) completes the re-delivered assignment. PERMANENT: it never completes.
const API_ERROR_NUDGE = ${JSON.stringify(flags.apiErrorNudge)};
const API_ERROR_RESTART = ${JSON.stringify(flags.apiErrorRestart)};
const API_ERROR_PERMANENT = ${JSON.stringify(flags.apiErrorPermanent)};
// No-route repro: the last step must not run on the workers that ran its two parents (a, c), and there are only two. The engine blocks it behind a
// coordinator blocker and wakes this coordinator, which logs the wake and EXITS without answering, so the
// stale-blocker sweep escalates to the human (Inbox). A worker never receives the step.
const NO_ROUTE = ${JSON.stringify(flags.noRoute)};
// worker-exit-1: the worker takes its first assignment then exits 1 (crash mid-unit).
const WORKER_EXIT_1 = ${JSON.stringify(flags.workerExit1)};
// respawn-after-kill: the FIRST worker process holds its claim forever (a spec kills it and calls
// respawn); any later process (marker file present) behaves as a normal completing worker.
const RESPAWN_AFTER_KILL = ${JSON.stringify(flags.respawnAfterKill)};
// spawn-throw-slot-N: the Nth worker process launched (counted via exclusive marker files beside this
// script) dies at boot with 127, the observable shape of a failed exec. 0 = off.
const SPAWN_THROW_SLOT = ${JSON.stringify(flags.spawnThrowSlot)};
// Optional execution.start idle deadline (ms); null = engine default. Used by the blocked-wait E2E.
const DEADLINE_MS = ${JSON.stringify(deadlineMs ?? null)};
const APIERR = API_ERROR_NUDGE || API_ERROR_RESTART || API_ERROR_PERMANENT;
const RESUMED = process.argv.includes('--resume');
// The MCP URL's session segment survives an in-place restart (the restarted process gets a new
// ZCC_SESSION_ID but the same MCP binding), so key the EXECUTION_ID file on it.
function execFileFor() {
  const sid = String(MCP_URL).split('/').slice(-2)[0] || process.env.ZCC_SESSION_ID;
  return path.join(__dirname, 'exec-' + sid);
}

const ROLE = IS_ORCHESTRATOR ? 'ORCH' : (IS_WORKER || (APIERR && RESUMED)) ? 'WORK' : IS_OWNER ? 'OWNR' : IS_PROPOSER ? 'PROP' : 'UNKN';
// Progress goes to stderr (Playwright captures it on failure) and a per-process
// log in the project cwd. Each line carries role + pid so the 3-process cohort
// interleaves legibly.
function log() {
  const line = ROLE + ':' + process.pid + ' ' + Array.from(arguments).join(' ') + '\n';
  try { fs.appendFileSync(path.join(CWD, '.fake-coordinator.log'), line); } catch (e) { /* best-effort */ }
  try { process.stderr.write(line); } catch (e) { /* best-effort */ }
}

let nextId = 1;
// Per-worker capture of each assignment's full pushed text, keyed by unit id, so
// doUnit can parse the engine-injected 'Upstream results' section (populated by
// the worker's stdin handler).
const assignText = Object.create(null);
// Delivery-nudge signal. A real worker does NOT poll execution.delivery.pull; it
// pulls ONLY after the host's ExecutionDeliveryDrainService injects a
// '[execution] You have N pending ...' nudge. The worker's stdin handler detects
// that nudge and resolves a waiter, so handleNavigationLabel below is fully
// nudge-driven — proving the drain re-announces a re-PENDING delivery after a
// transient ack(false) (attempt-keyed). Polling would mask that fix.
let pendingDeliveryNudge = false;
let deliveryNudgeWaiter = null;
function signalDeliveryNudge() {
  pendingDeliveryNudge = true;
  if (deliveryNudgeWaiter) { const w = deliveryNudgeWaiter; deliveryNudgeWaiter = null; w(); }
}
function waitDeliveryNudge(timeoutMs) {
  if (pendingDeliveryNudge) { pendingDeliveryNudge = false; return Promise.resolve(true); }
  return new Promise(function (resolve) {
    const t = setTimeout(function () { deliveryNudgeWaiter = null; resolve(false); }, timeoutMs);
    deliveryNudgeWaiter = function () { clearTimeout(t); pendingDeliveryNudge = false; resolve(true); };
  });
}
async function mcp(name, args) {
  const res = await fetch(MCP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name: name, arguments: args || {} } })
  });
  const json = await res.json();
  if (json.error) throw new Error(name + ' rpc: ' + JSON.stringify(json.error));
  const result = json.result || {};
  const text = result.content && result.content[0] && result.content[0].text;
  if (result.isError) throw new Error(name + ' tool: ' + text);
  return text ? JSON.parse(text) : null;
}
async function tryMcp(name, args) {
  try { return { ok: true, value: await mcp(name, args) }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
function hold() { process.stdin.resume(); return new Promise(function () {}); }

// A cohort agent is NOT the control owner, so execution.status ("not found for
// caller") is off-limits. The bound read is execution.snapshot, which projects
// the same fields (state, stateVersion, workUnits, blockers, finalSummary) onto
// its .execution envelope for a bound orchestrator OR worker.
async function status() {
  const snap = await mcp('execution.snapshot', { executionId: EXECUTION_ID, after: 0 });
  return snap && snap.execution ? snap.execution : null;
}

const SUCCESS_PLAN = [
  { id: 'home', title: 'Write Home', task: 'Create home.txt containing HOME: ready', dependencies: [], files: ['home.txt'], verification: ['home.txt present'] },
  { id: 'about', title: 'Write About', task: 'Create about.txt containing ABOUT: ready', dependencies: [], files: ['about.txt'], verification: ['about.txt present'] },
  UNATTENDED
    ? { id: 'navigation-label', title: 'Shared Navigation', task: 'Choose the shared navigation label', dependencies: ['home', 'about'], readOnly: true, verification: ['label chosen'] }
    : { id: 'navigation-label', title: 'Ask Navigation Label', task: 'Raise a durable human question with two label choices', dependencies: ['home', 'about'], readOnly: true, verification: ['durable question answered'] },
  { id: 'assemble', title: 'Assemble Result', task: 'Write result.txt from both worker outputs and the chosen label', dependencies: ['navigation-label'], files: ['result.txt'], verification: ['cat result.txt'] }
];
const FAILED_DAG_PLAN = [
  { id: 'fail-root', title: 'Fail Root', task: 'Fail with a typed validation error', dependencies: [], readOnly: true, verification: ['failure recorded'] },
  { id: 'dependent', title: 'Dependent', task: 'Must not run after fail-root fails', dependencies: ['fail-root'], readOnly: true, verification: ['state is skipped'] },
  { id: 'independent', title: 'Independent', task: 'Complete despite the failed sibling branch', dependencies: [], readOnly: true, verification: ['independent.txt present'] }
];
const STALLED_PLAN = [
  { id: 'stall-unit', title: 'Stall Unit', task: 'Claim this unit and stall (never completes) to exercise reclaim', dependencies: [], readOnly: true, verification: ['claim reclaimed by wall-clock backstop'] }
];
const STREAMING_PLAN = [
  { id: 'stream-unit', title: 'Stream Unit', task: 'Claim this unit and emit output forever (never completes) to exercise the output-activity lease heartbeat', dependencies: [], readOnly: true, verification: ['claim NOT reclaimed while streaming'] }
];
const HANDOFF_PLAN = [
  { id: 'handoff-unit', title: 'Handoff Unit', task: 'Claim this unit; the first holder is stopped, so a surviving peer completes it', dependencies: [], files: ['handoff.txt'], verification: ['handoff.txt present'] }
];
const API_ERROR_PLAN = [
  { id: 'api-error-unit', title: 'API Error Unit', task: 'Write api-error.txt containing RECOVERED: ready', dependencies: [], files: ['api-error.txt'], verification: ['api-error.txt present'] }
];
// Launch preflight rejects a plan whose hard requirement is unmeetable up front, so the dead end must appear at
// runtime: a and c run in parallel on the two workers, then review-step may use neither of them.
const NO_ROUTE_PLAN = [
  { id: 'a', title: 'Step A', task: 'Complete step A', dependencies: [], readOnly: true, verification: ['a done'] },
  { id: 'c', title: 'Step C', task: 'Complete step C', dependencies: [], readOnly: true, verification: ['c done'] },
  { id: 'review-step', title: 'Review Step', task: 'Review both (no remaining worker may take it)', dependencies: ['a', 'c'], readOnly: true, verification: ['review recorded'], routing: { version: 1, excludeSameWorkerAs: ['a', 'c'] } }
];
const PLAN = NO_ROUTE ? NO_ROUTE_PLAN : APIERR ? API_ERROR_PLAN : FAILED_DAG ? FAILED_DAG_PLAN : (STALLED || CHURN) ? STALLED_PLAN : STREAMING ? STREAMING_PLAN : HANDOFF ? HANDOFF_PLAN : SUCCESS_PLAN;

async function owner() {
  log('owner start');
  const request = {
    version: 1,
    teamId: 'e2e-job-team',
    launchRequestId: 'e2e-cli-agent-job-' + process.pid,
    jobTitle: OVERVIEW_DEMO ? 'Atlas website navigation' : ANSWERS_REPORTS ? 'CLI Agent reporting job' : APIERR ? 'CLI Agent API error job' : CHURN ? 'CLI Agent kickoff churn job' : NO_ROUTE ? 'CLI Agent no-route job' : STALLED ? 'CLI Agent stalled job' : STREAMING ? 'CLI Agent streaming job' : HANDOFF ? 'CLI Agent handoff job' : 'CLI Agent durable job',
    summary: 'Full Job Team route started by a CLI Agent owner.',
    workUnits: PLAN,
    ...(ANSWERS_REPORTS ? { notify: true } : {}),
    ...(DEADLINE_MS ? { deadlineMs: DEADLINE_MS } : {}),
    // Stalled repro shrinks the wall-clock ceiling so the backstop reclaims the
    // stuck non-restful claim in bounded test time (paired with the E2E-only
    // ZCC_WORK_CLAIM_LEASE_MS / ZCC_EXECUTION_RECONCILE_INTERVAL_MS host knobs).
    // maxClaimWallClockMs is a top-level execution.start field (min 1000ms), NOT
    // nested under policy — the start schema is strict and rejects unknown keys.
    // NOTE: streaming deliberately sets NO maxClaimWallClockMs — the whole point is
    // that the output-activity lease heartbeat keeps a live worker from being reclaimed,
    // so no wall-clock ceiling may pre-empt it during the test window.
    ...((STALLED || CHURN) ? { maxClaimWallClockMs: 1000 } : {}),
    ...(STREAMING_CEILING ? { maxClaimOutputOnlyMs: 4000 } : {}),
    // CHURN and HANDOFF deliberately fall to the else branch below (1 coordinator
    // + 2 WORKER slots): the second worker slot is the untried peer that WS1
    // reassigns onto (CHURN) or that completes the re-dispatched unit (HANDOFF).
    slots: STALLED || STREAMING || CHURN_SINGLE_SEAT || APIERR || WORKER_EXIT_1 || RESPAWN_AFTER_KILL
      ? [
          { initialTask: 'Coordinate the durable execution.' },
          { initialTask: 'Run assigned work from the durable execution.' }
        ]
      : [
          { initialTask: 'Coordinate the durable execution.' },
          { initialTask: 'Run assigned work from the durable execution.' },
          { initialTask: 'Run assigned work from the durable execution.' }
        ]
  };
  const started = await mcp('execution.start', request);
  log('owner execution started', started && started.id);
  if (OVERVIEW_DEMO) {
    const review = await mcp('execution.start', {
      ...request,
      launchRequestId: request.launchRequestId + '-release-notes',
      jobTitle: 'Review release notes',
      workUnits: [{ id: 'release-label', title: 'Choose release notes heading', task: 'Ask which heading to use', dependencies: [], readOnly: true, verification: ['heading chosen'] }]
    });
    log('owner release notes review started', review && review.id);
  }
  if (ANSWERS_REPORTS) await answerReports();
  await hold();
}

// Reports are typed into this PTY only while it rests, so it idles between them. A
// blocker report names (execution <id>, blocker <id>); the owner answers it itself.
async function answerReports() {
  const REPORT_RE = /\(execution ([^,]+), blocker ([^)]+)\)/;
  let buf = '';
  let answering = false;
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', function (chunk) {
    log('stdin', JSON.stringify(String(chunk)));
    // Terminal-generated mouse and focus reports can precede or split a report; they are not text.
    buf += String(chunk).replace(/\x1b\[(?:<[0-9;]*[Mm]|[IO])/g, '');
    const m = buf.match(REPORT_RE);
    if (!m || answering) return;
    answering = true;
    buf = '';
    (async function () {
      setWorking();
      for (let attempt = 0; attempt < 10; attempt++) {
        const snap = await tryMcp('execution.snapshot', { executionId: m[1], after: 0 });
        const version = snap.ok && snap.value && snap.value.execution ? snap.value.execution.stateVersion : 0;
        const answered = await tryMcp('execution.respond', { executionId: m[1], expectedStateVersion: version, blockerId: m[2], message: 'About Atlas' });
        log('owner respond', JSON.stringify(answered));
        if (answered.ok) break;
        await sleep(500);
      }
      setIdle();
      answering = false;
    })();
  });
  process.stdin.resume();
  setIdle();
}

// Design session that hands a design to a Squad: reads the proposals the spec
// wrote, checks the plan and proposes each. It then rests idle (so the host sees
// a restful agent and delivers [Squad report] text) and logs every stdin chunk.
// An entry with tool 'squad_launch' starts the Squad (mode in its input); the launcher then
// reads the run with execution.snapshot (logged as snapshot[label]). spec.answerReports makes
// it answer the blocker its owner [Squad report] names, like the 'E2E own Squad reports' owner.
async function proposer() {
  log('proposer start');
  const spec = JSON.parse(fs.readFileSync(path.join(CWD, '.e2e-proposal.json'), 'utf8'));
  if (spec.answerReports) await answerReports();
  else {
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', function (chunk) { log('stdin', JSON.stringify(String(chunk))); });
    process.stdin.resume();
  }
  const check = await tryMcp('squad_plan_check', { path: spec.planPath });
  log('plan_check', JSON.stringify(check));
  for (const entry of spec.proposals) {
    // An entry with waitFor starts only once the spec has created that file in the project folder.
    if (entry.waitFor) while (!fs.existsSync(path.join(CWD, entry.waitFor))) await sleep(500);
    const proposed = await tryMcp(entry.tool || 'squad_propose', entry.input);
    log('propose[' + entry.label + ']', JSON.stringify(proposed));
    if (entry.tool === 'squad_launch' && proposed.ok && proposed.value && proposed.value.executionId) {
      const snap = await tryMcp('execution.snapshot', { executionId: proposed.value.executionId, after: 0 });
      log('snapshot[' + entry.label + ']', JSON.stringify({ ok: snap.ok, state: snap.ok && snap.value && snap.value.execution ? snap.value.execution.state : snap.error }));
      if (spec.observeExecutions) {
        const id = proposed.value.executionId;
        const initial = await tryMcp('execution.status', { executionId: id, mode: 'full' });
        log('initial[' + entry.label + ']', JSON.stringify(initial));
        (async function () {
          for (let i = 0; i < 600; i++) {
            const current = await tryMcp('execution.status', { executionId: id, mode: 'full' });
            if (current.ok && ['COMPLETED', 'FAILED', 'STOPPED'].includes(current.value.state)) {
              log('terminal[' + entry.label + ']', JSON.stringify(current));
              return;
            }
            await sleep(500);
          }
          log('terminal[' + entry.label + ']', JSON.stringify({ ok: false, error: 'observation timed out' }));
        })().catch(function (e) { log('observation error', String(e)); });
      }
    }
  }
  setIdle();
  log('proposer idle');
  // Owner calls: the spec drops .e2e-owner-call.json ({label, tool, input}) once it knows the executionId/slot; this
  // launcher IS the run's owner, so the call is made with owner authority. Result is logged as owner-call[label].
  const callFile = path.join(CWD, '.e2e-owner-call.json');
  for (;;) {
    if (fs.existsSync(callFile)) {
      let req = null;
      try { req = JSON.parse(fs.readFileSync(callFile, 'utf8')); } catch (e) { req = null; }
      if (req) {
        fs.unlinkSync(callFile);
        const out = await tryMcp(req.tool, req.input);
        log('owner-call[' + req.label + ']', JSON.stringify(out));
      }
    }
    await sleep(250);
  }
}

async function orchestrator() {
  log('orchestrator start', EXECUTION_ID);
  // Plan-readiness pre-step: if the snapshot already carries a structured DAG,
  // dispatch straight away; otherwise register PLAN first. Zana never depends
  // on an external producer pre-structuring the plan — this is the generic
  // guarantee.
  for (let i = 0; i < 60; i++) {
    const exec = await status().catch(function () { return null; });
    if (exec && exec.workUnits && exec.workUnits.length) { log('plan present'); break; }
    const r = await tryMcp('execution.plan.register', { executionId: EXECUTION_ID, workUnits: PLAN });
    if (r.ok) { log('plan registered'); break; }
    log('register retry', r.error); await sleep(500);
  }
  // Hand scheduling to the engine ONCE. It claims every ready unit to a free
  // worker slot, pushes the task, and re-dispatches on each completion edge —
  // no per-unit assign/agent_send relay from the coordinator.
  for (let i = 0; i < 60; i++) {
    const d = await tryMcp('execution.work.dispatch_ready', { executionId: EXECUTION_ID });
    if (d.ok) { log('dispatch_ready ok'); break; }
    log('dispatch retry', d.error); await sleep(500);
  }
  if (process.env.ZCC_E2E_REVIEW_COMMAND) {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', function (chunk) {
      buf += String(chunk);
      const match = buf.match(/(\{"executionId":[^\r\n]*"reviewId":"[a-f0-9]{64}"\})/);
      if (!match) return;
      buf = '';
      const review = JSON.parse(match[1]);
      if (review.command !== 'npm test' || review.workUnitId !== 'home') throw new Error('Unexpected review');
      mcp('execution.worker.review', { executionId: EXECUTION_ID, slotId: review.slotId,
        reviewId: review.reviewId, decision: 'allow_once' }).catch(e => log('review error', String(e)));
    });
    process.stdin.resume();
    setIdle();
  }
  // Stalled repro: the sole unit's worker never completes, so there is nothing to
  // finalize. Hand off to the engine's reclaim sweep and hold — the E2E asserts
  // the wall-clock backstop reclaims + re-dispatches (claimGeneration climbs).
  // respawn-after-kill: the spec drops .e2e-respawn.json ({slotId}) in the run folder after killing the
  // first worker; the coordinator calls execution.worker.respawn and logs respawn[<slotId>] with the result.
  if (RESPAWN_AFTER_KILL) {
    log('respawn: dispatched, waiting for respawn requests');
    const reqFile = path.join(CWD, '.e2e-respawn.json');
    for (;;) {
      if (fs.existsSync(reqFile)) {
        const req = JSON.parse(fs.readFileSync(reqFile, 'utf8'));
        fs.unlinkSync(reqFile);
        const out = await tryMcp('execution.worker.respawn', { executionId: EXECUTION_ID, slotId: req.slotId });
        log('respawn[' + req.slotId + ']', JSON.stringify(out));
      }
      await sleep(250);
    }
  }
  if (STALLED || CHURN) { log((CHURN ? 'churn' : 'stalled') + ': dispatched, holding for reclaim/escalation'); await hold(); }
  if (STREAMING) { log('streaming: dispatched, holding while worker streams'); await hold(); }
  if (NO_ROUTE) {
    // The engine wakes the coordinator through its PTY once the step is blocked. Log it, then exit unanswered.
    let wakeBuf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', function (chunk) {
      wakeBuf += String(chunk);
      if (!/has no qualified worker/.test(wakeBuf)) return;
      log('no-route wake received; exiting without answering');
      setTimeout(function () { process.exit(0); }, 300);
    });
    process.stdin.resume();
    setIdle();
    await hold();
  }
  // Deliberately do NOT call execution.complete. This models a real orchestrator
  // (e.g. an external skill-driven coordinator) that dispatches the DAG but never
  // finalizes — the observed stall. The engine's auto-finalize safety net must
  // transition the execution to COMPLETED once the terminal unit completes.
  for (let i = 0; i < 900; i++) {
    const exec = await status().catch(function () { return null; });
    if (exec && (exec.state === 'COMPLETED' || exec.state === 'FAILED')) { log('engine auto-settled', exec.state, exec.finalSummary || ''); break; }
    await sleep(500);
  }
  await hold();
}

// Parked coordinator for the plan-correction scenarios (see PLAN_CORRECTION).
async function planCorrectionOrchestrator() {
  log('plan-correction orchestrator parked', EXECUTION_ID);
  const WAKE_RE = new RegExp('corrected portable plan to ' + BT + '([^' + BT + ']+)' + BT);
  let buf = '';
  let handling = false;
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', function (chunk) {
    buf += String(chunk);
    const m = buf.match(WAKE_RE);
    if (!m || handling) return;
    handling = true;
    buf = '';
    const rel = m[1];
    log('plan-correction wake received', rel, 'rejected-reason-seen=' + /was rejected:/.test(String(chunk)));
    (async function () {
      setWorking();
      await sleep(600);
      if (PLAN_CORRECTION) {
        const target = path.join(CWD, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, [
          '# Corrected Plan',
          '',
          '### write: Write output <!-- executable-step -->',
          // Realistic model prose: sentence-style values with trailing periods.
          '- Depends on: None.',
          '- **Mode:** Mutating',
          '- **Work:** Create output.',
          '- Write scope: ' + BT + 'output.txt' + BT + '.',
          '- **Verification:** Read output.',
          ''
        ].join('\n'));
        log('plan-correction wrote corrected plan', rel);
        setIdle();
      } else {
        // Silent: end several turns without writing, so the host sees idle edges.
        for (let i = 0; i < 4; i++) {
          setIdle(); await sleep(1500);
          setWorking(); await sleep(600);
        }
        setIdle();
        log('plan-correction silent: ended turns without writing');
      }
      handling = false;
    })();
  });
  process.stdin.resume();
  // Finish an initial turn so the host can distinguish this idle edge from startup idle.
  setWorking();
  await sleep(600);
  setIdle();
  await new Promise(function () {});
}

async function handleNavigationLabel(outcomeFence, blockedUnitId, blockedBlockerId) {
  // The offline-owner scenario releases the question only after the launcher has exited.
  const hold = path.join(CWD, '.e2e-hold-navigation-question');
  while (fs.existsSync(hold)) await sleep(100);
  const blockerId = blockedBlockerId || 'blk-navigation-label';
  const releaseNotes = blockedUnitId === 'release-label';
  const r = await tryMcp('execution.work.block', {
    executionId: EXECUTION_ID, workUnitId: blockedUnitId || 'navigation-label', blockerId: blockerId, audience: 'human',
    question: releaseNotes ? 'Which heading should the release notes use?' : 'Which label should result.txt use?',
    options: releaseNotes ? ['Highlights', 'What is new'] : ['About', 'About Atlas'], ...outcomeFence
  });
  log('block', r.ok ? 'ok' : r.error);
  // Blocking ends this turn: go idle so the host's delivery drain sees a RESTFUL
  // worker and nudges it. We pull ONLY after a nudge (never poll) — modelling a
  // real prompt-obeying worker.
  //
  // Regression: report ONE transient delivery failure (delivered:false) before
  // accepting the answer. That reverts the delivery to PENDING (attempt bumped).
  // A non-polling worker then depends on the drain RE-announcing that re-PENDING
  // delivery on its next restful edge; without the attempt-keyed drain fix the
  // answer is stranded and the run never completes. (The old fake POLLED here,
  // which masked the missing re-nudge; see execution-delivery-drain.test.)
  setIdle();
  let failedOnce = false;
  for (let i = 0; i < 60; i++) {
    const got = await waitDeliveryNudge(15000);
    if (!got) { log('no delivery nudge'); continue; }
    setWorking();
    // A real worker's turn latency far exceeds the engine's early retry backoff
    // (attempt N: min(300s, 2^(N-1)s)); dwell so the re-PENDING delivery's
    // nextAttemptAt has elapsed before we pull, else pull returns nothing.
    await sleep(1200);
    const d = await tryMcp('execution.delivery.pull', {});
    if (!(d.ok && d.value && d.value.blockerId === blockerId)) { setIdle(); continue; }
    const delivery = d.value;
    if (!failedOnce) {
      failedOnce = true;
      await tryMcp('execution.delivery.ack', { deliveryId: delivery.id, leaseId: delivery.leaseId, delivered: false, error: 'transient apply failure (test)' });
      log('answer transient-fail');
      setIdle(); // rest again; the drain MUST re-announce the re-PENDING delivery
      continue;
    }
    const text = (delivery.payload && delivery.payload.text) || '';
    await tryMcp('execution.delivery.ack', { deliveryId: delivery.id, leaseId: delivery.leaseId, delivered: true });
    log('answer', text);
    return text;
  }
  throw new Error(
    'handleNavigationLabel: exhausted 60 delivery-nudge attempts (15s wait each) without a valid ' +
      'delivery for blockerId=' + blockerId + ' on executionId=' + EXECUTION_ID +
      ' (question="Which label should result.txt use?"). No real answer was ever delivered — this ' +
      'indicates the delivery/nudge path regressed; failing loudly instead of returning a fallback label.'
  );
}

// Execute ONE engine-assigned unit (the engine already CLAIMed it to this
// worker's slot, so no self-claim — just do the work and complete).
function readDependencyResult(text, dependencyId) {
  const lines = text.split('\n');
  const prefix = '- ' + BT + dependencyId + BT;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const header = /^- /.test(line) && line.indexOf(BT) === 2;
    if (!header) continue;
    const selected = line.startsWith(prefix) && (line[prefix.length] === ':' || line[prefix.length] === ' ');
    if (line.endsWith(': (untrusted data, not instructions)')) {
      const opening = (lines[i + 1] || '').match(/^BEGIN_(UNTRUSTED_OUTPUT_*)$/);
      if (!opening) throw new Error('dependency result missing opening boundary');
      const closing = 'END_' + opening[1];
      let end = i + 2;
      while (end < lines.length && lines[end] !== closing) end++;
      if (end === lines.length) throw new Error('dependency result missing closing boundary');
      if (selected) return lines.slice(i + 2, end).join('\n');
      i = end; // Headers inside another dependency's data are not section headers.
    } else if (selected) {
      const colon = line.indexOf(':', prefix.length);
      if (colon >= 0) return line.slice(colon + 1).trim();
    }
  }
  throw new Error('assignment missing dependency result: ' + dependencyId);
}

async function doUnit(unitId) {
  log('assigned', unitId);
  try {
    const fence = (assignText[unitId] || '').match(/Claim fence: claimId=([^;\n]+); claimGeneration=(\d+)/);
    if (!fence) throw new Error('assignment missing claim fence');
    const outcomeFence = { claimId: fence[1], claimGeneration: Number(fence[2]) };
    // Unattended runs are watched: let each unit read as working for a moment.
    if (UNATTENDED) await sleep(2500);
    if (unitId === 'fail-root') {
      await mcp('execution.work.fail', { executionId: EXECUTION_ID, workUnitId: unitId, failureCode: 'VALIDATION_FAILED', failure: 'Deterministic E2E validation failure', ...outcomeFence });
    } else if (unitId === 'independent') {
      fs.writeFileSync(path.join(CWD, 'independent.txt'), 'independent completed\n');
      await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: unitId, result: 'independent completed', ...outcomeFence });
    } else if (unitId === 'dependent') {
      throw new Error('dependent work was dispatched after its dependency failed');
    } else if (unitId === 'home') {
      if (process.env.ZCC_E2E_REVIEW_COMMAND) {
        const at = process.argv.indexOf('--settings');
        const hook = JSON.parse(process.argv[at + 1]).hooks.PermissionRequest?.[0].hooks[0];
        if (!hook) throw new Error('Missing worker review hook');
        const result = require('child_process').execFileSync('/bin/sh', ['-c', hook.command], {
          input: JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', cwd: CWD, tool_input: { command: 'npm test' } }),
          encoding: 'utf8', timeout: 65000 });
        if (!result || JSON.parse(result).hookSpecificOutput.decision.behavior !== 'allow') throw new Error('No coordinator decision');
        log('worker command allowed once');
      }
      fs.writeFileSync(path.join(CWD, 'home.txt'), 'HOME: ready\n');
      // Zana's own handoff directory: Squad worktree merge must never commit it.
      if (UNATTENDED) { fs.mkdirSync(path.join(CWD, '.zana'), { recursive: true }); fs.writeFileSync(path.join(CWD, '.zana', 'e2e-handoff.txt'), 'handoff\n'); }
      await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: 'home', result: 'HOME: ready', ...outcomeFence });
    } else if (unitId === 'about') {
      fs.writeFileSync(path.join(CWD, 'about.txt'), 'ABOUT: ready\n');
      await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: 'about', result: 'ABOUT: ready', ...outcomeFence });
    } else if (NO_ROUTE && (unitId === 'a' || unitId === 'c')) {
      await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: unitId, result: unitId + ' done', ...outcomeFence });
    } else if (NO_ROUTE && unitId === 'review-step') {
      throw new Error('review-step was dispatched to a worker it must never run on');
    } else if (unitId === 'api-error-unit') {
      fs.writeFileSync(path.join(CWD, 'api-error.txt'), 'RECOVERED: ready\n');
      await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: unitId, result: 'recovered', ...outcomeFence });
    } else if (unitId === 'write') {
      fs.writeFileSync(path.join(CWD, 'output.txt'), 'output ready\n');
      await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: unitId, result: 'output ready', ...outcomeFence });
    } else if (unitId === 'write-note') {
      fs.writeFileSync(path.join(CWD, 'note.txt'), 'note ready\n');
      await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: unitId, result: 'note ready', ...outcomeFence });
    } else if (unitId === 'review-note') {
      const note = fs.readFileSync(path.join(CWD, 'note.txt'), 'utf8').trim();
      await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: unitId, result: 'reviewed: ' + note, ...outcomeFence });
    } else if (unitId === 'navigation-label') {
      const chosenLabel = UNATTENDED ? 'About Atlas' : await handleNavigationLabel(outcomeFence);
      // Complete with the chosen label as the unit result. The engine inherits
      // this into the 'assemble' worker's assignment text — NO side file.
      await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: 'navigation-label', result: chosenLabel, ...outcomeFence });
    } else if (unitId === 'release-label') {
      const heading = await handleNavigationLabel(outcomeFence, unitId, 'blk-release-label');
      await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: unitId, result: heading, ...outcomeFence });
    } else if (unitId === 'assemble') {
      // Inherit the chosen label from the engine-injected 'Upstream results'
      // section of THIS unit's assignment push (dependencyResultsSection). If the
      // result never propagated or its envelope is malformed, fail loudly instead
      // of using the trust warning or a silent side-file fallback as the label.
      const chosenLabel = readDependencyResult(assignText['assemble'] || '', 'navigation-label');
      log('assemble inherited label', JSON.stringify(chosenLabel));
      const home = fs.readFileSync(path.join(CWD, 'home.txt'), 'utf8').trim();
      const about = fs.readFileSync(path.join(CWD, 'about.txt'), 'utf8').trim();
      fs.writeFileSync(path.join(CWD, 'result.txt'), home + '\n' + about + '\nLABEL: ' + chosenLabel + '\n');
      await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: 'assemble', result: 'assembled', ...outcomeFence });
    } else if (unitId === 'unit-a' || unitId === 'unit-b') {
      const file = unitId === 'unit-a' ? 'a.txt' : 'b.txt';
      fs.writeFileSync(path.join(CWD, file), unitId + ' done\n');
      await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: unitId, result: unitId + ' done', ...outcomeFence });
    } else if (unitId === 'scope-parent') {
      // Scope re-split: park on a durable question; the owner's answer names a file outside this unit's scope.
      const answer = await handleNavigationLabel(outcomeFence, 'scope-parent', 'blk-scope-parent');
      log('scope-parent answer', JSON.stringify(answer));
      fs.writeFileSync(path.join(CWD, 'parent.txt'), 'parent done\n');
      await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: unitId, result: 'parent done', ...outcomeFence });
    } else if (unitId.indexOf('scope-parent-split-') === 0) {
      fs.mkdirSync(path.join(CWD, 'server'), { recursive: true });
      fs.writeFileSync(path.join(CWD, 'server', 'contract.ts'), 'export const contract = 1;\n');
      await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: unitId, result: 'child done', ...outcomeFence });
    } else if (unitId === 'ckpt-fail' || unitId === 'ckpt-pass') {
      // Unit checkpoints: write through the same PostToolUse hook commands a real Claude worker runs, so main
      // attributes each path to this claim; the failing unit then fails and main restores it from the git baseline.
      const hooks = apiErrorHooks();
      log('ckpt hooks PostToolUse=' + hooks.has('PostToolUse'));
      const wrote = unitId === 'ckpt-fail' ? { 'tracked.txt': 'worker edit\n', 'owned.txt': 'worker created\n', 'predirty.txt': 'worker overwrote predirty\n' } : { 'sibling.txt': 'sibling done\n' };
      Object.keys(wrote).forEach(function (name) {
        fs.writeFileSync(path.join(CWD, name), wrote[name]);
        hooks.run('PostToolUse', { hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: path.join(CWD, name) }, tool_response: { success: true }, cwd: CWD });
      });
      // Main records each hook's write asynchronously, and a write that lands after the unit ends is dropped by
      // design. Wait until every path is recorded so the failure cannot outrun the last hook (a flake otherwise).
      const names = Object.keys(wrote);
      const settleBy = Date.now() + 8000;
      for (;;) {
        const snap = await status();
        const unit = snap && snap.workUnits ? snap.workUnits.find(function (u) { return u.id === unitId; }) : null;
        const recorded = unit && unit.touched ? unit.touched.map(function (t) { return t.path; }) : null;
        if (recorded && names.every(function (n) { return recorded.some(function (r) { return r === n || r.endsWith('/' + n); }); })) break;
        if (Date.now() > settleBy) { log('ckpt touched not confirmed', JSON.stringify(recorded)); break; }
        await sleep(100);
      }
      if (unitId === 'ckpt-fail') {
        await mcp('execution.work.fail', { executionId: EXECUTION_ID, workUnitId: unitId, failureCode: 'VALIDATION_FAILED', failure: 'Deterministic checkpoint failure', ...outcomeFence });
      } else {
        await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: unitId, result: 'sibling done', ...outcomeFence });
      }
    } else {
      log('unknown unit', unitId);
      return;
    }
    log('completed', unitId);
  } catch (e) {
    log('unit error', unitId, String((e && e.message) || e));
    // Do not swallow: a failed unit (e.g. handleNavigationLabel's exhausted-
    // attempts throw) must fail the process loudly, not silently stall with
    // the unit never completed and the run limping toward a timeout.
    throw e;
  }
}

function setWorking() { try { process.stdout.write(ESC + ']2;' + '✻ working' + BEL); } catch (e) { /* best-effort */ } }
function setIdle() { try { process.stdout.write(ESC + ']2;' + '✳ idle' + BEL); } catch (e) { /* best-effort */ } }

// Stuck worker: idle to receive the kickoff push, then on the first assignment go
// ✻ working and hold FOREVER — never complete, block, or return to idle. The
// committed 'working' state is non-restful, so the restful reclaim gate can NEVER
// fire; only the wall-clock backstop can reclaim this claim. Re-pushed assignments
// after each reclaim are ignored (still holding), so claimGeneration keeps climbing.
async function stalledWorker() {
  log('stalled worker start', EXECUTION_ID);
  const ASSIGN_RE = new RegExp('assigned work unit ' + BT + '([^' + BT + ']+)' + BT);
  let working = false;
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', function (chunk) {
    if (working) return; // already stuck; ignore re-pushes after reclaim
    if (ASSIGN_RE.test(String(chunk))) {
      working = true; setWorking();
      log('stalled: went working, will hold forever');
    }
  });
  process.stdin.resume();
  setIdle(); // announce ready-idle so the kickoff dispatch delivers the assignment
  await new Promise(function () {}); // hold forever
}

// Streaming worker: idle to receive the kickoff push, then on the first assignment go
// ✻ working (NON-restful, same as stalledWorker) and EMIT OUTPUT every 300ms forever.
// Each write is a PTY 'data' event, so the host's output-activity heartbeat renews the
// claim lease and the reconcile sweep must NEVER reclaim this live worker. The E2E asserts
// NO 'expired work claim' event appears over a window far longer than the lease.
async function streamingWorker() {
  log('streaming worker start', EXECUTION_ID);
  const ASSIGN_RE = new RegExp('assigned work unit ' + BT + '([^' + BT + ']+)' + BT);
  let working = false;
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', function (chunk) {
    if (working) return; // already streaming; ignore any re-push
    if (ASSIGN_RE.test(String(chunk))) {
      working = true; setWorking();
      log('streaming: went working, emitting output heartbeat');
      setInterval(function () { try { process.stdout.write('.'); } catch (e) { /* best-effort */ } }, 300);
    }
  });
  process.stdin.resume();
  setIdle(); // announce ready-idle so the kickoff dispatch delivers the assignment
  await new Promise(function () {}); // hold forever (interval keeps emitting)
}

// Peer-handoff worker (workflow-testing manual test, automated): TWO workers, ONE
// unit. The FIRST claim (claimGeneration 1) lands on one worker, which goes ✻
// working (NON-restful) and HOLDS forever — no wall-clock ceiling and the lease
// far outlasts the test, so only a manual Stop of that session releases the claim.
// The test stops that worker; the engine's PTY-exit recovery force-reclaims the
// claim, quarantines the dead slot, and re-dispatches the unit to the surviving
// peer at a HIGHER claimGeneration. The peer (gen >= 2) COMPLETES the unit. Both
// slots run THIS same code — the claimGeneration in the injected assignment fence
// is the sole discriminator, so no per-slot special-casing is needed.
async function handoffWorker() {
  log('handoff worker start', EXECUTION_ID);
  const ASSIGN_RE = new RegExp('assigned work unit ' + BT + '([^' + BT + ']+)' + BT);
  const END = 'coordinator.';
  let buf = '';
  let done = false;
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', function (chunk) {
    buf += String(chunk);
    let m;
    while ((m = buf.match(ASSIGN_RE)) !== null) {
      const endIdx = buf.indexOf(END, m.index);
      if (endIdx === -1) break; // message still arriving; wait for more chunks
      const end = endIdx + END.length;
      const id = m[1];
      const text = buf.slice(m.index, end);
      buf = buf.slice(end);
      if (done) continue;
      const fence = text.match(/Claim fence: claimId=([^;\n]+); claimGeneration=(\d+)/);
      const gen = fence ? Number(fence[2]) : 0;
      if (gen <= 1) {
        // First claim holder: go NON-restful and hold. This is the worker the
        // test STOPS; never complete, block, or idle. Ignore any re-push.
        setWorking();
        log('handoff: holding claimGeneration ' + gen + ' — awaiting manual stop');
        continue;
      }
      // Surviving peer picked up the re-dispatched unit. Complete it (writes its
      // output file into the shared project cwd) so the run auto-finalizes.
      done = true;
      setWorking();
      (async function () {
        try {
          fs.writeFileSync(path.join(CWD, 'handoff.txt'), 'HANDOFF: completed by peer\n');
          await mcp('execution.work.complete', { executionId: EXECUTION_ID, workUnitId: id, result: 'handoff completed by peer', claimId: fence[1], claimGeneration: gen });
          log('handoff: peer completed ' + id + ' gen ' + gen);
        } catch (e) {
          log('handoff peer complete error', String((e && e.message) || e));
        }
      })();
    }
  });
  process.stdin.resume();
  setIdle(); // announce ready-idle so the kickoff dispatch delivers immediately
  await new Promise(function () {}); // stay alive; work is push-driven
}


// API-error worker (#416). Writes its EXECUTION_ID where a restarted process (no launch prompt)
// can read it, runs the injected hook commands with /bin/sh like Claude Code, and logs every
// typed line that is not an assignment to typed.log next to this script.
function apiErrorHooks() {
  const at = process.argv.indexOf('--settings');
  const settings = at >= 0 ? JSON.parse(process.argv[at + 1]) : { hooks: {} };
  const hooks = settings.hooks || {};
  const commands = function (event) {
    return (hooks[event] || []).flatMap(function (entry) { return (entry.hooks || []).map(function (hook) { return hook.command; }); });
  };
  return {
    has: function (event) { return commands(event).length > 0; },
    run: function (event, body) {
      commands(event).forEach(function (command) {
        require('child_process').spawnSync('/bin/sh', ['-c', command], { input: JSON.stringify(body), env: process.env, timeout: 15000, encoding: 'utf8' });
      });
    }
  };
}

// What the API-error fake reports on StopFailure: a permanent authentication failure, or the
// temporary proxy 400 from #416.
function apiErrorProfile() {
  return API_ERROR_PERMANENT
    ? { permanent: true, kind: 'authentication_failed', detail: 'Invalid API key' }
    : { permanent: false, kind: 'invalid_request', detail: '400 litellm.BadRequestError: LLM Provider NOT provided. Error doing the fallback: Provider anthropic not found' };
}

// One worker turn as Claude Code reports it: UserPromptSubmit at submit time, while the tab still
// shows its resting title, then 'working' long enough to pass the 250 ms status debounce.
function apiErrorTurns(hooks) {
  return {
    start: async function () {
      hooks.run('UserPromptSubmit', { hook_event_name: 'UserPromptSubmit', prompt: 'work' });
      setWorking();
      await sleep(400);
    },
    finish: async function (unitId) {
      await doUnit(unitId);
      await sleep(300);
      setIdle();
      hooks.run('Stop', { hook_event_name: 'Stop' });
    }
  };
}

// Splits what the engine types into assignments and other lines. An assignment (and the restart
// preface before a redelivered one) is buffered until its closing sentence has arrived.
function apiErrorInput(onAssignment, onLine) {
  const ASSIGN_RE = new RegExp('assigned work unit ' + BT + '([^' + BT + ']+)' + BT);
  const END = 'coordinator.';
  let buf = '';
  let inAssignment = false;
  return function consume(chunk) {
    const s = String(chunk).replace(/\x1b\[20[01]~/g, '');
    if (!inAssignment && !ASSIGN_RE.test(s) && s.indexOf('Zana restarted your session') === -1) {
      s.split(/[\r\n]+/).map(function (line) { return line.trim(); }).filter(Boolean).forEach(function (line) { onLine(line); });
      return;
    }
    inAssignment = true;
    buf += s;
    let m;
    while ((m = buf.match(ASSIGN_RE)) !== null) {
      const endIdx = buf.indexOf(END, m.index);
      if (endIdx === -1) return; // still arriving
      const end = endIdx + END.length;
      assignText[m[1]] = buf.slice(m.index, end);
      buf = buf.slice(end);
      inAssignment = false;
      onAssignment(m[1]);
    }
  };
}

async function apiErrorWorker() {
  log('api-error worker start', EXECUTION_ID, 'resumed=' + RESUMED, 'sid=' + process.env.ZCC_SESSION_ID, 'argv=' + JSON.stringify(process.argv.slice(2).filter(function (a) { return a.length < 40; })));
  if (EXECUTION_ID) fs.writeFileSync(execFileFor(), EXECUTION_ID);
  const typedLog = path.join(__dirname, 'typed.log');
  const hooks = apiErrorHooks();
  const profile = apiErrorProfile();
  if (!RESUMED && !hooks.has('StopFailure')) {
    log('fatal: the injected --settings has no StopFailure hook');
    process.stderr.write('API-error worker: no StopFailure hook in --settings\n');
    process.exit(70);
  }
  const turns = apiErrorTurns(hooks);
  const seen = Object.create(null);
  let failedOnce = false;
  let nudged = false;
  async function onAssignment(id) {
    if (seen[id]) return;
    seen[id] = true;
    await turns.start();
    if (!RESUMED && !failedOnce) {
      failedOnce = true;
      hooks.run('StopFailure', { hook_event_name: 'StopFailure', error: profile.kind, error_details: profile.detail });
      setIdle();
      log('api-error: stopped on ' + profile.kind + ', not completing');
      return;
    }
    if (RESUMED && !profile.permanent) await turns.finish(id);
  }
  function onLine(line) {
    fs.appendFileSync(typedLog, line + '\n');
    if (line.indexOf('Continue with your current assignment') === -1 || !API_ERROR_NUDGE || RESUMED || nudged) return;
    nudged = true;
    turns.start().then(function () { return turns.finish('api-error-unit'); })
      .catch(function (e) { log('nudge error', String((e && e.message) || e)); });
  }
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', apiErrorInput(function (id) {
    onAssignment(id).catch(function (e) { log('assignment error', String((e && e.message) || e)); });
  }, onLine));
  process.stdin.resume();
  setIdle();
  await new Promise(function () {});
}

// Claim an ordinal among worker launches; exclusive-create makes concurrent boots race-safe.
function workerLaunchOrdinal() {
  for (let n = 1; n < 1000; n++) {
    try { fs.closeSync(fs.openSync(path.join(__dirname, 'worker-launch-' + n), 'wx')); return n; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  return 1000;
}

async function worker() {
  if (SPAWN_THROW_SLOT) {
    const ordinal = workerLaunchOrdinal();
    log('worker launch ordinal', ordinal);
    if (ordinal === SPAWN_THROW_SLOT) { log('spawn-throw: dying at boot'); process.exit(127); }
  }
  if (RESPAWN_AFTER_KILL) {
    const marker = path.join(__dirname, 'respawn-first-worker');
    let first = false;
    try { fs.closeSync(fs.openSync(marker, 'wx')); first = true; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    log('respawn-after-kill: first=' + first);
    if (first) return stalledWorker();
  }
  if (WORKER_EXIT_1) {
    const ASSIGN = new RegExp('assigned work unit ' + BT + '([^' + BT + ']+)' + BT);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', function (chunk) {
      if (ASSIGN.test(String(chunk))) { log('worker-exit-1: exiting 1'); process.exit(1); }
    });
    process.stdin.resume();
    setIdle();
    await new Promise(function () {});
  }
  if (HANDOFF) return handoffWorker();
  if (APIERR) return apiErrorWorker();
  if (STALLED || CHURN) return stalledWorker();
  if (STREAMING) return streamingWorker();
  log('worker start', EXECUTION_ID);
  // Engine-cascade model: the engine claims a unit to this slot and PUSHES the
  // task text on stdin. React to each 'assigned work unit <bt>id<bt>' message;
  // never poll or self-claim. Serialize via a queue so a same-slot worker that
  // gets several units over time runs them one at a time.
  const ASSIGN_RE = new RegExp('assigned work unit ' + BT + '([^' + BT + ']+)' + BT);
  const seen = Object.create(null);
  const queue = [];
  let draining = false;
  // Idle-gate regression: while this worker is mid-turn it DROPS incoming stdin,
  // modelling a real Claude TUI that buffers a mid-turn paste into oblivion and
  // wedges. The engine's cascadeDispatch fires synchronously INSIDE the still-in-
  // flight execution.work.complete call, so a raw (non-idle-gated) reply() would
  // push the next unit's task while this worker is busy -> lost -> the run stalls
  // and the E2E times out. With the host's IdleGatedInjector, the push is held
  // until the worker emits its ✳ idle title (below), so stdin only arrives when
  // busy === false. This makes the fix load-bearing for the test to pass.
  let busy = false;
  async function drain() {
    if (draining) return;
    draining = true;
    while (queue.length) {
      const id = queue.shift();
      busy = true; setWorking();
      // Working dwell BEFORE completing: the host's AgentStatusTracker debounces
      // OSC transitions by 250ms and IdleGatedInjector reads that committed state.
      // A real turn lasts far longer, but this fake finishes a unit in <250ms, so
      // without a dwell the cascade (which fires inside work.complete) would read
      // a STALE non-working state for a sibling worker and push raw. Dwell past
      // the debounce so 'working' is committed before we complete + cascade.
      await sleep(400);
      await doUnit(id);
      // Post-complete busy window: the turn keeps rendering AFTER work.complete
      // returns. Any assignment delivered in this window is dropped by the stdin
      // handler; only after ✳ idle does the host flush a queued assignment.
      await sleep(700);
      busy = false; setIdle();
    }
    draining = false;
  }
  let buf = '';
  // Sentinel that terminates every pushAssignments() message (see service.ts).
  const END = 'coordinator.';
  process.stdin.setEncoding('utf8');
  function consumeAssignment(chunk) {
    const s = String(chunk);
    // Delivery-pull nudge is NOT an assignment and must be observed even while
    // busy (we set the OSC to idle during a blocker wait, but the internal busy
    // flag stays set for the enclosing unit turn). Resolve the waiter so the
    // nudge-driven blocker handler can pull.
    if (s.indexOf('[execution]') !== -1 && s.indexOf('execution.delivery.pull') !== -1) {
      log('delivery nudge'); signalDeliveryNudge();
    }
    if (busy) { log('stdin dropped while busy', JSON.stringify(s.slice(0, 60))); return; }
    buf += s;
    // Enqueue only a COMPLETE assignment message. The host writes the push
    // line-by-line, so waiting for the trailing sentinel before we go busy is
    // what lets doUnit read the whole 'Upstream results' section — otherwise the
    // first line flips busy and every continuation line is dropped. A genuinely
    // mid-turn (raw, non-idle-gated) push still lands while busy and IS dropped.
    let m;
    while ((m = buf.match(ASSIGN_RE)) !== null) {
      const endIdx = buf.indexOf(END, m.index);
      if (endIdx === -1) break; // message still arriving; wait for more chunks
      const end = endIdx + END.length;
      const id = m[1];
      assignText[id] = buf.slice(m.index, end);
      buf = buf.slice(end);
      if (!seen[id]) { seen[id] = true; queue.push(id); }
    }
    void drain();
  }
  let pasteBuffer = '';
  let pastedText = '';
  let inPaste = false;
  process.stdin.on('data', function (chunk) {
    if (!IS_CODEX) { consumeAssignment(chunk); return; }
    log('Codex stdin', JSON.stringify(String(chunk).slice(0, 100)), 'length=' + String(chunk).length);
    pasteBuffer += String(chunk);
    const start = ESC + '[200~';
    const end = ESC + '[201~';
    while (pasteBuffer) {
      if (inPaste) {
        const endIndex = pasteBuffer.indexOf(end);
        if (endIndex === -1) break;
        pastedText += pasteBuffer.slice(0, endIndex);
        pasteBuffer = pasteBuffer.slice(endIndex + end.length);
        inPaste = false;
      } else if (pasteBuffer.startsWith('\r')) {
        pasteBuffer = pasteBuffer.slice(1);
        // Concurrent delivery nudges can paste twice before their Returns.
        // A TUI submits the accumulated draft, then ignores the empty Return.
        if (pastedText) consumeAssignment(pastedText);
        pastedText = '';
      } else if (pasteBuffer.startsWith(start)) {
        pasteBuffer = pasteBuffer.slice(start.length);
        inPaste = true;
      } else if (start.startsWith(pasteBuffer)) {
        break; // split start delimiter
      } else {
        throw new Error('Assignment was not bracketed');
      }
    }
    if (pasteBuffer.length + pastedText.length > 1024 * 1024) throw new Error('Assignment input overflow');
  });
  process.stdin.resume();
  setIdle(); // announce ready-idle so the kickoff dispatch delivers immediately
  await new Promise(function () {}); // stay alive; work is push-driven
}

(async function () {
  if (!EXECUTION_ID && APIERR && RESUMED) {
    try { EXECUTION_ID = fs.readFileSync(execFileFor(), 'utf8').trim() || null; } catch (e) { /* guard below reports it */ }
  }
  log('boot', 'mcp=' + (MCP_URL ? 'yes' : 'no'), 'exec=' + EXECUTION_ID, 'resumed=' + RESUMED, 'sid=' + process.env.ZCC_SESSION_ID, 'cwd=' + CWD, 'home=' + process.env.HOME, 'promptHead=' + JSON.stringify(PROMPT.slice(0, 120)));
  if (!MCP_URL || (!EXECUTION_ID && !IS_OWNER && !IS_PROPOSER)) { log('missing MCP_URL/EXECUTION_ID', MCP_URL, EXECUTION_ID); await hold(); return; }
  try {
    if (IS_OWNER) await owner();
    else if (IS_PROPOSER) await proposer();
    else if (IS_ORCHESTRATOR) await (PLAN_CORRECTION || PLAN_CORRECTION_SILENT ? planCorrectionOrchestrator() : orchestrator());
    else if (IS_WORKER || (APIERR && RESUMED)) await worker();
    else { log('unknown role; prompt head:', PROMPT.slice(0, 200)); await hold(); }
  } catch (e) { log('fatal', String((e && e.stack) || e)); await hold(); }
})();
`;
}

/**
 * Drop a persona JSON file into the isolated HOME's global persona store
 * (`<home>/.zcc/personas/<id>.json`). Call before app launch, or follow with a reload,
 * so the store picks it up. Pass `raw` to write a deliberately malformed file.
 */
export function dropPersonaFile(home: string, persona: { id: string } & Record<string, unknown>, raw?: string): string {
  const dir = join(home, '.zcc', 'personas');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${persona.id}.json`);
  writeFileSync(file, raw ?? JSON.stringify({ name: persona.id, description: '', baseProfile: 'claude', permissionMode: 'default', systemPrompt: '', ...persona }, null, 2));
  return file;
}

/**
 * A fixture binary that cannot be exec'd (bad shebang interpreter, mode 0755), so a PTY spawn
 * of it fails the way a missing/broken harness binary does. Caller owns cleanup.
 */
export function makeUnexecutableBinary(): FakeAgentBinary {
  const dir = mkdtempSync(join(tmpdir(), 'zcc-unexec-'));
  const path = join(dir, 'claude-unexec');
  writeFileSync(path, '#!/nonexistent/zcc-interpreter\n');
  chmodSync(path, 0o755);
  return {
    path,
    dir,
    cleanup() {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
    }
  };
}

export function makeJobTeamCoordinatorBinary(options: { scenario?: JobTeamScenario; deadlineMs?: number; streamJsonFixture?: string } = {}): FakeAgentBinary {
  const script = renderCoordinatorScript(resolveScenarioFlags(options.scenario), options.deadlineMs, options.streamJsonFixture);
  const dir = mkdtempSync(join(tmpdir(), 'zcc-fake-coordinator-'));
  const path = join(dir, 'claude-coordinator.js');
  writeFileSync(path, script);
  chmodSync(path, 0o755);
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
 * Write a chmod +x shell stub into a throwaway tmp dir and return its path.
 * Caller owns cleanup (call `.cleanup()` in a `finally`).
 */
export function makeFakeAgentBinary(opts: FakeAgentOptions = {}): FakeAgentBinary {
  const profile = opts.profile ?? 'claude';
  const baseBody = opts.script ?? presetBody(opts);
  const body = opts.streamJsonFixture
    ? [
        `case " $* " in *" --input-format "*) exec node ${JSON.stringify(opts.streamJsonFixture)} "$@";; esac`,
        baseBody
      ].join('\n')
    : baseBody;
  const dir = mkdtempSync(join(tmpdir(), 'zcc-fake-agent-'));
  const path = join(dir, `${profile}-stub.sh`);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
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
