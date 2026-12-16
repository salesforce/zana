/**
 * CursorProvider — launching the Cursor agent CLI (`cursor-agent`), for the
 * profiles it serves: `cursor` and `cursor-resume`.
 *
 * cursor-agent is very Claude-Code-shaped at the command line: a positional
 * prompt as the first user turn, `--resume`/`--continue` to reopen a prior
 * chat, and MCP servers discovered from `.cursor/mcp.json` / `~/.cursor/mcp.json`
 * (the same HTTP `mcpServers` schema Claude uses). But the launcher-injected
 * Claude flags — `--mcp-config`, `--settings` (lifecycle hooks), `--session-id`,
 * `--permission-mode` — are NOT part of cursor-agent's interface: it reads MCP
 * and hooks from its own on-disk config. So this provider is deliberately a
 * "base command + resume" provider in v1: it resolves the right binary and the
 * resume flag, and inherits the no-op arg builders + "no auto mode" defaults
 * from {@link BaseLaunchProvider} (those Claude-only flags would break the
 * spawn). Its `ProviderCapabilities` (see `providerCapabilities`) gate every
 * launcher injection OFF, matching this. The one non-default override note kept
 * below is `mcpArgs` — see why the cursor MCP bridge is externally blocked.
 *
 * The spawn, the tab, resume, and the Agents-board classification all work.
 * The one launcher-injectable surface is `--plugin-dir`: when a tool policy is
 * required, a per-session plugin directory carries the blocking native-tool
 * hook (see `native-tool-gate.ts`). The zcc-inbox MCP server and plugin
 * instructions are NOT delivered to a Cursor PTY (MCP approval lives in
 * Cursor's shared data directory); loading of the hook is unverified-live
 * because it needs a logged-in `cursor-agent`.
 *
 * Rule 6: the concrete profile literals (`'cursor'`, `'cursor-resume'`) and the
 * provider id (`'cursor-agent'`) appear ONLY here + the registry — `PtyManager`
 * dispatches through the interface.
 */

import { execFileSync } from 'node:child_process';
import { augmentPath } from '../../env.js';
import type { AppConfig, LaunchProfileId } from '@zana-ai/zcc-domain/product';
import type {
  HarnessAuthInjection,
  RemoteCommandInput,
  RemoteCommandResult,
  ResolvedLaunch,
  SeatPluginBundle,
  SeatRemoteRequirements,
  SeatPluginInput,
  SeatToolCall,
  SeatToolContext
} from '../launch-provider.js';
import type { SeatDenyEntry } from '../../squad-seat-deny.js';
import { cursorSeatToolCall, cursorUnmappableSeatDeny } from './seat-tools.js';
import type { HarnessAuthCredential, HarnessAuthKey } from '../../harness-auth.js';
import { BaseLaunchProvider } from '../base-provider.js';
import type { HarnessModelTarget, ModelLevel } from "@zana-ai/zcc-domain/harness-adapter";
import { cursorNativeToolGateArgs, cursorNativeToolGateFiles } from './native-tool-gate.js';
import { cursorSeatPlugin } from './seat-plugin.js';
import { grokSeatPlugin } from '../grok/seat-delivery.js';
import type { EngineFloors, HarnessEngine } from '../version-floor.js';
import { grokSeatToolCall } from '../grok/seat-tools.js';
import { facetSupport, type TrustedHarnessAdapter } from '../adapter-contract.js';
import { overlayDiscoveredModels } from '../discovered-model-evidence.js';

export const CURSOR_EVIDENCE_VERSION = '2026.01.23';
const cursorEvidence = (id: string, observed: string) => ({
  id, versionRange: CURSOR_EVIDENCE_VERSION, scope: 'local' as const,
  probe: 'cursor-agent --version plus provider contract suite', observed, reviewedAt: '2026-08-04'
});

const CURSOR_ADAPTER: TrustedHarnessAdapter = {
  // Fallback snapshot used until `cursor-agent --list-models` succeeds.
  // Live discovery (`refreshCatalog`) replaces this the same way Codex overlays
  // its JSON-RPC catalog.
  descriptor: {
    id: 'cursor', label: 'Cursor', agentDefaultEligible: true, terminalEligible: false, defaultProfileId: 'cursor',
    profiles: [{ id: 'cursor', posture: 'default' }, { id: 'cursor-resume', posture: 'resume' }, { id: 'cursor-yolo', posture: 'unrestricted' }],
    capabilities: facetSupport({ 'opening-prompt': 'exact' }, undefined, {
      'opening-prompt': cursorEvidence('cursor.facet.opening-prompt', 'CLI accepts opening prompt as spawn argument.')
    }),
    settingsContributionIds: [],
    configFiles: [{ id: 'native-settings', label: 'Native settings', scopes: [], effect: 'unsupported', rawEdit: false, reason: 'Native project settings file is not verified.' }],
    targets: {
      roles: [],
      providers: [
        { id: 'cursor', label: 'Cursor' },
        { id: 'anthropic', label: 'Anthropic' },
        { id: 'openai', label: 'OpenAI' }
      ],
      providerModelRelationship: 'combined-provider-model',
      models: [
        { id: 'auto', label: 'Auto', provider: 'cursor', scope: ['local'], evidenceVersion: CURSOR_EVIDENCE_VERSION },
        // ACP / Modern thread catalog uses `default` for the same native pin.
        { id: 'default', label: 'Default', provider: 'cursor', scope: ['local'], evidenceVersion: CURSOR_EVIDENCE_VERSION },
        { id: 'cursor-grok-4.6-high', label: 'Cursor Grok 4.6', provider: 'cursor', level: 'high', scope: ['local'], evidenceVersion: CURSOR_EVIDENCE_VERSION },
        { id: 'cursor-grok-4.5-high', label: 'Cursor Grok 4.5', provider: 'cursor', level: 'high', scope: ['local'], evidenceVersion: CURSOR_EVIDENCE_VERSION },
        { id: 'claude-opus-5-high', label: 'Opus 5 High', provider: 'anthropic', level: 'high', scope: ['local'], evidenceVersion: CURSOR_EVIDENCE_VERSION },
        { id: 'gpt-5.6-sol-medium', label: 'GPT-5.6 Sol Medium', provider: 'openai', level: 'high', scope: ['local'], evidenceVersion: CURSOR_EVIDENCE_VERSION },
        { id: 'claude-sonnet-5-high', label: 'Sonnet 5 High', provider: 'anthropic', level: 'medium', scope: ['local'], evidenceVersion: CURSOR_EVIDENCE_VERSION },
        { id: 'gpt-5.6-terra-medium', label: 'GPT-5.6 Terra Medium', provider: 'openai', level: 'medium', scope: ['local'], evidenceVersion: CURSOR_EVIDENCE_VERSION },
        { id: 'claude-4.5-opus-high', label: 'Opus 4.5', provider: 'anthropic', level: 'high', scope: ['local'], evidenceVersion: CURSOR_EVIDENCE_VERSION },
        { id: 'claude-4.5-sonnet', label: 'Sonnet 4.5', provider: 'anthropic', level: 'medium', scope: ['local'], evidenceVersion: CURSOR_EVIDENCE_VERSION }
      ],
      modelLevelMapping: { low: undefined, medium: undefined, high: undefined, 'extra-high': undefined },
      // The tier is written in the model id (`...-low`, `-medium`, `-high`, `-xhigh`).
      defaultModelTierRules: {
        low: ['low', 'mini', 'haiku'],
        medium: ['medium', 'terra', 'sonnet'],
        high: ['high', 'sol', 'opus'],
        'extra-high': ['xhigh', 'extra-high', 'sol']
      },
      executionStateMapping: {
        plan: 'plan',
        interactive: 'default',
        // CLI Agent Edits is the native TUI (prompts). --force is Full Access /
        // cursor-yolo only — it auto-approves every action, not workspace edits.
        'accept-edits': 'default',
        autonomous: 'force'
      }
    },


    initialTaskDelivery: { local: 'spawn-arg', remote: 'spawn-arg', readinessSignal: 'process-spawned', acceptanceSignal: 'argv-bound' }
  },
  executionTargetMetadata: {
    plan: { equivalence: 'exact', scopes: ['local'] },
    interactive: { equivalence: 'conditional', scopes: ['local'] },
    'accept-edits': { equivalence: 'exact', scopes: ['local'] },
    autonomous: { equivalence: 'exact', scopes: ['local'] }
  },
  collision: {
    model: [{ names: ['--model'], arity: 1, acceptsAttachedValue: true }],
    execution: [
      { names: ['--mode'], arity: 1, acceptsAttachedValue: true },
      { names: ['--force'], arity: 0 }
    ],
    terminatesAtDoubleDash: true
  },
  // No API-error signal on purpose: Cursor persists no error text anywhere Zana can read. Its documented `stop`
  // hook (status "error") carries no error kind, so every failure, including auth and quota, would read as
  // retryable `unknown`. Not reproducible without a real logged-in account (the agent API is protobuf and the
  // CLI needs the OS keychain), so whether `stop` fires on an API failure is unverified.
  status: { mode: 'output-activity', apiErrorSignal: 'none' },
  evidence: [
    cursorEvidence('cursor.facet.opening-prompt', 'CLI accepts opening prompt as spawn argument.'),
    ...['auto', 'default', 'cursor-grok-4.6-high', 'cursor-grok-4.5-high', 'claude-opus-5-high', 'gpt-5.6-sol-medium', 'claude-sonnet-5-high',
      'gpt-5.6-terra-medium', 'claude-4.5-opus-high', 'claude-4.5-sonnet']
      .map((id) => cursorEvidence(id, 'Cursor model catalog and --model contribution verified.'))
  ]
};

/** The cursor-agent binary: the configured path, else the bare name on PATH. */
function cursorBinary(config: AppConfig): string {
  return config.cursorBinary || 'cursor-agent';
}

/** Which engine answers to `cursor-agent`: the legacy CLI prints a date version (`2026.12.01-abc`), Grok Build prints `grok 2.x`. */
export function cursorEngineOf(versionOutput: string): 'legacy' | 'grok' | 'unknown' {
  const first = versionOutput.trim().split('\n')[0] ?? '';
  if (/^\d{4}\.\d{1,2}\.\d{1,2}/.test(first)) return 'legacy';
  return /^grok\b/i.test(first) ? 'grok' : 'unknown';
}

/** Refusal for an engine this seat delivery does not know. Grok Build is delivered through its own seat home (#804). */
export function cursorEngineRefusal(versionOutput: string): string | undefined {
  if (cursorEngineOf(versionOutput) !== 'unknown') return undefined;
  const first = versionOutput.trim().split('\n')[0] ?? '';
  return `cursor-agent here is "${first.slice(0, 60) || 'unknown'}", an engine whose seat delivery is not known; a Cursor seat cannot enforce its persona denies on it (#804).`;
}

/**
 * Grok Build behind `cursor-agent` is the current Cursor CLI; the date-versioned CLI is the older one. Both are
 * supported. Grok Build's version scheme is its own (`grok 2.0.21`), so its evidence floor is a Grok version, not
 * Cursor's date. 2.0.21 is the earliest build probed (read-only, see GROK_ENGINE_PROBE): its parser accepts every
 * argv shape this provider emits and its help documents the opening prompt as a positional argument.
 */
export const GROK_ENGINE_FLOOR = '2.0.21';
export const GROK_ENGINE_PROBE =
  'cursor-agent --version (grok 2.0.21 ... [unified]); cursor-agent --help; --mode {ask,plan}, --force, --yolo, --trust, ' +
  '--resume [id], --model, --plugin-dir accepted with --version; cursor-agent --list-models';

/** How long one `--version` answer is reused. */
const VERSION_PROBE_TTL_MS = 5_000;

/** Adapters built by `engineAdapter('grok')`: the only ones whose listed models count as Grok-reviewed evidence. */
const GROK_SCOPED_ADAPTERS = new WeakSet<TrustedHarnessAdapter>();

/** Ids `cursor-agent` accepts without listing them (no `--model` is emitted for either). */
const CURSOR_SENTINEL_MODELS = ['auto', 'default'] as const;

export class CursorProvider extends BaseLaunchProvider {
  readonly engineSentinelModels: readonly string[] = CURSOR_SENTINEL_MODELS;
  readonly id = 'cursor-agent';
  /**
   * Squad seat contract (#804). Persona text goes through the per-session plugin's sessionStart hook, denies
   * through its preToolUse gate, zcc-inbox through its MCP server, on a local or a remote (ssh) Project.
   * Seats need the unrestricted profile: without `--force` every tool call prompts, so `cursor` and
   * `cursor-resume` are refused as seats with a message naming the profile to use instead.
   */
  readonly squadSeat = {
    instructions: true,
    commandDeny: 'gate' as const,
    executionTools: true,
    foldPersonaIntoGuidance: false,
    requiresUnrestrictedProfile: true,
    remoteGate: true
  };
  /** Same as Claude: CLI Agent / Modern send thread-catalog ids (`default`, `grok-4.6`). */
  readonly acceptsUnlistedModelTargets = true;
  // The native tool veto is a plugin directory named on argv (`--plugin-dir`); local launches only.
  readonly nativeToolGateViaDirectory = true;

  // Vocabulary for the seat deny gate (#804): maps Cursor's preToolUse tool names to the canonical deny vocabulary.
  canonicalToolName(toolName: string, input: Record<string, unknown>, _context?: SeatToolContext): SeatToolCall | undefined {
    return cursorSeatToolCall(toolName, input) ?? grokSeatToolCall(toolName, input);
  }

  unmappableSeatDeny(entry: SeatDenyEntry): string | undefined {
    return cursorUnmappableSeatDeny(entry);
  }
  private discoveredModels: readonly HarnessModelTarget[] = [];

  /**
   * Catalog for a binary that is Grok Build. Cursor's static ids (`claude-sonnet-5-high`, ...) are not models Grok
   * lists, so none is offered: only the `auto` / `default` sentinels, plus whatever `--list-models` returned. A portable
   * level therefore matches nothing and the launch runs on Grok's own default model (explicit tier fallback, no `--model`).
   */
  engineAdapter(engine: HarnessEngine): TrustedHarnessAdapter {
    const adapter = this.catalogAdapter(engine === 'grok');
    if (engine === 'grok') GROK_SCOPED_ADAPTERS.add(adapter);
    return adapter;
  }

  private catalogAdapter(grokOnly = false): TrustedHarnessAdapter {
    const targets = CURSOR_ADAPTER.descriptor.targets!;
    const sentinels = targets.models.filter(({ id }) => CURSOR_SENTINEL_MODELS.some((sentinel) => sentinel === id));
    if (!this.discoveredModels.length) {
      return grokOnly
        ? { ...CURSOR_ADAPTER, descriptor: { ...CURSOR_ADAPTER.descriptor, targets: { ...targets, models: sentinels } } }
        : CURSOR_ADAPTER;
    }
    const { models, evidence } = overlayDiscoveredModels(
      this.discoveredModels,
      CURSOR_ADAPTER.evidence,
      CURSOR_EVIDENCE_VERSION,
      (id, scope) => ({
        ...cursorEvidence(id, 'Live cursor-agent --list-models catalog and --model contribution verified.'),
        scope
      })
    );
    const kept = grokOnly ? [...sentinels, ...models.filter(({ id }) => !CURSOR_SENTINEL_MODELS.some((sentinel) => sentinel === id))] : models;
    return {
      ...CURSOR_ADAPTER,
      evidence,
      descriptor: { ...CURSOR_ADAPTER.descriptor, targets: { ...targets, models: kept } }
    };
  }

  /**
   * Every id the binary's `--list-models` names (what the Grok engine accepts as an explicit model, including effort
   * variants the picker folds away); empty or `undefined` when the listing is unavailable.
   */
  async discoverEngineModelTargets(context: { cwd: string; config: AppConfig }): Promise<readonly string[] | undefined> {
    // Loaded on demand: the catalog module imports this one for its evidence version.
    const { discoverCursorModelIds } = await import('../cursor-model-catalog.js');
    const ids = (await discoverCursorModelIds(cursorBinary(context.config))).filter((id) => !CURSOR_SENTINEL_MODELS.some((sentinel) => sentinel === id));
    return ids.length ? ids : undefined;
  }

  /**
   * Always the Cursor catalog. The engine behind the binary is launch-scoped, never process state: a launch that
   * knows the installed engine reads {@link engineAdapter} through `withHarnessEngine` / `withInstalledEngine`.
   */
  get adapter(): TrustedHarnessAdapter {
    return this.catalogAdapter();
  }

  setDiscoveredModels(models: readonly HarnessModelTarget[]): void {
    this.discoveredModels = models;
  }

  modelContribution(targetId: string, level?: ModelLevel) {
    // Omit `--model` for the Auto sentinels (`auto` / `default`) so the agent keeps its own pin. The CLI
    // does accept `--model auto` (spike, #804), so omitting is a choice, not a workaround: `auto` routing
    // is what the agent does when no model is named. ACP still refuses to forward the sentinels.
    if (targetId === 'auto' || targetId === 'default') return {};
    return { args: ['--model', targetId] };
  }

  executionContribution(targetId: string) {
    const state = targetId.replace('cursor.execution.', '');
    if (state === 'plan') return { args: ['--mode', 'plan'] };
    if (state === 'autonomous') return { args: ['--force'] };
    return {};
  }

  resolveLaunch(
    profile: LaunchProfileId,
    config: AppConfig,
    _autoModeActive: boolean,
    resumeSessionId?: string
  ): ResolvedLaunch {
    const command = cursorBinary(config);
    if (resumeSessionId) {
      const rest = profile === 'cursor-yolo' ? ['--force'] : [];
      return { command, args: ['--resume', resumeSessionId, ...rest] };
    }
    // `cursor-resume` reopens the most-recent chat in the cwd. `--resume` with no
    // id continues the latest chat (parity with claude's `--continue` intent);
    // it's the flag that pins the session, so `baseArgsPinSession` returns true.
    if (profile === 'cursor-resume') {
      return { command, args: ['--resume'] };
    }
    // cursor-yolo → `--force`: cursor-agent's documented permission bypass
    // (auto-approve every action). The YOLO twin of a plain cursor launch.
    if (profile === 'cursor-yolo') {
      return { command, args: ['--force'] };
    }
    return { command, args: [] };
  }

  baseArgsPinSession(profile: LaunchProfileId): boolean {
    // cursor-resume's base args carry `--resume`, which pins the session.
    return profile === 'cursor-resume';
  }

  authInjection(_profile: LaunchProfileId, cred: HarnessAuthCredential): HarnessAuthInjection {
    // cursor-agent is credential-managed by its own `cursor-agent login` today; it
    // exposes no documented base-url/token env override we've verified. We still
    // wire the standard env vars best-effort (a stored token → `CURSOR_API_KEY`, a
    // base URL → `CURSOR_API_URL`) so a user who knows their gateway can set it,
    // but this path is UNVERIFIED against the binary (unlike claude/codex). Emit
    // only what's set; nothing stored ⇒ inject nothing (byte-identical launch).
    const env: Record<string, string> = {};
    if (cred.baseUrl) env.CURSOR_API_URL = cred.baseUrl;
    if (cred.token) env.CURSOR_API_KEY = cred.token;
    return Object.keys(env).length ? { env } : {};
  }

  authKey(_profile: LaunchProfileId): HarnessAuthKey {
    return 'cursor';
  }

  // mcpArgs / guidanceArgs / hookArgs / personaArgs / projectSettingsArgs and
  // computeAutoModeActive all inherit the EMPTY / false defaults from
  // BaseLaunchProvider. cursor-agent has no launcher-injectable MCP / guidance /
  // hook surface (it reads MCP only from the off-limits project `.cursor/mcp.json`
  // or global `~/.cursor/mcp.json` — no `--mcp-config`-style flag, and
  // `CURSOR_DATA_DIR` does NOT relocate that read), and its flag surface differs
  // from claude's (no --append-system-prompt / --add-dir / --allowedTools /
  // --permission-mode), so emitting any of those would break the spawn. Auto
  // mode is Claude Code's classifier-backed --permission-mode, not a cursor
  // concept. All of these are v1 follow-ups if cursor-agent grows a config-path
  // flag. See findings/multi-provider/A5-*.

  /** Seat plugin (#804): MCP server, persona hook and gate in one per-session directory. */
  seatPlugin(input: SeatPluginInput): SeatPluginBundle | null {
    // A remote seat always gets the legacy plugin: the remote install refuses any other engine.
    if (!input.remote && this.localEngine(input) === 'grok') return grokSeatPlugin(input);
    return cursorSeatPlugin(input);
  }

  private readonly versionCache = new Map<string, { at: number; out: string | undefined }>();

  /**
   * `cursor-agent --version` output, or undefined when it cannot run. One seat launch asks several times, so
   * an answer is reused for a few seconds: the probes then agree, and a slow binary blocks once, not once per ask.
   * Overridable in tests.
   */
  protected cursorVersionOutput(binary = 'cursor-agent'): string | undefined {
    const cached = this.versionCache.get(binary);
    if (cached && Date.now() - cached.at < VERSION_PROBE_TTL_MS) return cached.out;
    let out: string | undefined;
    try {
      out = execFileSync(binary, ['--version'], { encoding: 'utf8', timeout: 10_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, PATH: augmentPath(process.env.PATH) } });
    } catch { out = undefined; }
    this.versionCache.set(binary, { at: Date.now(), out });
    return out;
  }

  private localEngine(input?: SeatPluginInput): 'legacy' | 'grok' | 'unknown' | undefined {
    // Probe the binary the launch will run: a configured `cursorBinary` can be a different install than the PATH one.
    const out = this.cursorVersionOutput(input?.config ? cursorBinary(input.config) : undefined);
    return out === undefined ? undefined : cursorEngineOf(out);
  }

  /** Refuse a local seat when the engine behind `cursor-agent` is unknown (#804). */
  seatLocalRefusal(input?: SeatPluginInput): string | undefined {
    const binary = input?.config ? cursorBinary(input.config) : 'cursor-agent';
    const out = this.cursorVersionOutput(binary);
    // A binary that cannot run is refused here: guessing an engine would deliver the wrong seat files and the seat would start without its tools and denies.
    if (out === undefined) return `Cursor seat cannot start: "${binary}" is missing or does not run. Install cursor-agent, or set the Cursor binary path in Settings (#804).`;
    return cursorEngineRefusal(out);
  }

  /**
   * Evidence on the Grok engine: the opening prompt, and the models the live `--list-models` catalog returned (plus
   * the `auto` / `default` sentinels, which emit no `--model`). Cursor's static model ids that the Grok engine did
   * not list stay unreviewed there. Execution states carry their own evidence in `evidence-registry.ts`.
   */
  engineEvidenceFloors(evidenceId: string): EngineFloors {
    // Listed models come from the adapter this launch resolved through (`withHarnessEngine(provider, 'grok')`),
    // never from the shared provider's last-probed inventory. The shared (Cursor-catalog) adapter lists nothing.
    const listed = GROK_SCOPED_ADAPTERS.has(this.adapter)
      && this.adapter.descriptor.targets!.models.some(({ id }) => id === evidenceId);
    const known = evidenceId === 'cursor.facet.opening-prompt'
      || CURSOR_SENTINEL_MODELS.some((sentinel) => sentinel === evidenceId)
      || listed;
    return known ? { grok: GROK_ENGINE_FLOOR } : {};
  }

  /** On Grok Build the seat's sessions live in its per-seat home, so a later launch cannot reopen them. */
  seatSessionNotResumable(input?: SeatPluginInput): boolean {
    return this.localEngine(input) === 'grok';
  }

  /** A remote Cursor seat needs cursor-agent on the PATH and a logged-in account there (`status` reports a logged-out CLI). */
  seatRemoteRequirements(): SeatRemoteRequirements {
    return {
      binary: 'cursor-agent',
      engineRefusal:
        'cursor-agent on {host} is not the legacy Cursor CLI (for example Grok Build); remote seats on that engine are not supported yet, because they could not enforce persona denies',
      authCheck: 'case "$(cursor-agent --version </dev/null 2>&1 | head -n 1)" in [0-9][0-9][0-9][0-9].*) ;; *) echo ZCC_SEAT_ERR=engine; exit 25 ;; esac; ' +
        'if cursor-agent status </dev/null 2>&1 | grep -qi "not logged in"; then echo ZCC_SEAT_ERR=auth; exit 24; fi'
    };
  }

  nativeToolGateDirectory(_profile: LaunchProfileId, nativeToolUrl: string, dir: string) {
    return { files: cursorNativeToolGateFiles(nativeToolUrl), args: cursorNativeToolGateArgs(dir) };
  }

  buildRemoteCommand(input: RemoteCommandInput): RemoteCommandResult {
    // Relies on `cursor-agent` being on the remote PATH (mirrors the claude
    // remote path, which uses the bare `claude` name rather than a local path).
    return this.simpleRemoteExec(input, 'cursor-agent', input.seatPluginArgs ?? []);
  }

  title(profile: LaunchProfileId): string {
    if (profile === 'cursor-resume') return 'cursor --resume';
    if (profile === 'cursor-yolo') return 'cursor --force';
    return 'cursor';
  }
}
