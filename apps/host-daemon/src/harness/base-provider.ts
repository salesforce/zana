/**
 * BaseLaunchProvider — the abstract base every concrete provider extends.
 *
 * It supplies the DEFAULTS that were, before extraction, copy-pasted across all
 * four providers: capability delegation, the five no-op arg builders, "no auto
 * mode", "no pinned session", and a shared simple-agent remote-exec template.
 * A concrete provider then overrides ONLY what actually differs — so reading a
 * provider file shows its real behaviour, not a wall of `return []`.
 *
 * The contract is unchanged: these defaults are exactly what a provider whose
 * CLI carries no launcher-injected flags wants (shell, and the v1 cursor
 * posture). The Claude provider overrides most of them; the codex provider
 * overrides the three `-c`-channel builders. Substitutability holds — every
 * default is a valid `LaunchProvider` answer, not a "not applicable" stub that
 * would surprise `PtyManager`.
 *
 * Rule 6: the base names no concrete profile/provider literal — subclasses +
 * the registry own those.
 */

import type {
  AppConfig,
  LaunchProfileId,
  Persona,
  ProjectSettings
} from '@zana-ai/zcc-domain/product';
import {
  harnessOptions,
  providerCapabilities,
  type HarnessOption,
  type ProviderCapabilities
} from '@zana-ai/zcc-domain/launch-provider';
import type {
  AutoModeInput,
  HarnessAuthInjection,
  McpToolApproval,
  LaunchProvider,
  ProviderHookUrls,
  RemoteCommandInput,
  RemoteCommandResult,
  ResolvedLaunch,
  SquadSeatCapability,
  UserMcpEnumeration
} from './launch-provider.js';
import type { HarnessAuthCredential, HarnessAuthKey } from '../harness-auth.js';
import type { TrustedHarnessAdapter } from './adapter-contract.js';
import type { HarnessIntegrationAdapter, HarnessMcpServer } from '@zcc/harness-sdk';
import { cleanExtraArgs } from './argv-utils.js';
import { remoteCdPrefix, shellQuoteArgv } from './shell-quote.js';
import { resolveExecutionState, resolveModelTarget, resolveRoleTarget } from "./target-resolution.js";
import { launchMetadataSnapshot, type LaunchMetadataAxis } from './session-metadata.js';


export abstract class BaseLaunchProvider implements LaunchProvider {
  /** Stable provider id — set by the concrete subclass (Rule 6). */
  abstract readonly id: string;
  abstract readonly adapter: TrustedHarnessAdapter;

  /** Squad seat contract (#675): a provider supports nothing until it declares otherwise. */
  readonly squadSeat: SquadSeatCapability = {
    instructions: false,
    commandDeny: 'none',
    executionTools: false,
    foldPersonaIntoGuidance: false
  };

  /** Compatibility bridge while native encoders move into harness-local adapters. */
  readonly integration: HarnessIntegrationAdapter = {
    configure: ({ profile, mcp, guidance, instructionsFile, lifecycle, auth }) => {
      const hookUrls: ProviderHookUrls = lifecycle ? {
        stop: lifecycle.stop,
        notify: lifecycle.blocked?.replace(/\/blocked$/, ''),
        firstPrompt: lifecycle.firstPrompt,
        subagent: lifecycle.subagentStart?.replace(/\/start$/, ''),
        nativeTool: lifecycle.nativeTool,
        squadReview: lifecycle.squadReview
      } : {};
      const injection = auth
        ? this.authInjection(profile as LaunchProfileId, auth)
        : {};
      return {
        mcpArgs: mcp ? this.mcpArgs(profile as LaunchProfileId, mcp.url, mcp.servers, mcp.disabledServers) : [],
        guidanceArgs: mcp && guidance ? this.guidanceArgs(profile as LaunchProfileId, guidance) : [],
        hookArgs: lifecycle ? this.hookArgs(profile as LaunchProfileId, hookUrls) : [],
        authArgs: injection.args ?? [],
        authEnv: injection.env,
        mcpEnv: mcp ? this.mcpEnv(profile as LaunchProfileId, mcp.url, mcp.servers, instructionsFile) : {},
        mcpConfigFile: mcp
          ? (this.mcpConfigFile(profile as LaunchProfileId, mcp.url, mcp.servers, instructionsFile, mcp.disabledServers) ?? undefined)
          : undefined
      };
    }
  };

  launchMetadata(input: {
    model: import('./target-resolution.js').ModelResolution;
    role: import('./target-resolution.js').RoleResolution;
    execution: import('./target-resolution.js').ExecutionResolution;
    observedAt: number;
  }): import('@zana-ai/zcc-domain/product').SessionMetadataSnapshot {
    const targets = this.adapter.descriptor.targets;
    const axes: LaunchMetadataAxis[] = [];
    if (input.model.providerTargetId || targets?.providerModelRelationship === 'fixed-provider') axes.push('provider');
    if (!input.model.rawOverride && input.model.targetId) axes.push('model');
    if (input.role.targetId) axes.push('role');
    if (input.execution.targetId || input.execution.state) axes.push('execution');
    return launchMetadataSnapshot({ provider: this, ...input, axes });
  }

  /** The base command + argv — the one thing every provider must define. */
  abstract resolveLaunch(
    profile: LaunchProfileId,
    config: AppConfig,
    autoModeActive: boolean,
    resumeSessionId?: string
  ): ResolvedLaunch;

  /** Display title for a tab of this profile. */
  abstract title(profile: LaunchProfileId): string;

  /**
   * Capabilities come from the shared, renderer-safe accessor keyed by profile
   * — the single source of truth. Overriding this is almost never right; a
   * provider varies behaviour through the arg builders + capability FLAGS, not
   * by re-deciding the capability set here.
   */
  capabilities(profile: LaunchProfileId): ProviderCapabilities {
    return providerCapabilities(profile);
  }

  /**
   * Picker options default to the shared, renderer-safe producer keyed by
   * profile — the single source of truth, exactly like {@link capabilities}.
   * Overriding is almost never right; a provider varies its options through the
   * shared catalogs in `harnessOptions`, not by re-deciding them here.
   */
  options(profile: LaunchProfileId): HarnessOption[] {
    return harnessOptions(profile);
  }

  /**
   * The three `-c`-channel arg builders default to EMPTY: a provider only
   * emits these if its CLI carries MCP / guidance / hook config as command-line
   * ARGS (codex). Claude uses the launcher-owned file paths; cursor/shell have
   * no such surface. See the interface doc for the full rationale.
   */
  mcpArgs(
    _profile: LaunchProfileId,
    _mcpUrl: string,
    _servers?: readonly HarnessMcpServer[],
    _disabledServers?: readonly string[]
  ): string[] {
    return [];
  }

  /** No user-config MCP enumeration by default: the harness cannot apply a persona MCP allowlist (D7). */
  enumerateUserMcpServers(_input: { cwd: string; env: NodeJS.ProcessEnv }): UserMcpEnumeration | null {
    return null;
  }

  mcpApprovalArgs(_profile: LaunchProfileId, _approval: McpToolApproval): string[] {
    return [];
  }

  /**
   * No MCP-via-env injection by default: only a provider whose CLI reads MCP
   * config from an environment variable (OpenCode's `OPENCODE_CONFIG_CONTENT`)
   * overrides this. Claude/codex/cursor/pi/shell return `{}` — they use the
   * file-arg, `-c`-arg, or no MCP surface. See the interface doc for the rationale.
   */
  mcpEnv(
    _profile: LaunchProfileId,
    _mcpUrl: string,
    _servers?: readonly HarnessMcpServer[],
    _instructionsFile?: string
  ): Record<string, string> {
    return {};
  }

  /**
   * No MCP-via-FILE injection by default: only a provider whose CLI reads MCP
   * config from a DISCOVERED file (OpenCode's `OPENCODE_CONFIG` file-path env
   * var) overrides this to return the env-var name + file contents. The host
   * writes a per-session temp file and points that var at it — a clobber-proof
   * complement to {@link mcpEnv} that an env-overwriting wrapper can't destroy.
   * Every other provider returns `null` (they use the file-arg, env, `-c`-arg,
   * or no MCP surface). See the interface doc for the rationale.
   */
  mcpConfigFile(
    _profile: LaunchProfileId,
    _mcpUrl: string,
    _servers?: readonly HarnessMcpServer[],
    _instructionsFile?: string,
    _disabledServers?: readonly string[]
  ): { envVar: string; contents: string } | null {
    return null;
  }

  guidanceArgs(_profile: LaunchProfileId, _guidance: string): string[] {
    return [];
  }

  pluginInstructionArgs(_profile: LaunchProfileId, _text: string): string[] {
    return [];
  }

  readonly pluginInstructionsViaConfigFile: boolean = false;

  mergePluginInstructionsConfig(_profile: LaunchProfileId, configJson: string, _instructionsPath: string): string {
    return configJson;
  }

  readonly nativeToolGateViaConfigFile: boolean = false;

  nativeToolGatePluginSource(_profile: LaunchProfileId, _nativeToolUrl: string): string | null {
    return null;
  }

  mergeNativeToolGateConfig(_profile: LaunchProfileId, configJson: string, _gatePath: string): string {
    return configJson;
  }

  readonly nativeToolGateViaDirectory: boolean = false;

  nativeToolGateDirectory(_profile: LaunchProfileId, _nativeToolUrl: string, _dir: string):
    { files: ReadonlyArray<{ path: string; contents: string }>; args: string[] } | null {
    return null;
  }

  hookArgs(_profile: LaunchProfileId, _urls: ProviderHookUrls): string[] {
    return [];
  }

  /**
   * No per-harness auth override by default: shell has no auth, and a provider
   * that hasn't opted in leaves the child to inherit ambient env untouched.
   * Claude/Codex/Cursor override this with their CLI's auth dialect.
   */
  authInjection(_profile: LaunchProfileId, _cred: HarnessAuthCredential): HarnessAuthInjection {
    return {};
  }

  /**
   * No credential family by default — shell has no auth surface, so `PtyManager`
   * never fetches a stored credential for it. Claude/Codex/Cursor override this
   * with their family key.
   */
  authKey(_profile: LaunchProfileId): HarnessAuthKey | null {
    return null;
  }

  /** No persona / project-settings flags by default (claude overrides). */
  personaArgs(_persona: Persona, _profile: LaunchProfileId): string[] {
    return [];
  }

  projectSettingsArgs(_settings: ProjectSettings, _profile: LaunchProfileId): string[] {
    return [];
  }

  /** Auto mode is a Claude-Code concept; off by default. */
  computeAutoModeActive(_input: AutoModeInput): boolean {
    return false;
  }

  /** No profile pins a session by default (claude-resume / codex-resume override). */
  baseArgsPinSession(_profile: LaunchProfileId): boolean {
    return false;
  }

  /** No provider suppresses an injected model for a native role by default (OpenCode overrides). */
  readonly nativeRolePinsModel: boolean = false;

  /**
   * No provider distinguishes a live inner agent from a surviving wrapper shell
   * by default (OpenCode overrides). When false, `PtyManager.probeAgentLiveness`
   * returns `unknown`, so a worker is never liveness-reclaimed — pre-existing
   * behavior. See {@link LaunchProvider.reportsAgentLiveness}.
   */
  readonly reportsAgentLiveness: boolean = false;

  /**
   * No provider needs a bracketed-paste envelope on an injected reply by default
   * (Claude's TUI buffers a fast burst as a paste on its own). OpenCode overrides
   * true — its TUI has no burst-paste heuristic, so a multi-line reply must be
   * bracketed to avoid each `\n` submitting early. See {@link LaunchProvider.submitViaBracketedPaste}.
   */
  readonly submitViaBracketedPaste: boolean = false;

  /**
   * Whether this harness's blocked-prompt detection is proven to see every menu or
   * dialog that can take typed input (permission prompts, model pickers, update
   * dialogs), so plugin insert/submit cannot stage text into one. Default false:
   * a harness without that proof answers `AGENT_BUSY` / `harness_unsupported` to
   * `insertText` / `submitText`. See {@link LaunchProvider.promptTextMenuAware}.
   */
  readonly promptTextMenuAware: boolean = false;

  /**
   * No provider accepts snapshot-absent model ids by default (Claude overrides
   * so the thread catalog's versioned ids can launch as `--model`).
   */
  readonly acceptsUnlistedModelTargets: boolean = false;

  /**
   * No screen-scan blocked pattern by default. Only a provider whose CLI goes
   * QUIET at an interactive prompt with no OSC/hook blocked signal (OpenCode's
   * `△ Permission required` TUI) overrides this — see the interface doc. Claude
   * (Notification hook) and every provider without that failure mode inherit
   * `false`, so the `ScreenScanBlockedDetector` never marks them blocked.
   */
  detectBlockedPrompt(_profile: LaunchProfileId, _recentText: string): boolean {
    return false;
  }

  /**
   * No provider-specific exit explanation by default. A provider whose CLI exits
   * with an opaque non-zero code for a diagnosable, actionable reason (OpenCode's
   * exit-64 ProviderModelNotFoundError on gateway model drift) overrides this to
   * turn that code into a specific message surfaced to the user; returning
   * `undefined` leaves the generic exit handling in place.
   */
  explainUnexpectedExit(_profile: LaunchProfileId, _exitCode: number, _recentText: string): string | undefined {
    return undefined;
  }

  /** Build the command handed to the remote sshd, plus the resumable session id. */
  abstract buildRemoteCommand(input: RemoteCommandInput): RemoteCommandResult;

  /**
   * The simple-agent remote template shared by cursor + codex: cd into the start
   * path, then `exec <bareBinary> <baseArgs> <injectedArgs> <cleaned extraArgs>`.
   * The bare binary NAME (not the configured local path) is passed by the caller
   * because the remote relies on the CLI being on the remote PATH. `resolveLaunch`
   * is called off the effective (persona-baseProfile-overridden) profile so a
   * persona can retarget within the family, mirroring the local path.
   *
   * `injectedArgs` (default none) are launcher-supplied flags spliced BETWEEN the
   * base argv and the trailing per-tab `extraArgs` (which, for an agent that takes
   * its prompt positionally, is the prompt). codex uses this to fold its
   * reverse-tunnel `-c hooks.*` bridges + trust-bypass flag in ahead of the prompt
   * — the remote twin of the local hook `-c` args (see `CodexProvider`).
   *
   * Providers with a richer remote stack (claude: persona/project/auto-mode/
   * allowedTools folding) build their own command instead of calling this.
   */
  protected simpleRemoteExec(
    input: RemoteCommandInput,
    remoteBinary: string,
    injectedArgs: string[] = []
  ): RemoteCommandResult {
    const startPath = input.remote.remotePath || input.config.remoteDefaultPath;
    const cdPrefix = remoteCdPrefix(startPath);
    const remoteExtra = cleanExtraArgs(input.extraArgs);
    const effectiveProfile = input.persona?.baseProfile ?? input.profile;
    const { args: baseArgs } = this.resolveLaunch(effectiveProfile, input.config, false, input.resumeSessionId);
    const modelTarget = resolveModelTarget(this, { config: input.config, persona: input.persona, projectSettings: input.projectSettings, perTabRouting: input.harnessRouting, profile: effectiveProfile, extraArgs: remoteExtra, scope: 'remote', authorizedModel: input.authorizedModel });
    const roleTarget = resolveRoleTarget(this, { config: input.config, persona: input.persona, projectSettings: input.projectSettings, perTabRouting: input.harnessRouting, profile: effectiveProfile, extraArgs: remoteExtra, scope: 'remote' });
    const execution = resolveExecutionState(this, { config: input.config, persona: input.persona, projectSettings: input.projectSettings, perTabRouting: input.harnessRouting, profile: effectiveProfile, extraArgs: remoteExtra, scope: 'remote' });

    // A native role pins its own model — drop any injected `--model` (see nativeRolePinsModel).
    const suppressModelForRole = Boolean(roleTarget.targetId && this.nativeRolePinsModel);
    // Persona flags the provider owns (e.g. a reasoning effort), same layer as the local spawn.
    const personaArgs = input.persona ? this.personaArgs(input.persona, effectiveProfile) : [];
    const argv = [remoteBinary, ...baseArgs, ...injectedArgs, ...personaArgs, ...(suppressModelForRole ? [] : (modelTarget.contribution.args || [])), ...(roleTarget.contribution.args || []), ...(execution.contribution.args || []), ...remoteExtra];
    // cursor/codex don't take a launcher-injected `--session-id` in v1
    // (acceptsSessionId is false), so there's no resumable id to surface here.
    return { cmd: `${cdPrefix}exec ${shellQuoteArgv(argv)}` };
  }
}
