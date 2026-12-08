import {
  type InstructionMode,
  type PermissionEscalation,
  type ReasoningLevel,
  type RuntimePermissionScope,
} from "@zana-ai/zcc-plugin-sdk/provider-bridge";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type {
  ClaudeHooks,
  ClaudeLocalPlugin,
  ClaudeSandboxSettings,
  ClaudeSettings,
  ClaudeSystemPrompt,
  ClaudeThinkingConfig,
} from "./claude-wire-types.js";
import type { ClaudePermissionMode } from "../interactive-contract.js";
import { buildReadonlyBashUpdatedInput } from "./readonly-bash-policy.js";
import type {
  ClaudeMutableFlagSettings,
  ClaudeReasoningEffort,
  ClaudeCliSessionOptions,
} from "./claude-cli-session.js";

export interface BuildSessionOptionsArgs {
  additionalWorkspaceWriteRoots?: readonly string[];
  baseInstructions?: string;
  cwd: string;
  disallowedTools?: readonly string[];
  instructionMode: InstructionMode;
  model?: string;
  getPermissionEscalation: (
    context: PermissionEscalationWorkContext,
  ) => PermissionEscalation | null;
  permissionMode: ClaudePermissionMode;
  permissionScope: RuntimePermissionScope;
  plugins?: ClaudeLocalPlugin[];
  skills?: string[];
  reasoningLevel?: ReasoningLevel;
  workflowsEnabled: boolean;
  chromeEnabled: boolean;
  sandboxEnabled?: boolean;
  memoryEnabled?: boolean;
}

export interface PermissionEscalationWorkContext {
  agentId?: string;
  promptId?: string;
  toolUseId?: string;
}

interface ResolveExecutableOnPathArgs {
  executableName: string;
  pathEnv: string | undefined;
}

interface ResolveClaudeCodeExecutableArgs {
  env: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

const READONLY_ALLOWED_TOOLS = new Set([
  "Agent",
  "Glob",
  "Grep",
  "LS",
  "Read",
  "TodoRead",
  "TaskCreate",
  "TaskGet",
  "TaskUpdate",
  "TaskList",
  "TodoWrite",
]);
const READONLY_BASH_TOOL_NAME = "Bash";
const READONLY_ASK_REASON =
  "ZCC readonly mode requires approval before using tools that can modify state, run commands, access network, or perform non-read actions.";
const SUMMARIZED_ADAPTIVE_THINKING = {
  type: "adaptive",
  display: "summarized",
} satisfies ClaudeThinkingConfig;
const CLAUDE_CODE_EXECUTABLE_ENV = "ZCC_CLAUDE_CODE_EXECUTABLE";

/**
 * Claude Code omits TaskCreate/TodoWrite on Opus 4.8+, Sonnet 5, Fable 5, and
 * newer unless this is set. ZCC's durable plan chrome is fed by those tools.
 */
export const CLAUDE_TODO_TOOLS_ENV_VAR = "CLAUDE_CODE_ENABLE_TODO_TOOLS";

export const CLAUDE_PLAN_CHECKLIST_TOOLS = [
  "TaskCreate",
  "TaskGet",
  "TaskUpdate",
  "TaskList",
  "TodoWrite",
] as const;

export function withClaudeTodoToolsEnv(
  env: NodeJS.ProcessEnv,
  explicitValue?: string,
): NodeJS.ProcessEnv {
  return {
    ...env,
    [CLAUDE_TODO_TOOLS_ENV_VAR]: explicitValue ?? "1",
  };
}

export function mergeClaudePlanChecklistAllowedTools(
  allowedTools: readonly string[] | undefined,
): string[] {
  const merged = [...(allowedTools ?? [])];
  for (const name of CLAUDE_PLAN_CHECKLIST_TOOLS) {
    if (!merged.includes(name)) merged.push(name);
  }
  return merged;
}

export function toSdkEffort(
  reasoningLevel: ReasoningLevel,
): ClaudeReasoningEffort {
  if (reasoningLevel === "ultracode") return "xhigh";
  if (reasoningLevel === "none") return "low";
  if (reasoningLevel === "ultra") return "max";
  return reasoningLevel;
}

function buildFlagSettings(params: BuildSessionOptionsArgs): ClaudeSettings {
  return {
    autoMemoryEnabled: params.memoryEnabled ?? true,
    enableWorkflows: params.workflowsEnabled,
    ultracode: params.reasoningLevel === "ultracode",
  };
}

export function buildChromeExtraArgs(
  chromeEnabled: boolean,
): Record<string, string | null> | undefined {
  return chromeEnabled ? { chrome: null } : undefined;
}

export function buildMutableFlagSettings(args: {
  memoryEnabled: boolean;
  reasoningLevel: ReasoningLevel | undefined;
  workflowsEnabled: boolean;
}): ClaudeMutableFlagSettings {
  return {
    autoMemoryEnabled: args.memoryEnabled,
    enableWorkflows: args.workflowsEnabled,
    ...(args.reasoningLevel !== undefined
      ? { effortLevel: toSdkEffort(args.reasoningLevel) }
      : {}),
    ultracode: args.reasoningLevel === "ultracode",
  };
}

export function buildReadonlyDenialMessage(): string {
  return "ZCC readonly mode allows reading and analysis only. Continue with a read-only answer; do not modify files, run mutating shell commands, use network, or use mutating tools.";
}

export function buildWorkspaceWriteDenialMessage(): string {
  return "ZCC's workspace sandbox allows work inside the current workspace only. Stay inside the workspace or explain why extra access is needed.";
}

function buildReadonlyHooks(
  params: BuildSessionOptionsArgs,
): ClaudeHooks | undefined {
  if (
    params.permissionMode !== "default" &&
    params.permissionMode !== "dontAsk"
  ) {
    return undefined;
  }

  const getPermissionEscalation = params.getPermissionEscalation;

  return {
    PreToolUse: [
      {
        hooks: [
          async (input) => {
            if (
              input.hook_event_name !== "PreToolUse" ||
              READONLY_ALLOWED_TOOLS.has(input.tool_name)
            ) {
              return { continue: true };
            }
            if (input.tool_name === READONLY_BASH_TOOL_NAME) {
              const updatedInput = buildReadonlyBashUpdatedInput(
                input.tool_input,
              );
              if (updatedInput) {
                return {
                  continue: true,
                  hookSpecificOutput: {
                    hookEventName: "PreToolUse",
                    permissionDecision: "allow",
                    updatedInput,
                  },
                };
              }
            }

            const permissionDecision =
              getPermissionEscalation({
                ...(input.agent_id !== undefined
                  ? { agentId: input.agent_id }
                  : {}),
                ...(input.prompt_id !== undefined
                  ? { promptId: input.prompt_id }
                  : {}),
                toolUseId: input.tool_use_id,
              }) === "deny"
                ? "deny"
                : "ask";
            return {
              continue: true,
              hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision,
                permissionDecisionReason:
                  permissionDecision === "deny"
                    ? buildReadonlyDenialMessage()
                    : READONLY_ASK_REASON,
              },
            };
          },
        ],
      },
    ],
  };
}

function usesWorkspaceSandbox(params: BuildSessionOptionsArgs): boolean {
  return (
    params.permissionScope === "workspace" &&
    (params.permissionMode === "acceptEdits" ||
      params.permissionMode === "auto")
  );
}

function buildWorkspaceWriteSandbox(
  params: BuildSessionOptionsArgs,
): ClaudeSandboxSettings | undefined {
  if (params.sandboxEnabled === false || !usesWorkspaceSandbox(params)) {
    return undefined;
  }

  const allowWrite = params.additionalWorkspaceWriteRoots ?? [];
  return {
    enabled: true,
    failIfUnavailable: false,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: true,
    network: { allowLocalBinding: true },
    ...(allowWrite.length > 0
      ? { filesystem: { allowWrite: [...allowWrite] } }
      : {}),
  };
}

function isExecutableFile(candidatePath: string): boolean {
  try {
    accessSync(candidatePath, constants.X_OK);
    return statSync(candidatePath).isFile();
  } catch {
    return false;
  }
}

function isRegularFile(candidatePath: string): boolean {
  try {
    return statSync(candidatePath).isFile();
  } catch {
    return false;
  }
}

function resolveExecutableOnPath(
  args: ResolveExecutableOnPathArgs,
): string | null {
  if (!args.pathEnv) {
    return null;
  }

  for (const searchDir of args.pathEnv.split(delimiter)) {
    if (!searchDir) {
      continue;
    }
    const candidate = join(searchDir, args.executableName);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }

  return null;
}

/**
 * The bridge spawns the CLI without a shell, so on Windows only a PE image can
 * launch. npm's global install puts `claude.cmd` on PATH and the real image
 * at `node_modules/@anthropic-ai/claude-code/bin/claude.exe`. Every existing
 * file passes `X_OK` there, so matching the bare name would accept an
 * extensionless `#!/bin/sh` shim or `.cmd` launcher that fails at spawn.
 */
function claudeExecutableName(platform: NodeJS.Platform): string {
  return platform === "win32" ? "claude.exe" : "claude";
}

const WINDOWS_NPM_CLAUDE_EXE_SEGMENTS = [
  "node_modules",
  "@anthropic-ai",
  "claude-code",
  "bin",
  "claude.exe",
] as const;
const CMD_SHIM_MAX_BYTES = 64 * 1024;

function resolveWindowsNpmClaudeInDirectory(searchDir: string): string | null {
  const direct = join(searchDir, "claude.exe");
  if (isExecutableFile(direct)) return direct;
  const packaged = join(searchDir, ...WINDOWS_NPM_CLAUDE_EXE_SEGMENTS);
  if (isExecutableFile(packaged)) return packaged;
  return claudeExeFromNpmCmdShim(join(searchDir, "claude.cmd"));
}

function resolveWindowsNpmClaudeOnPath(pathEnv: string | undefined): string | null {
  if (!pathEnv) return null;
  for (const searchDir of pathEnv.split(delimiter)) {
    if (!searchDir) continue;
    const resolved = resolveWindowsNpmClaudeInDirectory(searchDir);
    if (resolved) return resolved;
  }
  return null;
}

/** `%dp0%` / `%~dp0` is the directory of the `.cmd` shim npm writes. */
function windowsNpmClaudePackageRoot(shimDir: string): string {
  return join(shimDir, "node_modules", "@anthropic-ai", "claude-code");
}

function isInsideDirectory(candidate: string, directory: string): boolean {
  const relativePath = relative(resolve(directory), resolve(candidate));
  return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

function npmClaudeTargetFromCmdToken(
  raw: string,
  shimDir: string,
  fileName: string,
): string | null {
  const hasDp0 = /%~dp0%?|%dp0%/iu.test(raw);
  const stripped = raw.replace(/%~dp0%?/giu, "").replace(/%dp0%/giu, "");
  const lowerName = fileName.toLowerCase();
  if (stripped.includes("%") || !stripped.toLowerCase().endsWith(lowerName)) return null;
  let resolved: string;
  if (!hasDp0 && (isAbsolute(stripped) || /^[A-Za-z]:[\\/]/u.test(stripped))) {
    resolved = stripped;
  } else {
    const segments = stripped.split(/[/\\]+/u).filter((segment) => segment.length > 0);
    if (
      segments.length === 0 ||
      segments.some((segment) => segment === "." || segment === "..") ||
      segments[segments.length - 1]?.toLowerCase() !== lowerName
    ) {
      return null;
    }
    resolved = join(shimDir, ...segments);
  }
  return isInsideDirectory(resolved, windowsNpmClaudePackageRoot(shimDir))
    ? resolved
    : null;
}

/**
 * The file an npm `claude.cmd` shim runs, when it is `fileName` inside the
 * shim folder's `@anthropic-ai/claude-code` package (`claude.exe` for the
 * native build, `cli.js` for the Node build). Null for any other shim.
 */
export function npmClaudeShimTarget(
  cmdPath: string,
  fileName: "claude.exe" | "cli.js",
): string | null {
  let text: string;
  try {
    const stat = statSync(cmdPath);
    if (!stat.isFile() || stat.size > CMD_SHIM_MAX_BYTES) return null;
    text = readFileSync(cmdPath, "utf8");
  } catch {
    return null;
  }
  const shimDir = dirname(cmdPath);
  for (const match of text.matchAll(/"([^"\r\n]*)"/gu)) {
    const resolved = npmClaudeTargetFromCmdToken(match[1] ?? "", shimDir, fileName);
    if (!resolved) continue;
    if (fileName === "claude.exe" ? isExecutableFile(resolved) : isRegularFile(resolved)) {
      return resolved;
    }
  }
  return null;
}

function claudeExeFromNpmCmdShim(cmdPath: string): string | null {
  return npmClaudeShimTarget(cmdPath, "claude.exe");
}

function windowsNpmShimDirectories(env: NodeJS.ProcessEnv): string[] {
  const dirs: string[] = [];
  const appData = env.APPDATA?.trim();
  const programFiles = (env.ProgramFiles ?? env.PROGRAMFILES)?.trim();
  if (appData) dirs.push(join(appData, "npm"));
  if (programFiles) dirs.push(join(programFiles, "nodejs"));
  return dirs;
}

function wellKnownClaudeExecutablePaths(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string[] {
  if (process.getuid?.() === 0) {
    return [];
  }
  const executableName = claudeExecutableName(platform);
  const candidatePaths: string[] = [];
  const home = (env.HOME ?? (platform === "win32" ? env.USERPROFILE : undefined))?.trim();
  if (home) {
    candidatePaths.push(
      join(home, ".local", "bin", executableName),
      join(home, ".claude", "local", executableName),
    );
  }
  if (platform !== "win32") {
    candidatePaths.push("/opt/homebrew/bin/claude", "/usr/local/bin/claude");
  }
  return candidatePaths;
}

export function resolveClaudeCodeExecutable(
  args: ResolveClaudeCodeExecutableArgs,
): string | null {
  const platform = args.platform ?? process.platform;
  const explicitPath = args.env[CLAUDE_CODE_EXECUTABLE_ENV] ?? args.env.BB_CLAUDE_CODE_EXECUTABLE;
  const trimmedExplicitPath = explicitPath?.trim();
  if (trimmedExplicitPath && trimmedExplicitPath.length > 0) {
    try {
      accessSync(trimmedExplicitPath, constants.X_OK);
      return trimmedExplicitPath;
    } catch {
      throw new Error(
        `${CLAUDE_CODE_EXECUTABLE_ENV} must point to an executable Claude CLI path: ${trimmedExplicitPath}`,
      );
    }
  }

  const pathEnv = args.env.PATH ?? (platform === "win32" ? args.env.Path : undefined);
  if (platform === "win32") {
    // CreateProcess walks PATH one directory at a time and tries PATHEXT
    // (.exe before .cmd). A later bare claude.exe must not hide an earlier
    // npm global install that only published claude.cmd.
    const packagedOnPath = resolveWindowsNpmClaudeOnPath(pathEnv);
    if (packagedOnPath) return packagedOnPath;
  } else {
    const executableOnPath = resolveExecutableOnPath({
      executableName: claudeExecutableName(platform),
      pathEnv,
    });
    if (executableOnPath) {
      return executableOnPath;
    }
  }

  for (const candidate of wellKnownClaudeExecutablePaths(args.env, platform)) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }

  if (platform === "win32") {
    for (const dir of windowsNpmShimDirectories(args.env)) {
      const packaged = resolveWindowsNpmClaudeInDirectory(dir);
      if (packaged) return packaged;
    }
  }

  return null;
}

export function buildSessionOptions(
  params: BuildSessionOptionsArgs,
  env: NodeJS.ProcessEnv,
): ClaudeCliSessionOptions {
  const systemPrompt: ClaudeSystemPrompt =
    params.instructionMode === "replace"
      ? (params.baseInstructions ?? "You are a helpful coding assistant.")
      : {
          type: "preset",
          preset: "claude_code",
          ...(params.baseInstructions && params.baseInstructions.length > 0
            ? { append: params.baseInstructions }
            : {}),
        };
  const model = params.model;
  const sandbox = buildWorkspaceWriteSandbox(params);
  const hooks = buildReadonlyHooks(params);
  const additionalDirectories = usesWorkspaceSandbox(params)
    ? (params.additionalWorkspaceWriteRoots ?? [])
    : [];
  const pathToClaudeCodeExecutable = resolveClaudeCodeExecutable({ env });
  const flagSettings = buildFlagSettings(params);
  const extraArgs = buildChromeExtraArgs(params.chromeEnabled);

  return {
    cwd: params.cwd,
    systemPrompt,
    model,
    env,
    permissionMode: params.permissionMode,
    allowBypassPermissions: params.permissionScope === "full",
    ...(params.reasoningLevel
      ? { effort: toSdkEffort(params.reasoningLevel) }
      : {}),
    ...(params.reasoningLevel
      ? { thinking: SUMMARIZED_ADAPTIVE_THINKING }
      : {}),
    settings: flagSettings,
    ...(extraArgs ? { extraArgs } : {}),
    ...(pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable } : {}),
    ...(params.plugins ? { plugins: params.plugins } : {}),
    ...(params.skills ? { skills: params.skills } : {}),
    ...(sandbox ? { sandbox } : {}),
    ...(hooks ? { hooks } : {}),
    ...(additionalDirectories.length > 0
      ? { additionalDirectories: [...additionalDirectories] }
      : {}),
    ...(params.disallowedTools && params.disallowedTools.length > 0
      ? { disallowedTools: [...params.disallowedTools] }
      : {}),
  };
}
