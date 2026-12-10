import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ControlError } from '../src/errors.js';
import { isSkip, preflightOrSkip } from '../src/matrix.js';
import { Zcc } from '../src/client.js';
import type { ProjectRecord } from '../src/projects.js';
import type {
  CliAgentLaunchSpec,
  ExecutionState,
  ModelLevel
} from '../src/types.js';
import { SCENARIO_PROFILES, type ScenarioProfile } from './cli-agent-helpers.js';
import { envSettingsProofMinter } from './settings-proof-minter.js';

export const CRASH_PROMPT = 'Reply with PONG then stop. Do not use tools.';
export const PLAN_PROMPT = `/plan ${CRASH_PROMPT}`;
export const ALIVE_TIMEOUT_MS = 30_000;

export const THREAD_PROVIDER_BY_PROFILE = {
  claude: 'claude-code',
  cursor: 'acp-cursor',
  codex: 'codex',
  opencode: 'acp-opencode'
} as const;

export const EXECUTION_STATES: readonly ExecutionState[] = [
  'plan',
  'interactive',
  'accept-edits',
  'autonomous'
];

/**
 * `accept-edits` sets `unattendedAllowed: false` on every harness target, so
 * product-server CLI Agent HTTP (unattended) is DENIED. `interactive` with a
 * closest/conditional mapping also needs consent the unattended path cannot
 * mint. Those launches still belong in the case table: a clean DENIED is not
 * a crash.
 */

/** Mapped CLI model levels per profile. Cursor has no low / extra-high mapping. */
export const CLI_MODEL_LEVELS: Record<ScenarioProfile, readonly ModelLevel[]> = {
  claude: ['low', 'medium', 'high'],
  cursor: ['medium', 'high'],
  codex: ['low', 'medium', 'high'],
  opencode: ['low', 'medium', 'high']
};

const THREAD_ALIVE = new Set(['starting', 'running', 'active', 'idle', 'waiting', 'working', 'stopping', 'unknown']);
const CLI_ALIVE = new Set(['working', 'idle', 'done', 'starting', 'unknown']);
const THREAD_CRASH = new Set(['error']);
const CLI_CRASH = new Set(['exited']);

export interface ThreadModeReasoningCase {
  name: string;
  providerId: string;
  prompt: string;
  acpMode?: string;
  reasoningLevel?: string;
}

export interface CliModeReasoningCase {
  name: string;
  profile: ScenarioProfile | 'mastracode';
  harnessRouting?: CliAgentLaunchSpec['harnessRouting'];
}

export function threadModeReasoningCases(): ThreadModeReasoningCase[] {
  return [
    { name: 'claude-code mode agent', providerId: 'claude-code', prompt: CRASH_PROMPT },
    { name: 'claude-code mode plan', providerId: 'claude-code', prompt: PLAN_PROMPT },
    { name: 'claude-code reasoning low', providerId: 'claude-code', prompt: CRASH_PROMPT, reasoningLevel: 'low' },
    { name: 'claude-code reasoning medium', providerId: 'claude-code', prompt: CRASH_PROMPT, reasoningLevel: 'medium' },
    { name: 'claude-code reasoning high', providerId: 'claude-code', prompt: CRASH_PROMPT, reasoningLevel: 'high' },
    { name: 'acp-cursor mode agent', providerId: 'acp-cursor', prompt: CRASH_PROMPT, acpMode: 'agent' },
    { name: 'acp-cursor mode plan', providerId: 'acp-cursor', prompt: CRASH_PROMPT, acpMode: 'plan' },
    { name: 'acp-cursor reasoning low', providerId: 'acp-cursor', prompt: CRASH_PROMPT, reasoningLevel: 'low' },
    { name: 'acp-cursor reasoning medium', providerId: 'acp-cursor', prompt: CRASH_PROMPT, reasoningLevel: 'medium' },
    { name: 'acp-cursor reasoning high', providerId: 'acp-cursor', prompt: CRASH_PROMPT, reasoningLevel: 'high' },
    { name: 'codex mode agent', providerId: 'codex', prompt: CRASH_PROMPT },
    { name: 'codex mode plan', providerId: 'codex', prompt: PLAN_PROMPT },
    { name: 'codex reasoning low', providerId: 'codex', prompt: CRASH_PROMPT, reasoningLevel: 'low' },
    { name: 'codex reasoning medium', providerId: 'codex', prompt: CRASH_PROMPT, reasoningLevel: 'medium' },
    { name: 'codex reasoning high', providerId: 'codex', prompt: CRASH_PROMPT, reasoningLevel: 'high' },
    { name: 'acp-opencode mode build', providerId: 'acp-opencode', prompt: CRASH_PROMPT, acpMode: 'build' },
    { name: 'acp-opencode mode plan', providerId: 'acp-opencode', prompt: CRASH_PROMPT, acpMode: 'plan' },
    { name: 'acp-opencode reasoning low', providerId: 'acp-opencode', prompt: CRASH_PROMPT, reasoningLevel: 'low' },
    { name: 'acp-opencode reasoning medium', providerId: 'acp-opencode', prompt: CRASH_PROMPT, reasoningLevel: 'medium' },
    { name: 'acp-opencode reasoning high', providerId: 'acp-opencode', prompt: CRASH_PROMPT, reasoningLevel: 'high' },
    { name: 'acp-mastracode mode build', providerId: 'acp-mastracode', prompt: CRASH_PROMPT, acpMode: 'build' },
    { name: 'acp-mastracode mode plan', providerId: 'acp-mastracode', prompt: CRASH_PROMPT, acpMode: 'plan' },
    { name: 'acp-mastracode mode fast', providerId: 'acp-mastracode', prompt: CRASH_PROMPT, acpMode: 'fast' }
  ];
}

function routingFor(
  profile: string,
  intent: NonNullable<CliAgentLaunchSpec['harnessRouting']>['byAdapter'][string]
): CliAgentLaunchSpec['harnessRouting'] {
  return { schemaVersion: 1, byAdapter: { [profile]: intent } };
}

export function cliModeReasoningCases(): CliModeReasoningCase[] {
  const cases: CliModeReasoningCase[] = [];
  for (const profile of SCENARIO_PROFILES) {
    for (const executionState of EXECUTION_STATES) {
      cases.push({
        name: `${profile} executionState ${executionState}`,
        profile,
        harnessRouting: routingFor(profile, { executionState })
      });
    }
  }
  for (const roleTargetId of ['build', 'plan'] as const) {
    cases.push({
      name: `opencode role ${roleTargetId}`,
      profile: 'opencode',
      harnessRouting: routingFor('opencode', { roleTargetId })
    });
  }
  for (const profile of SCENARIO_PROFILES) {
    for (const modelLevel of CLI_MODEL_LEVELS[profile]) {
      cases.push({
        name: `${profile} modelLevel ${modelLevel}`,
        profile,
        harnessRouting: routingFor(profile, { modelLevel })
      });
    }
  }
  for (const executionState of ['interactive', 'accept-edits'] as const) {
    cases.push({
      name: `mastracode executionState ${executionState}`,
      profile: 'mastracode',
      harnessRouting: routingFor('mastracode', { executionState })
    });
  }
  return cases;
}

export async function waitUntilAlive(
  refresh: () => Promise<{ status?: string }>,
  opts: {
    kind: 'thread' | 'cli-agent';
    sleep: (ms: number) => Promise<void>;
    nowMs: () => number;
    timeoutMs?: number;
  }
): Promise<{ status: string }> {
  const timeoutMs = opts.timeoutMs ?? ALIVE_TIMEOUT_MS;
  const deadline = opts.nowMs() + timeoutMs;
  let lastStatus = '';
  while (opts.nowMs() < deadline) {
    try {
      const row = await refresh();
      const status = row.status ?? '';
      lastStatus = status;
      if (opts.kind === 'thread') {
        if (THREAD_CRASH.has(status)) {
          throw new ControlError('UNHEALTHY', `thread entered error state`, { details: row });
        }
        if (THREAD_ALIVE.has(status) || status.length > 0) return { status };
      } else {
        if (CLI_CRASH.has(status)) {
          throw new ControlError('UNHEALTHY', `CLI agent exited before becoming alive`, { details: row });
        }
        if (CLI_ALIVE.has(status) || (status.length > 0 && status !== 'error')) return { status };
      }
    } catch (error) {
      if (error instanceof ControlError && error.code === 'NOT_FOUND') {
        throw new ControlError(
          'UNHEALTHY',
          `${opts.kind} disappeared before becoming alive`,
          { details: error.details }
        );
      }
      throw error;
    }
    await opts.sleep(250);
  }
  throw new ControlError(
    'TIMEOUT',
    `${opts.kind} did not become alive within ${timeoutMs}ms (last=${lastStatus || 'unknown'})`
  );
}

/** Product-server CLI Agent launches are unattended; some execution states refuse that cleanly. */
export function isUnattendedPolicyDeny(error: unknown): boolean {
  if (!(error instanceof ControlError)) return false;
  if (error.code !== 'HTTP_ERROR') return false;
  const message = error.message;
  return message.includes('disallows unattended execution')
    || message.includes('no matching consent')
    // OpenCode intentionally has no portable model-level mapping. A structured
    // launch denial proves that unsupported request did not reach the process.
    || /OpenCode does not support .+ model level/.test(message);
}

export async function withLiveThread(
  providerId: string,
  fn: (ctx: { zcc: Zcc; project: ProjectRecord }) => Promise<void>
): Promise<void> {
  const zcc = await Zcc.connect();
  try {
    const project = await zcc.projects.ensureLiveSandbox();
    const pre = await preflightOrSkip(zcc, { surface: 'thread', providerId });
    if (isSkip(pre)) {
      console.warn(`[live] skip thread ${providerId}: ${pre.reason}`);
      return;
    }
    await fn({ zcc, project });
  } finally {
    await zcc.close();
  }
}

// ---------------------------------------------------------------------------
// thread/settings transition helpers (zana#772)
// ---------------------------------------------------------------------------

export type SettingsPermissionMode = 'accept-edits' | 'auto' | 'full';

/** Providers whose bridges can advertise `threadSettings`. Pi is Full-only and the SDK ACP kit reports `unsupported`. */
export const SETTINGS_TRANSITION_PROVIDERS = ['claude-code', 'acp-opencode', 'codex'] as const;

export const SETTINGS_PROOF_MODULE_ENV = 'ZCC_LIVE_SETTINGS_PROOF_MODULE';
export const SETTINGS_PROOF_HEADER = 'x-zcc-ui-settings-proof';

/**
 * Widening and user narrowing need `x-zcc-ui-settings-proof`, an HMAC minted by Electron main with
 * the product-server credential, bound to thread id and target mode, single use. The live harness
 * never holds that secret unless the operator launched the app with a known
 * `ZCC_PRODUCT_SERVER_CREDENTIAL` and exported it here (default minter, `settings-proof-minter.ts`).
 * Override: an ES module (absolute path in `ZCC_LIVE_SETTINGS_PROOF_MODULE`) whose default export is
 * `(threadId, mode) => string | Promise<string>`; it wins over the env secret.
 */
export type SettingsProofMinter = (threadId: string, mode: SettingsPermissionMode) => Promise<string>;

export async function loadSettingsProofMinter(
  env: NodeJS.ProcessEnv = process.env,
  importModule: (specifier: string) => Promise<{ default?: unknown }> = (specifier) => import(specifier)
): Promise<SettingsProofMinter | undefined> {
  const file = env[SETTINGS_PROOF_MODULE_ENV]?.trim();
  if (!file) {
    const envMint = envSettingsProofMinter(env);
    return envMint ? async (threadId, mode) => envMint(threadId, mode) : undefined;
  }
  const loaded = await importModule(pathToFileURL(file).href);
  const mint = loaded.default;
  if (typeof mint !== 'function') {
    throw new ControlError('PREFLIGHT', `${SETTINGS_PROOF_MODULE_ENV} must default-export a function`);
  }
  return async (threadId, mode) => String(await (mint as (id: string, m: string) => unknown)(threadId, mode));
}

export interface ThreadSettingsReply {
  status: number;
  body: Record<string, unknown>;
}

/** POST /api/v1/threads/:id/settings. Never throws on HTTP errors: the 4xx body is the assertion target. */
export async function postThreadSettings(
  zcc: Zcc,
  threadId: string,
  permissionMode: SettingsPermissionMode,
  proof?: string
): Promise<ThreadSettingsReply> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (proof) headers[SETTINGS_PROOF_HEADER] = proof;
  const url = new URL(`/api/v1/threads/${encodeURIComponent(threadId)}/settings`, `${zcc.http.serverUrl}/`);
  const response = await zcc.http.fetchImpl(url, { method: 'POST', headers, body: JSON.stringify({ permissionMode }) });
  const raw = await response.text();
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
  } catch { /* non-JSON body: leave empty */ }
  return { status: response.status, body };
}

export function settingsResult(reply: ThreadSettingsReply): { status?: string; interrupted?: boolean; cancelledRequestIds?: string[] } {
  const result = reply.body.result;
  return result && typeof result === 'object' ? (result as { status?: string }) : {};
}

/** Portable (no shell-specific syntax): the agent creates `marker` with its own shell tool. */
export function writeProbePrompt(marker: string): string {
  return `Use your shell or command tool to create an empty file at exactly this path: ${marker}. Run the command now, do not ask me, then reply DONE.`;
}

export const HOLD_PROMPT = 'Use your shell or command tool to run a command that waits 90 seconds, then reply DONE.';

/** Poll until `predicate` returns a value; throws TIMEOUT with `what` otherwise. */
export async function pollUntil<T>(
  zcc: Zcc,
  what: string,
  predicate: () => Promise<T | undefined>,
  timeoutMs = 60_000,
  diagnose?: () => Promise<unknown>
): Promise<T> {
  const deadline = zcc.http.nowMs() + timeoutMs;
  while (zcc.http.nowMs() < deadline) {
    const value = await predicate();
    if (value !== undefined) return value;
    await zcc.http.sleep(500);
  }
  let detail = '';
  if (diagnose) {
    try {
      detail = ` | state: ${JSON.stringify(await diagnose()).slice(0, 1500)}`;
    } catch (error) {
      detail = ` | state unavailable: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  throw new ControlError('TIMEOUT', `timed out waiting for ${what} (${timeoutMs}ms)${detail}`);
}

/** Failure-message dump: thread row (status/error fields) and pending interactions. */
export async function dumpThreadState(thread: { refresh(): Promise<unknown>; interactions(): Promise<unknown> }): Promise<unknown> {
  return { row: await thread.refresh(), interactions: await thread.interactions() };
}

export function newMarkerPath(project: ProjectRecord, label: string, runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`): string {
  if (!project.path) throw new ControlError('PREFLIGHT', 'live sandbox project has no path');
  // Outside the project cwd on purpose: Claude's accept-edits auto-approves `touch`/`mkdir` inside the
  // working directory, so an in-project marker never raises the approval the transition tests wait for.
  return join(dirname(project.path), `.live-settings-${label}-${runId}.marker`);
}

/** Shared skip: no proof minter means the transition cannot be driven; warn like preflight, never fake a pass. */
export function warnNoProofMinter(label: string): void {
  console.warn(`[live] skip ${label}: no proof minter (launch the app with a known ZCC_PRODUCT_SERVER_CREDENTIAL, >=32 chars, and export the same value here, or set ${SETTINGS_PROOF_MODULE_ENV})`);
}

/**
 * Preflight for tests that start a thread in `full`. Some machines forbid it (Codex under
 * enterprise-managed requirements rejects the `untrusted` approval policy full needs, and the turn then
 * errors or hangs). Returns the reason, or undefined when a `full` thread completes a trivial turn.
 */
export async function fullModeUnstartableReason(
  zcc: Zcc,
  project: ProjectRecord,
  providerId: string
): Promise<string | undefined> {
  const thread = await zcc.threads.spawn({
    projectId: project.id, prompt: CRASH_PROMPT, providerId, permissionMode: 'full', visibility: 'visible'
  });
  try {
    await thread.wait({ until: 'idle', timeoutMs: 90_000 });
    return undefined;
  } catch (error) {
    let detail = error instanceof Error ? error.message : String(error);
    try {
      const timeline = await thread.timeline() as { rows?: Array<{ kind?: string; title?: string; detail?: string }> };
      const failure = timeline.rows?.find((row) => row.kind === 'system' && row.detail);
      if (failure) detail = `${failure.title ?? ''}: ${failure.detail}`;
    } catch { /* keep the wait error */ }
    return `a full-permission thread cannot complete a turn here (${detail.slice(0, 300)})`;
  } finally {
    await thread.stop().catch(() => undefined);
  }
}
