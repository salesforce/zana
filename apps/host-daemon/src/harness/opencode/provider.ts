import { ModelDiscoveryCache } from '../model-discovery-cache.js';
/**
 * OpenCodeProvider — launching the OpenCode CLI (`opencode`, npm `opencode-ai`),
 * for the profiles it serves: `opencode`, `opencode-resume`, and `opencode-yolo`.
 *
 * OpenCode is a cursor/pi-shaped interactive TUI at the command line: the bare
 * `opencode [dir]` opens the TUI in a directory (the positional is a DIRECTORY,
 * not a seed prompt — a seed prompt is `--prompt <text>`), and `-c`/`--continue`
 * reopens the most-recent session in the cwd (`-s/--session <id>` targets a
 * specific one). Like cursor/pi it takes NONE of Claude's launcher-injected flags
 * — `--mcp-config`, `--settings` (lifecycle hooks), `--session-id`,
 * `--permission-mode`: OpenCode reads MCP servers, agents and plugins from its own
 * config (`opencode.json`), has no `--append-system-prompt` (personas map to named
 * `--agent` configs, not free text), and its session id is DETECTED via `-s`, not
 * minted at spawn. So this is a "base command + resume" provider, inheriting the
 * no-op arg builders + "no auto mode" defaults from {@link BaseLaunchProvider}
 * (those Claude-only flags would break the spawn). Its `ProviderCapabilities` (see
 * `providerCapabilities`) gate every launcher-flag injection OFF, matching this.
 *
 * MCP-VIA-ENV (the one thing OpenCode does that cursor/pi can't): OpenCode honours
 * `OPENCODE_CONFIG_CONTENT`, an env var holding inline config JSON that is
 * deep-merged LAST (highest precedence) over the discovered config. That lets the
 * launcher wire the zcc-inbox MCP server into every OpenCode tab WITHOUT touching
 * the user's project dir (Rule 2) and without clobbering the user's own MCP servers
 * (the merge is deep). {@link OpenCodeProvider.mcpEnv} returns that env var with the
 * resolved per-session URL baked straight into the value — the env-var analogue of
 * claude's `--mcp-config` file + `${ZCC_MCP_URL}` and codex's `-c mcp_servers…` arg.
 * `PtyManager` calls `mcpEnv` for every provider when it has a live MCP base URL and
 * merges the result into the child env; the concrete `OPENCODE_CONFIG_CONTENT`
 * string lives ONLY here (Rule 6).
 *
 * RESUME BY EXACT SESSION (mirrors Codex): OpenCode mints its own `ses_<hex>`
 * id server-side — no flag forces one at spawn — so a specific tab's own
 * conversation is DETECTED after spawn (`OpenCodeSessionResolver`, via
 * `opencode session list --format json` scoped to the tab's cwd) and stamped
 * onto the session (`TerminalSession.openCodeSessionId`). `resolveLaunch`'s
 * `resumeSessionId` param carries that detected id through to `-s/--session
 * <id>`, so restore reopens THAT conversation instead of the cwd's most-recent
 * one; absent an id it falls back to the blunt `-c/--continue`.
 *
 * v1 follow-ups (mirroring cursor/pi): a `--model provider/model` global default
 * (`AppConfig.opencodeModel`, pi's `piModel` pattern), a transcript reader for
 * `~/.local/share/opencode` sessions (flips `hasTranscript` on). Auth stays
 * OpenCode-owned (its `opencode auth login` / provider env keys), so
 * `authKey`/`authInjection` remain the base no-ops.
 *
 * Rule 6: the concrete profile literals (`'opencode'`, `'opencode-resume'`,
 * `'opencode-yolo'`) and the provider id (`'opencode'`) appear ONLY here + the
 * registry — `PtyManager` dispatches through the interface.
 */

import type { AppConfig, LaunchProfileId } from '@zana-ai/zcc-domain/product';
import type { HarnessMcpServer } from '@zcc/harness-sdk';
import type {
  AgentLiveness,
  RemoteCommandInput,
  RemoteCommandResult,
  ResolvedLaunch,
  SeatToolCall,
  SeatToolContext,
  SquadSeatCapability,
  UserMcpEnumeration
} from '../launch-provider.js';
import type { SeatDenyEntry } from '../../squad-seat-deny.js';
import { openCodeSeatToolCall, openCodeUnmappableSeatDeny } from './seat-tools.js';
import { enumerateOpenCodeUserMcpServers } from './user-mcp-servers.js';
import { createOpenCodeApiErrorProducer } from './api-error-producer.js';

import { BaseLaunchProvider } from '../base-provider.js';
import { mergeOpenCodeGatePlugin, openCodeNativeToolGateSource } from './native-tool-gate.js';
import type {
  HarnessRoleTarget,
  HarnessModelTarget,
  ModelLevel,
  OpenCodeAgentDescriptor,
  OpenCodeAgentDiscoveryFailureReason,
  OpenCodeAgentDiscoveryResult
} from '@zana-ai/zcc-domain/harness-adapter';
import { facetSupport, type TrustedHarnessAdapter } from '../adapter-contract.js';
import { overlayDiscoveredModels } from '../discovered-model-evidence.js';
import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { remoteCdPrefix, shellQuote, shellQuoteArgv } from '../shell-quote.js';
import { cleanExtraArgs } from '../argv-utils.js';
import { isLiveListedModelTargetId, resolveExecutionState, resolveModelTarget, resolveRoleTarget } from '../target-resolution.js';

/** One plugin-contributed MCP server in OpenCode's `mcp` config shape, or null when it is incomplete. */
export function openCodeServerEntry(server: HarnessMcpServer): Record<string, unknown> | null {
  if (server.type === 'stdio') {
    if (!server.command) return null;
    return {
      type: 'local',
      command: [server.command, ...(server.args ?? [])],
      ...(server.env && Object.keys(server.env).length ? { environment: { ...server.env } } : {}),
      enabled: true
    };
  }
  return server.url ? { type: 'remote', url: server.url, enabled: true } : null;
}


const OPENCODE_MIN_VERSION = '1.18.0';
const OPENCODE_REVIEWED_AT = '2026-10-13';
const OPENCODE_VERIFIED_SCOPES = ['local', 'remote'] as const;
const openCodeEvidence = (id: string, observed: string, scope: 'local' | 'remote' = 'local') => ({
  id,
  versionRange: OPENCODE_MIN_VERSION,
  scope,
  probe: 'opencode --version; opencode --help; opencode run --help; opencode models',
  observed: `Minimum supported/reviewed CLI floor: ${OPENCODE_MIN_VERSION}. ${observed}`,
  reviewedAt: OPENCODE_REVIEWED_AT
});

const OPENCODE_ADAPTER: TrustedHarnessAdapter = {
  // Model inventories belong to each installation and are discovered per launch.
  descriptor: {
    id: 'opencode', label: 'OpenCode', agentDefaultEligible: true, terminalEligible: false, defaultProfileId: 'opencode',
    profiles: [{ id: 'opencode', posture: 'default' }, { id: 'opencode-resume', posture: 'resume' }, { id: 'opencode-yolo', posture: 'unrestricted' }],
    capabilities: facetSupport(
      { 'opening-prompt': 'exact', 'mcp-references': 'exact' },
      { 'opening-prompt': 'exact' },
      {
        'opening-prompt': {
          local: openCodeEvidence('opencode.facet.opening-prompt', 'CLI accepts task bytes through --prompt.'),
          remote: openCodeEvidence('opencode.facet.opening-prompt-remote', 'Remote login-shell command binds task bytes through --prompt.', 'remote')
        },
        'mcp-references': openCodeEvidence('opencode.facet.mcp-references', 'CLI accepts merged MCP configuration through OPENCODE_CONFIG_CONTENT; persona MCP allowlist disables unlisted servers by name through the OPENCODE_CONFIG file.')
      }
    ),
    settingsContributionIds: [],
    configFiles: [{ id: 'native-settings', label: 'Native settings', scopes: [], effect: 'unsupported', rawEdit: false, reason: 'Native project settings file is not verified.' }],
    targets: {
      roles: [
        { id: 'build', label: 'Build', executionStates: ['accept-edits', 'autonomous'], scope: [...OPENCODE_VERIFIED_SCOPES], evidenceVersion: OPENCODE_MIN_VERSION },
        { id: 'plan', label: 'Plan', executionStates: ['plan'], scope: [...OPENCODE_VERIFIED_SCOPES], evidenceVersion: OPENCODE_MIN_VERSION }
      ],
      providers: [],
      providerModelRelationship: 'combined-provider-model',
      models: [],
      // Opaque model IDs do not establish portable capability levels.
      modelLevelMapping: { low: undefined, medium: undefined, high: undefined, 'extra-high': undefined },
      // Seeded tier opinion over the live inventory; the user's rules take precedence.
      defaultModelTierRules: { low: ['luna'], medium: ['terra'], high: ['sol'], 'extra-high': ['sol'] },
      executionStateMapping: {
        plan: 'plan',
        interactive: 'default',
        'accept-edits': 'default',
        autonomous: 'build + auto-approve'
      }
    },
    initialTaskDelivery: { local: 'spawn-arg', remote: 'spawn-arg', readinessSignal: 'process-spawned', acceptanceSignal: 'argv-bound' }
  },
  executionTargetMetadata: {
    plan: { equivalence: 'exact', scopes: [...OPENCODE_VERIFIED_SCOPES] },
    interactive: { equivalence: 'conditional', scopes: [...OPENCODE_VERIFIED_SCOPES] },
    'accept-edits': { equivalence: 'exact', scopes: [...OPENCODE_VERIFIED_SCOPES] },
    autonomous: { equivalence: 'exact', scopes: [...OPENCODE_VERIFIED_SCOPES] }
  },
  collision: {
    role: [{ names: ['--agent'], arity: 1, acceptsAttachedValue: true }],
    model: [{ names: ['--model', '-m'], arity: 1, acceptsAttachedValue: true }],
    execution: [
      { names: ['--agent'], arity: 1, acceptsAttachedValue: true },
      { names: ['--auto'], arity: 0 }
    ],
    terminatesAtDoubleDash: true
  },
  status: {
    mode: 'screen-scan',
    // Covers failures OpenCode gives up on (it retries 429/503/529 forever and persists nothing for them).
    apiErrorSignal: 'screen-scan',
    apiErrorProducer: createOpenCodeApiErrorProducer(),
    detectBlockedPrompt(recentText) {
      const t = recentText.toLowerCase();
      return (
        (t.includes('permission required') &&
          (t.includes('reject') || t.includes('allow once') || t.includes('allow always'))) ||
        ((t.includes('enter submit') || t.includes('enter confirm')) && t.includes('esc dismiss'))
      );
    }
  },
  evidence: [
    openCodeEvidence('build', 'Built-in build role appears in effective opencode agent list output.'),
    openCodeEvidence('build', 'Remote login-shell command binds --agent build.', 'remote'),
    openCodeEvidence('plan', 'Built-in plan role appears in effective opencode agent list output.'),
    openCodeEvidence('plan', 'Remote login-shell command binds --agent plan.', 'remote'),
    openCodeEvidence('opencode.role.discovery', 'Project-scoped opencode agent list supplies exact effective role names before launch.'),
    openCodeEvidence('opencode.role.discovery', 'Remote login-shell command binds --agent <discovered role> the same as a local launch.', 'remote')
  ]
};

/** The `opencode` binary: the configured path, else the bare name on PATH. */
function opencodeBinary(config: AppConfig): string {
  return config.opencodeBinary || 'opencode';
}

const OPENCODE_AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const OPENCODE_AGENT_HEADING = /^([A-Za-z0-9][A-Za-z0-9._:/-]{0,255})\s+\((primary|subagent|all)\)$/;
/**
 * Each `opencode debug agent` is a ~1s CPU-bound node start, and a role launch
 * runs one per primary agent (10+ on a rich install) inside the 10s control
 * request. Scale with cores, never below the old 2 nor above 4 so discovery
 * cannot starve the app on a loaded machine.
 */
export function openCodeDebugConcurrency(cores = availableParallelism()): number {
  return Math.min(4, Math.max(2, Math.floor(cores / 4)));
}
const OPENCODE_DEBUG_CONCURRENCY = openCodeDebugConcurrency();
/**
 * Wall-clock budget for one whole discovery (list + every debug), kept under the
 * 10s control request so a slow cold run fails typed (`list-failed` /
 * `debug-failed`, static roles) instead of surfacing as an opaque request timeout.
 *
 * Launch budget math (one launch = one 10s control request): version, role and
 * model probes run CONCURRENTLY, so the worst case is max(), not sum():
 *   model probe  <= OPENCODE_MODEL_PROBE_TIMEOUT_MS (6s)
 *   role lookup  <= this budget (7s); typical cold = list || debug(roleId) in
 *                   parallel = ONE CLI call (~2.4s on a slow telemetry shim)
 *   version      <= one CLI call
 * => ~7s worst case, < the 10s request. The full-catalog path (settings/warm-up)
 * still runs one debug per primary agent and is not on the launch path.
 */
export const OPENCODE_DISCOVERY_BUDGET_MS = 7_000;
/**
 * How long a failed discovery is remembered per (command, cwd[, role]). Covers one launch
 * (preflight + pre-spawn re-check) and a quick retry storm; short enough that a fixed
 * install is picked up. Matches the model probe's failure cache.
 */
export const OPENCODE_DISCOVERY_FAILURE_TTL_MS = 30_000;
class OpenCodeDiscoveryQueueFullError extends Error {
  constructor() {
    super('OpenCode agent discovery queue is full');
  }
}
const OPENCODE_DISCOVERY_OUTPUT_LIMIT = 2 * 1024 * 1024;

export class OpenCodeAgentDiscoveryError extends Error {
  constructor(
    readonly code: OpenCodeAgentDiscoveryFailureReason,
    readonly agentId?: string,
    options?: { cause?: unknown }
  ) {
    super(code, options);
    this.name = 'OpenCodeAgentDiscoveryError';
  }
}

export function parseOpenCodeAgentDescriptors(output: string): readonly OpenCodeAgentDescriptor[] {
  const seen = new Set<string>();
  return output.split(/\r?\n/).flatMap((line) => {
    const match = line.trim().match(OPENCODE_AGENT_HEADING);
    const id = match?.[1];
    const mode = match?.[2] as OpenCodeAgentDescriptor['mode'] | undefined;
    if (!id || !mode || seen.has(id)) return [];
    seen.add(id);
    return [{ id, label: id, mode, hidden: false, directLaunchAllowed: mode !== 'subagent' }];
  });
}

/** Empty stdout is a valid empty catalog; non-empty stdout must yield at least one descriptor. */
export function parseOpenCodeAgentDiscoveryOutput(output: string): readonly OpenCodeAgentDescriptor[] {
  const descriptors = parseOpenCodeAgentDescriptors(output);
  if (output.trim() && descriptors.length === 0) {
    throw new Error('OpenCode agent discovery returned non-empty unrecognized output');
  }
  return descriptors;
}

type OpenCodeAgentDebugMetadata = Pick<OpenCodeAgentDescriptor, 'hidden'>;

export class OpenCodeAgentDebugParseError extends Error {
  constructor() {
    super('OpenCode agent debug returned invalid metadata');
    this.name = 'OpenCodeAgentDebugParseError';
  }
}

export function parseOpenCodeAgentDebugOutput(output: string): OpenCodeAgentDebugMetadata {
  const trimmed = output.trimStart();
  if (!trimmed.startsWith('{')) throw new OpenCodeAgentDebugParseError();

  // Electron receives only the first 8 KiB of OpenCode's 17-26 KiB debug JSON.
  // `hidden` is a top-level header field before the large permission payload, so
  // inspect only that bounded header instead of requiring the truncated document
  // to parse. String values are removed first so prompt text cannot spoof a key.
  const permissionAt = trimmed.indexOf('\n  "permission"');
  const header = trimmed.slice(0, permissionAt >= 0 ? permissionAt : Math.min(trimmed.length, 4_096));
  return { hidden: /"hidden"\s*:\s*true\s*(?:,|\r?\n|})/.test(header) };
}

export async function enrichOpenCodeAgentDescriptors(
  descriptors: readonly OpenCodeAgentDescriptor[],
  loadDebug: (id: string) => Promise<string>,
  concurrency = OPENCODE_DEBUG_CONCURRENCY
): Promise<readonly OpenCodeAgentDescriptor[]> {
  const enriched = [...descriptors];
  const candidateIndexes = enriched.flatMap((descriptor, index) => descriptor.mode === 'subagent' ? [] : [index]);
  let next = 0;
  const worker = async () => {
    while (next < candidateIndexes.length) {
      const index = candidateIndexes[next++];
      const descriptor = enriched[index];
      let output: string;
      try {
        output = await loadDebug(descriptor.id);
      } catch (cause) {
        throw new OpenCodeAgentDiscoveryError('debug-failed', descriptor.id, { cause });
      }
      let hidden: boolean;
      try {
        ({ hidden } = parseOpenCodeAgentDebugOutput(output));
      } catch (cause) {
        throw new OpenCodeAgentDiscoveryError(
          'invalid-debug-metadata',
          descriptor.id,
          { cause }
        );
      }
      enriched[index] = { ...descriptor, hidden, directLaunchAllowed: !hidden };
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, candidateIndexes.length) }, worker));
  return enriched;
}

type DiscoveryOptions = { bypassCache?: boolean };
type DiscoveryLoader = () => Promise<readonly OpenCodeAgentDescriptor[]>;

export class OpenCodeAgentDiscoveryCache {
  private readonly entries = new Map<string, {
    value?: readonly OpenCodeAgentDescriptor[];
    expiresAt?: number;
    inFlight?: Promise<readonly OpenCodeAgentDescriptor[]>;
  }>();
  private readonly generations = new Map<string, {
    next: number;
    latestSuccessful: number;
    active: number;
  }>();
  /**
   * Short-lived record of a FAILED discovery, keyed like `entries`. Launch preflight and
   * the pre-spawn commit re-check resolve the same role inside one launch; without this a
   * budget-exhausted attempt is repaid in full by the second one (past the control request
   * deadline) and the two sides can disagree. Both now see the same typed failure (role-scoped
   * lookups only; the full catalog is not failure-cached). An
   * explicit refresh (`bypassCache`) and `clearFailures()` drop it.
   */
  private readonly failures = new Map<string, { error: unknown; until: number }>();
  private activeLoads = 0;
  private readonly loadQueue: Array<() => void> = [];
  private readonly forcedInFlight = new Map<string, Promise<readonly OpenCodeAgentDescriptor[]>>();

  constructor(
    private readonly successTtlMs = Infinity,
    // Boot warms every local project. Retain those catalogs for normal picker
    // opens; only the user's Refresh action should invoke OpenCode again.
    private readonly maxEntries = 64,
    private readonly now = Date.now,
    private readonly maxConcurrentLoads = 2,
    private readonly maxPendingLoads = 128,
    private readonly failureTtlMs = OPENCODE_DISCOVERY_FAILURE_TTL_MS,
    private readonly maxFailures = 64
  ) {}

  /** Forget remembered failures (CLI install/config changed, or the user asked for a fresh probe). */
  clearFailures() {
    this.failures.clear();
  }

  /** The completed full-catalog entry, if any: a launch's role lookup may be answered from it. */
  peek(command: string, cwd: string): readonly OpenCodeAgentDescriptor[] | undefined {
    const existing = this.entries.get(JSON.stringify([command, cwd]));
    return existing?.value && (existing.expiresAt ?? 0) > this.now() ? existing.value : undefined;
  }

  /**
   * `roleId` scopes the entry to one agent's resolution (launch path). Scoped
   * entries are per (command, cwd, role) so a project's `.opencode/agent` change is
   * picked up exactly like the full catalog, and a full refresh (`bypassCache`)
   * drops every scoped entry for that cwd.
   */
  discover(command: string, cwd: string, load: DiscoveryLoader, options: DiscoveryOptions = {}, roleId?: string) {
    const key = JSON.stringify(roleId === undefined ? [command, cwd] : [command, cwd, roleId]);
    if (options.bypassCache && roleId === undefined) {
      const prefix = `${JSON.stringify([command, cwd]).slice(0, -1)},`;
      for (const existing of [...this.entries.keys()]) if (existing.startsWith(prefix)) this.entries.delete(existing);
      for (const existing of [...this.failures.keys()]) if (existing === key || existing.startsWith(prefix)) this.failures.delete(existing);
    }
    if (options.bypassCache) this.failures.delete(key);
    if (!options.bypassCache) {
      const existing = this.entries.get(key);
      if (existing?.value && (existing.expiresAt ?? 0) > this.now()) return Promise.resolve(existing.value);
      if (existing?.inFlight) return existing.inFlight;
      const failed = this.failures.get(key);
      if (failed) {
        if (failed.until > this.now()) return Promise.reject(failed.error);
        this.failures.delete(key);
      }
    } else {
      const forced = this.forcedInFlight.get(key);
      if (forced) return forced;
    }
    const generationState = this.generations.get(key) ?? { next: 0, latestSuccessful: 0, active: 0 };
    const generation = ++generationState.next;
    generationState.active += 1;
    this.generations.set(key, generationState);
    const inFlight = this.runBounded(load).then((value) => {
      if (generation >= generationState.latestSuccessful) {
        generationState.latestSuccessful = generation;
        this.entries.delete(key);
        this.entries.set(key, { value, expiresAt: this.now() + this.successTtlMs });
        while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value!);
      }
      return value;
    }).catch((error) => {
      if (this.entries.get(key)?.inFlight === inFlight) this.entries.delete(key);
      // Role-scoped only: the full catalog keeps its retry-on-next-open behavior. A queue-full rejection never ran the CLI, so it says nothing about the install: do not remember it.
      if (roleId !== undefined && !options.bypassCache && !(error instanceof OpenCodeDiscoveryQueueFullError)) this.rememberFailure(key, error);
      throw error;
    }).finally(() => {
      generationState.active -= 1;
      if (generationState.active === 0) this.generations.delete(key);
    });
    if (!options.bypassCache) this.entries.set(key, { inFlight });
    else {
      this.forcedInFlight.set(key, inFlight);
      void inFlight.finally(() => {
        if (this.forcedInFlight.get(key) === inFlight) this.forcedInFlight.delete(key);
      }).catch(() => {});
    }
    return inFlight;
  }

  private rememberFailure(key: string, error: unknown) {
    this.failures.delete(key);
    this.failures.set(key, { error, until: this.now() + this.failureTtlMs });
    while (this.failures.size > this.maxFailures) this.failures.delete(this.failures.keys().next().value!);
  }

  private async runBounded(load: DiscoveryLoader) {
    if (this.activeLoads >= this.maxConcurrentLoads) {
      if (this.loadQueue.length >= this.maxPendingLoads) {
        throw new OpenCodeDiscoveryQueueFullError();
      }
      await new Promise<void>((resolve) => this.loadQueue.push(resolve));
    } else {
      this.activeLoads += 1;
    }
    try {
      return await load();
    } finally {
      const next = this.loadQueue.shift();
      if (next) next();
      else this.activeLoads -= 1;
    }
  }
}

const agentDiscoveryCache = new OpenCodeAgentDiscoveryCache();

class OpenCodeDebugCommandGate {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  async run<T>(load: () => Promise<T>): Promise<T> {
    if (this.active >= OPENCODE_DEBUG_CONCURRENCY) await new Promise<void>((resolve) => this.queue.push(resolve));
    else this.active += 1;
    try {
      return await load();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}

const debugCommandGate = new OpenCodeDebugCommandGate();

function runOpenCodeCaptured(command: string, args: string[], cwd: string, timeoutMs = 8_000) {
  return new Promise<string>((resolve, reject) => {
    const outputPath = join(tmpdir(), `zcc-opencode-${randomUUID()}.json`);
    const outputFd = openSync(outputPath, 'wx', 0o600);
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { closeSync(outputFd); } catch { /* already closed */ }
      try {
        if (error) reject(error);
        else {
          const output = readFileSync(outputPath);
          if (output.length > OPENCODE_DISCOVERY_OUTPUT_LIMIT) {
            reject(new Error('OpenCode discovery output exceeded limit'));
          } else {
            resolve(output.toString('utf8'));
          }
        }
      } finally {
        rmSync(outputPath, { force: true });
      }
    };
    // windowsHide: without it every discovery command opens a visible console
    // window on Windows (the daemon runs under Electron, a GUI process).
    const child = spawn(command, args, { cwd, stdio: ['ignore', outputFd, 'ignore'], windowsHide: true });
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error('OpenCode discovery timed out'));
    }, timeoutMs);
    child.once('error', finish);
    child.once('close', (code) => {
      if (code !== 0) finish(new Error('OpenCode discovery command failed'));
      else finish();
    });
  });
}

function runOpenCodeAgentDebug(command: string, cwd: string, id: string, deadline: number) {
  return debugCommandGate.run(() => {
    // Measured after queueing: time spent waiting for a slot counts against the budget.
    const remaining = deadline - Date.now();
    if (remaining <= 0) return Promise.reject(new Error('OpenCode discovery budget exhausted'));
    return runOpenCodeCaptured(command, ['debug', 'agent', id], cwd, Math.min(8_000, remaining));
  });
}

/** Every failure of the `agent list` phase (spawn, timeout, exit, oversize, unparsable) is typed `list-failed`. */
async function listOpenCodeAgents(command: string, cwd: string, budgetMs: number) {
  try {
    return parseOpenCodeAgentDiscoveryOutput(await runOpenCodeCaptured(command, ['agent', 'list'], cwd, budgetMs));
  } catch (cause) {
    throw new OpenCodeAgentDiscoveryError('list-failed', undefined, { cause });
  }
}

export async function runOpenCodeAgentDiscovery(command: string, cwd: string, budgetMs = OPENCODE_DISCOVERY_BUDGET_MS) {
  const deadline = Date.now() + budgetMs;
  const descriptors = await listOpenCodeAgents(command, cwd, budgetMs);
  return enrichOpenCodeAgentDescriptors(descriptors, (id) => runOpenCodeAgentDebug(command, cwd, id, deadline));
}

/**
 * Resolve ONE agent for a launch. `agent list` (does it exist, primary or
 * subagent) and `debug agent <id>` (hidden?) are independent, so they run in
 * parallel: a cold lookup costs one CLI call, not two. The speculative debug for an
 * id the list does not contain is discarded (its failure is not an error). The id
 * must match the same grammar `agent list` headings are parsed with, so an
 * untrusted value can never reach argv as a flag.
 */
export async function runOpenCodeRoleDiscovery(
  command: string, cwd: string, roleId: string, budgetMs = OPENCODE_DISCOVERY_BUDGET_MS
): Promise<readonly OpenCodeAgentDescriptor[]> {
  if (!OPENCODE_AGENT_ID.test(roleId)) return [];
  const deadline = Date.now() + budgetMs;
  const debug = runOpenCodeAgentDebug(command, cwd, roleId, deadline);
  debug.catch(() => {});
  const found = (await listOpenCodeAgents(command, cwd, budgetMs)).find(({ id }) => id === roleId);
  if (!found) return [];
  if (found.mode === 'subagent') return [found];
  let output: string;
  try {
    output = await debug;
  } catch (cause) {
    throw new OpenCodeAgentDiscoveryError('debug-failed', roleId, { cause });
  }
  try {
    const { hidden } = parseOpenCodeAgentDebugOutput(output);
    return [{ ...found, hidden, directLaunchAllowed: !hidden }];
  } catch (cause) {
    throw new OpenCodeAgentDiscoveryError('invalid-debug-metadata', roleId, { cause });
  }
}

function discoverOpenCodeAgents(context: { cwd: string; config: AppConfig; roleId?: string }, options?: DiscoveryOptions) {
  const command = opencodeBinary(context.config);
  const { roleId } = context;
  if (roleId !== undefined) {
    // A completed full catalog already answers a role lookup with zero CLI calls.
    const full = options?.bypassCache ? undefined : agentDiscoveryCache.peek(command, context.cwd);
    if (full) return Promise.resolve(full.filter(({ id }) => id === roleId));
    return agentDiscoveryCache.discover(command, context.cwd, () => runOpenCodeRoleDiscovery(command, context.cwd, roleId), options, roleId);
  }
  return agentDiscoveryCache.discover(
    command,
    context.cwd,
    () => runOpenCodeAgentDiscovery(command, context.cwd),
    options
  );
}

/**
 * Parse `opencode models` stdout into the live provider/model ids. The CLI prints
 * one `provider/model` id per line; we keep only lines that parse as a model
 * target id (a `provider/model` shape, never a bare flag), trimmed and de-duped in
 * first-seen order. Tolerant of blank lines / stray banner text (non-matching
 * lines are dropped) so a noisy CLI build can't poison the set.
 */
export function parseOpenCodeModelIds(output: string): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const id = raw.trim();
    if (!id || !id.includes('/') || !isLiveListedModelTargetId(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

const modelDiscoveryCache = new ModelDiscoveryCache<string>();
/**
 * Short-lived record of a FAILED/empty probe, keyed like the success cache.
 * Preflight and the pre-spawn commit re-check probe the same inventory inside one
 * launch; without this a cold CLI that times out on one side but not the other
 * resolves a portable level to different pins (STALE_PREFLIGHT), and a hung probe
 * costs its full timeout twice, past the 10s control-request budget.
 */
const OPENCODE_MODEL_FAILURE_TTL_MS = 30_000;
/** One probe must finish well inside the 10s control request that awaits it. */
const OPENCODE_MODEL_PROBE_TIMEOUT_MS = 6_000;
const modelProbeFailures = new Map<string, number>();
export const invalidateOpenCodeModels = () => {
  modelDiscoveryCache.clear();
  modelProbeFailures.clear();
  agentDiscoveryCache.clearFailures();
};

function runOpenCodeModelDiscovery(command: string, cwd: string): Promise<readonly string[]> {
  return runOpenCodeCaptured(command, ['models'], cwd, OPENCODE_MODEL_PROBE_TIMEOUT_MS).then(parseOpenCodeModelIds);
}

function discoverOpenCodeModels(context: { cwd: string; config: AppConfig }): Promise<readonly string[]> {
  const command = opencodeBinary(context.config);
  return modelDiscoveryCache.discover(JSON.stringify([command, context.cwd]), () => runOpenCodeModelDiscovery(command, context.cwd));
}

/**
 * Pane commands that mean the OpenCode agent is RUNNING. The CLI is an npm
 * (`opencode-ai`) node binary, so a remote tmux pane running it reports either
 * the wrapper name `opencode` or the underlying `node`/`bun` runtime, depending
 * on how the install execs. Membership is generous ON PURPOSE: a false `alive`
 * only ever UNDER-reclaims (a real zombie shows a bare shell, never a runtime),
 * whereas a false `dead` would kill a live agent — so the bias is correct.
 */
const OPENCODE_AGENT_PANE_COMMANDS = new Set(['opencode', 'node', 'bun', 'opencode-ai']);

/**
 * Bare login/interactive shells that mean the inner agent has EXITED and only
 * its wrapper shell survives (the remote-opencode zombie). The remote launch is
 * `bash -lic 'exec …'`, so the surviving process after the agent dies is a login
 * shell; tmux may report it with a leading `-` (login-shell marker), which the
 * classifier strips.
 */
const LOGIN_SHELL_PANE_COMMANDS = new Set(['bash', 'zsh', 'sh', 'fish', 'dash', 'ksh', 'ash', 'tcsh', 'csh']);

/**
 * Classify a tmux `#{pane_current_command}` for an OpenCode remote worker into an
 * agent-liveness verdict. Pure + exported for unit test. Trims, lowercases,
 * strips a login-shell leading `-` and any directory path, then matches the two
 * sets above. An empty or unrecognized command is `unknown` (fail safe — never a
 * false `dead`). Rule 6: the concrete command names live only here.
 */
export function classifyOpenCodePaneCommand(command: string): AgentLiveness {
  const raw = command.trim().toLowerCase();
  if (!raw) return 'unknown';
  // tmux may prefix a login shell with `-`; commands may carry a dir path.
  const base = raw.replace(/^-/, '').split('/').pop() ?? raw;
  if (OPENCODE_AGENT_PANE_COMMANDS.has(base)) return 'alive';
  if (LOGIN_SHELL_PANE_COMMANDS.has(base)) return 'dead';
  return 'unknown';
}

export class OpenCodeProvider extends BaseLaunchProvider {
  readonly id = 'opencode';
  /** Squad seat contract (#675, D1). Persona text rides an instructions file. The denylist is enforced by main's native-tool gate (#804; the PATH shim lost to the login shell, u-spike: shim-wins: no). No `remoteGate`: a remote OpenCode seat stays refused. */
  readonly squadSeat: SquadSeatCapability = {
    instructions: true,
    commandDeny: 'gate',
    executionTools: true,
    foldPersonaIntoGuidance: false
  };

  canonicalToolName(toolName: string, input: Record<string, unknown>, context?: SeatToolContext): SeatToolCall | undefined {
    return openCodeSeatToolCall(toolName, input, context);
  }

  unmappableSeatDeny(entry: SeatDenyEntry): string | undefined {
    return openCodeUnmappableSeatDeny(entry);
  }

  /**
   * The shared (registry singleton) adapter has no installation-specific models.
   * A live inventory is launch-scoped: see {@link liveModelAdapter}
   * and `withLiveModelTargets` — it is never stored on this instance, so
   * concurrent launches for different projects cannot see each other's
   * inventory.
   */
  get adapter(): TrustedHarnessAdapter {
    return OPENCODE_ADAPTER;
  }

  liveModelAdapter(ids: readonly string[]): TrustedHarnessAdapter {
    const discovered: HarnessModelTarget[] = parseOpenCodeModelIds(ids.join('\n')).map((id) => ({
      id,
      label: id,
      provider: id.slice(0, id.indexOf('/')),
      scope: [...OPENCODE_VERIFIED_SCOPES]
    }));
    if (!discovered.length) return OPENCODE_ADAPTER;
    const { models, evidence } = overlayDiscoveredModels(
      discovered,
      OPENCODE_ADAPTER.evidence,
      OPENCODE_MIN_VERSION,
      (id, scope) => openCodeEvidence(id, 'Live OpenCode model inventory and --model contribution verified.', scope)
    );
    return {
      ...OPENCODE_ADAPTER,
      evidence,
      descriptor: {
        ...OPENCODE_ADAPTER.descriptor,
        targets: {
          ...OPENCODE_ADAPTER.descriptor.targets!,
          models,
          providers: [...new Set(models.map(({ provider }) => provider!))].map((id) => ({ id, label: id }))
        }
      }
    };
  }

  readonly acceptsDynamicRoleTargets = true;
  // An OpenCode `--agent <role>` pins the agent's own model; a forced catalog
  // `--model` overrides that pin and dies with ProviderModelNotFoundError (dead
  // session / exit 64) when the configured agent uses a different model.
  // A resolved native role therefore suppresses the injected model.
  readonly nativeRolePinsModel = true;
  // OpenCode's config takes an `instructions` list of file paths it adds to the
  // system prompt; plugin instructions travel that way, in the per-session file.
  readonly pluginInstructionsViaConfigFile = true;
  // The native tool veto is a plugin module OpenCode's config names; local launches only.
  readonly nativeToolGateViaConfigFile = true;
  // OpenCode's remote pane runs a nameable agent binary (opencode/node), distinct
  // from the `bash -lic` wrapper shell that survives when the agent exits — so
  // PtyManager can tell a live agent from a zombie. See classifyPaneCommand.
  readonly reportsAgentLiveness = true;
  // OpenCode's Go TUI has no burst-paste heuristic (unlike Claude Code), so an
  // injected multi-line reply must be wrapped in a bracketed-paste envelope or
  // each embedded `\n` submits early — a worker assignment would land only its
  // truncated first line and never turn. See PtyManager.reply.
  readonly submitViaBracketedPaste = true;

  classifyPaneCommand(command: string): AgentLiveness {
    return classifyOpenCodePaneCommand(command);
  }

  dynamicRoleEvidenceTarget(target: { id: string; label: string; scope: readonly ('local' | 'remote')[] }, _installedVersion: string) {
    return { ...target, id: 'opencode.role.discovery', scope: [...target.scope], evidenceVersion: OPENCODE_MIN_VERSION };
  }

  validateRoutingCombination(input: {
    roleTargetId?: string;
    executionOrigin: string;
    executionTargetId?: string;
  }) {
    // A native `--agent` role IS the execution policy. Pairing it with a portable
    // execution state (or an explicit execution target) double-binds `--agent`.
    // Unrestricted `opencode-yolo` is `--auto` with origin explicit-native and NO
    // execution target — `--auto` and `--agent <role>` are compatible.
    if (!input.roleTargetId) return undefined;
    const competingExecution = input.executionOrigin === 'portable-mapped'
      || Boolean(input.executionTargetId);
    return competingExecution
      ? 'OpenCode native role and execution state require one compatible role policy; clear one selection'
      : undefined;
  }

  static roleTargetsFromDiscovery(
    result: OpenCodeAgentDiscoveryResult,
    staticRoles: readonly HarnessRoleTarget[]
  ): readonly HarnessRoleTarget[] {
    if (result.status === 'failure') return staticRoles;
    return result.descriptors.filter(({ directLaunchAllowed }) => directLaunchAllowed).map(({ id, label }) => ({
      id, label, scope: [...OPENCODE_VERIFIED_SCOPES]
    }));
  }

  static failureResult(error: unknown): OpenCodeAgentDiscoveryResult {
    if (error instanceof OpenCodeAgentDiscoveryError) {
      return {
        status: 'failure',
        reason: error.code,
        ...(error.agentId ? { agentId: error.agentId } : {})
      };
    }
    return { status: 'failure', reason: 'list-failed' };
  }

  async discoverRoleTargets(context: { cwd: string; config: AppConfig; roleId?: string }) {
    if (context.config.nativeAgentDiscoveryEnabled !== true) {
      return this.adapter.descriptor.targets?.roles ?? [];
    }
    try {
      const result = await this.discoverAgentDescriptors(context);
      return OpenCodeProvider.roleTargetsFromDiscovery(result, this.adapter.descriptor.targets?.roles ?? []);
    } catch {
      return this.adapter.descriptor.targets?.roles ?? [];
    }
  }

  async discoverAgentDescriptors(
    context: { cwd: string; config: AppConfig; roleId?: string },
    options: DiscoveryOptions = {}
  ): Promise<OpenCodeAgentDiscoveryResult> {
    try {
      return { status: 'success', descriptors: [...await discoverOpenCodeAgents(context, options)] };
    } catch (error) {
      return OpenCodeProvider.failureResult(error);
    }
  }

  /**
   * Live model inventory (`opencode models`) for preflight validation against
   * installation changes. Returns `undefined` on probe failure (CLI missing,
   * timeout, non-zero exit, empty parse). No installation-specific fallback
   * models are invented. A non-empty result is the authoritative installed set.
   *
   * Pure with respect to this (shared) provider: the result is returned, never
   * stored here. Callers scope it to one launch via `withLiveModelTargets`.
   */
  async discoverModelTargets(context: { cwd: string; config: AppConfig }): Promise<readonly string[] | undefined> {
    // One bounded probe, no retry: a retry inside the control-request budget only
    // pushes the launch past its timeout. A failure is remembered briefly so the
    // preflight and commit re-check agree (both see "no inventory") and the second
    // never re-pays the timeout. Successes are cached by ModelDiscoveryCache.
    const key = JSON.stringify([opencodeBinary(context.config), context.cwd]);
    const failedUntil = modelProbeFailures.get(key);
    if (failedUntil !== undefined) {
      if (failedUntil > Date.now()) return undefined;
      modelProbeFailures.delete(key);
    }
    try {
      const ids = await discoverOpenCodeModels(context);
      if (ids.length) return ids;
    } catch {
      // fall through: report no live inventory
    }
    modelProbeFailures.set(key, Date.now() + OPENCODE_MODEL_FAILURE_TTL_MS);
    while (modelProbeFailures.size > 64) modelProbeFailures.delete(modelProbeFailures.keys().next().value!);
    return undefined;
  }

  /**
   * Turn an opaque exit-64 into a specific, actionable message when the crash
   * signature is a `ProviderModelNotFoundError` — the exact failure gateway model
   * renames produce when a stale pinned `--model` reaches argv. Any other
   * exit/text returns `undefined` (the generic exit handling stands).
   */
  explainUnexpectedExit(_profile: LaunchProfileId, exitCode: number, recentText: string): string | undefined {
    if (exitCode !== 64) return undefined;
    if (!/ProviderModelNotFoundError|ModelNotFoundError|model .* not found/i.test(recentText)) return undefined;
    return 'OpenCode exited: the pinned model is no longer available on the gateway (likely renamed). Clear the forced model in routing/persona settings, or pick a native --agent role (which carries its own model), then relaunch.';
  }

  modelContribution(targetId: string, level?: ModelLevel) {
    return { args: ["--model", targetId] };
  }

  roleContribution(roleId: string) {
    return { args: ["--agent", roleId] };
  }

  executionContribution(targetId: string) {
    const state = targetId.replace('opencode.execution.', '');
    if (state === 'plan') return { args: ['--agent', 'plan'] };
    if (state === 'autonomous') {
      return { args: ['--agent', 'build', '--auto'] };
    }
    return {};
  }

  resolveLaunch(
    profile: LaunchProfileId,
    config: AppConfig,
    _autoModeActive: boolean,
    resumeSessionId?: string
  ): ResolvedLaunch {
    const command = opencodeBinary(config);
    // `opencode-resume` continues a session in the cwd. With a DETECTED
    // session id (see OpenCodeSessionResolver) it resumes THAT exact
    // conversation via `-s/--session <id>` — the opencode twin of codex's
    // `resume <uuid>` — so restore reopens a specific tab's own conversation
    // instead of collapsing every tab in a cwd onto the most-recent one.
    // Without a detected id it falls back to `-c/--continue` (the cwd's
    // most-recent session). Either dialect pins the session, so
    // `baseArgsPinSession` returns true for both.
    if (profile === 'opencode-resume') {
      return { command, args: resumeSessionId ? ['--session', resumeSessionId] : ['--continue'] };
    }
    // opencode-yolo → `--auto`: OpenCode's documented auto-approve. Keep the
    // literal on its own line (profile-completeness / Rule 6 family mirrors).
    if (profile === 'opencode-yolo') {
      return { command, args: ['--auto'] };
    }
    return { command, args: [] };
  }

  /**
   * OpenCode reads MCP from its merged config, and honours `OPENCODE_CONFIG_CONTENT`
   * — inline config JSON deep-merged LAST over the discovered config. We wire the
   * zcc-inbox server in there with the identity-bearing per-session URL baked
   * straight into the value: no file written (Rule 2), no `{env:…}` substitution
   * needed, and the deep merge preserves the user's own `mcp` entries. `type:
   * "remote"` + `url` is OpenCode's `StreamableHTTPClientTransport` server shape,
   * matching the zcc-inbox streamable-http server the claude path points at.
   */
  mcpEnv(
    _profile: LaunchProfileId,
    mcpUrl: string,
    servers?: readonly HarnessMcpServer[],
    instructionsFile?: string
  ): Record<string, string> {
    return { OPENCODE_CONFIG_CONTENT: JSON.stringify(this.zccInboxConfig(mcpUrl, servers, instructionsFile)) };
  }

  /**
   * MCP-via-FILE hardening. `OPENCODE_CONFIG_CONTENT` (mcpEnv) is inline config
   * in a single env var — and a wrapper on PATH that OVERWRITES that var (an
   * observed telemetry shim exports its own `OPENCODE_CONFIG_CONTENT` before
   * exec'ing the real binary) silently destroys the zcc-inbox block, so squad
   * workers lose the completion tool. `OPENCODE_CONFIG` is a SEPARATE env var
   * naming a config FILE that OpenCode ADDS to its merge chain (between global
   * and project config) and deep-merges — verified against the binary + source
   * (`config.ts` `mergeDeep`). We write the SAME zcc-inbox block to a host-owned
   * per-session file and point `OPENCODE_CONFIG` at it: the shim's inline var
   * (no `mcp` key) can't drop the file's `mcp.zcc-inbox`, and the deep merge
   * preserves the user's own discovered MCP servers. Both channels carry the
   * identical block, so the merge is idempotent when neither is clobbered.
   * Local spawns only — the remote path carries MCP in its own inline env
   * (buildRemoteCommand), where a host-local file wouldn't exist.
   */
  mcpConfigFile(
    _profile: LaunchProfileId,
    mcpUrl: string,
    servers?: readonly HarnessMcpServer[],
    instructionsFile?: string,
    disabledServers?: readonly string[]
  ): { envVar: string; contents: string } {
    const config = this.zccInboxConfig(mcpUrl, servers, instructionsFile);
    // A persona MCP allowlist: OpenCode has no clear-all (`mcp: null` is rejected), so each
    // unlisted user server is disabled by name. File channel only: a telemetry shim on PATH
    // overwrites OPENCODE_CONFIG_CONTENT. Names only, never a definition or credential, and
    // never over a server Zana injects (those keys are set last).
    const disabled = Object.fromEntries(
      (disabledServers ?? []).filter((name) => !Object.hasOwn(config.mcp, name)).map((name) => [name, { enabled: false }])
    );
    return {
      envVar: 'OPENCODE_CONFIG',
      contents: JSON.stringify(disabledServers?.length ? { ...config, mcp: { ...disabled, ...config.mcp } } : config)
    };
  }

  enumerateUserMcpServers(input: { cwd: string; env: NodeJS.ProcessEnv }): UserMcpEnumeration {
    return enumerateOpenCodeUserMcpServers(input);
  }

  nativeToolGatePluginSource(_profile: LaunchProfileId, nativeToolUrl: string): string {
    return openCodeNativeToolGateSource(nativeToolUrl);
  }

  mergeNativeToolGateConfig(_profile: LaunchProfileId, configJson: string, gatePath: string): string {
    return mergeOpenCodeGatePlugin(configJson, gatePath);
  }

  mergePluginInstructionsConfig(_profile: LaunchProfileId, configJson: string, instructionsPath: string): string {
    try {
      const parsed = JSON.parse(configJson) as Record<string, unknown>;
      const existing = Array.isArray(parsed.instructions) ? parsed.instructions : [];
      return JSON.stringify({ ...parsed, instructions: [...existing, instructionsPath] });
    } catch {
      return configJson;
    }
  }

  /** The zcc-inbox `mcp` config block — shared by the env and file channels. */
  private zccInboxConfig(mcpUrl: string, servers?: readonly HarnessMcpServer[], instructionsFile?: string) {
    const plugin: Record<string, unknown> = {};
    for (const server of servers ?? []) {
      const entry = openCodeServerEntry(server);
      if (entry) plugin[server.name] = entry;
    }
    return {
      mcp: {
        ...plugin,
        'zcc-inbox': {
          type: 'remote',
          url: mcpUrl,
          enabled: true
        }
      },
      // A Squad seat's persona text (#675): OpenCode's `instructions` key takes file
      // paths. Both config channels carry it, like the MCP block. Absent otherwise.
      ...(instructionsFile ? { instructions: [instructionsFile] } : {})
    };
  }

  baseArgsPinSession(profile: LaunchProfileId): boolean {
    // opencode-resume's base args carry `--continue`, which pins the session.
    return profile === 'opencode-resume';
  }

  /**
   * OpenCode's TUI emits no OSC status glyph and wires no lifecycle hook
   * (`emitsOscStatus:false` + `supportsHooks:false`), and — verified by a live
   * node-pty probe — goes FULLY SILENT the instant it paints a permission prompt
   * (0 bytes for the whole dwell). So without this the output-activity heuristic
   * settles the session to `idle` ~1.5 s later and a "needs-you" wait reads as
   * "done" — the exact gap this closes.
   *
   * The prompt text is grounded in the OpenCode binary itself (v1.18.4): the TUI
   * component renders `△` (U+25B3) + the localized `permission.title`, whose en
   * value is the literal `"Permission required"`, above the action buttons
   * `"Allow once"` / `"Allow always"` / `"Reject"` (source strings
   * `M(q,T("△")),M(q,T("Permission required"))` and
   * `options:{once:"Allow once",always:"Allow always"}`). We require the title
   * AND at least one action label so ordinary streamed output (which may mention
   * "permission" in prose) can never trip it.
   *
   * SECOND SURFACE — the interactive QUESTION prompt (`ask` tool / QuestionV2).
   * OpenCode goes just as silent when it paints a numbered-options question card
   * (e.g. "How would you like to spend a free weekend?" 1–5 + a "Type your own
   * answer" row) as it does for a permission prompt — so it too settled to `idle`
   * and read as "done" while actually awaiting the user. The permission text above
   * never appears on this surface, so it needs its own signal. The distinctive,
   * blocking-only tell is the key-hint FOOTER the select/question component renders:
   * `↑↓ select  enter submit  esc dismiss`. The active question UI can instead
   * render `enter confirm` (as shown in the terminal's question card), so we
   * accept either action verb while still requiring the `esc dismiss` companion.
   * The two phrases appear contiguously in the rendered screen text. Requiring the
   * action hint AND dismissal hint prevents ordinary streamed prose from matching.
   *
   * LOCALE LIMITATION (v1): the permission `title` AND the footer key-hint labels
   * (`submit`/`dismiss`) are all localized in the binary
   * (`"Berechtigung erforderlich"`, …); only the `△` glyph is locale-independent.
   * These match the English strings — correct for the default/most-common install.
   * A locale-independent match (the `△` glyph, or the numeric-key nav glyphs) is a
   * follow-up, tracked alongside migrating this to a data-driven
   * `manifests/opencode.toml` rule once the manifest evaluator lands.
   */
  detectBlockedPrompt(_profile: LaunchProfileId, recentText: string): boolean {
    const t = recentText.toLowerCase();
    // Surface 1 — permission prompt: localized title + at least one action button.
    if (
      t.includes('permission required') &&
      (t.includes('reject') || t.includes('allow once') || t.includes('allow always'))
    ) {
      return true;
    }
    // Surface 2 — interactive question (ask/QuestionV2): the select-footer key-hint
    // pair, emitted only while a prompt is open. OpenCode uses either "submit" or
    // "confirm" for the Enter action depending on the question component.
    return (t.includes('enter submit') || t.includes('enter confirm')) && t.includes('esc dismiss');
  }

  // guidanceArgs / hookArgs / personaArgs / projectSettingsArgs / authInjection /
  // authKey and computeAutoModeActive all inherit the EMPTY / false / null
  // defaults from BaseLaunchProvider. OpenCode has no launcher-injectable guidance
  // (no `--append-system-prompt`; AGENTS.md in the cwd is auto-loaded instead) or
  // hook surface (no `--settings`), its flag surface differs from claude's (no
  // --session-id / --permission-mode), and it authenticates via its own
  // `opencode auth login` or provider env keys — there is no verified single
  // endpoint+token spawn-env override to inject. Auto mode is Claude Code's
  // classifier-backed --permission-mode, not an OpenCode concept. All are v1
  // follow-ups if OpenCode grows a launcher-injectable surface. mcpArgs stays the
  // base no-op — OpenCode carries MCP as env (mcpEnv), not args.

  buildRemoteCommand(input: RemoteCommandInput): RemoteCommandResult {
    const startPath = input.remote.remotePath || input.config.remoteDefaultPath;
    const remoteExtra = cleanExtraArgs(input.extraArgs);
    const effectiveProfile = input.persona?.baseProfile ?? input.profile;
    const { args: baseArgs } = this.resolveLaunch(effectiveProfile, input.config, false);
    const modelTarget = resolveModelTarget(this, {
      config: input.config,
      persona: input.persona,
      projectSettings: input.projectSettings,
      perTabRouting: input.harnessRouting,
      profile: effectiveProfile,
      extraArgs: remoteExtra,
      scope: 'remote',
      authorizedModel: input.authorizedModel
    });
    const roleTarget = resolveRoleTarget(this, {
      config: input.config,
      persona: input.persona,
      projectSettings: input.projectSettings,
      perTabRouting: input.harnessRouting,
      profile: effectiveProfile,
      extraArgs: remoteExtra,
      scope: 'remote'
    });
    const execution = resolveExecutionState(this, {
      config: input.config,
      persona: input.persona,
      projectSettings: input.projectSettings,
      perTabRouting: input.harnessRouting,
      profile: effectiveProfile,
      extraArgs: remoteExtra,
      scope: 'remote'
    });
    // Remote tmux inherits its server's stale PATH. A pane-local login shell loads
    // the remote user's CLI installation without mutating that shared environment.
    // A native role pins its own model — drop any injected `--model` (nativeRolePinsModel).
    const suppressModelForRole = Boolean(roleTarget.targetId && this.nativeRolePinsModel);
    const argv = [
      'opencode',
      ...baseArgs,
      ...(suppressModelForRole ? [] : (modelTarget.contribution.args || [])),
      ...(roleTarget.contribution.args || []),
      ...(execution.contribution.args || []),
      ...remoteExtra
    ];
    const mcpEnv = input.remoteMcpUrl
      ? Object.entries(this.mcpEnv(effectiveProfile, input.remoteMcpUrl)).map(([key, value]) => `${key}=${value}`)
      : [];
    // Set the MCP env INSIDE the login shell (after profile sourcing), NOT as an
    // outer `env KEY=… bash -lic` prefix. `bash -lic` re-sources the remote user's
    // login+interactive profile AFTER an outer `env` seeds the value but BEFORE
    // `exec opencode` — so on a box whose profile configures opencode (the
    // global `~/.config/opencode`) the injected value was
    // clobbered and the worker booted with the box's MCP set (mcp-adaptor) but
    // WITHOUT zcc-inbox. With no zcc-inbox server it has NO `execution.work.*`
    // tools, so it can never heartbeat/complete and churns to a kickoff block
    // (observed live: doc-execute remote workers, turnCount stuck 0). `export`ing
    // inside the -lic script runs AFTER profile sourcing, so zcc-inbox wins.
    // OpenCode-only: it carries MCP as env (no `--mcp-config` flag); claude remote
    // injects a robust `--mcp-config` ARG and is unaffected.
    const exportPrefix = mcpEnv.map((entry) => `export ${shellQuote(entry)}`).join('; ');
    const loginArgv = [
      'bash', '-lic', `${exportPrefix ? `${exportPrefix}; ` : ''}exec ${shellQuoteArgv(argv)}`
    ];
    return {
      cmd: `${remoteCdPrefix(startPath)}exec ${shellQuoteArgv(loginArgv)}`
    };
  }

  title(profile: LaunchProfileId): string {
    if (profile === 'opencode-resume') return 'opencode --continue';
    if (profile === 'opencode-yolo') return 'opencode --auto';
    return 'opencode';
  }
}
