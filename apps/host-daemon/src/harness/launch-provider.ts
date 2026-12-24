/**
 * The interactive-launch SEAM.
 *
 * A `LaunchProvider` owns everything provider-SPECIFIC about turning a launch
 * profile into a spawned process: the base command + argv, the persona /
 * project-settings flag stack, auto-mode resolution, remote-command assembly,
 * and the tab title. `PtyManager` keeps the provider-AGNOSTIC orchestration
 * (session-id minting, the launcher-owned MCP config, lifecycle hooks, the
 * session env, backlog / batching / capacity) and dispatches every
 * provider-identity decision through the descriptor here.
 *
 * This is the main-side counterpart to `@zana-ai/zcc-domain/launch-provider` (which
 * holds the pure, renderer-safe `ProviderCapabilities` accessor). The split is
 * deliberate: the shared file has NO node/electron imports so the renderer can
 * gate UI on capabilities, while THIS file pulls in the node-only arg builders.
 *
 * Extraction discipline: every method below moved out of `pty.ts` byte-for-byte.
 * The golden-argv snapshot suite (`src/main/__tests__/pty-golden-argv.test.ts`)
 * proves dispatch changed nothing observable at the command line.
 *
 * Rule 6: concrete provider ids (`'claude-code'`, `'shell'`) and the profile
 * literals they switch on (`'claude-yolo'`, …) appear ONLY inside a provider
 * implementation and the registry — never in `PtyManager`'s launch logic, which
 * reads `capabilities(profile)` + calls these methods.
 */

import { ENGINE_LABEL, splitEngineVersion } from './version-floor.js';
import type {
  AppConfig,
  HarnessModelRoutingV1,
  LaunchProfileId,
  Persona,
  ProjectRemote,
  ProjectSettings,
  SessionMetadataSnapshot
} from '@zana-ai/zcc-domain/product';
import type { HarnessOption, ProviderCapabilities } from '@zana-ai/zcc-domain/launch-provider';
import type { ModelLevel } from '@zana-ai/zcc-domain/harness-adapter';
import type { HarnessAuthCredential, HarnessAuthKey } from '../harness-auth.js';
import type { TrustedHarnessAdapter } from './adapter-contract.js';
import type { HarnessIntegrationAdapter, HarnessMcpServer } from '@zcc/harness-sdk';
import type { AuthorizedModelTarget, ExecutionResolution, ModelResolution, RoleResolution } from './target-resolution.js';

/**
 * Inner-agent liveness verdict for a tmux-backed remote worker:
 *  - `alive`   — the pane runs the agent binary => the inner agent is up.
 *  - `dead`    — the pane runs a bare login shell => the agent exited but its
 *                wrapper shell survives (the remote-opencode zombie); typed input
 *                would be eaten as a shell command, never reaching an agent.
 *  - `unknown` — undecidable (probe failed/timed out, unrecognized command, local
 *                session, or a provider that can't distinguish the two). ALWAYS
 *                fail safe here — never reclaim a claim on an undecidable verdict.
 * Structurally identical to the execution service's `WorkerLiveness`.
 */
export type AgentLiveness = 'alive' | 'dead' | 'unknown';

/** A resolved base launch: the executable and its base argv (pre-layers). */
export interface ResolvedLaunch {
  command: string;
  args: string[];
  /** Optional child-env overlay (e.g. TUI YOLO). Empty/absent ⇒ no extra env. */
  env?: Record<string, string>;
}

/**
 * The result of {@link LaunchProvider.authInjection}: how a per-harness base URL +
 * token (from the encrypted `harness-auth` store) is applied to THIS provider's
 * spawn. Two orthogonal channels, both optional:
 *  - `env` — extra environment variables merged into the child's env (the usual
 *    way a CLI takes a gateway URL + bearer: `ANTHROPIC_BASE_URL`/`_AUTH_TOKEN`,
 *    `OPENAI_API_KEY`, …).
 *  - `args` — extra argv the CLI needs to actually READ that env / URL (codex needs
 *    a `-c model_providers.*` block pointing at the base_url + env_key; claude/
 *    cursor take pure env and need none).
 * An empty object ⇒ nothing to inject (the credential is absent, or this provider
 * doesn't support an override).
 */
export interface HarnessAuthInjection {
  env?: Record<string, string>;
  args?: string[];
}

/** Native MCP approval overrides supported by a provider's CLI. */
/**
 * The MCP servers a harness loads from its own user/project config, by name
 * only. `unreadable` marks a config that exists but could not be read in bounds
 * (nothing could be enumerated from it, so its servers cannot be disabled).
 */
export interface UserMcpEnumeration {
  names: string[];
  unreadable?: boolean;
}

export interface McpToolApproval {
  /** Approve every tool on the zcc-inbox server. */
  defaultToolsApprovalMode?: 'approve';
  /** Approve only these zcc-inbox tool names. */
  tools?: readonly string[];
}

/** Inputs to auto-mode resolution — the precedence sources that can pin or
 *  override the default permission mode. Mirrors the old `computeAutoModeActive`
 *  signature exactly. */
export interface AutoModeInput {
  profile: LaunchProfileId;
  config: AppConfig;
  persona?: Persona;
  projectSettings?: ProjectSettings;
  harnessRouting?: HarnessModelRoutingV1;
  /** Already `cleanExtraArgs`-filtered per-tab args. */
  extraArgs: string[];
}

/** Inputs to the remote-command builder. */
export interface RemoteCommandInput {
  profile: LaunchProfileId;
  config: AppConfig;
  projectSettings?: ProjectSettings;
  extraArgs?: string[];
  harnessRouting?: HarnessModelRoutingV1;
  remote: ProjectRemote;
  /**
   * MAIN-only: the concrete model id main's launch preflight resolved for a
   * portable level (digest-bound). Remote builders pass it to model resolution
   * so the remote argv carries that id verbatim, never a re-mapped one.
   */
  authorizedModel?: AuthorizedModelTarget;
  persona?: Persona;
  /** Registration-rendered native lifecycle contribution for remote argv/env. */
  lifecycle?: {
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string>>;
  };
  /**
   * Provider-neutral remote hook-callback URLs — the reverse-tunnel-loopback twin
   * of {@link ProviderHookUrls}, pointed at `http://127.0.0.1:<remotePort>/hook/*`
   * (the `ssh -R` forward back to our local hook server). This is the same
   * per-event set a registration renders into its native lifecycle dialect. A
   * provider whose CLI carries hooks as ARGS (codex) turns it into `-c hooks.*` overrides
   * via {@link LaunchProvider.hookArgs}, so codex remote reaches the SAME `/hook/*`
   * routes as claude remote. Undefined ⇒ no hooks wired (a shell/cursor remote, a
   * scheduled/headless run, or a boot before the MCP server binds).
   */
  remoteHookUrls?: ProviderHookUrls;
  /**
   * Mint a fresh claude `--session-id`. Called ONLY when the remote path owns a
   * stable session id (a `acceptsSessionId` profile with no caller-pinned
   * resume/session-id) — mirrors the local `create()` `mintClaudeSessionId`
   * dependency so the `randomUUID` side effect stays with the caller and the
   * builder stays deterministically testable. Undefined ⇒ no id injected (a
   * shell/cursor/codex profile, or a caller that doesn't want a session id).
   */
  mintClaudeSessionId?: () => string;
  /**
   * Reconnect resume: fold `--continue` into the remote claude argv so a
   * create-fresh reconnect (the remote tmux session was GONE — box rebooted or
   * persistence off) resumes the cwd's most-recent conversation from the
   * on-disk transcript instead of starting cold. Set by `createRemote` on a
   * wake reconnect. No-op when the caller already pins a resume/continue/
   * session-id flag (else it would double the flag), and for non-claude
   * profiles. When re-attach succeeds instead, tmux ignores this inner command
   * entirely, so it's harmless on the attach path.
   */
  resume?: boolean;
  /**
   * Provider-native EXACT-session resume target — passed through to
   * {@link LaunchProvider.resolveLaunch} on the remote path so Pi/Grok/Cursor
   * `--session` / `--resume <uuid>` stay in lockstep with local create().
   */
  resumeSessionId?: string;
  /**
   * The reverse-tunnel loopback URL of the zcc-inbox MCP server, as the remote
   * agent sees it: `http://127.0.0.1:<remotePort>/mcp/<projectId>/<sessionId>`
   * (the `ssh -R` forward back to our local MCP/hook HTTP server). Set by
   * `createRemote` ONLY when `remoteMcpEnabled` is on AND the reverse tunnel is
   * being wired; a claude-family provider turns it into an inline `--mcp-config`
   * (URL baked in, no remote file needed) + the inbox `--allowedTools` +
   * inbox-usage `--append-system-prompt` guidance, so the remote agent gains the
   * SAME zcc-inbox surface (inbox_push/ask/search, mesh, follow-ups, library) a
   * local agent has. Undefined ⇒ the historical MCP-cut-off remote behaviour.
   */
  remoteMcpUrl?: string;
  /**
   * Argv that loads an already-installed Squad seat plugin on the remote host (#804). Set by `createRemote`
   * only for a seat, after the plugin directory was delivered; a builder splices it before the per-tab args.
   */
  seatPluginArgs?: string[];
  /**
   * Whether this launch is a scheduled/headless run — threaded so the remote
   * MCP path can add `schedule_report` to the inbox allowlist and the
   * run-report guidance, mirroring the local `create()` `scheduled` flag. Only
   * consulted when `remoteMcpUrl` is set.
   */
  scheduled?: boolean;
}

/**
 * The identity-bearing hook-callback URLs a provider whose CLI carries hooks as
 * command-line ARGS (codex) can wire, mirroring the per-event `ZCC_*_URL` env the
 * claude path bakes. Every field is the SAME fully-resolved `/hook/*` route the
 * claude launcher points its env at, so the main-process handlers
 * (`onStopHook`/`onNotifyHook`/`onFirstPromptHook`/`onSubagentHook`) are
 * provider-AGNOSTIC — codex just reaches the same routes with the same semantics.
 *
 * A field is `undefined` when the launcher doesn't want that hook for this launch
 * (e.g. `firstPrompt` is omitted for a scheduled run, whose opening prompt rides
 * argv and never fires a UserPromptSubmit). The provider emits a `-c hooks.<Event>`
 * override only for the fields that are present.
 */
export interface ProviderHookUrls {
  /** Turn-END callback (`/hook/stop/:proj/:sess`). codex → `hooks.Stop`. */
  stop?: string;
  /**
   * Blocked/unblocked base (`/hook/notify/:proj/:sess`); the trailing path segment
   * (`/blocked` vs `/unblocked`) selects the transition. codex maps
   * `PermissionRequest` → `/blocked` (waiting on the user) and `UserPromptSubmit`
   * → `/unblocked` (a new turn cleared the wait).
   */
  notify?: string;
  /**
   * First-prompt callback (`/hook/firstprompt/:proj/:sess`) — POST the event JSON
   * (which carries a `prompt` field) so the tab-namer can title the tab. codex →
   * a `UserPromptSubmit` hook that forwards stdin.
   */
  firstPrompt?: string;
  /**
   * Sub-agent start/stop base (`/hook/subagent/:proj/:sess`); the trailing segment
   * (`/start` vs `/stop`) selects the event. codex maps `SubagentStart` → `/start`
   * and `SubagentStop` → `/stop` for the live sub-agent-count badge.
   */
  subagent?: string;
  /** Native tool policy bridge callback, when provider supports it. */
  nativeTool?: string;
  squadReview?: string;
}

/**
 * The result of {@link LaunchProvider.buildRemoteCommand}: the command string
 * handed to the remote sshd, plus the claude `--session-id` the builder decided
 * to own (minted or recovered from a caller-pinned resume). `claudeSessionId` is
 * undefined for providers/profiles that don't carry a resumable session id.
 */
export interface RemoteCommandResult {
  cmd: string;
  claudeSessionId?: string;
}

/**
 * What a Squad seat needs from its harness (#675, D1): carry the persona's
 * system prompt, enforce its command denylist, and reach the zcc-inbox
 * execution tools. Core reads these flags generically (Rule 6).
 */
export interface SquadSeatCapability {
  /** The harness can carry the persona's `appendSystemPrompt`. */
  readonly instructions: boolean;
  /** How the persona's command denylist is enforced: by the harness itself (`native`, argv), by main's native-tool gate (`gate`: the harness relays every PreToolUse to main, which denies a persona-denied call; see `squad-seat-deny.ts`), by a Zana PATH shim, or not at all (`shim` is kept for provider opt-in and tested even when no shipped harness declares it). */
  readonly commandDeny: 'native' | 'shim' | 'gate' | 'none';
  /** The harness can reach the zcc-inbox execution tools. */
  readonly executionTools: boolean;
  /** Persona text rides inside the composed guidance value (one `developer_instructions`-style override). */
  readonly foldPersonaIntoGuidance: boolean;
  /**
   * The `gate` enforcement also works for a seat on a remote (ssh) project. Absent means it does not,
   * so a remote seat whose persona has denies is refused. Read it through `deliversRemotely`.
   */
  readonly remoteGate?: boolean;
  /**
   * The harness can only run a seat unattended on its unrestricted profile (it prompts for every tool
   * call otherwise), so a seat on any other profile of this harness is refused.
   */
  readonly requiresUnrestrictedProfile?: boolean;
}

/** What a harness that delivers a seat through a per-session plugin directory needs to build it. */
export interface SeatPluginInput {
  readonly profile: LaunchProfileId;
  /** App config of the launch, so a provider can probe the binary it will actually run (for example a configured path). */
  readonly config?: AppConfig;
  /** Where the gate hook posts each pending tool call; absent when no gate is wanted for this seat. */
  readonly nativeToolUrl?: string;
  /** The zcc-inbox MCP URL, credential included (the credential is the last path segment). */
  readonly mcpUrl?: string;
  /** Persona text the harness prints into the model's context on start. */
  readonly personaText?: string;
  /** The plugin is installed on a remote host: its gate refreshes the directory's timestamp so the remote sweep spares a live seat. */
  readonly remote?: boolean;
}

/** What a remote host must provide before a seat plugin can run there (checked by the remote install call). */
export interface SeatRemoteRequirements {
  /** Executable that must be on the remote PATH. */
  readonly binary: string;
  /** Optional POSIX sh snippet that prints `ZCC_SEAT_ERR=auth` and exits non-zero when the harness is logged out there. */
  readonly authCheck?: string;
  /** Refusal text when the check prints `ZCC_SEAT_ERR=engine` (the remote binary is an engine this provider cannot gate). ; `{host}` stands for the host name. */
  readonly engineRefusal?: string;
}

/** A seat plugin directory: written under the seat root, named on argv, removed with the root. */
export interface SeatPluginBundle {
  /** Fixed directory basename; the model-visible tool names derive from it. */
  readonly dirName: string;
  readonly files: ReadonlyArray<{ path: string; contents: string }>;
  /** Argv that loads the directory (and trusts the workspace); `dir` is the directory's absolute path. */
  readonly args: (dir: string) => string[];
  /** Extra per-seat setup that must exist before launch (a private config home); runs once the seat root exists. Returns env for the spawn. Throws a refusal. */
  readonly prepare?: (root: string) => { env: Record<string, string> };
}

/**
 * One tool call as a harness reports it in PreToolUse, reduced to the kinds a persona deny can name
 * (`canonicalToolName`). The vocabulary lives in the providers (Rule 6); core only sees these kinds.
 */
export type SeatToolCall =
  /** A shell command. A list of argv words is joined with spaces by the provider. */
  | { readonly kind: 'shell'; readonly command: string }
  /** A file create, edit or delete. `paths` is undefined when the harness payload does not carry them. */
  | { readonly kind: 'write'; readonly paths: readonly string[] | undefined }
  /** An MCP tool. `server` is set when the harness names it; otherwise `qualifiedName` is the harness's joined form (or neither, and a server-scoped deny cannot be matched). */
  | { readonly kind: 'mcp'; readonly server?: string; readonly tool?: string; readonly qualifiedName?: string }
  /** A tool the provider lists as known not to change files, run commands or reach a server. */
  | { readonly kind: 'safe' };

/** Facts main knows about the seat session that a provider needs to read a tool name. */
export interface SeatToolContext {
  /** The persona's MCP server allowlist; absent means every configured server. */
  readonly mcpServers?: readonly string[];
}

/**
 * A launch provider. Registered per-profile (see `registry.ts`); one provider
 * may serve several profiles (the Claude-Code provider serves `claude`,
 * `claude-resume`, `claude-yolo`), so every method takes the concrete profile
 * to vary behaviour within the family.
 */
export interface LaunchProvider {
  /** Stable provider id — appears only here + the registry (Rule 6). */
  readonly id: string;

  /** Trusted capability/contribution metadata. It never changes emitted argv by itself. */
  readonly adapter: TrustedHarnessAdapter;

  /** Terminal sequence emitted when stdin can accept an opening task. */
  readonly stdinReadyMarker?: string;

  /**
   * Provider-native rendering of host-minted MCP, guidance, hooks, and auth.
   * The host owns endpoint construction, credentials, and final merge order.
   */
  readonly integration: HarnessIntegrationAdapter;

  /** Squad seat contract support (#675). Absent means nothing is supported. */
  readonly squadSeat?: SquadSeatCapability;
  /** The harness can never be a Squad seat, durable or not (D7); the Squad preflight refuses it in every launch. */
  readonly refusedForSquads?: boolean;
  /** Why this harness declares no Squad seat capability. Every provider declares either a `squadSeat` capability or this reason (guarded by `seat-decision.guard.test.ts`). */
  readonly seatRefusalReason?: string;

  /**
   * Map a PreToolUse `tool_name` and `tool_input` to a canonical {@link SeatToolCall}. Case-sensitive and
   * exact. Undefined means the name (or its input) is not recognised: a seat with persona denies
   * denies that call, naming the tool. Only a `gate` seat harness implements it.
   */
  canonicalToolName?(toolName: string, input: Record<string, unknown>, context?: SeatToolContext): SeatToolCall | undefined;
  /**
   * Why the gate cannot express this persona deny on this harness, or undefined when it can. A seat
   * whose persona has such an entry is refused (OD9), naming the entry.
   */
  unmappableSeatDeny?(entry: import('../squad-seat-deny.js').SeatDenyEntry): string | undefined;

  /** Build safe provider-declared metadata from trusted launch resolution. */
  launchMetadata(input: {
    model: ModelResolution;
    role: RoleResolution;
    execution: ExecutionResolution;
    observedAt: number;
  }): SessionMetadataSnapshot;

  /** Emit the opaque native contribution for a resolved model target. */
  modelContribution?(targetId: string, level?: ModelLevel): import('./adapter-contract.js').HarnessNativeContribution;

  /** Emit the opaque native contribution for a resolved role target. */
  roleContribution?(roleId: string): import('./adapter-contract.js').HarnessNativeContribution;

  /**
   * Discover adapter-native role targets from main-authorized effective configuration.
   * With `roleId` (a launch validating one `--agent`), an adapter may resolve and
   * return only that role (or none) instead of the whole catalog; adapters that
   * cannot may ignore it and the caller still finds its role in the full list.
   */
  discoverRoleTargets?(context: { cwd: string; config: AppConfig; roleId?: string }): Promise<readonly import('@zana-ai/zcc-domain/harness-adapter').HarnessRoleTarget[]>;

  /**
   * Discover the adapter's LIVE model-id inventory from the CLI (`opencode
   * models`), so a persona-pinned model can be validated against what the gateway
   * actually serves — not just the release-baked static snapshot, which DRIFTS
   * when an installation renames or removes model IDs. Returns the live
   * ids on a successful probe, or `undefined` when the probe is unavailable/failed
   * (offline, CLI missing, timeout) so the caller degrades to the static snapshot
   * rather than blocking a launch on a transient probe error. Bounded/temp-file
   * captured + cached, like {@link discoverRoleTargets}.
   */
  discoverModelTargets?(context: { cwd: string; config: AppConfig }): Promise<readonly string[] | undefined>;

  /**
   * The model ids the binary lists for the engine behind it, for providers that only expose them to an engine-aware
   * check (`engineAdapter`). `undefined` (or empty) means the listing is unavailable: the caller keeps its pre-engine
   * behaviour rather than refusing on a failed probe.
   */
  discoverEngineModelTargets?(context: { cwd: string; config: AppConfig }): Promise<readonly string[] | undefined>;

  /**
   * Model ids the family's binary always accepts on an engine without listing them (Cursor's `auto` / `default`
   * sentinels, which emit no `--model`). The engine model check treats them as offered.
   */
  readonly engineSentinelModels?: readonly string[];

  /**
   * Pure: the adapter metadata a launch sees when `targets` is the live model
   * inventory of ITS project. Never mutates the (process-wide, shared) provider —
   * callers obtain a launch-scoped view through {@link withLiveModelTargets}.
   */
  liveModelAdapter?(targets: readonly string[]): TrustedHarnessAdapter;

  /** Dynamic role catalogs are revalidated in main before launch. */
  acceptsDynamicRoleTargets?: boolean;

  /**
   * Claude (and similar) accept well-formed model ids that are not in the
   * static 4-alias PTY snapshot — the thread catalog's versioned ids
   * (`claude-opus-5[1m]`, `claude-sonnet-5`). Default false; only Claude
   * opts in. OpenCode keeps live-probe authority via discoverModelTargets.
   */
  readonly acceptsUnlistedModelTargets?: boolean;

  /**
   * A resolved native role pins its OWN model, so any host-injected `--model`
   * (from per-tab / persona / project / global routing) must be SUPPRESSED when
   * a role target resolves — forcing a catalog model alongside `--agent <role>`
   * overrides the agent's pin and dies with a provider-model-not-found error on
   * any install whose model inventory differs from the shipped snapshot. Default
   * false; only OpenCode overrides. See apps/host-daemon/AGENTS.md (OpenCode role/model).
   */
  readonly nativeRolePinsModel?: boolean;

  /**
   * This provider launches an INNER agent binary distinguishable from its wrapper
   * shell, so `PtyManager` can tell a live agent from a zombie (agent exited, its
   * remote login-shell wrapper survives) by inspecting the tmux pane's current
   * command. Default false; only providers whose remote pane runs a nameable
   * agent binary (OpenCode) override. When false, `PtyManager.probeAgentLiveness`
   * short-circuits to `unknown` (pre-existing behavior — the claim is only ever
   * reclaimed on a POSITIVE `dead`). See {@link classifyPaneCommand}.
   */
  readonly reportsAgentLiveness?: boolean;

  /**
   * This provider's interactive TUI needs an injected reply wrapped in a
   * BRACKETED-PASTE envelope (`ESC[200~` … `ESC[201~`) before the deferred CR,
   * so a multi-line body (embedded `\n`) is buffered as one literal paste and
   * submitted once on the discrete Enter — instead of each `\n` reading as a
   * premature Enter. Default false: Claude Code's TUI auto-detects a fast input
   * burst as a paste and buffers it, so it needs no envelope (and the Claude
   * delivery path stays byte-identical). Only OpenCode — whose Go TUI has no
   * burst-paste heuristic — overrides true; without it a worker assignment
   * submits only its truncated first line and the unit never turns
   * (`turnCount: 0`). See {@link PtyManager.reply}.
   */
  readonly submitViaBracketedPaste?: boolean;

  /**
   * Blocked-prompt detection is proven to cover every menu that accepts typed
   * input, so plugin `insertText` / `submitText` may target this harness. Default
   * false (fail closed): live checks showed Codex and OpenCode accept an insert
   * while a non-permission menu (update dialog, command palette) is open.
   */
  readonly promptTextMenuAware?: boolean;

  /**
   * Classify a tmux `#{pane_current_command}` into an {@link AgentLiveness}
   * verdict for THIS provider — the agent binary => `alive`, a bare login shell
   * => `dead`, anything else => `unknown` (fail safe). The concrete agent/shell
   * command names live ONLY here (Rule 6). Only meaningful when
   * {@link reportsAgentLiveness}; providers that don't report liveness omit it.
   */
  classifyPaneCommand?(command: string): AgentLiveness;

  /** Return the adapter-owned evidence identity for a discovered role target. */
  dynamicRoleEvidenceTarget?(target: import('@zana-ai/zcc-domain/harness-adapter').HarnessRoleTarget, installedVersion: string): import('@zana-ai/zcc-domain/harness-adapter').HarnessRoleTarget;

  /** Reject adapter-native combinations that cannot be represented safely. */
  validateRoutingCombination?(input: {
    roleTargetId?: string;
    executionOrigin: string;
    executionTargetId?: string;
  }): string | undefined;

  /** Emit an adapter-owned native contribution for a stable execution target ID. */
  executionContribution?(targetId: string): import('./adapter-contract.js').HarnessNativeContribution;

  /** Capabilities for a specific profile this provider serves. */
  capabilities(profile: LaunchProfileId): ProviderCapabilities;

  /**
   * The data-driven picker options this profile offers — a flat, role-tagged
   * list (model / permissionMode / sandbox / approval). Like {@link capabilities},
   * this re-wraps the shared renderer-safe accessor (`harnessOptions`) so the
   * concrete catalogs live in ONE place; a provider only overrides it if its
   * options are computed from runtime `ctx` rather than a static catalog (none
   * do in v1). An empty role means the provider ignores that axis.
   */
  options(profile: LaunchProfileId): HarnessOption[];

  /**
   * The base command + argv, before the MCP / persona / project / hook layers
   * that `PtyManager` splices on. `autoModeActive` is resolved by the caller
   * via {@link computeAutoModeActive} and feeds the base permission flag.
   *
   * `resumeSessionId` (optional) is a provider-native EXACT-session resume target
   * — the id to reopen instead of the profile's blunt most-recent resume. It's
   * the seam for restoring a specific prior conversation whose resume dialect is
   * a POSITIONAL arg the launcher can't append (codex: `resume <uuid>`, distinct
   * from claude's appendable `--resume <id>` which rides `extraArgs` instead).
   * Providers that resume by flag ignore it; codex turns it into `resume <uuid>`.
   */
  resolveLaunch(
    profile: LaunchProfileId,
    config: AppConfig,
    autoModeActive: boolean,
    resumeSessionId?: string
  ): ResolvedLaunch;

  /**
   * Argv fragment that wires the zcc-inbox MCP server directly into the launch,
   * given the resolved per-session MCP URL (`<base>/mcp/<projectId>/<sessionId>`).
   *
   * This is for providers whose CLI carries MCP config as command-line ARGS —
   * codex takes `-c mcp_servers.zcc-inbox.url="<url>"` (a global `-c` override
   * that needs no file and no env-substitution: the full identity-bearing URL is
   * baked into the value at spawn). The Claude provider returns `[]` here because
   * its MCP wiring is the launcher-owned `--mcp-config` FILE + `ZCC_MCP_URL` env,
   * which `PtyManager` still owns and gates on `injectsClaudeMcpConfig`. Cursor returns
   * `[]` because cursor-agent reads MCP only from the user's project/global
   * `.cursor/mcp.json` — both off-limits — so it can't be bridged without a rule
   * violation (see the A5 CLI-surface finding). Shell returns `[]`.
   *
   * `PtyManager` calls this for every provider when it has a live MCP base URL, so
   * the concrete `-c mcp_servers…` string lives ONLY in the codex provider (Rule 6).
   */
  mcpArgs(
    profile: LaunchProfileId,
    mcpUrl: string,
    servers?: readonly HarnessMcpServer[],
    disabledServers?: readonly string[]
  ): string[];

  /**
   * Names of the MCP servers this harness loads from its OWN user/project config
   * (read-only, bounded, never any definition or credential). A persona MCP
   * allowlist is applied by disabling every unlisted name (the harness has no
   * clear-all switch), so a provider returns `null` when it cannot: the
   * allowlist is then ignored with a launch notice (D7). The list is read at
   * launch, so a server added after it is not covered (enumeration race).
   */
  enumerateUserMcpServers(input: { cwd: string; env: NodeJS.ProcessEnv }): UserMcpEnumeration | null;

  /**
   * Argv fragment that applies native per-server or per-tool MCP approval
   * settings for the zcc-inbox MCP server.
   */
  mcpApprovalArgs(profile: LaunchProfileId, approval: McpToolApproval): string[];

  /**
   * ENV fragment that wires the zcc-inbox MCP server into the launch, given the
   * resolved per-session MCP URL — the env-var counterpart to {@link mcpArgs}.
   *
   * This is for providers whose CLI carries MCP config as an ENVIRONMENT VARIABLE
   * rather than a file-arg (claude) or a `-c` arg (codex). OpenCode reads a merged
   * `opencode.json` and ALSO honours `OPENCODE_CONFIG_CONTENT` — an env var holding
   * inline config JSON that is deep-merged LAST (highest precedence) over the user's
   * config. So OpenCode returns `{ OPENCODE_CONFIG_CONTENT: '{"mcp":{"zcc-inbox":
   * {"type":"remote","url":"<url>","enabled":true}}}' }` with the full identity-
   * bearing URL baked straight into the value — no file written (Rule 2: we never
   * touch the user's project dir) and no `{env:…}` substitution needed. The deep
   * merge preserves the user's own MCP servers.
   *
   * Every other provider returns `{}`: claude uses the launcher-owned `--mcp-config`
   * FILE + `ZCC_MCP_URL` env (owned by `PtyManager`, gated on
   * `injectsClaudeMcpConfig`), codex bakes the URL into `mcpArgs`, and cursor/pi/
   * shell have no injectable MCP surface. `PtyManager` calls this for every provider
   * when it has a live MCP base URL and merges the result into the child env, so the
   * concrete `OPENCODE_CONFIG_CONTENT` string lives ONLY in the OpenCode provider
   * (Rule 6).
   */
  mcpEnv(
    profile: LaunchProfileId,
    mcpUrl: string,
    servers?: readonly HarnessMcpServer[]
  ): Record<string, string>;

  /**
   * Argv fragment that delivers the launcher's inbox/mesh/report GUIDANCE text
   * (when/why to use `inbox_push`, file a schedule report, discover peers, …) to
   * a provider whose CLI carries system-prompt guidance as command-line ARGS.
   *
   * This is the counterpart to {@link mcpArgs} for the *instructions* channel:
   * `mcpArgs` wires the inbox SERVER in, `guidanceArgs` teaches the agent when to
   * USE it. codex takes `-c developer_instructions="<toml>"` (a global `-c`
   * override that injects a developer-role message at spawn, verified via
   * `codex debug prompt-input` — version-independent, no file, no change to the
   * user's `~/.codex/config.toml`).
   *
   * The Claude provider returns `[]` here because its guidance rides on the
   * `--append-system-prompt` that `PtyManager` splices into `claudeMcpArgs`
   * (gated on `injectsClaudeMcpConfig`). Cursor returns `[]` because cursor-agent has no
   * flag-level system-prompt channel (same off-limits-config reason as its
   * `mcpArgs`). Shell returns `[]`.
   *
   * `PtyManager` calls this for every provider whenever it has BOTH a live MCP
   * base URL AND guidance to deliver, so the concrete `-c developer_instructions`
   * string lives ONLY in the codex provider (Rule 6). The `guidance` argument is
   * the exact same assembled text the claude path passes to
   * `--append-system-prompt`, so codex and claude tabs get identical guidance.
   */
  guidanceArgs(profile: LaunchProfileId, guidance: string): string[];

  /**
   * Argv fragment that delivers per-session PLUGIN instructions as their own
   * system-prompt layer. Claude returns an additive `--append-system-prompt`.
   * Codex returns `[]`: it has one `developer_instructions` value, so the text is
   * folded into the guidance {@link guidanceArgs} receives. OpenCode returns `[]`
   * and carries them through its config file ({@link mergePluginInstructionsConfig}).
   * Cursor and shell have no channel and return `[]`.
   */
  pluginInstructionArgs(profile: LaunchProfileId, text: string): string[];

  /**
   * True when this provider reads plugin instructions from a file named in its
   * config (OpenCode's `instructions` list). `PtyManager` then writes the text to
   * a host-owned `0600` file and calls {@link mergePluginInstructionsConfig}.
   */
  readonly pluginInstructionsViaConfigFile?: boolean;

  /** Add the instruction file path to a provider config document; identity when unsupported. */
  mergePluginInstructionsConfig(profile: LaunchProfileId, configJson: string, instructionsPath: string): string;

  /**
   * True when this provider vetoes native tool calls through a plugin module its
   * config names (OpenCode's `plugin` list), not through argv or env. `PtyManager`
   * then writes {@link nativeToolGatePluginSource} to a host-owned `0600` file and
   * calls {@link mergeNativeToolGateConfig}. The gate is local-only: a remote
   * launch has no host-local file to name, so it carries no veto.
   */
  readonly nativeToolGateViaConfigFile?: boolean;

  /** Module source whose pre-tool hook asks `nativeToolUrl` and blocks anything but an exact allow. */
  nativeToolGatePluginSource(profile: LaunchProfileId, nativeToolUrl: string): string | null;

  /** Add the gate module path to a provider config document; identity when unsupported. */
  mergeNativeToolGateConfig(profile: LaunchProfileId, configJson: string, gatePath: string): string;

  /**
   * True when this provider vetoes native tool calls through a per-session
   * directory its argv names (see {@link nativeToolGateDirectory}). Local-only:
   * a remote launch has no host-local directory to name, so it carries no veto.
   */
  readonly nativeToolGateViaDirectory?: boolean;
  /**
   * The harness's own lifecycle hooks (rendered from `lifecycle.nativeTool` by its integration) relay
   * PreToolUse to the native-tool route, so no separate gate file or directory exists. Lets the seat
   * deny gate (`commandDeny: 'gate'`) know the veto is wired whenever the hook URL is.
   */
  readonly nativeToolGateViaLifecycleHooks?: boolean;

  /**
   * A harness that carries a Squad seat's MCP server, persona text and gate in one per-session plugin
   * directory builds it here (#804). Returns null when it has nothing to deliver for the input.
   */
  seatPlugin?(input: SeatPluginInput): SeatPluginBundle | null;
  /** Why the installed CLI cannot carry a seat even though the harness supports it (wrong engine behind the binary name), or undefined. Local launches only; remote uses `seatRemoteRequirements`. */
  seatLocalRefusal?(input?: SeatPluginInput): string | undefined;

  /**
   * True when a local seat's native session cannot be reopened by a later launch, so a restore or respawn must
   * start a fresh session instead of `--resume` (the persona and gate are re-sent on every launch). Grok Build
   * keeps a seat's sessions in the seat's own home, which goes away with the seat (#804).
   */
  seatSessionNotResumable?(input?: SeatPluginInput): boolean;

  /**
   * Reviewed floors for one piece of this family's evidence, per other engine that can run behind the family's
   * binary (Cursor's `cursor-agent` can be Grok Build). An engine absent here has no reviewed evidence for it, so it
   * is reported unavailable; the family's own floor is never applied to another engine's version.
   */
  engineEvidenceFloors?(evidenceId: string): import('./version-floor.js').EngineFloors;

  /**
   * Pure: the adapter metadata a launch sees when the installed binary is `engine` (see {@link engineEvidenceFloors}).
   * It must list only models that engine can run, so a portable level never resolves to an id it lacks. Callers get a
   * launch-scoped view through {@link withHarnessEngine}; the shared provider is never mutated.
   */
  engineAdapter?(engine: import('./version-floor.js').HarnessEngine): TrustedHarnessAdapter;

  /** What a remote host needs for this harness's seat plugin; required alongside `squadSeat.remoteGate`. */
  seatRemoteRequirements?(): SeatRemoteRequirements;

  /**
   * Files of a per-session gate directory whose pre-tool hook asks
   * `nativeToolUrl` and blocks anything but an exact allow, plus the argv that
   * makes the CLI load it from `dir`. `PtyManager` creates `dir` (`0700`),
   * writes the files (`0600`), and removes the directory on exit.
   */
  nativeToolGateDirectory(profile: LaunchProfileId, nativeToolUrl: string, dir: string):
    { files: ReadonlyArray<{ path: string; contents: string }>; args: string[] } | null;

  /**
   * Argv fragment that wires the launcher's lifecycle hooks into a provider whose
   * CLI carries hook config as command-line ARGS, given the fully-resolved,
   * identity-bearing callback URLs in {@link ProviderHookUrls} — the SAME `/hook/*`
   * routes `PtyManager` bakes into the claude path's `ZCC_*_URL` env.
   *
   * This is the third `-c`-channel counterpart to {@link mcpArgs} (wires the
   * server) and {@link guidanceArgs} (teaches when to use it): `hookArgs` wires the
   * lifecycle signals. codex emits a `-c hooks.<Event>=[…]` global override per
   * present url — `Stop` (turn end → auto-close/scheduler/goal-loop),
   * `PermissionRequest`+`UserPromptSubmit` (blocked/unblocked status),
   * `UserPromptSubmit` (first-prompt tab naming, forwards stdin), and
   * `SubagentStart`+`SubagentStop` (live sub-agent count) — PLUS hook trust: a
   * `-c`-injected hook is untrusted and won't RUN without it. When the binary was
   * probed and verified, one scoped `-c hooks.state={…}` override trusts only the
   * hooks generated here; otherwise (probe pending/failed, remote launch) the
   * degraded global `--dangerously-bypass-hook-trust` flag is used. Every hook
   * command is OUR curl to 127.0.0.1, never agent- or user-supplied. codex delivers each hook's event JSON on the
   * command's STDIN (verified — the binary logs `failed to write hook stdin`), so
   * the first-prompt hook pipes stdin through to the callback exactly like the
   * claude `--data-binary @-` command. That Stop callback is what `PtyManager`'s
   * auto-close / scheduler / goal-loop turn-end logic keys on, so flipping codex's
   * `supportsHooks`/`canAutoCloseOnFinish` on is backed by a real signal.
   *
   * The Claude provider returns `[]` here because its hooks ride the launcher-
   * owned `--settings` JSON + `ZCC_*_URL` env that `PtyManager` still owns and
   * gates on `injectsClaudeMcpConfig` (claude-only). Cursor returns `[]` (no config-
   * injectable hook surface). Shell returns `[]`.
   *
   * `PtyManager` calls this for every provider whenever any hook url is present, so
   * the concrete `-c hooks.…` strings + bypass flag live ONLY in the codex provider
   * (Rule 6). Returns `[]` when no url is set (nothing to wire).
   */
  hookArgs(profile: LaunchProfileId, urls: ProviderHookUrls): string[];

  /**
   * Map a resolved per-harness credential ({@link HarnessAuthCredential}: an
   * optional base URL + token from the encrypted `harness-auth` store) onto THIS
   * provider's spawn — env vars and/or argv (see {@link HarnessAuthInjection}).
   *
   * This is how a user points a harness at a gateway/proxy or supplies a key
   * WITHOUT running the CLI's own `login`. Each provider owns its CLI's auth
   * dialect (Rule 6): claude → `ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN` env;
   * codex → a `-c model_providers.*` block + a token env var it names via
   * `env_key`; cursor → best-effort env. `PtyManager` decrypts the credential
   * (the impure step) and calls this for every launch, merging `env` into the
   * child env and splicing `args` into the argv. Returns `{}` when there's
   * nothing to inject (no stored/ambient credential), so a plain launch is
   * byte-identical to before this seam existed.
   */
  authInjection(profile: LaunchProfileId, cred: HarnessAuthCredential): HarnessAuthInjection;

  /**
   * Which per-harness credential family this profile draws from in the
   * `harness-auth` store — `'claude'` / `'codex'` / `'cursor'`, or `null` for a
   * provider with no auth surface (shell). This is the Rule-6-clean profile→family
   * map: `PtyManager` reads it to fetch the right stored credential to hand
   * {@link authInjection}, without naming a provider literal in its launch logic.
   */
  authKey(profile: LaunchProfileId): HarnessAuthKey | null;

  /** Persona-derived flags (empty when the provider ignores personas). */
  personaArgs(persona: Persona, profile: LaunchProfileId): string[];

  /** Project-settings-derived flags (empty when the provider ignores them). */
  projectSettingsArgs(settings: ProjectSettings, profile: LaunchProfileId): string[];

  /**
   * Whether this launch runs in auto mode. Providers with no permission system
   * (shell) always return false. Absorbs the old `resolveEffectiveModel` +
   * `computeAutoModeActive` pair — the effective model is an internal detail.
   */
  computeAutoModeActive(input: AutoModeInput): boolean;
  /** Native command review for a default-policy worker, independent of YOLO. */
  canReviewSquadCommands?(input: AutoModeInput): boolean;

  /**
   * True when the base args for this profile already pin a session id (so
   * `PtyManager` must NOT mint a second `--session-id`). Claude-resume's base
   * args carry `--resume`.
   */
  baseArgsPinSession(profile: LaunchProfileId): boolean;

  /**
   * Build the command handed to the remote sshd, plus the resumable session id
   * the builder owns (see {@link RemoteCommandResult}).
   */
  buildRemoteCommand(input: RemoteCommandInput): RemoteCommandResult;

  /** Display title for a tab of this profile. */
  title(profile: LaunchProfileId): string;

  /**
   * Screen-scan blocked detection (LAS-07): given the SETTLED recent screen text
   * of a session (ANSI already stripped), return `true` when it shows the harness
   * waiting on the user — a permission prompt or an interactive question the user
   * must answer. This is the ONLY blocked signal for a harness that emits no OSC
   * status glyph AND wires no lifecycle hook (`emitsOscStatus:false` +
   * `supportsHooks:false` — OpenCode, cursor, pi): such an agent goes QUIET at the
   * prompt, so the output-activity heuristic would otherwise read "waiting on the
   * user" as plain `idle`. The `ScreenScanBlockedDetector` scans the settled screen
   * on the silence edge and calls `AgentStatusTracker.markBlocked` when this
   * returns true; the overlay auto-clears when the agent visibly resumes (output →
   * `report('working')`).
   *
   * The concrete, harness-specific prompt PATTERN lives ONLY in the provider that
   * owns it (Rule 6) — e.g. OpenCode's `△ Permission required` / `Allow once` /
   * `Reject` TUI prompt. Claude returns `false` here (it uses the Notification hook
   * in `markBlocked`, not a screen scan), and every provider whose CLI has no such
   * quiet-at-prompt failure mode inherits the base `false`. Providers that grow a
   * `supportsHooks`-based blocked signal (codex) also stay `false` — the hook is
   * the higher-fidelity source. Must be PURE (no I/O) and cheap: it runs on a
   * bounded recent-text window each time a non-OSC agent settles.
   */
  detectBlockedPrompt(profile: LaunchProfileId, recentText: string): boolean;

  /**
   * Explain an UNEXPECTED (non-zero) early exit in human terms from the session's
   * recent output tail, or `undefined` when there is no adapter-specific
   * explanation (fall back to the generic dead-session line). The concrete,
   * harness-specific failure SIGNATURE lives ONLY in the provider that owns it
   * (Rule 6) — e.g. OpenCode's `ProviderModelNotFoundError` on exit 64 when a
   * host-injected `--model` no longer exists on the gateway (snapshot drift). Must
   * be PURE (no I/O) and cheap: it runs once on a bounded recent-text window at
   * finalize time. The returned string is surfaced verbatim in the terminal pane.
   */
  explainUnexpectedExit?(profile: LaunchProfileId, exitCode: number, recentText: string): string | undefined;
}

/**
 * A launch-scoped VIEW of a shared provider whose adapter metadata reflects the
 * live model inventory of ONE launch's project. Providers are process-wide
 * singletons (see `registry.ts`), so a live inventory must never be written onto
 * them: concurrent launches for different projects (or one whose probe failed)
 * would otherwise resolve portable levels through another project's inventory.
 * The view inherits every method from the shared instance (prototype chain) and
 * overrides only `adapter`. No inventory, an empty one, or a provider without
 * live-model support returns the shared provider unchanged.
 */
export function withLiveModelTargets<P extends LaunchProvider>(provider: P, targets: readonly string[] | undefined): P {
  if (!targets?.length || !provider.liveModelAdapter) return provider;
  const adapter = provider.liveModelAdapter(targets);
  return Object.create(provider, {
    adapter: { value: adapter, enumerable: true, configurable: true }
  }) as P;
}

/** Launch-scoped view of `provider` for the engine behind its binary. No engine, or no engine support, returns it unchanged. */
export function withHarnessEngine<P extends LaunchProvider>(provider: P, engine: import('./version-floor.js').HarnessEngine | undefined): P {
  if (!engine || !provider.engineAdapter) return provider;
  const adapter = provider.engineAdapter(engine);
  return Object.create(provider, {
    adapter: { value: adapter, enumerable: true, configurable: true }
  }) as P;
}

/**
 * {@link withHarnessEngine} for a caller that only has a way to read the installed (engine-tagged) version, as the
 * Team, plugin-thread and Modern-squad level resolvers do. The version is read only for providers that declare
 * `engineAdapter`. A read that fails or has no version keeps the shared catalog (the pre-engine behaviour).
 */
export async function withInstalledEngine<P extends LaunchProvider>(
  provider: P,
  installedVersion: ((adapterId: string) => Promise<string | undefined>) | undefined
): Promise<P> {
  if (!provider.engineAdapter || !installedVersion) return provider;
  try {
    return withHarnessEngine(provider, splitEngineVersion(await installedVersion(provider.adapter.descriptor.id)).engine);
  } catch {
    return provider;
  }
}

/** What a launch-scoped engine check can read: the installed (engine-tagged) version and the engine's own model listing. */
export interface EngineModelSources {
  installedVersion?: (adapterId: string) => Promise<string | undefined>;
  liveModelIds?: (adapterId: string) => Promise<readonly string[] | undefined>;
}

/**
 * Pure. The one wording for an explicit model id the installed engine does not offer. Valid ids are exactly the
 * provider's declared sentinel ids (`engineSentinelModels`) and the ids the engine itself lists. An unknown engine, an engine-less binary, or an
 * unavailable listing refuses nothing (the pre-engine behaviour); the launch preflight still gates those ids.
 */
export function engineModelRejection(
  installedVersion: string | undefined,
  targetId: string | undefined,
  liveIds: readonly string[] | undefined,
  sentinels: readonly string[] = []
): string | undefined {
  const { engine, version } = splitEngineVersion(installedVersion);
  if (!engine || !targetId || !liveIds?.length) return undefined;
  if (sentinels.includes(targetId) || liveIds.includes(targetId)) return undefined;
  const label = ENGINE_LABEL[engine];
  const offered = [...sentinels, ...liveIds.filter((id) => !sentinels.includes(id))];
  return `${label}${version ? ` ${version}` : ''} does not offer model ${targetId}; available: ${offered.join(', ')}. `
    + `Pick one of those, or choose a level (low, medium, high) to launch on ${label}'s default model.`;
}

/**
 * An explicit model id the installed engine does not offer. `safeMessage` is the fixed {@link engineModelRejection}
 * wording (engine label, version, model id and the engine's own listing, nothing else), so Squad admission may show
 * it to the user instead of its generic route-facts failure.
 */
export class UnofferedEngineModelError extends Error {
  readonly safeMessage: string;
  constructor(message: string) {
    super(message);
    this.name = 'UnofferedEngineModelError';
    this.safeMessage = message;
  }
}

/**
 * {@link engineModelRejection} for a caller that reads the version and listing lazily. Providers without engine
 * support never read anything; a failed read keeps the pre-engine behaviour (no rejection).
 */
export async function unofferedEngineModel(
  provider: LaunchProvider,
  targetId: string | undefined,
  sources: EngineModelSources | undefined
): Promise<string | undefined> {
  if (!targetId || !provider.engineAdapter || !sources?.installedVersion || !sources.liveModelIds) return undefined;
  try {
    const adapterId = provider.adapter.descriptor.id;
    const installed = await sources.installedVersion(adapterId);
    if (!splitEngineVersion(installed).engine) return undefined;
    return engineModelRejection(installed, targetId, await sources.liveModelIds(adapterId), provider.engineSentinelModels);
  } catch {
    return undefined;
  }
}
