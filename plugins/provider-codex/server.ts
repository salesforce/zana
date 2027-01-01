import { CODEX_NATIVE_ROOTS_DECLARATION } from "./src/native-roots.js";
import type { ZccPluginApi } from "@zana-ai/zcc-plugin-sdk";

function booleanSetting(
  value: string | number | boolean | undefined,
  fallback: boolean,
): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * First-party Codex provider plugin. The declaration is the only source of
 * this provider: with the core catalog seed deleted, disabling this plugin
 * removes it. The host artifact is the `codex app-server` bridge (`zcc.host`).
 */
export default function plugin(zcc: ZccPluginApi) {
  zcc.settings.define({
    memoryEnabled: {
      type: "boolean",
      label: "Memory",
      description: "Let Codex read and write memories between sessions.",
      default: true,
    },
    experimentalDeferredTools: {
      type: "boolean",
      label: "Load tools on demand (experimental)",
      description: "Keep essential tools visible and let compatible Codex models discover other tools in new threads.",
      default: false,
    },
    experimentalReadMode: {
      type: "select",
      label: "Project reads (experimental)",
      description: "Adaptive reads keeps Scheduler and Library lists visible and offers snapshots for larger queries. Turn on Load tools on demand to defer other tools.",
      options: ["Direct tools", "Direct tools and programs", "Programs only for supported reads", "Direct tools and snapshots", "Adaptive reads"],
      default: "Direct tools",
    },
    subagentsDisabled: {
      type: "boolean",
      label: "Disable subagents",
      description: "Prevent Codex from launching collab / sub-agent workers.",
      default: false,
    },
  });
  zcc.agents.experimental_registerProvider({
    ...CODEX_NATIVE_ROOTS_DECLARATION,
    id: "codex",
    displayName: "Codex",
    icon: "./icons/codex.svg",
    capabilities: {
      supportsServiceTier: true,
      supportsNativeUserQuestion: true,
      fork: "checkpoint",
      supportsManualCompaction: true,
      supportsThreadArchive: true,
      supportsThreadRename: true,
      supportsWorkflows: false,
      permissionModes: ["accept-edits", "auto", "full"],
      reasoningLevels: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultra",
      ],
    },
    composerActions: ["plan", "goal"],
    deriveProviderOptions(context) {
      return {
        ...(context.settings.experimentalDeferredTools === true ? { experimentalDeferredTools: true } : {}),
        ...(context.settings.experimentalReadMode === "Adaptive reads" ? { experimentalAdaptiveReads: true } : {}),
        ...(context.settings.experimentalReadMode === "Direct tools and snapshots" ? { experimentalCodeMode: true } : {}),
        ...(context.settings.experimentalReadMode === "Direct tools and programs" ? { experimentalToolPrograms: true } : {}),
        ...(context.settings.experimentalReadMode === "Programs only for supported reads"
          ? { experimentalToolPrograms: true, experimentalProgramsOnly: true }
          : {}),
        memoryEnabled: booleanSetting(context.settings.memoryEnabled, true),
        providerSubagentsEnabled: !booleanSetting(
          context.settings.subagentsDisabled,
          false,
        ),
      };
    },
  });
}
