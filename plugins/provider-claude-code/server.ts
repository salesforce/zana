import { CLAUDE_NATIVE_ROOTS_DECLARATION } from "./src/native-roots.js";
import type { ZccPluginApi } from "@zana-ai/zcc-plugin-sdk";

function booleanSetting(
  value: string | number | boolean | undefined,
  fallback: boolean,
): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * First-party Claude Code provider plugin. The declaration is the only source
 * of this provider: with the core catalog seed deleted, disabling this plugin
 * removes it. The host artifact is the Claude CLI bridge (`zcc.host`).
 */
export default function plugin(zcc: ZccPluginApi) {
  zcc.settings.define({
    memoryEnabled: {
      type: "boolean",
      label: "Memory",
      description: "Let Claude Code read and write auto-memory between sessions.",
      default: true,
    },
    sandboxEnabled: {
      type: "boolean",
      label: "Claude Code sandbox",
      description:
        "Run Bash commands in Claude Code's sandbox in Accept Edits and Approve for me modes. Turn off to use Claude Code's own command approvals and sandbox settings instead. Applies on the next turn.",
      default: true,
    },
    subagentsDisabled: {
      type: "boolean",
      label: "Disable subagents",
      description: "Prevent Claude Code from launching Task subagents.",
      default: false,
    },
    workflowsDisabled: {
      type: "boolean",
      label: "Disable workflows",
      description: "Hide Claude Code workflow tools.",
      default: false,
    },
    idleQueryReleaseEnabled: {
      type: "boolean",
      label: "Release idle Claude processes",
      description:
        "Close a quiescent Claude Code process after 30 seconds and resume it on the next turn.",
      default: false,
    },
    chromeEnabled: {
      type: "boolean",
      label: "Claude in Chrome",
      description: "Allow Claude Code to drive a Chrome browser.",
      default: false,
    },
  });
  zcc.agents.experimental_registerProvider({
    ...CLAUDE_NATIVE_ROOTS_DECLARATION,
    id: "claude-code",
    displayName: "Claude Code",
    icon: "./icons/claude-code.svg",
    // The daemon scrubs inherited variables before spawning the bridge; the
    // executable override must be declared to reach `resolveClaudeCodeExecutable`.
    env: { passthrough: ["ZCC_CLAUDE_CODE_EXECUTABLE", "BB_CLAUDE_CODE_EXECUTABLE"] },
    capabilities: {
      supportsServiceTier: false,
      supportsNativeUserQuestion: true,
      fork: "checkpoint",
      supportsManualCompaction: true,
      supportsThreadArchive: false,
      supportsThreadRename: true,
      supportsWorkflows: true,
      permissionModes: ["accept-edits", "auto", "full"],
      reasoningLevels: [
        "low",
        "medium",
        "high",
        "xhigh",
        "ultracode",
        "max",
      ],
    },
    composerActions: ["plan"],
    deriveProviderOptions(context) {
      return {
        memoryEnabled: booleanSetting(context.settings.memoryEnabled, true),
        sandboxEnabled: booleanSetting(context.settings.sandboxEnabled, true),
        providerSubagentsEnabled: !booleanSetting(
          context.settings.subagentsDisabled,
          false,
        ),
        workflowsEnabled: !booleanSetting(
          context.settings.workflowsDisabled,
          false,
        ),
        idleQueryReleaseEnabled: booleanSetting(
          context.settings.idleQueryReleaseEnabled,
          false,
        ),
        chromeEnabled: booleanSetting(context.settings.chromeEnabled, false),
        ...(context.promptMode === "plan"
          ? { claudeCodePermissionMode: "plan" as const }
          : {}),
      };
    },
  });
}
